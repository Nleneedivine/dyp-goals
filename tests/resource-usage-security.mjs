// Isolated PostgreSQL tests for resource metering. This test never connects to Lovable Cloud.
const { PGlite } = await import(process.env.PGLITE_MODULE_PATH || '@electric-sql/pglite');
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const db = new PGlite();
const userA = '11111111-1111-1111-1111-111111111111';
const userB = '22222222-2222-2222-2222-222222222222';
const admin = '33333333-3333-3333-3333-333333333333';
const groupId = '44444444-4444-4444-4444-444444444444';
const submissionId = '55555555-5555-5555-5555-555555555555';
const formId = '66666666-6666-6666-6666-666666666666';
const sessionId = '77777777-7777-7777-7777-777777777777';

await db.exec(`
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  create schema auth;
  create schema storage;

  create function auth.uid() returns uuid
  language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

  create type public.app_role as enum ('admin','user');
  create table public.user_roles(user_id uuid not null, role public.app_role not null);
  insert into public.user_roles values ('${admin}', 'admin');
  create function public.has_role(_user_id uuid, _role public.app_role)
  returns boolean language sql stable security definer set search_path=public
  as $role$ select exists(select 1 from public.user_roles where user_id=_user_id and role=_role) $role$;

  create table public.chat_group_members(group_id uuid not null, user_id uuid not null);
  insert into public.chat_group_members values ('${groupId}', '${userB}');

  create table public.program_form_submissions(
    id uuid primary key,
    form_id uuid not null,
    session_id uuid not null
  );
  create table public.program_enrollments(
    source_submission_id uuid unique,
    user_id uuid
  );
  insert into public.program_form_submissions values ('${submissionId}','${formId}','${sessionId}');
  create function public.is_chat_group_member(_user_id uuid, _group_id uuid)
  returns boolean language sql stable security definer set search_path=public
  as $$ select exists(select 1 from public.chat_group_members where user_id=_user_id and group_id=_group_id) $$;

  create table public.chat_messages(
    id uuid primary key,
    user_id uuid not null,
    group_id uuid
  );
  create table public.message_reactions(
    id uuid primary key default gen_random_uuid(),
    message_id uuid not null references public.chat_messages(id) on delete cascade,
    user_id uuid not null,
    emoji text not null
  );
  alter table public.message_reactions enable row level security;
  create policy "Users can view reactions on visible messages"
    on public.message_reactions for select using (true);
  grant select on public.message_reactions to anon, authenticated;

  insert into public.chat_messages values
    ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','${userA}',null),
    ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','${userA}','${groupId}'),
    ('cccccccc-cccc-cccc-cccc-cccccccccccc','${userB}','${groupId}'),
    ('dddddddd-dddd-dddd-dddd-dddddddddddd','${userB}',null);
  insert into public.message_reactions(message_id,user_id,emoji) values
    ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','${userA}','👍'),
    ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','${userA}','❤️'),
    ('cccccccc-cccc-cccc-cccc-cccccccccccc','${userB}','👏'),
    ('dddddddd-dddd-dddd-dddd-dddddddddddd','${userB}','🔥');

  create table storage.objects(
    id uuid primary key default gen_random_uuid(),
    owner uuid,
    owner_id text,
    bucket_id text not null,
    name text not null,
    metadata jsonb not null default '{}'::jsonb
  );
  grant usage on schema public, auth, storage to anon, authenticated, service_role;
  grant select, insert, update, delete on storage.objects to anon, authenticated, service_role;
  grant select on public.user_roles to authenticated;
  grant select on public.chat_messages to authenticated;
  grant select on public.chat_group_members to authenticated;
  alter table public.chat_messages enable row level security;
  create policy "Users can view messages in their groups" on public.chat_messages for select
    using (public.is_chat_group_member(auth.uid(), group_id) or user_id = auth.uid());
`);

for (const name of [
  '0007_resource_usage_metering_foundation.sql',
  '0008_atomic_ai_usage_reservations.sql',
]) {
  await db.exec(readFileSync(new URL(`../drizzle/migrations/${name}`, import.meta.url), 'utf8'));
}

