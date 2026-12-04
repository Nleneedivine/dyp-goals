import { supabase } from "@/integrations/supabase/client";

export type CurrentGoalEnrollment = {
  id: string;
  cohortId: string;
  cohortName: string;
  cohortYear: number;
  status: string;
};

export type EnrollmentCandidate = {
  id: string;
  status: string;
  source_submission_id: string | null;
  registered_at: string;
  accessAllowed: boolean;
  hasSubmission: boolean;
};

/**
 * Deterministic canonical enrollment selection among a user's rows in one cohort.
 * Precedence (mirrors public.goals_enrollment_selection_tier on the server):
 *   1. application-backed rows that are access-allowed (admitted; admission
 *      requires verified payment or approved sponsorship)
 *   2. grandfathered legacy rows without a source submission
 * Rows that are not access-allowed (rejected / awaiting funding / awaiting admission)
 * are never selected. Ties go to the earliest registration so a later duplicate
 * never overrides the original admitted application.
 */
export function pickCanonicalEnrollment(
  candidates: EnrollmentCandidate[],
): EnrollmentCandidate | null {
  const eligible = candidates.filter((c) => c.accessAllowed);
  if (!eligible.length) return null;
  const rank = (c: EnrollmentCandidate) => (c.hasSubmission ? 1 : 2);
  return [...eligible].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      a.registered_at.localeCompare(b.registered_at) ||
      a.id.localeCompare(b.id),
  )[0];
}

export async function getCurrentGoalEnrollment(
  userId: string,
): Promise<CurrentGoalEnrollment | null> {
  const { data: cohort, error: cohortError } = await supabase
    .from("program_cohorts")
    .select("id,name,cohort_year")
    .eq("program_key", "goals")
    .eq("is_current", true)
    .maybeSingle();

  if (cohortError || !cohort) return null;

  // A participant may own several rows in the same cohort (duplicate applications),
  // so never use .maybeSingle() here. Resolve the canonical enrollment instead.
  const { data: rows, error: enrollmentError } = await supabase
    .from("program_enrollments")
    .select("id,status,source_submission_id,registered_at")
    .eq("cohort_id", cohort.id)
    .eq("user_id", userId)
    .in("status", ["active", "completed"]);

  if (enrollmentError || !rows?.length) return null;

  const candidates: EnrollmentCandidate[] = await Promise.all(
    rows.map(async (row) => {
      // Historical enrollments have no source submission and remain grandfathered.
      if (!row.source_submission_id) {
        return { ...row, accessAllowed: true, hasSubmission: false };
      }
      // New applications must pass the separate admission decision; rejected and
      // pending applications return false and can never be selected.
      const accessResult = await supabase.rpc(
        "program_application_access_allowed" as never,
        { p_submission_id: row.source_submission_id } as never,
      ) as unknown as { data: boolean | null; error: { message: string } | null };
      return {
        ...row,
        accessAllowed: !accessResult.error && accessResult.data === true,
        hasSubmission: true,
      };
    }),
  );

  const enrollment = pickCanonicalEnrollment(candidates);
  if (!enrollment) return null;

  return {
    id: enrollment.id,
    cohortId: cohort.id,
    cohortName: cohort.name,
    cohortYear: cohort.cohort_year,
    status: enrollment.status,
  };
}

export function weeklyReviewBelongsToGoalIds(
  summary: unknown,
  goalIds: Set<string>,
) {
  if (!goalIds.size) return false;
  if (!Array.isArray(summary)) return false;

  return summary.some((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    const goalId = (item as Record<string, unknown>).goalId;
    return typeof goalId === "string" && goalIds.has(goalId);
  });
}
