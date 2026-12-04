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
  selectionTier: number | null;
};

/**
 * Deterministic canonical enrollment selection among a user's GOALS rows.
 * The database helper is the single source of truth for funding/admission
 * precedence: funded applications first, grandfathered active legacy rows
 * next, then admitted-but-unfunded rows. Rejected and pending-funding records
 * return a null tier and are never selected.
 */
export function pickCanonicalEnrollment(
  candidates: EnrollmentCandidate[],
): EnrollmentCandidate | null {
  const eligible = candidates.filter(
    (candidate) => candidate.selectionTier !== null,
  );
  if (!eligible.length) return null;
  return [...eligible].sort(
    (a, b) =>
      (a.selectionTier as number) - (b.selectionTier as number) ||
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
      // Keep selection policy in one database function so the dashboard and
      // Journey/goal resolver cannot disagree about which duplicate is primary.
      const tierResult = await supabase.rpc(
        "goals_enrollment_selection_tier" as never,
        { p_enrollment_id: row.id } as never,
      ) as unknown as { data: number | null; error: { message: string } | null };
      return {
        ...row,
        selectionTier: tierResult.error ? null : tierResult.data,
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
