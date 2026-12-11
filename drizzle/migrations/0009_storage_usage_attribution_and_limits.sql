-- Attribute storage usage at the database boundary so signed uploads are metered too.
-- This trigger stores byte counts and owner IDs only; it never reads file contents.

create table if not exists public.resource_usage_storage_balances (
  user_id uuid primary key,
  bytes_used bigint not null default 0 check (bytes_used >= 0),
  updated_at timestamptz not null default now()
);
alter table public.resource_usage_storage_balances enable row level security;
revoke all on public.resource_usage_storage_balances from anon, authenticated;
grant select on public.resource_usage_storage_balances to authenticated;
grant all on public.resource_usage_storage_balances to service_role;
drop policy if exists "Participants can read their storage balance" on public.resource_usage_storage_balances;
create policy "Participants can read their storage balance"
  on public.resource_usage_storage_balances for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists "Admins can read platform storage balances" on public.resource_usage_storage_balances;
create policy "Admins can read platform storage balances"
  on public.resource_usage_storage_balances for select to authenticated
  using (exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid()) and ur.role = 'admin'
  ));

create or replace function public.adjust_resource_usage_storage_balance(p_user_id uuid, p_delta bigint)
returns void
language sql
security definer
set search_path = public
as $
  insert into public.resource_usage_storage_balances(user_id, bytes_used, updated_at)
  values (p_user_id, greatest(0, p_delta), now())
  on conflict (user_id) do update
    set bytes_used = greatest(0, public.resource_usage_storage_balances.bytes_used + p_delta),
        updated_at = now();
$;
revoke all on function public.adjust_resource_usage_storage_balance(uuid, bigint) from public, anon, authenticated;
grant execute on function public.adjust_resource_usage_storage_balance(uuid, bigint) to service_role;

insert into public.resource_usage_storage_balances(user_id, bytes_used)
select
  coalesce(
    case when o.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}
  on public.resource_usage_events(user_id)
  where feature_key = 'storage-baseline';

insert into public.resource_usage_events(user_id, event_type, feature_key, bytes_delta, outcome)
select
  coalesce(
    case when o.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then o.owner_id::uuid end,
    o.owner
  ) as user_id,
  'storage_upload',
  'storage-baseline',
  sum(case when o.metadata->>'size' ~ '^[0-9]+$' then (o.metadata->>'size')::bigint else 0 end),
  'success'
from storage.objects o
where o.owner is not null
   or o.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
group by 1
having sum(case when o.metadata->>'size' ~ '^[0-9]+$' then (o.metadata->>'size')::bigint else 0 end) > 0
on conflict (user_id) where feature_key = 'storage-baseline' do nothing;

create or replace function public.meter_participant_storage_object()
returns trigger
language plpgsql
security definer
set search_path = public, storage
as $$
declare
  v_old_user uuid;
  v_new_user uuid;
  v_old_bytes bigint := 0;
  v_new_bytes bigint := 0;
  v_current_bytes bigint := 0;
  v_projected_bytes bigint := 0;
  v_limit bigint;
  v_hard_limit boolean;
  v_policy public.resource_usage_policy%rowtype;
  v_override public.resource_usage_user_overrides%rowtype;
