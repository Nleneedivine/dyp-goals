-- Atomic AI usage reservations. Reservations expire so crashed requests cannot hold quota forever.
create table if not exists public.resource_usage_reservations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  feature_key text not null check (char_length(feature_key) between 1 and 120),
  reserved_tokens integer not null default 12000 check (reserved_tokens >= 0),
  status text not null default 'pending' check (status in ('pending', 'completed', 'released')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '15 minutes'),
  completed_at timestamptz
);

create index if not exists resource_usage_reservations_user_pending_idx
  on public.resource_usage_reservations (user_id, created_at)
  where status = 'pending';

alter table public.resource_usage_reservations enable row level security;
revoke all on public.resource_usage_reservations from anon, authenticated;
grant all on public.resource_usage_reservations to service_role;

create or replace function public.reserve_ai_usage(
  p_user_id uuid,
  p_feature_key text,
  p_reserved_tokens integer default 12000
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_policy public.resource_usage_policy%rowtype;
  v_override public.resource_usage_user_overrides%rowtype;
  v_month_start timestamptz := date_trunc('month', now() at time zone 'utc') at time zone 'utc';
  v_requests bigint;
  v_tokens bigint;
  v_cost numeric;
  v_reserved_requests bigint;
  v_reserved_tokens bigint;
  v_ai_enabled boolean;
  v_hard_limit boolean;
  v_request_limit integer;
  v_token_limit bigint;
  v_cost_limit numeric;
  v_reservation_id uuid;
begin
  if p_user_id is null or p_feature_key is null or char_length(p_feature_key) not between 1 and 120
     or p_reserved_tokens is null or p_reserved_tokens < 0 then
    raise exception 'Invalid AI usage reservation input';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text || ':' || v_month_start::text, 0));
  update public.resource_usage_reservations
  set status = 'released', completed_at = now()
  where user_id = p_user_id and status = 'pending' and expires_at <= now();

  select * into v_policy from public.resource_usage_policy where policy_key = 'default';
  select * into v_override from public.resource_usage_user_overrides where user_id = p_user_id;

  v_ai_enabled := coalesce(v_policy.ai_enabled, true) and coalesce(v_override.ai_enabled, true);
  v_hard_limit := coalesce(v_override.hard_limit_enabled, v_policy.hard_limit_enabled, true);
  v_request_limit := coalesce(v_override.monthly_ai_requests, v_policy.monthly_ai_requests, 120);
  v_token_limit := coalesce(v_override.monthly_ai_tokens, v_policy.monthly_ai_tokens, 300000);
  v_cost_limit := coalesce(v_override.monthly_ai_cost_usd, v_policy.monthly_ai_cost_usd, 2);

  select count(*), coalesce(sum(total_tokens), 0), coalesce(sum(estimated_cost_usd), 0)
    into v_requests, v_tokens, v_cost
  from public.resource_usage_events
  where user_id = p_user_id and event_type = 'ai_request' and created_at >= v_month_start;

  select count(*), coalesce(sum(reserved_tokens), 0)
    into v_reserved_requests, v_reserved_tokens
  from public.resource_usage_reservations
  where user_id = p_user_id and status = 'pending' and expires_at > now();

  if not v_ai_enabled then
    return jsonb_build_object('allowed', false, 'reason', 'ai_disabled',
      'requestsUsed', v_requests + v_reserved_requests, 'requestsLimit', v_request_limit,
      'tokensUsed', v_tokens + v_reserved_tokens, 'tokensLimit', v_token_limit,
      'costUsed', v_cost, 'costLimit', v_cost_limit);
  end if;
  if v_hard_limit and v_requests + v_reserved_requests >= v_request_limit then
    return jsonb_build_object('allowed', false, 'reason', 'monthly_request_limit',
      'requestsUsed', v_requests + v_reserved_requests, 'requestsLimit', v_request_limit,
      'tokensUsed', v_tokens + v_reserved_tokens, 'tokensLimit', v_token_limit,
      'costUsed', v_cost, 'costLimit', v_cost_limit);
  end if;
  if v_hard_limit and v_tokens + v_reserved_tokens + p_reserved_tokens > v_token_limit then
    return jsonb_build_object('allowed', false, 'reason', 'monthly_token_limit',
      'requestsUsed', v_requests + v_reserved_requests, 'requestsLimit', v_request_limit,
      'tokensUsed', v_tokens + v_reserved_tokens, 'tokensLimit', v_token_limit,
      'costUsed', v_cost, 'costLimit', v_cost_limit);
  end if;
  if v_hard_limit and v_cost >= v_cost_limit then
    return jsonb_build_object('allowed', false, 'reason', 'monthly_cost_limit',
      'requestsUsed', v_requests + v_reserved_requests, 'requestsLimit', v_request_limit,
      'tokensUsed', v_tokens + v_reserved_tokens, 'tokensLimit', v_token_limit,
      'costUsed', v_cost, 'costLimit', v_cost_limit);
  end if;

  insert into public.resource_usage_reservations(user_id, feature_key, reserved_tokens)
  values (p_user_id, p_feature_key, p_reserved_tokens)
  returning id into v_reservation_id;

  return jsonb_build_object('allowed', true, 'reservationId', v_reservation_id,
    'requestsUsed', v_requests + v_reserved_requests + 1, 'requestsLimit', v_request_limit,
    'tokensUsed', v_tokens + v_reserved_tokens + p_reserved_tokens, 'tokensLimit', v_token_limit,
    'costUsed', v_cost, 'costLimit', v_cost_limit,
    'warningPercent', coalesce(v_policy.warning_percent, 80));
