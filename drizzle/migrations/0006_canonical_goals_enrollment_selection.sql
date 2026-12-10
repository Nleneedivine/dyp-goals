-- Canonical GOALS enrollment selection for duplicate applications.
--
-- Problem: the same participant/email can have several GOALS applications in one
-- cohort (e.g. an admitted + funded one and a later rejected/pending duplicate).
-- link_current_user_enrollments() linked all of them, and
-- get_current_user_referral_dashboard() picked the latest registered_at, so a
-- later duplicate could override the real participant application.
--
-- This migration is function-only (CREATE OR REPLACE). It performs no data
-- UPDATE/DELETE/INSERT and does not touch submissions, referral codes, visits,
-- earnings, payouts, payments, claims, participant status or audit history.
-- Already-linked duplicate rows are left as they are; readers now skip them.
--
-- Rollback: re-run the previous definitions from
--   20261003005000_auth_onboarding_enrollment_linking.sql (link_current_user_enrollments)
--   20261121180000_applicant_referral_codes_after_admission.sql (get_current_user_referral_dashboard)
-- and DROP FUNCTION public.goals_enrollment_selection_tier(uuid).

-- Canonical GOALS enrollment selection.
--
-- Returns a precedence tier for a GOALS enrollment, lower is better, or NULL when
-- the enrollment must never be selected as a participant's enrollment:
--   1 = application admitted AND funding verified (payment 'paid' OR sponsorship
--       claim 'approved')  -> canonical participant enrollment
--   2 = legacy enrollment: no source submission or no admission row
--       (grandfathered, status active/completed)
--   3 = admitted but no verified funding recorded (still access-allowed today)
--   NULL = rejected, awaiting_funding, awaiting_admission, or a non active/completed
--          legacy row -> never selected / never overrides a better row.
-- Callers order by tier, then registered_at ASC, then id, so a later duplicate
-- can never override an earlier admitted + funded application.
create or replace function public.goals_enrollment_selection_tier(p_enrollment_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select case
    -- Verified funding establishes the correct application even while the
    -- separate admission decision is still pending. A rejected application
    -- must never be selected, even if stale funding data exists.
    when coalesce(aa.status, '') <> 'rejected' and (
      exists (select 1 from public.program_payments pay
              where pay.submission_id = e.source_submission_id and pay.status = 'paid')
      or exists (select 1 from public.program_sponsorship_claims cl
                 where cl.submission_id = e.source_submission_id and cl.status = 'approved')
    ) then 1
    when aa.submission_id is null and e.status in ('active', 'completed') then 2
    when aa.submission_id is not null and aa.status = 'admitted' then 3
    else null
  end
  from public.program_enrollments e
  left join public.program_application_admissions aa
    on aa.submission_id = e.source_submission_id
  where e.id = p_enrollment_id;
$$;

revoke all on function public.goals_enrollment_selection_tier(uuid) from public, anon;
grant execute on function public.goals_enrollment_selection_tier(uuid) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.link_current_user_enrollments()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
declare
  v_user_id uuid := auth.uid();
  v_email text;
  v_email_confirmed_at timestamptz;
  v_metadata jsonb;
  v_first_name text;
  v_last_name text;
  v_full_name text;
  v_linked integer := 0;
  v_goals_linked integer := 0;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  select
    u.email,
    u.email_confirmed_at,
    u.raw_user_meta_data
  into
    v_email,
    v_email_confirmed_at,
    v_metadata
  from auth.users u
  where u.id = v_user_id;

  if v_email is null or trim(v_email) = '' then
    raise exception 'Authenticated account has no email address';
  end if;

  if v_email_confirmed_at is null then
    raise exception 'Verify your email address before linking your GOALS enrollment';
  end if;

  v_full_name := coalesce(
    nullif(trim(v_metadata->>'full_name'), ''),
    nullif(trim(v_metadata->>'name'), ''),
    ''
  );

  v_first_name := coalesce(
    nullif(trim(v_metadata->>'first_name'), ''),
    nullif(trim(v_metadata->>'given_name'), ''),
    case when v_full_name <> '' then split_part(v_full_name, ' ', 1) else '' end
  );

  v_last_name := coalesce(
    nullif(trim(v_metadata->>'last_name'), ''),
    nullif(trim(v_metadata->>'family_name'), ''),
    case
      when position(' ' in v_full_name) > 0
        then trim(substr(v_full_name, position(' ' in v_full_name) + 1))
      else ''
    end
  );

  insert into public.profiles (
    id,
    first_name,
    last_name,
    email
  )
  values (
    v_user_id,
    coalesce(v_first_name, ''),
    coalesce(v_last_name, ''),
    v_email
  )
  on conflict (id)
  do update set
    first_name = case
      when public.profiles.first_name = '' then excluded.first_name
      else public.profiles.first_name
    end,
    last_name = case
      when public.profiles.last_name = '' then excluded.last_name
      else public.profiles.last_name
    end,
    email = excluded.email;

  -- Non-GOALS programmes: unchanged behaviour (link every unowned same-email row).
  update public.program_enrollments pe
  set
    user_id = v_user_id,
    updated_at = now()
  from public.program_cohorts c
  where c.id = pe.cohort_id
    and c.program_key <> 'goals'
    and pe.user_id is null
    and lower(pe.email) = lower(v_email);

  get diagnostics v_linked = row_count;

  -- If an account was previously linked to a rejected/wrong-path duplicate,
  -- move that account association to the canonical row. Submission-level referral
  -- codes, visits, attribution, earnings and payment history are unaffected.
  update public.program_enrollments pe
  set user_id = null, updated_at = now()
  from public.program_cohorts c
  where c.id = pe.cohort_id
    and c.program_key = 'goals'
    and pe.user_id = v_user_id
    and lower(pe.email) = lower(v_email)
    and exists (
      select 1
      from public.program_enrollments candidate
      where candidate.cohort_id = pe.cohort_id
        and lower(candidate.email) = lower(v_email)
        and (candidate.user_id is null or candidate.user_id = v_user_id)
        and public.goals_enrollment_selection_tier(candidate.id) is not null
    )
    and pe.id <> (
      select candidate.id
      from public.program_enrollments candidate
      where candidate.cohort_id = pe.cohort_id
        and lower(candidate.email) = lower(v_email)
        and (candidate.user_id is null or candidate.user_id = v_user_id)
        and public.goals_enrollment_selection_tier(candidate.id) is not null
      order by public.goals_enrollment_selection_tier(candidate.id) asc,
               candidate.registered_at asc,
               candidate.id asc
      limit 1
    );

  -- GOALS: per cohort, link only the canonical enrollment.
  -- Candidates are same-email rows that are unowned or already owned by this user
  -- (rows owned by another account are never touched or reassigned).
  -- If the cohort has any eligible row (tier not null), only the best one is linked:
  --   tier 1 admitted + paid/approved sponsorship, tier 2 legacy (no admission row),
  --   tier 3 admitted without recorded funding; ties -> oldest registration.
  -- If the cohort has no eligible row, previous behaviour is preserved (pending
  -- applicants are still linked so they can sign in and see status; access gates
  -- via program_application_access_allowed keep them out of programme features).
  -- Idempotent: reruns pick the same row and only update rows where user_id is null.
  with candidates as (
    select
      pe.id,
      pe.cohort_id,
      pe.user_id,
      public.goals_enrollment_selection_tier(pe.id) as tier,
      row_number() over (
        partition by pe.cohort_id
        order by coalesce(public.goals_enrollment_selection_tier(pe.id), 99),
                 pe.registered_at asc,
                 pe.id asc
      ) as rn,
      bool_or(public.goals_enrollment_selection_tier(pe.id) is not null)
        over (partition by pe.cohort_id) as cohort_has_eligible
    from public.program_enrollments pe
    join public.program_cohorts c on c.id = pe.cohort_id
    where c.program_key = 'goals'
      and lower(pe.email) = lower(v_email)
      and (pe.user_id is null or pe.user_id = v_user_id)
  ),
  to_link as (
    select id from candidates
    where user_id is null
      and (
        (cohort_has_eligible and rn = 1)
        or not cohort_has_eligible
      )
  )
  update public.program_enrollments pe
  set
    user_id = v_user_id,
    updated_at = now()
  from to_link
  where pe.id = to_link.id
    and pe.user_id is null;

  get diagnostics v_goals_linked = row_count;
  v_linked := v_linked + v_goals_linked;

  return jsonb_build_object(
    'linkedEnrollments', v_linked,
    'email', v_email
  );
end;
$$;

revoke all on function public.link_current_user_enrollments() from public, anon;
grant execute on function public.link_current_user_enrollments() to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_current_user_referral_dashboard()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $$
declare
  v_user_id uuid := auth.uid();
  v_enrollment public.program_enrollments;
  v_submission_id uuid;
  v_form_id uuid;
  v_form_slug text;
  v_form_title text;
  v_code text;
  v_short_code text;
  v_payment public.program_payments;
  v_payment_settings public.program_payment_settings;
  v_sponsorship public.program_sponsorship_claims;
  v_campaign public.program_sponsorship_campaigns;
  v_admission_status text;
  v_reward_settings public.program_referral_reward_settings;
  v_total_clicks bigint := 0;
  v_unique_visitors bigint := 0;
  v_registration_starts bigint := 0;
  v_submitted bigint := 0;
  v_pending_payments bigint := 0;
  v_paid bigint := 0;
  v_activated bigint := 0;
  v_completed bigint := 0;
  v_certified bigint := 0;
  v_base_earned bigint := 0;
  v_final_rank_bonus bigint := 0;
  v_paid_out bigint := 0;
  v_current_rank integer;
  v_rank_qualifying_count integer := 0;
  v_rank_revenue_minor bigint := 0;
  v_projected_bonus_bps integer := 0;
  v_projected_rank_bonus bigint := 0;
  v_currency text := 'NGN';
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  -- Canonical GOALS enrollment selection (see goals_enrollment_selection_tier):
  --   current cohort first, then tier 1 (admitted + paid/approved sponsorship),
  --   tier 2 (legacy, no admission row), tier 3 (admitted, funding not recorded);
  --   oldest registration wins ties so later duplicates never override.
  -- Rejected / awaiting_funding / awaiting_admission rows (tier null) are never selected.
  select e.*
  into v_enrollment
  from public.program_enrollments e
  join public.program_cohorts c on c.id = e.cohort_id
  where e.user_id = v_user_id
    and c.program_key = 'goals'
    and public.goals_enrollment_selection_tier(e.id) is not null
  order by c.is_current desc,
           public.goals_enrollment_selection_tier(e.id) asc,
           e.registered_at asc,
           e.id asc
  limit 1;

  if not found then
    -- No eligible enrollment. Preserve the existing "admission pending" response
    -- (no referral data exposed) when the user only has undecided applications.
    if exists (
      select 1
      from public.program_enrollments e
      join public.program_cohorts c on c.id = e.cohort_id
      join public.program_application_admissions aa on aa.submission_id = e.source_submission_id
      where e.user_id = v_user_id
        and c.program_key = 'goals'
        and aa.status in ('awaiting_funding', 'awaiting_admission')
    ) then
      return jsonb_build_object(
        'available', true,
        'referralAvailable', false,
        'admissionPending', true
      );
    end if;
    return jsonb_build_object('available', false);
  end if;

  if v_enrollment.source_submission_id is null then
    return jsonb_build_object('available', false);
  end if;

  v_submission_id := v_enrollment.source_submission_id;

  select sub.form_id, f.slug, f.title
  into v_form_id, v_form_slug, v_form_title
  from public.program_form_submissions sub
  join public.program_forms f on f.id = sub.form_id
  where sub.id = v_submission_id;

  select * into v_payment
  from public.program_payments
  where submission_id = v_submission_id;

  select * into v_payment_settings
  from public.program_payment_settings
  where form_id = v_form_id;

  select * into v_sponsorship
  from public.program_sponsorship_claims
  where submission_id = v_submission_id;

  select * into v_campaign
  from public.program_sponsorship_campaigns
  where id = v_sponsorship.campaign_id;

  select status into v_admission_status
  from public.program_application_admissions
  where submission_id = v_submission_id;

  v_currency := coalesce(
    v_sponsorship.currency,
    v_payment_settings.currency,
    v_payment.currency,
    v_campaign.currency,
    'NGN'
  );

  -- Referral benefits are released only after admission, but Program Access
  -- must still show the correct funding application while admission is pending.
  if v_admission_status is not null and v_admission_status <> 'admitted' then
    return jsonb_build_object(
      'available', true,
      'formId', v_form_id,
      'formSlug', v_form_slug,
      'formTitle', v_form_title,
      'enrollmentStatus', v_enrollment.status,
      'paymentStatus', coalesce(v_payment.status, 'unpaid'),
      'fundingType', case when v_sponsorship.submission_id is not null then 'sponsored' else 'self_paid' end,
      'financiallySatisfied', coalesce(v_payment.status = 'paid', false) or coalesce(v_sponsorship.status = 'approved', false),
      'sponsorshipStatus', v_sponsorship.status,
      'sponsorName', coalesce(v_campaign.sponsor_name, v_campaign.name),
      'sponsorshipCampaignName', v_campaign.name,
      'participantAmountMinor', coalesce(v_sponsorship.participant_amount_minor, 0),
      'sponsoredSeatValueMinor', coalesce(v_sponsorship.covered_amount_minor, v_campaign.seat_value_minor, 0),
      'sponsorshipRejectionReason', v_sponsorship.rejection_reason,
      'currency', v_currency,
      'whatsappGroupUrl', '',
      'referralAvailable', false,
      'admissionPending', true
    );
  end if;

  select code
  into v_code
  from public.program_referral_codes
  where submission_id = v_submission_id;

  if v_code is null then
    return jsonb_build_object(
      'available', true,
      'formId', v_form_id,
      'formSlug', v_form_slug,
      'formTitle', v_form_title,
      'enrollmentStatus', v_enrollment.status,
      'paymentStatus', coalesce(v_payment.status, 'unpaid'),
      'fundingType', case when v_sponsorship.submission_id is not null then 'sponsored' else 'self_paid' end,
      'financiallySatisfied', coalesce(v_payment.status = 'paid', false) or coalesce(v_sponsorship.status = 'approved', false),
      'sponsorshipStatus', v_sponsorship.status,
      'sponsorName', coalesce(v_campaign.sponsor_name, v_campaign.name),
      'sponsorshipCampaignName', v_campaign.name,
      'participantAmountMinor', coalesce(v_sponsorship.participant_amount_minor, 0),
      'sponsoredSeatValueMinor', coalesce(v_sponsorship.covered_amount_minor, v_campaign.seat_value_minor, 0),
      'sponsorshipRejectionReason', v_sponsorship.rejection_reason,
      'currency', v_currency,
      'whatsappGroupUrl', case
        when v_payment.status = 'paid' or v_sponsorship.status = 'approved'
          then coalesce(v_payment_settings.whatsapp_group_url, '')
        else ''
      end,
      'referralAvailable', false
    );
  end if;

  v_short_code := regexp_replace(v_code, '^DYPGL-', '');

  select *
  into v_reward_settings
  from public.program_referral_reward_settings
  where form_id = v_form_id;

  select
    coalesce(sum(click_count),0),
    count(*),
    count(*) filter (where registration_session_id is not null)
  into v_total_clicks, v_unique_visitors, v_registration_starts
  from public.program_referral_visits
  where form_id = v_form_id
    and referral_code = v_code;

  select
    count(*),
    count(*) filter (where pay.status = 'pending'),
    count(*) filter (where pay.status = 'paid'),
    count(*) filter (where e.user_id is not null),
    count(*) filter (where ps.completion_status = 'completed'),
    count(*) filter (where ps.certificate_issued_at is not null)
  into
    v_submitted,
    v_pending_payments,
    v_paid,
    v_activated,
    v_completed,
    v_certified
  from public.program_submission_referrals r
  left join public.program_payments pay
    on pay.submission_id = r.referred_submission_id
  left join public.program_enrollments e
    on e.source_submission_id = r.referred_submission_id
  left join public.program_participant_status ps
    on ps.submission_id = r.referred_submission_id
  where r.form_id = v_form_id
    and r.referral_code = v_code;

  select
    coalesce(sum(amount_minor) filter (
      where earning_type = 'base_commission' and status <> 'reversed'
    ),0),
    coalesce(sum(amount_minor) filter (
      where earning_type = 'rank_bonus' and status <> 'reversed'
    ),0)
  into v_base_earned, v_final_rank_bonus
  from public.program_referral_earnings
  where form_id = v_form_id
    and referral_code = v_code;

  select coalesce(sum(amount_minor),0)
  into v_paid_out
  from public.program_referral_payouts
  where form_id = v_form_id
    and referral_code = v_code
    and status = 'paid';

  if v_reward_settings.form_id is not null then
    with ranked as (
      select
        r.referral_code,
        count(*) filter (
          where public.referral_stage_qualifies(
            v_reward_settings.rank_basis,
            pay.status,
            ps.completion_status,
            ps.certificate_issued_at
          )
        )::integer as qualifying_count,
        coalesce(sum(pay.amount_minor) filter (
          where public.referral_stage_qualifies(
            v_reward_settings.rank_basis,
            pay.status,
            ps.completion_status,
            ps.certificate_issued_at
          )
        ),0)::bigint as qualifying_revenue_minor
      from public.program_submission_referrals r
      left join public.program_payments pay
        on pay.submission_id = r.referred_submission_id
      left join public.program_participant_status ps
        on ps.submission_id = r.referred_submission_id
      where r.form_id = v_form_id
        and (v_reward_settings.reward_start_at is null or r.created_at >= v_reward_settings.reward_start_at)
        and (v_reward_settings.reward_end_at is null or r.created_at <= v_reward_settings.reward_end_at)
      group by r.referral_code
    ),
    positioned as (
      select
        referral_code,
        qualifying_count,
        qualifying_revenue_minor,
        row_number() over (
          order by qualifying_count desc, qualifying_revenue_minor desc, referral_code
        )::integer as rank_position
      from ranked
    )
    select rank_position, qualifying_count, qualifying_revenue_minor
    into v_current_rank, v_rank_qualifying_count, v_rank_revenue_minor
    from positioned
    where referral_code = v_code;

    if v_reward_settings.rank_bonus_enabled
       and v_reward_settings.rank_bonus_finalized_at is null
       and v_current_rank is not null
       and v_rank_qualifying_count >= v_reward_settings.minimum_rank_referrals
       and v_current_rank <= cardinality(v_reward_settings.rank_bonus_bps) then
      v_projected_bonus_bps := coalesce(v_reward_settings.rank_bonus_bps[v_current_rank],0);
      v_projected_rank_bonus :=
        round(v_rank_revenue_minor * v_projected_bonus_bps / 10000.0)::bigint;
    else
      v_projected_rank_bonus := v_final_rank_bonus;
    end if;
  end if;

  return jsonb_build_object(
    'available', true,
    'formId', v_form_id,
    'formSlug', v_form_slug,
    'formTitle', v_form_title,
    'enrollmentStatus', v_enrollment.status,
    'paymentStatus', coalesce(v_payment.status, 'unpaid'),
    'fundingType', case when v_sponsorship.submission_id is not null then 'sponsored' else 'self_paid' end,
    'financiallySatisfied', coalesce(v_payment.status = 'paid', false) or coalesce(v_sponsorship.status = 'approved', false),
    'sponsorshipStatus', v_sponsorship.status,
    'sponsorName', coalesce(v_campaign.sponsor_name, v_campaign.name),
    'sponsorshipCampaignName', v_campaign.name,
    'participantAmountMinor', coalesce(v_sponsorship.participant_amount_minor, 0),
    'sponsoredSeatValueMinor', coalesce(v_sponsorship.covered_amount_minor, v_campaign.seat_value_minor, 0),
    'sponsorshipRejectionReason', v_sponsorship.rejection_reason,
    'whatsappGroupUrl', case
      when v_payment.status = 'paid' or v_sponsorship.status = 'approved'
        then coalesce(v_payment_settings.whatsapp_group_url,'')
      else ''
    end,
    'referralCode', v_code,
    'shortCode', v_short_code,
    'currency', v_currency,
    'totalClicks', v_total_clicks,
    'uniqueVisitors', v_unique_visitors,
    'registrationStarts', v_registration_starts,
    'submittedRegistrations', v_submitted,
    'pendingRegistrations', greatest(v_registration_starts - v_submitted, 0),
    'pendingPayments', v_pending_payments,
    'paidReferrals', v_paid,
    'activatedAccounts', v_activated,
    'completedTraining', v_completed,
    'certifiedReferrals', v_certified,
    'currentRank', v_current_rank,
    'rankQualifyingCount', v_rank_qualifying_count,
    'baseCommissionBps', coalesce(v_reward_settings.base_commission_bps,0),
    'baseQualification', coalesce(v_reward_settings.base_qualification,'paid'),
    'rankBasis', coalesce(v_reward_settings.rank_basis,'certified'),
    'rankBonusFinalized', (v_reward_settings.rank_bonus_finalized_at is not null),
    'projectedRankBonusMinor', v_projected_rank_bonus,
    'baseEarningsMinor', v_base_earned,
    'finalizedRankBonusMinor', v_final_rank_bonus,
    'totalEarnedMinor', v_base_earned + v_final_rank_bonus,
    'paidOutMinor', v_paid_out,
    'outstandingMinor', greatest((v_base_earned + v_final_rank_bonus) - v_paid_out,0)
  );
end;
$$;

revoke all on function public.get_current_user_referral_dashboard() from public, anon;
grant execute on function public.get_current_user_referral_dashboard() to authenticated, service_role;