begin
  if tg_op <> 'INSERT' then
    v_old_user := coalesce(
      case when old.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then old.owner_id::uuid end,
      old.owner
    );
    if old.metadata->>'size' ~ '^[0-9]+$' then v_old_bytes := (old.metadata->>'size')::bigint; end if;
  end if;

  if tg_op <> 'DELETE' then
    v_new_user := coalesce(
      case when new.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then new.owner_id::uuid end,
      new.owner
    );
    if new.metadata->>'size' ~ '^[0-9]+$' then v_new_bytes := (new.metadata->>'size')::bigint; end if;
  end if;

  if tg_op = 'INSERT' and v_new_user is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_new_user::text || ':storage', 0));
    select * into v_policy from public.resource_usage_policy where policy_key = 'default';
    select * into v_override from public.resource_usage_user_overrides where user_id = v_new_user;
    v_hard_limit := coalesce(v_override.hard_limit_enabled, v_policy.hard_limit_enabled, true);
    v_limit := coalesce(v_override.monthly_storage_bytes, v_policy.monthly_storage_bytes, 104857600);
    select coalesce(sum(case when metadata->>'size' ~ '^[0-9]+$' then (metadata->>'size')::bigint else 0 end), 0)
      into v_current_bytes from storage.objects
      where owner = v_new_user or owner_id = v_new_user::text;
    v_projected_bytes := v_current_bytes + v_new_bytes;
    if v_hard_limit and v_projected_bytes > v_limit then
      raise exception 'RESOURCE_STORAGE_LIMIT_REACHED';
    end if;
    perform public.adjust_resource_usage_storage_balance(v_new_user, v_new_bytes);
    insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
    values(v_new_user,'storage_upload','storage-upload',v_new_bytes,'success');
    return new;
  elsif tg_op = 'DELETE' and v_old_user is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_old_user::text || ':storage', 0));
    perform public.adjust_resource_usage_storage_balance(v_old_user, -v_old_bytes);
    insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
    values(v_old_user,'storage_delete','storage-delete',-v_old_bytes,'success');
    return old;
  elsif tg_op = 'UPDATE' then
    if v_old_user is not null and v_old_user = v_new_user then
      if v_old_bytes = v_new_bytes then return new; end if;
      perform pg_advisory_xact_lock(hashtextextended(v_new_user::text || ':storage', 0));
      select * into v_policy from public.resource_usage_policy where policy_key = 'default';
      select * into v_override from public.resource_usage_user_overrides where user_id = v_new_user;
      v_hard_limit := coalesce(v_override.hard_limit_enabled, v_policy.hard_limit_enabled, true);
      v_limit := coalesce(v_override.monthly_storage_bytes, v_policy.monthly_storage_bytes, 104857600);
      select coalesce(sum(case when metadata->>'size' ~ '^[0-9]+$' then (metadata->>'size')::bigint else 0 end), 0)
        into v_current_bytes from storage.objects
        where owner = v_new_user or owner_id = v_new_user::text;
      v_projected_bytes := greatest(0, v_current_bytes - v_old_bytes) + v_new_bytes;
      if v_hard_limit and v_projected_bytes > v_limit then
        raise exception 'RESOURCE_STORAGE_LIMIT_REACHED';
      end if;
      perform public.adjust_resource_usage_storage_balance(v_new_user, v_new_bytes - v_old_bytes);
      if v_new_bytes > v_old_bytes then
        insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
        values(v_new_user,'storage_upload','storage-upload',v_new_bytes-v_old_bytes,'success');
      else
        insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
        values(v_new_user,'storage_delete','storage-delete',v_new_bytes-v_old_bytes,'success');
      end if;
    else
      if v_old_user is not null then
        perform pg_advisory_xact_lock(hashtextextended(v_old_user::text || ':storage', 0));
        perform public.adjust_resource_usage_storage_balance(v_old_user, -v_old_bytes);
        insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
        values(v_old_user,'storage_delete','storage-delete',-v_old_bytes,'success');
      end if;
      if v_new_user is not null then
        perform pg_advisory_xact_lock(hashtextextended(v_new_user::text || ':storage', 0));
        select * into v_policy from public.resource_usage_policy where policy_key = 'default';
        select * into v_override from public.resource_usage_user_overrides where user_id = v_new_user;
        v_hard_limit := coalesce(v_override.hard_limit_enabled, v_policy.hard_limit_enabled, true);
        v_limit := coalesce(v_override.monthly_storage_bytes, v_policy.monthly_storage_bytes, 104857600);
        select coalesce(sum(case when metadata->>'size' ~ '^[0-9]+$' then (metadata->>'size')::bigint else 0 end), 0)
          into v_current_bytes from storage.objects
          where owner = v_new_user or owner_id = v_new_user::text;
        if v_hard_limit and v_current_bytes + v_new_bytes > v_limit then
          raise exception 'RESOURCE_STORAGE_LIMIT_REACHED';
        end if;
        perform public.adjust_resource_usage_storage_balance(v_new_user, v_new_bytes);
        insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
        values(v_new_user,'storage_upload','storage-upload',v_new_bytes,'success');
      end if;
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$;