end;
$$;

create or replace function public.finalize_ai_usage(
  p_reservation_id uuid,
  p_input_tokens integer default 0,
  p_output_tokens integer default 0,
  p_total_tokens integer default 0,
  p_estimated_cost_usd numeric default 0,
  p_duration_ms integer default null,
  p_provider text default 'lovable',
  p_model text default null,
  p_outcome text default 'success'
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reservation public.resource_usage_reservations%rowtype;
  v_total integer;
begin
  select * into v_reservation
  from public.resource_usage_reservations
  where id = p_reservation_id and status = 'pending'
  for update;
  if not found then raise exception 'AI usage reservation is missing or already finalized'; end if;

  v_total := greatest(0, coalesce(p_total_tokens, 0));
  if v_total = 0 then v_total := greatest(0, coalesce(p_input_tokens, 0)) + greatest(0, coalesce(p_output_tokens, 0)); end if;

  insert into public.resource_usage_events(
    user_id, event_type, feature_key, provider, model,
    input_tokens, output_tokens, total_tokens, estimated_cost_usd,
    duration_ms, outcome
  ) values (
    v_reservation.user_id, 'ai_request', v_reservation.feature_key,
    coalesce(p_provider, 'lovable'), p_model,
    greatest(0, coalesce(p_input_tokens, 0)),
    greatest(0, coalesce(p_output_tokens, 0)),
    v_total, greatest(0, coalesce(p_estimated_cost_usd, 0)),
    case when p_duration_ms is null then null else greatest(0, p_duration_ms) end,
    case when p_outcome in ('success', 'error', 'blocked') then p_outcome else 'error' end
  );

  update public.resource_usage_reservations
  set status = 'completed', completed_at = now()
  where id = p_reservation_id;
end;
$$;

create or replace function public.release_ai_usage_reservation(p_reservation_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.resource_usage_reservations
  set status = 'released', completed_at = now()
  where id = p_reservation_id and status = 'pending';
$$;

revoke all on function public.reserve_ai_usage(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.finalize_ai_usage(uuid, integer, integer, integer, numeric, integer, text, text, text) from public, anon, authenticated;
revoke all on function public.release_ai_usage_reservation(uuid) from public, anon, authenticated;
grant execute on function public.reserve_ai_usage(uuid, text, integer) to service_role;
grant execute on function public.finalize_ai_usage(uuid, integer, integer, integer, numeric, integer, text, text, text) to service_role;
grant execute on function public.release_ai_usage_reservation(uuid) to service_role;
