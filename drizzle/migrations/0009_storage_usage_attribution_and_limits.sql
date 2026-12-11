-- Attribute storage usage at the storage database boundary, including signed public
-- uploads that can be linked to a participant after their enrollment is activated.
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
create policy "Participants can read their storage balance" on public.resource_usage_storage_balances
  for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "Admins can read platform storage balances" on public.resource_usage_storage_balances;
create policy "Admins can read platform storage balances" on public.resource_usage_storage_balances
  for select to authenticated using (exists (
    select 1 from public.user_roles ur where ur.user_id = (select auth.uid()) and ur.role = 'admin'
  ));

-- One row per object prevents duplicate metering and makes deletes/overwrites reversible.
create table if not exists public.resource_usage_storage_objects (
  object_id uuid primary key,
  user_id uuid not null,
  bytes_used bigint not null check (bytes_used >= 0),
  updated_at timestamptz not null default now()
);
alter table public.resource_usage_storage_objects enable row level security;
revoke all on public.resource_usage_storage_objects from public, anon, authenticated;
grant all on public.resource_usage_storage_objects to service_role;

create or replace function public.resolve_resource_usage_storage_user(
  p_bucket_id text,
  p_name text,
  p_owner uuid,
  p_owner_id text
) returns uuid
language plpgsql
stable
security definer
set search_path = public, storage
as $fn$
declare
  v_user_id uuid;
begin
  v_user_id := coalesce(
    case
      when p_owner_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then p_owner_id::uuid
    end,
    p_owner
  );
  if v_user_id is not null then return v_user_id; end if;

  -- Signed payment-proof uploads are stored under <submission UUID>/<file>.
  if p_bucket_id = 'payment-proofs' then
    select pe.user_id into v_user_id
    from public.program_enrollments pe
    where pe.source_submission_id::text = split_part(p_name, '/', 1)
      and pe.user_id is not null
    limit 1;
  -- Public form uploads are stored under <form UUID>/<session UUID>/<file>.
  elsif p_bucket_id = 'program-form-uploads' then
    select pe.user_id into v_user_id
    from public.program_form_submissions s
    join public.program_enrollments pe on pe.source_submission_id = s.id
    where s.form_id::text = split_part(p_name, '/', 1)
      and s.session_id::text = split_part(p_name, '/', 2)
      and pe.user_id is not null
    limit 1;
  end if;
  return v_user_id;
end;
$fn$;

create or replace function public.sync_resource_usage_storage_object(
  p_object_id uuid,
  p_bucket_id text,
  p_name text,
  p_owner uuid,
  p_owner_id text,
  p_bytes bigint,
  p_enforce_limit boolean default true,
  p_deleted boolean default false
) returns void
language plpgsql
security definer
set search_path = public, storage
as $fn$
declare
  v_old_user uuid;
  v_old_bytes bigint := 0;
  v_new_user uuid;
  v_new_bytes bigint := greatest(0, coalesce(p_bytes, 0));
  v_current_bytes bigint := 0;
  v_limit bigint;
  v_hard_limit boolean;
  v_policy public.resource_usage_policy%rowtype;
  v_override public.resource_usage_user_overrides%rowtype;
  v_old_found boolean := false;