drop trigger if exists resource_usage_storage_meter on storage.objects;
create trigger resource_usage_storage_meter
  before insert or update or delete on storage.objects
  for each row execute function public.meter_participant_storage_object();
 then o.owner_id::uuid end,
    o.owner
  ),
  sum(case when o.metadata->>'size' ~ '^[0-9]+
  on public.resource_usage_events(user_id)
  where feature_key = 'storage-baseline';

insert into public.resource_usage_events(user_id, event_type, feature_key, bytes_delta, outcome)
select
  coalesce(
    case when o.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then o.owner_id::uuid end,
    o.owner
  ) as user_id,
  'storage_upload',
  'storage-baseline',
  sum(case when o.metadata->>'size' ~ '^[0-9]+$' then (o.metadata->>'size')::bigint else 0 end),
  'success'
from storage.objects o
where o.owner is not null
   or o.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
group by 1
having sum(case when o.metadata->>'size' ~ '^[0-9]+$' then (o.metadata->>'size')::bigint else 0 end) > 0
on conflict (user_id) where feature_key = 'storage-baseline' do nothing;

create or replace function public.meter_participant_storage_object()
returns trigger
language plpgsql
security definer
set search_path = public, storage
as $$
declare
  v_old_user uuid;
  v_new_user uuid;
  v_old_bytes bigint := 0;
  v_new_bytes bigint := 0;
  v_current_bytes bigint := 0;
  v_projected_bytes bigint := 0;
  v_limit bigint;
  v_hard_limit boolean;
  v_policy public.resource_usage_policy%rowtype;
  v_override public.resource_usage_user_overrides%rowtype;
begin
  if tg_op <> 'INSERT' then
    v_old_user := coalesce(
      case when old.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then old.owner_id::uuid end,
      old.owner
    );
    if old.metadata->>'size' ~ '^[0-9]+$' then v_old_bytes := (old.metadata->>'size')::bigint; end if;
  end if;

  if tg_op <> 'DELETE' then
    v_new_user := coalesce(
      case when new.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then new.owner_id::uuid end,
      new.owner
    );
    if new.metadata->>'size' ~ '^[0-9]+$' then v_new_bytes := (new.metadata->>'size')::bigint; end if;
  end if;

  if tg_op = 'INSERT' and v_new_user is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_new_user::text || ':storage', 0));
    select * into v_policy from public.resource_usage_policy where policy_key = 'default';
    select * into v_override from public.resource_usage_user_overrides where user_id = v_new_user;
    v_hard_limit := coalesce(v_override.hard_limit_enabled, v_policy.hard_limit_enabled, true);
    v_limit := coalesce(v_override.monthly_storage_bytes, v_policy.monthly_storage_bytes, 104857600);
    select coalesce(sum(case when metadata->>'size' ~ '^[0-9]+$' then (metadata->>'size')::bigint else 0 end), 0)
      into v_current_bytes from storage.objects
      where owner = v_new_user or owner_id = v_new_user::text;
    v_projected_bytes := v_current_bytes + v_new_bytes;
    if v_hard_limit and v_projected_bytes > v_limit then
      raise exception 'RESOURCE_STORAGE_LIMIT_REACHED';
    end if;
    insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
    values(v_new_user,'storage_upload','storage-upload',v_new_bytes,'success');
    return new;
  elsif tg_op = 'DELETE' and v_old_user is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_old_user::text || ':storage', 0));
    insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
    values(v_old_user,'storage_delete','storage-delete',-v_old_bytes,'success');
    return old;
  elsif tg_op = 'UPDATE' then
    if v_old_user is not null and v_old_user = v_new_user then
      if v_old_bytes = v_new_bytes then return new; end if;
      perform pg_advisory_xact_lock(hashtextextended(v_new_user::text || ':storage', 0));
      select * into v_policy from public.resource_usage_policy where policy_key = 'default';
      select * into v_override from public.resource_usage_user_overrides where user_id = v_new_user;
      v_hard_limit := coalesce(v_override.hard_limit_enabled, v_policy.hard_limit_enabled, true);
      v_limit := coalesce(v_override.monthly_storage_bytes, v_policy.monthly_storage_bytes, 104857600);
      select coalesce(sum(case when metadata->>'size' ~ '^[0-9]+$' then (metadata->>'size')::bigint else 0 end), 0)
        into v_current_bytes from storage.objects
        where owner = v_new_user or owner_id = v_new_user::text;
      v_projected_bytes := greatest(0, v_current_bytes - v_old_bytes) + v_new_bytes;
      if v_hard_limit and v_projected_bytes > v_limit then
        raise exception 'RESOURCE_STORAGE_LIMIT_REACHED';
      end if;
      if v_new_bytes > v_old_bytes then
        insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
        values(v_new_user,'storage_upload','storage-upload',v_new_bytes-v_old_bytes,'success');
      else
        insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
        values(v_new_user,'storage_delete','storage-delete',v_new_bytes-v_old_bytes,'success');
      end if;
    else
      if v_old_user is not null then
        perform pg_advisory_xact_lock(hashtextextended(v_old_user::text || ':storage', 0));
        insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
        values(v_old_user,'storage_delete','storage-delete',-v_old_bytes,'success');
      end if;
      if v_new_user is not null then
        perform pg_advisory_xact_lock(hashtextextended(v_new_user::text || ':storage', 0));
        select * into v_policy from public.resource_usage_policy where policy_key = 'default';
        select * into v_override from public.resource_usage_user_overrides where user_id = v_new_user;
        v_hard_limit := coalesce(v_override.hard_limit_enabled, v_policy.hard_limit_enabled, true);
        v_limit := coalesce(v_override.monthly_storage_bytes, v_policy.monthly_storage_bytes, 104857600);
        select coalesce(sum(case when metadata->>'size' ~ '^[0-9]+$' then (metadata->>'size')::bigint else 0 end), 0)
          into v_current_bytes from storage.objects
          where owner = v_new_user or owner_id = v_new_user::text;
        if v_hard_limit and v_current_bytes + v_new_bytes > v_limit then
          raise exception 'RESOURCE_STORAGE_LIMIT_REACHED';
        end if;
        insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
        values(v_new_user,'storage_upload','storage-upload',v_new_bytes,'success');
      end if;
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$;

