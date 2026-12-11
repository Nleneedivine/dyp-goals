# DYP GOALS resource usage rollout checklist

This feature is not production-ready until the checks below pass in a staging database that mirrors the Lovable Cloud schema. Do not apply migrations 0007–0009 directly to production as part of a code review.

## Migration order

1. Apply `0007_resource_usage_metering_foundation.sql`.
2. Apply `0008_atomic_ai_usage_reservations.sql`.
3. Apply `0009_storage_usage_attribution_and_limits.sql`.
4. Confirm the Drizzle migration journal records all three migrations and that the storage trigger exists exactly once.

## Database verification

- Confirm `resource_usage_events`, `resource_usage_policy`, `resource_usage_user_overrides`, `resource_usage_reservations`, and `resource_usage_storage_balances` exist.
- Confirm participant SELECT policies restrict usage events and storage balances to `auth.uid()`; confirm admin SELECT policies use the existing `user_roles.role = 'admin'` model.
- Confirm policy and override tables have no participant write policy; only trusted service-role functions may update them.
- Confirm `reserve_ai_usage`, `finalize_ai_usage`, and `release_ai_usage_reservation` are executable only by `service_role`.
- Confirm the global `ai_enabled = false` setting blocks all participants even when an individual override says AI is enabled.
- Confirm reservations serialize concurrent requests for the same participant/month, count pending request/token reservations, finalize once, and release after explicit gateway rejection or expiry.
- Confirm reported token totals fall back to input plus output tokens when the provider omits or returns zero for the total.

## Storage verification

- Use a test participant and a small private-bucket upload. Confirm `storage.objects` insert creates one positive usage event and updates that participant's balance.
- Delete the object. Confirm one negative event and the balance returns to its previous value.
- Replace an object with a larger and then smaller file. Confirm only the byte delta is recorded.
- Set a low participant storage cap and verify an over-limit upload is rejected transactionally without leaving an event or balance change.
- Run two simultaneous uploads for the same participant and confirm the per-user advisory lock prevents both from exceeding the cap.
- Confirm ownerless service-role signed uploads are not incorrectly assigned to a participant.
- Confirm `payment-proofs` objects reconcile through the submission ID and `program-form-uploads` objects reconcile through the form/session IDs when `program_enrollments.user_id` is linked.
- Confirm files from applications that have not yet been linked to a participant account remain unattributed, then reconcile exactly once when the enrollment link is created or updated.

## Automated checks

- GitHub CI runs ESLint and the frontend build.
- GitHub CI runs `deno check` against the nine AI Edge Functions and the administrator resource-control Edge Function.
- GitHub CI runs `tests/resource-usage-security.mjs` using an isolated PGlite PostgreSQL instance. It applies migrations 0007–0009 and checks RLS, AI reservations, global disable, storage caps, signed-upload reconciliation and role visibility.
- These isolated checks are not a substitute for a staging test against the actual Lovable Cloud schema and Storage API.

## Application verification

- Exercise all nine AI Edge Functions: `analyze-goal-portfolio`, `analyze-goals`, `clarify-goal`, `draft-program-form`, `generate-time-plan`, `generate-week-plan`, `goals-guide`, `refine-goals`, and `replan-execution`.
- Confirm invalid request bodies do not reserve quota; successful requests finalize one ledger event; explicit gateway errors release reservations.
- Confirm a participant sees only their own usage and storage balance.
- Confirm an admin can view platform usage, update defaults, set and remove a participant override, and operate the global AI kill switch.
- Confirm a non-admin receives 403 from `admin-resource-usage`.

## Rollout guardrails

- CI lint/build success does not validate SQL migrations or Edge Function runtime behavior.
- Keep PR #136 in draft until staging checks pass.
- Do not apply production DDL, deploy Edge Functions, or change production limits as part of this PR verification.
- Preserve usage ledger data during rollback. If the storage trigger must be disabled, remove only the trigger first; do not drop usage tables or functions containing recorded history without a separate approved data-retention plan.
