-- Read-only verification queries for 20261204130000_canonical_goals_enrollment_selection.sql
-- (run after the migration is applied).

-- 1) Same email + same GOALS cohort with more than one enrollment, showing each tier.
--    Expect exactly one row per group with the lowest tier (canonical = rn 1).
select lower(e.email) as email, e.cohort_id, e.id, e.user_id, e.status, e.registered_at,
       aa.status as admission_status,
       public.goals_enrollment_selection_tier(e.id) as tier,
       row_number() over (partition by lower(e.email), e.cohort_id
         order by coalesce(public.goals_enrollment_selection_tier(e.id), 99), e.registered_at, e.id) as rn
from public.program_enrollments e
join public.program_cohorts c on c.id = e.cohort_id and c.program_key = 'goals'
left join public.program_application_admissions aa on aa.submission_id = e.source_submission_id
where (lower(e.email), e.cohort_id) in (
  select lower(email), cohort_id from public.program_enrollments group by 1, 2 having count(*) > 1)
order by 1, 2, rn;

-- 2) Rejected / awaiting rows must never get a tier.
select count(*) as must_be_zero
from public.program_enrollments e
join public.program_application_admissions aa on aa.submission_id = e.source_submission_id
where aa.status <> 'admitted' and public.goals_enrollment_selection_tier(e.id) is not null;

-- 3) Users who currently own more than one GOALS enrollment in a cohort
--    (pre-existing links; readers now resolve the canonical row deterministically).
select e.user_id, e.cohort_id, count(*)
from public.program_enrollments e
join public.program_cohorts c on c.id = e.cohort_id and c.program_key = 'goals'
where e.user_id is not null
group by 1, 2 having count(*) > 1;