drop trigger if exists resource_usage_storage_meter on storage.objects;
create trigger resource_usage_storage_meter
  before insert or update or delete on storage.objects
  for each row execute function public.meter_participant_storage_object();
 then (o.metadata->>'size')::bigint else 0 end)
from storage.objects o
where o.owner is not null
   or o.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}
  on public.resource_usage_events(user_id)
  where feature_key = 'storage-baseline';

insert into public.resource_usage_events(user_id, event_type, feature_key, bytes_delta, outcome)
select
  coalesce(
    case when o.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then o.owner_id::uuid end,
    o.owner
  ) as user_id,
  'storage_upload',
  'storage-baseline',
  sum(case when o.metadata->>'size' ~ '^[0-9]+$' then (o.metadata->>'size')::bigint else 0 end),
  'success'
from storage.objects o
where o.owner is not null
   or o.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
group by 1
having sum(case when o.metadata->>'size' ~ '^[0-9]+$' then (o.metadata->>'size')::bigint else 0 end) > 0
on conflict (user_id) where feature_key = 'storage-baseline' do nothing;

create or replace function public.meter_participant_storage_object()
returns trigger
language plpgsql
security definer
set search_path = public, storage
as $$
declare
  v_old_user uuid;
  v_new_user uuid;
  v_old_bytes bigint := 0;
  v_new_bytes bigint := 0;
  v_current_bytes bigint := 0;
  v_projected_bytes bigint := 0;
  v_limit bigint;
  v_hard_limit boolean;
  v_policy public.resource_usage_policy%rowtype;
  v_override public.resource_usage_user_overrides%rowtype;