// Owned objects and ownerless signed uploads exist before migration 0009.
await db.exec(`insert into storage.objects(owner,owner_id,bucket_id,name,metadata) values
  ('${userA}','${userA}','private','existing.bin','{"size":20}'),
  (null,null,'payment-proofs','${submissionId}/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg','{"size":30}'),
  (null,null,'program-form-uploads','${formId}/${sessionId}/field-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.pdf','{"size":40}')`);
await db.exec(readFileSync(new URL('../drizzle/migrations/0009_storage_usage_attribution_and_limits.sql', import.meta.url), 'utf8'));
assert.equal((await scalar(`select bytes_used from public.resource_usage_storage_balances where user_id='${userA}'`)).bytes_used, 20, 'unlinked applicant uploads are not yet assigned to a participant');
await db.query(`insert into public.program_enrollments(source_submission_id,user_id) values ('${submissionId}','${userA}')`);
assert.equal((await scalar(`select bytes_used from public.resource_usage_storage_balances where user_id='${userA}'`)).bytes_used, 90, 'signed uploads are attributed when the applicant is linked to an enrollment');

async function asRole(role, userId = '') {
  await db.exec('reset role');
  await db.exec(`set role ${role}`);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId]);
}
async function fails(sql, label) {
  await assert.rejects(() => db.query(sql), undefined, label);
}
async function scalar(sql) {
  return (await db.query(sql)).rows[0];
}

assert.equal(await scalar("select has_function_privilege('anon','public.reserve_ai_usage(uuid,text,integer)','EXECUTE') as allowed").then(x => x.allowed), false);
assert.equal(await scalar("select has_function_privilege('authenticated','public.finalize_ai_usage(uuid,integer,integer,integer,numeric,integer,text,text,text)','EXECUTE') as allowed").then(x => x.allowed), false);
assert.equal(await scalar("select has_function_privilege('service_role','public.reserve_ai_usage(uuid,text,integer)','EXECUTE') as allowed").then(x => x.allowed), true);

// The old unrestricted reaction policy is removed; the new policy mirrors chat_messages visibility.
await asRole('anon');
await fails('select * from public.message_reactions', 'anonymous users cannot read private reactions');
await asRole('authenticated', userA);
assert.equal((await db.query('select * from public.message_reactions')).rows.length, 2, 'owner and visible group reactions only');

// Default policy is readable by participants; private overrides and usage events are not writable.
assert.equal((await db.query("select policy_key from public.resource_usage_policy")).rows.length, 1);
await fails("select * from public.resource_usage_user_overrides", 'participants cannot read other users overrides');
await fails(`insert into public.resource_usage_events(user_id,event_type,feature_key) values ('${userA}','ai_request','fake')`, 'participants cannot forge usage events');

// The pre-existing object inserted before migration 0009 is attributed by its backfill.
await asRole('service_role');
assert.equal((await scalar(`select bytes_used from public.resource_usage_storage_balances where user_id='${userA}'`)).bytes_used, 90);
await db.query("update public.resource_usage_policy set monthly_storage_bytes=200 where policy_key='default'");

// Atomic reservation, monthly request/token limits, finalization and release.
await db.query("update public.resource_usage_policy set monthly_ai_requests=1, monthly_ai_tokens=50000 where policy_key='default'");
let reservation = await scalar(`select public.reserve_ai_usage('${userA}'::uuid,'test-feature',12000) as result`);
assert.equal(reservation.result.allowed, true);
const reservationId = reservation.result.reservationId;
let blocked = await scalar(`select public.reserve_ai_usage('${userA}'::uuid,'test-feature',12000) as result`);
assert.equal(blocked.result.allowed, false);
assert.equal(blocked.result.reason, 'monthly_request_limit');
await db.query(`select public.finalize_ai_usage('${reservationId}'::uuid,100,200,0,0,null,'test','model','success')`);
assert.equal((await scalar(`select total_tokens from public.resource_usage_events where feature_key='test-feature' limit 1`)).total_tokens, 300);
await fails(`select public.finalize_ai_usage('${reservationId}'::uuid,100,200,300,0,null,'test','model','success')`, 'a reservation can only be finalized once');