begin
  select user_id, bytes_used into v_old_user, v_old_bytes
  from public.resource_usage_storage_objects
  where object_id = p_object_id
  for update;
  v_old_found := found;

  if not p_deleted then
    v_new_user := public.resolve_resource_usage_storage_user(p_bucket_id, p_name, p_owner, p_owner_id);
  end if;

  if v_old_user is not null and v_old_user is not distinct from v_new_user then
    perform pg_advisory_xact_lock(hashtextextended(v_new_user::text || ':storage', 0));
    select coalesce(bytes_used, 0) into v_current_bytes
    from public.resource_usage_storage_balances where user_id = v_new_user;
    v_current_bytes := greatest(0, coalesce(v_current_bytes, 0) - v_old_bytes) + v_new_bytes;

    select * into v_policy from public.resource_usage_policy where policy_key = 'default';
    select * into v_override from public.resource_usage_user_overrides where user_id = v_new_user;
    v_hard_limit := coalesce(v_override.hard_limit_enabled, v_policy.hard_limit_enabled, true);
    v_limit := coalesce(v_override.monthly_storage_bytes, v_policy.monthly_storage_bytes, 104857600);
    if p_enforce_limit and v_hard_limit and v_current_bytes > v_limit then
      raise exception 'RESOURCE_STORAGE_LIMIT_REACHED';
    end if;

    insert into public.resource_usage_storage_balances(user_id, bytes_used, updated_at)
    values (v_new_user, v_current_bytes, now())
    on conflict (user_id) do update set bytes_used = excluded.bytes_used, updated_at = now();

    if p_deleted then
      delete from public.resource_usage_storage_objects where object_id = p_object_id;
    else
      update public.resource_usage_storage_objects
      set bytes_used = v_new_bytes, updated_at = now()
      where object_id = p_object_id;
    end if;

    if v_new_bytes <> v_old_bytes then
      insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
      values (
        v_new_user,
        case when v_new_bytes > v_old_bytes then 'storage_upload' else 'storage_delete' end,
        case when v_new_bytes > v_old_bytes then 'storage-upload' else 'storage-delete' end,
        v_new_bytes - v_old_bytes,
        'success'
      );
    end if;
    return;
  end if;

  -- Lock old and new owners in stable order before transferring an object.
  if v_old_user is not null and v_new_user is not null then
    if v_old_user::text < v_new_user::text then
      perform pg_advisory_xact_lock(hashtextextended(v_old_user::text || ':storage', 0));
      perform pg_advisory_xact_lock(hashtextextended(v_new_user::text || ':storage', 0));
    else
      perform pg_advisory_xact_lock(hashtextextended(v_new_user::text || ':storage', 0));
      perform pg_advisory_xact_lock(hashtextextended(v_old_user::text || ':storage', 0));
    end if;
  elsif v_old_user is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_old_user::text || ':storage', 0));
  elsif v_new_user is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_new_user::text || ':storage', 0));
  end if;

  if v_old_user is not null then
    insert into public.resource_usage_storage_balances(user_id, bytes_used, updated_at)
    values (v_old_user, 0, now())
    on conflict (user_id) do nothing;
    update public.resource_usage_storage_balances
    set bytes_used = greatest(0, bytes_used - v_old_bytes), updated_at = now()
    where user_id = v_old_user;
    insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
    values (v_old_user,'storage_delete','storage-delete',-v_old_bytes,'success');
    delete from public.resource_usage_storage_objects where object_id = p_object_id;
  end if;

  if v_new_user is not null then
    select coalesce(bytes_used, 0) into v_current_bytes
    from public.resource_usage_storage_balances where user_id = v_new_user;
    v_current_bytes := coalesce(v_current_bytes, 0) + v_new_bytes;

    select * into v_policy from public.resource_usage_policy where policy_key = 'default';
    select * into v_override from public.resource_usage_user_overrides where user_id = v_new_user;
    v_hard_limit := coalesce(v_override.hard_limit_enabled, v_policy.hard_limit_enabled, true);
    v_limit := coalesce(v_override.monthly_storage_bytes, v_policy.monthly_storage_bytes, 104857600);
    if p_enforce_limit and v_hard_limit and v_current_bytes > v_limit then
      raise exception 'RESOURCE_STORAGE_LIMIT_REACHED';
    end if;

    insert into public.resource_usage_storage_balances(user_id, bytes_used, updated_at)
    values (v_new_user, v_current_bytes, now())
    on conflict (user_id) do update set bytes_used = excluded.bytes_used, updated_at = now();
    insert into public.resource_usage_storage_objects(object_id,user_id,bytes_used,updated_at)
    values (p_object_id,v_new_user,v_new_bytes,now())
    on conflict (object_id) do update
      set user_id = excluded.user_id, bytes_used = excluded.bytes_used, updated_at = now();
    insert into public.resource_usage_events(user_id,event_type,feature_key,bytes_delta,outcome)
    values (v_new_user,'storage_upload','storage-upload',v_new_bytes,'success');
  elsif not v_old_found then
    -- The object is not yet attributable to an enrolled participant.
    return;
  end if;
end;
$fn$;

-- Backfill all currently identifiable participant-owned objects, including older
-- signed uploads whose submission has since been linked to a participant account.
insert into public.resource_usage_storage_objects(object_id,user_id,bytes_used)
select o.id,
       public.resolve_resource_usage_storage_user(o.bucket_id,o.name,o.owner,o.owner_id),
       case when o.metadata->>'size' ~ '^[0-9]+$' then (o.metadata->>'size')::bigint else 0 end
from storage.objects o
where public.resolve_resource_usage_storage_user(o.bucket_id,o.name,o.owner,o.owner_id) is not null
on conflict (object_id) do update
  set user_id = excluded.user_id, bytes_used = excluded.bytes_used, updated_at = now();