begin
  if tg_op <> 'INSERT' then
    v_old_user := coalesce(
      case when old.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then old.owner_id::uuid end,
      old.owner
    );
    if old.metadata->>'size' ~ '^[0-9]+$' then v_old_bytes := (old.metadata->>'size')::bigint; end if;
  end if;

  if tg_op <> 'DELETE' then
    v_new_user := coalesce(
      case when new.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then new.owner_id::uuid end,
      new.owner
    );
    if new.metadata->>'size' ~ '^[0-9]+$' then v_new_bytes := (new.metadata->>'size')::bigint; end if;
  end if;

  if tg_op = 'INSERT' and v_new_user is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_new_user::text || ':storage', 0));
    select * into v_policy from public.resource_usage_policy where policy_key = 'default';
    select * into v_override from public.resource_usage_user_overrides where user_id = v_new_user;
    v_hard_limit := coalesce(v_override.hard_limit_enabled, v_policy.hard_limit_enabled, true);
    v_limit := coalesce(v_override.monthly_storage_bytes, v_policy.monthly_storage_bytes, 104857600);
    select coalesce(sum(case when metadata->>'size' ~ '^[0-9]+$' then (metadata->>'size')::bigint else 0 end), 0)
      into v_current_bytes from storage.objects
      where owner = v_new_user or owner_id = v_new_user::text;
    v_projected_bytes := v_current_bytes + v_new_bytes;
    if v_hard_limit and v_projected_bytes > v_limit then
      raise exception 'RESOURCE_STORAGE_LIMIT_REACHED';
    end if;
    insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
    values(v_new_user,'storage_upload','storage-upload',v_new_bytes,'success');
    return new;
  elsif tg_op = 'DELETE' and v_old_user is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_old_user::text || ':storage', 0));
    insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
    values(v_old_user,'storage_delete','storage-delete',-v_old_bytes,'success');
    return old;
  elsif tg_op = 'UPDATE' then
    if v_old_user is not null and v_old_user = v_new_user then
      if v_old_bytes = v_new_bytes then return new; end if;
      perform pg_advisory_xact_lock(hashtextextended(v_new_user::text || ':storage', 0));
      select * into v_policy from public.resource_usage_policy where policy_key = 'default';
      select * into v_override from public.resource_usage_user_overrides where user_id = v_new_user;
      v_hard_limit := coalesce(v_override.hard_limit_enabled, v_policy.hard_limit_enabled, true);
      v_limit := coalesce(v_override.monthly_storage_bytes, v_policy.monthly_storage_bytes, 104857600);
      select coalesce(sum(case when metadata->>'size' ~ '^[0-9]+$' then (metadata->>'size')::bigint else 0 end), 0)
        into v_current_bytes from storage.objects
        where owner = v_new_user or owner_id = v_new_user::text;
      v_projected_bytes := greatest(0, v_current_bytes - v_old_bytes) + v_new_bytes;
      if v_hard_limit and v_projected_bytes > v_limit then
        raise exception 'RESOURCE_STORAGE_LIMIT_REACHED';
      end if;
      if v_new_bytes > v_old_bytes then
        insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
        values(v_new_user,'storage_upload','storage-upload',v_new_bytes-v_old_bytes,'success');
      else
        insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
        values(v_new_user,'storage_delete','storage-delete',v_new_bytes-v_old_bytes,'success');
      end if;
    else
      if v_old_user is not null then
        perform pg_advisory_xact_lock(hashtextextended(v_old_user::text || ':storage', 0));
        insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
        values(v_old_user,'storage_delete','storage-delete',-v_old_bytes,'success');
      end if;
      if v_new_user is not null then
        perform pg_advisory_xact_lock(hashtextextended(v_new_user::text || ':storage', 0));
        select * into v_policy from public.resource_usage_policy where policy_key = 'default';
        select * into v_override from public.resource_usage_user_overrides where user_id = v_new_user;
        v_hard_limit := coalesce(v_override.hard_limit_enabled, v_policy.hard_limit_enabled, true);
        v_limit := coalesce(v_override.monthly_storage_bytes, v_policy.monthly_storage_bytes, 104857600);
        select coalesce(sum(case when metadata->>'size' ~ '^[0-9]+$' then (metadata->>'size')::bigint else 0 end), 0)
          into v_current_bytes from storage.objects
          where owner = v_new_user or owner_id = v_new_user::text;
        if v_hard_limit and v_current_bytes + v_new_bytes > v_limit then
          raise exception 'RESOURCE_STORAGE_LIMIT_REACHED';
        end if;
        insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
        values(v_new_user,'storage_upload','storage-upload',v_new_bytes,'success');
      end if;
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$;

drop trigger if exists resource_usage_storage_meter on storage.objects;
create trigger resource_usage_storage_meter
  before insert or update or delete on storage.objects
  for each row execute function public.meter_participant_storage_object();