await db.query("update public.resource_usage_policy set monthly_ai_requests=10, monthly_ai_tokens=500 where policy_key='default'");
blocked = await scalar(`select public.reserve_ai_usage('${userA}'::uuid,'token-limit-test',12000) as result`);
assert.equal(blocked.result.allowed, false);
assert.equal(blocked.result.reason, 'monthly_token_limit');
await db.query("update public.resource_usage_policy set monthly_ai_tokens=50000 where policy_key='default'");
reservation = await scalar(`select public.reserve_ai_usage('${userA}'::uuid,'release-test',12000) as result`);
assert.equal(reservation.result.allowed, true);
await db.query(`select public.release_ai_usage_reservation('${reservation.result.reservationId}'::uuid)`);
const released = await scalar(`select status from public.resource_usage_reservations where id='${reservation.result.reservationId}'`);
assert.equal(released.status, 'released');

// A stale pending reservation is reclaimed before a new reservation is counted.
await db.query(`insert into public.resource_usage_reservations(user_id,feature_key,reserved_tokens,expires_at)
  values ('${userB}','stale-test',12000,now()-interval '1 minute')`);
const fresh = await scalar(`select public.reserve_ai_usage('${userB}'::uuid,'fresh-test',12000) as result`);
assert.equal(fresh.result.allowed, true);
assert.equal((await scalar(`select status from public.resource_usage_reservations where user_id='${userB}' and feature_key='stale-test'`)).status, 'released');

// Global kill switch cannot be bypassed by an enabled participant override.
await db.query("update public.resource_usage_policy set ai_enabled=false where policy_key='default'");
await db.query(`insert into public.resource_usage_user_overrides(user_id,ai_enabled) values ('${userA}',true)`);
reservation = await scalar(`select public.reserve_ai_usage('${userA}'::uuid,'disabled-test',12000) as result`);
assert.equal(reservation.result.allowed, false);
assert.equal(reservation.result.reason, 'ai_disabled');

// Restore platform AI and exercise storage insert/update/delete caps.
await db.query("update public.resource_usage_policy set ai_enabled=true, monthly_storage_bytes=200 where policy_key='default'");
await db.query(`insert into storage.objects(owner,owner_id,bucket_id,name,metadata)
  values ('${userA}','${userA}','private','upload.bin','{"size":60}')`);
assert.equal((await scalar(`select bytes_used from public.resource_usage_storage_balances where user_id='${userA}'`)).bytes_used, 150);
await fails(`insert into storage.objects(owner,owner_id,bucket_id,name,metadata)
  values ('${userA}','${userA}','private','too-large.bin','{"size":60}')`, 'storage cap blocks over-limit upload');
await db.query(`update storage.objects set metadata='{"size":70}' where name='upload.bin'`);
assert.equal((await scalar(`select bytes_used from public.resource_usage_storage_balances where user_id='${userA}'`)).bytes_used, 160);
await db.query(`delete from storage.objects where name='upload.bin'`);
await db.query(`delete from storage.objects where bucket_id='payment-proofs'`);
await db.query(`delete from storage.objects where bucket_id='program-form-uploads'`);
assert.equal((await scalar(`select bytes_used from public.resource_usage_storage_balances where user_id='${userA}'`)).bytes_used, 20);

// Participant RLS exposes only their own events and storage balance.
await asRole('authenticated', userA);
assert.equal((await db.query('select * from public.resource_usage_events')).rows.every(row => row.user_id === userA), true);
assert.equal((await db.query('select * from public.resource_usage_storage_balances')).rows.length, 1);
await fails(`insert into public.resource_usage_storage_balances(user_id,bytes_used) values ('${userB}',1)`, 'participants cannot alter storage balances');

// Admin can inspect all balances/events using the admin policy.
await asRole('authenticated', admin);
assert.equal((await db.query('select * from public.resource_usage_events')).rows.length >= 3, true);
console.log('PASS: migration application, RLS, private reactions, atomic reservations, global kill switch, storage attribution, quota rejection, and admin visibility.');
await db.close();
