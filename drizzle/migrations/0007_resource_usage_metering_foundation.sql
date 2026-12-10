-- DYP GOALS resource metering foundation.
-- Stores compact usage metadata only; never store prompts, completions, or uploaded file contents.

create table if not exists public.resource_usage_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  event_type text not null check (event_type in ('ai_request', 'storage_upload', 'storage_delete')),
  feature_key text not null check (char_length(feature_key) between 1 and 120),
  provider text,
  model text,
  input_tokens integer not null default 0 check (input_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0),
  total_tokens integer not null default 0 check (total_tokens >= 0),
  estimated_cost_usd numeric(14, 8) not null default 0 check (estimated_cost_usd >= 0),
  bytes_delta bigint not null default 0,
  duration_ms integer check (duration_ms is null or duration_ms >= 0),
  outcome text not null default 'success' check (outcome in ('success', 'error', 'blocked')),
  created_at timestamptz not null default now()
);

create index if not exists resource_usage_events_user_created_idx
  on public.resource_usage_events (user_id, created_at desc);
create index if not exists resource_usage_events_type_created_idx
  on public.resource_usage_events (event_type, created_at desc);
create index if not exists resource_usage_events_feature_created_idx
  on public.resource_usage_events (feature_key, created_at desc);

alter table public.resource_usage_events enable row level security;
revoke all on public.resource_usage_events from anon, authenticated;
grant select on public.resource_usage_events to authenticated;
grant all on public.resource_usage_events to service_role;

drop policy if exists "Participants can read their own resource usage" on public.resource_usage_events;
create policy "Participants can read their own resource usage"
  on public.resource_usage_events
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Admins can read platform resource usage" on public.resource_usage_events;
create policy "Admins can read platform resource usage"
  on public.resource_usage_events
  for select to authenticated
  using (
    exists (
      select 1
      from public.user_roles ur
      where ur.user_id = (select auth.uid())
        and ur.role = 'admin'
    )
  );

create table if not exists public.resource_usage_policy (
  policy_key text primary key default 'default',
  ai_enabled boolean not null default true,
  monthly_ai_requests integer not null default 120 check (monthly_ai_requests >= 0),
  monthly_ai_tokens bigint not null default 300000 check (monthly_ai_tokens >= 0),
  monthly_ai_cost_usd numeric(12, 4) not null default 2.00 check (monthly_ai_cost_usd >= 0),
  monthly_storage_bytes bigint not null default 104857600 check (monthly_storage_bytes >= 0),
  warning_percent integer not null default 80 check (warning_percent between 1 and 100),
  hard_limit_enabled boolean not null default true,
  updated_at timestamptz not null default now()
);

insert into public.resource_usage_policy (policy_key)
values ('default')
on conflict (policy_key) do nothing;

create table if not exists public.resource_usage_user_overrides (
  user_id uuid primary key,
  ai_enabled boolean,
  monthly_ai_requests integer check (monthly_ai_requests is null or monthly_ai_requests >= 0),
  monthly_ai_tokens bigint check (monthly_ai_tokens is null or monthly_ai_tokens >= 0),
  monthly_ai_cost_usd numeric(12, 4) check (monthly_ai_cost_usd is null or monthly_ai_cost_usd >= 0),
  monthly_storage_bytes bigint check (monthly_storage_bytes is null or monthly_storage_bytes >= 0),
  hard_limit_enabled boolean,
  note text not null default '' check (char_length(note) <= 500),
  updated_at timestamptz not null default now()
);

alter table public.resource_usage_policy enable row level security;
alter table public.resource_usage_user_overrides enable row level security;
revoke all on public.resource_usage_policy from anon, authenticated;
grant select on public.resource_usage_policy to authenticated;
drop policy if exists "Participants can read default resource usage policy" on public.resource_usage_policy;
create policy "Participants can read default resource usage policy"
  on public.resource_usage_policy for select to authenticated
  using (policy_key = 'default');
revoke all on public.resource_usage_user_overrides from anon, authenticated;
grant all on public.resource_usage_policy to service_role;
grant all on public.resource_usage_user_overrides to service_role;

comment on table public.resource_usage_events is
  'Compact participant-attributed AI and storage usage ledger. Does not store prompts or file contents.';
comment on table public.resource_usage_policy is
  'Platform-wide default resource limits; managed only by trusted server-side code.';
comment on table public.resource_usage_user_overrides is
  'Per-participant resource limit overrides; managed only by trusted server-side code.';

-- Restrict message reactions to users who can already see the parent message.
-- The previous SELECT policy used USING (true), exposing every reaction row.
revoke select on public.message_reactions from anon;
drop policy if exists "Users can view reactions on visible messages" on public.message_reactions;
create policy "Users can view reactions on visible messages"
  on public.message_reactions
  for select to authenticated
  using (
    exists (
      select 1
      from public.chat_messages cm
      where cm.id = message_reactions.message_id
        and (
          cm.user_id = (select auth.uid())
          or (
            cm.group_id is not null
            and public.is_chat_group_member((select auth.uid()), cm.group_id)
          )
        )
    )
  );