group by 1
having sum(case when o.metadata->>'size' ~ '^[0-9]+
  on public.resource_usage_events(user_id)
  where feature_key = 'storage-baseline';

insert into public.resource_usage_events(user_id, event_type, feature_key, bytes_delta, outcome)
select
  coalesce(
    case when o.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then o.owner_id::uuid end,
    o.owner
  ) as user_id,
  'storage_upload',
  'storage-baseline',
  sum(case when o.metadata->>'size' ~ '^[0-9]+$' then (o.metadata->>'size')::bigint else 0 end),
  'success'
from storage.objects o
where o.owner is not null
   or o.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
group by 1
having sum(case when o.metadata->>'size' ~ '^[0-9]+$' then (o.metadata->>'size')::bigint else 0 end) > 0
on conflict (user_id) where feature_key = 'storage-baseline' do nothing;

create or replace function public.meter_participant_storage_object()
returns trigger
language plpgsql
security definer
set search_path = public, storage
as $$
declare
  v_old_user uuid;
  v_new_user uuid;
  v_old_bytes bigint := 0;
  v_new_bytes bigint := 0;
  v_current_bytes bigint := 0;
  v_projected_bytes bigint := 0;
  v_limit bigint;
  v_hard_limit boolean;
  v_policy public.resource_usage_policy%rowtype;
  v_override public.resource_usage_user_overrides%rowtype;
begin
  if tg_op <> 'INSERT' then
    v_old_user := coalesce(
      case when old.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then old.owner_id::uuid end,
      old.owner
    );
    if old.metadata->>'size' ~ '^[0-9]+$' then v_old_bytes := (old.metadata->>'size')::bigint; end if;
  end if;

  if tg_op <> 'DELETE' then
    v_new_user := coalesce(
      case when new.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then new.owner_id::uuid end,
      new.owner
    );
    if new.metadata->>'size' ~ '^[0-9]+$' then v_new_bytes := (new.metadata->>'size')::bigint; end if;
  end if;

  if tg_op = 'INSERT' and v_new_user is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_new_user::text || ':storage', 0));
    select * into v_policy from public.resource_usage_policy where policy_key = 'default';
    select * into v_override from public.resource_usage_user_overrides where user_id = v_new_user;
    v_hard_limit := coalesce(v_override.hard_limit_enabled, v_policy.hard_limit_enabled, true);
    v_limit := coalesce(v_override.monthly_storage_bytes, v_policy.monthly_storage_bytes, 104857600);
    select coalesce(sum(case when metadata->>'size' ~ '^[0-9]+$' then (metadata->>'size')::bigint else 0 end), 0)
      into v_current_bytes from storage.objects
      where owner = v_new_user or owner_id = v_new_user::text;
    v_projected_bytes := v_current_bytes + v_new_bytes;
    if v_hard_limit and v_projected_bytes > v_limit then
      raise exception 'RESOURCE_STORAGE_LIMIT_REACHED';
    end if;
    insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
    values(v_new_user,'storage_upload','storage-upload',v_new_bytes,'success');
    return new;
  elsif tg_op = 'DELETE' and v_old_user is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_old_user::text || ':storage', 0));
    insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
    values(v_old_user,'storage_delete','storage-delete',-v_old_bytes,'success');
    return old;
  elsif tg_op = 'UPDATE' then
    if v_old_user is not null and v_old_user = v_new_user then
      if v_old_bytes = v_new_bytes then return new; end if;
      perform pg_advisory_xact_lock(hashtextextended(v_new_user::text || ':storage', 0));
      select * into v_policy from public.resource_usage_policy where policy_key = 'default';
      select * into v_override from public.resource_usage_user_overrides where user_id = v_new_user;
      v_hard_limit := coalesce(v_override.hard_limit_enabled, v_policy.hard_limit_enabled, true);
      v_limit := coalesce(v_override.monthly_storage_bytes, v_policy.monthly_storage_bytes, 104857600);
      select coalesce(sum(case when metadata->>'size' ~ '^[0-9]+$' then (metadata->>'size')::bigint else 0 end), 0)
        into v_current_bytes from storage.objects
        where owner = v_new_user or owner_id = v_new_user::text;
      v_projected_bytes := greatest(0, v_current_bytes - v_old_bytes) + v_new_bytes;
      if v_hard_limit and v_projected_bytes > v_limit then
        raise exception 'RESOURCE_STORAGE_LIMIT_REACHED';
      end if;
      if v_new_bytes > v_old_bytes then
        insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
        values(v_new_user,'storage_upload','storage-upload',v_new_bytes-v_old_bytes,'success');
      else
        insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
        values(v_new_user,'storage_delete','storage-delete',v_new_bytes-v_old_bytes,'success');
      end if;
    else
      if v_old_user is not null then
        perform pg_advisory_xact_lock(hashtextextended(v_old_user::text || ':storage', 0));
        insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
        values(v_old_user,'storage_delete','storage-delete',-v_old_bytes,'success');
      end if;
      if v_new_user is not null then
        perform pg_advisory_xact_lock(hashtextextended(v_new_user::text || ':storage', 0));
        select * into v_policy from public.resource_usage_policy where policy_key = 'default';
        select * into v_override from public.resource_usage_user_overrides where user_id = v_new_user;
        v_hard_limit := coalesce(v_override.hard_limit_enabled, v_policy.hard_limit_enabled, true);
        v_limit := coalesce(v_override.monthly_storage_bytes, v_policy.monthly_storage_bytes, 104857600);
        select coalesce(sum(case when metadata->>'size' ~ '^[0-9]+$' then (metadata->>'size')::bigint else 0 end), 0)
          into v_current_bytes from storage.objects
          where owner = v_new_user or owner_id = v_new_user::text;
        if v_hard_limit and v_current_bytes + v_new_bytes > v_limit then
          raise exception 'RESOURCE_STORAGE_LIMIT_REACHED';
        end if;
        insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
        values(v_new_user,'storage_upload','storage-upload',v_new_bytes,'success');
      end if;
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$;