insert into public.resource_usage_storage_balances(user_id,bytes_used,updated_at)
select user_id, sum(bytes_used), now()
from public.resource_usage_storage_objects
group by user_id
on conflict (user_id) do update
  set bytes_used = excluded.bytes_used, updated_at = now();

create or replace function public.meter_participant_storage_object()
returns trigger
language plpgsql
security definer
set search_path = public, storage
as $fn$
declare
  v_bytes bigint := 0;
begin
  if tg_op = 'DELETE' then
    perform public.sync_resource_usage_storage_object(
      old.id, old.bucket_id, old.name, old.owner, old.owner_id, 0, false, true
    );
    return old;
  end if;

  if new.metadata->>'size' ~ '^[0-9]+$' then v_bytes := (new.metadata->>'size')::bigint; end if;
  perform public.sync_resource_usage_storage_object(
    new.id, new.bucket_id, new.name, new.owner, new.owner_id, v_bytes, true, false
  );
  return new;
end;
$fn$;

create or replace function public.reconcile_enrollment_storage_usage()
returns trigger
language plpgsql
security definer
set search_path = public, storage
as $fn$
declare
  v_submission_id uuid;
  v_object record;
  v_bytes bigint;
begin
  if tg_op <> 'INSERT' and old.source_submission_id is not null then
    v_submission_id := old.source_submission_id;
    for v_object in
      select o.id,o.bucket_id,o.name,o.owner,o.owner_id,o.metadata
      from storage.objects o
      where (o.bucket_id = 'payment-proofs' and split_part(o.name,'/',1) = v_submission_id::text)
         or (o.bucket_id = 'program-form-uploads' and exists (
           select 1 from public.program_form_submissions s
           where s.id = v_submission_id and s.session_id::text = split_part(o.name,'/',2)
             and s.form_id::text = split_part(o.name,'/',1)
         ))
    loop
      v_bytes := case when v_object.metadata->>'size' ~ '^[0-9]+$' then (v_object.metadata->>'size')::bigint else 0 end;
      perform public.sync_resource_usage_storage_object(
        v_object.id,v_object.bucket_id,v_object.name,v_object.owner,v_object.owner_id,v_bytes,false,false
      );
    end loop;
  end if;

  if new.source_submission_id is not null then
    v_submission_id := new.source_submission_id;
    for v_object in
      select o.id,o.bucket_id,o.name,o.owner,o.owner_id,o.metadata
      from storage.objects o
      where (o.bucket_id = 'payment-proofs' and split_part(o.name,'/',1) = v_submission_id::text)
         or (o.bucket_id = 'program-form-uploads' and exists (
           select 1 from public.program_form_submissions s
           where s.id = v_submission_id and s.session_id::text = split_part(o.name,'/',2)
             and s.form_id::text = split_part(o.name,'/',1)
         ))
    loop
      v_bytes := case when v_object.metadata->>'size' ~ '^[0-9]+$' then (v_object.metadata->>'size')::bigint else 0 end;
      perform public.sync_resource_usage_storage_object(
        v_object.id,v_object.bucket_id,v_object.name,v_object.owner,v_object.owner_id,v_bytes,false,false
      );
    end loop;
  end if;
  return new;
end;
$fn$;

revoke all on function public.resolve_resource_usage_storage_user(text,text,uuid,text) from public, anon, authenticated;
revoke all on function public.sync_resource_usage_storage_object(uuid,text,text,uuid,text,bigint,boolean,boolean) from public, anon, authenticated;
revoke all on function public.reconcile_enrollment_storage_usage() from public, anon, authenticated;
revoke all on function public.meter_participant_storage_object() from public, anon, authenticated;
grant execute on function public.resolve_resource_usage_storage_user(text,text,uuid,text) to service_role;
grant execute on function public.sync_resource_usage_storage_object(uuid,text,text,uuid,text,bigint,boolean,boolean) to service_role;

drop trigger if exists resource_usage_storage_meter on storage.objects;
create trigger resource_usage_storage_meter
  before insert or update or delete on storage.objects
  for each row execute function public.meter_participant_storage_object();

drop trigger if exists resource_usage_enrollment_storage_reconcile on public.program_enrollments;
create trigger resource_usage_enrollment_storage_reconcile
  after insert or update of user_id, source_submission_id on public.program_enrollments
  for each row execute function public.reconcile_enrollment_storage_usage();