drop trigger if exists resource_usage_storage_meter on storage.objects;
create trigger resource_usage_storage_meter
  before insert or update or delete on storage.objects
  for each row execute function public.meter_participant_storage_object();
 then (o.metadata->>'size')::bigint else 0 end) > 0
on conflict (user_id) do nothing;

create unique index if not exists resource_usage_storage_baseline_unique_idx
  on public.resource_usage_events(user_id)
  where feature_key = 'storage-baseline';

insert into public.resource_usage_events(user_id, event_type, feature_key, bytes_delta, outcome)
select
  coalesce(
    case when o.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then o.owner_id::uuid end,
    o.owner
  ) as user_id,
  'storage_upload',
  'storage-baseline',
  sum(case when o.metadata->>'size' ~ '^[0-9]+$' then (o.metadata->>'size')::bigint else 0 end),
  'success'
from storage.objects o
where o.owner is not null
   or o.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
group by 1
having sum(case when o.metadata->>'size' ~ '^[0-9]+$' then (o.metadata->>'size')::bigint else 0 end) > 0
on conflict (user_id) where feature_key = 'storage-baseline' do nothing;

create or replace function public.meter_participant_storage_object()
returns trigger
language plpgsql
security definer
set search_path = public, storage
as $$
declare
  v_old_user uuid;
  v_new_user uuid;
  v_old_bytes bigint := 0;
  v_new_bytes bigint := 0;
  v_current_bytes bigint := 0;
  v_projected_bytes bigint := 0;
  v_limit bigint;
  v_hard_limit boolean;
  v_policy public.resource_usage_policy%rowtype;
  v_override public.resource_usage_user_overrides%rowtype;
begin
  if tg_op <> 'INSERT' then
    v_old_user := coalesce(
      case when old.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then old.owner_id::uuid end,
      old.owner
    );
    if old.metadata->>'size' ~ '^[0-9]+$' then v_old_bytes := (old.metadata->>'size')::bigint; end if;
  end if;

  if tg_op <> 'DELETE' then
    v_new_user := coalesce(
      case when new.owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then new.owner_id::uuid end,
      new.owner
    );
    if new.metadata->>'size' ~ '^[0-9]+$' then v_new_bytes := (new.metadata->>'size')::bigint; end if;
  end if;

  if tg_op = 'INSERT' and v_new_user is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_new_user::text || ':storage', 0));
    select * into v_policy from public.resource_usage_policy where policy_key = 'default';
    select * into v_override from public.resource_usage_user_overrides where user_id = v_new_user;
    v_hard_limit := coalesce(v_override.hard_limit_enabled, v_policy.hard_limit_enabled, true);
    v_limit := coalesce(v_override.monthly_storage_bytes, v_policy.monthly_storage_bytes, 104857600);
    select coalesce(sum(case when metadata->>'size' ~ '^[0-9]+$' then (metadata->>'size')::bigint else 0 end), 0)
      into v_current_bytes from storage.objects
      where owner = v_new_user or owner_id = v_new_user::text;
    v_projected_bytes := v_current_bytes + v_new_bytes;
    if v_hard_limit and v_projected_bytes > v_limit then
      raise exception 'RESOURCE_STORAGE_LIMIT_REACHED';
    end if;
    insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
    values(v_new_user,'storage_upload','storage-upload',v_new_bytes,'success');
    return new;
  elsif tg_op = 'DELETE' and v_old_user is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_old_user::text || ':storage', 0));
    insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
    values(v_old_user,'storage_delete','storage-delete',-v_old_bytes,'success');
    return old;
  elsif tg_op = 'UPDATE' then
    if v_old_user is not null and v_old_user = v_new_user then
      if v_old_bytes = v_new_bytes then return new; end if;
      perform pg_advisory_xact_lock(hashtextextended(v_new_user::text || ':storage', 0));
      select * into v_policy from public.resource_usage_policy where policy_key = 'default';
      select * into v_override from public.resource_usage_user_overrides where user_id = v_new_user;
      v_hard_limit := coalesce(v_override.hard_limit_enabled, v_policy.hard_limit_enabled, true);
      v_limit := coalesce(v_override.monthly_storage_bytes, v_policy.monthly_storage_bytes, 104857600);
      select coalesce(sum(case when metadata->>'size' ~ '^[0-9]+$' then (metadata->>'size')::bigint else 0 end), 0)
        into v_current_bytes from storage.objects
        where owner = v_new_user or owner_id = v_new_user::text;
      v_projected_bytes := greatest(0, v_current_bytes - v_old_bytes) + v_new_bytes;
      if v_hard_limit and v_projected_bytes > v_limit then
        raise exception 'RESOURCE_STORAGE_LIMIT_REACHED';
      end if;
      if v_new_bytes > v_old_bytes then
        insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
        values(v_new_user,'storage_upload','storage-upload',v_new_bytes-v_old_bytes,'success');
      else
        insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
        values(v_new_user,'storage_delete','storage-delete',v_new_bytes-v_old_bytes,'success');
      end if;
    else
      if v_old_user is not null then
        perform pg_advisory_xact_lock(hashtextextended(v_old_user::text || ':storage', 0));
        insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
        values(v_old_user,'storage_delete','storage-delete',-v_old_bytes,'success');
      end if;
      if v_new_user is not null then
        perform pg_advisory_xact_lock(hashtextextended(v_new_user::text || ':storage', 0));
        select * into v_policy from public.resource_usage_policy where policy_key = 'default';
        select * into v_override from public.resource_usage_user_overrides where user_id = v_new_user;
        v_hard_limit := coalesce(v_override.hard_limit_enabled, v_policy.hard_limit_enabled, true);
        v_limit := coalesce(v_override.monthly_storage_bytes, v_policy.monthly_storage_bytes, 104857600);
        select coalesce(sum(case when metadata->>'size' ~ '^[0-9]+$' then (metadata->>'size')::bigint else 0 end), 0)
          into v_current_bytes from storage.objects
          where owner = v_new_user or owner_id = v_new_user::text;
        if v_hard_limit and v_current_bytes + v_new_bytes > v_limit then
          raise exception 'RESOURCE_STORAGE_LIMIT_REACHED';
        end if;
        insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
        values(v_new_user,'storage_upload','storage-upload',v_new_bytes,'success');
      end if;
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$;

drop trigger if exists resource_usage_storage_meter on storage.objects;
create trigger resource_usage_storage_meter
  before insert or update or delete on storage.objects
  for each row execute function public.meter_participant_storage_object();
