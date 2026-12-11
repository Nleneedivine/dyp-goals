import { createClient } from "npm:@supabase/supabase-js@2";

type UsageDecision = {
  allowed: boolean;
  reason?: "ai_disabled" | "monthly_request_limit" | "monthly_token_limit" | "monthly_cost_limit";
  reservationId?: string;
  requestsUsed: number;
  requestsLimit: number;
  tokensUsed: number;
  tokensLimit: number;
  costUsed: number;
  costLimit: number;
  warningPercent: number;
};

function serviceClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Usage metering service credentials are not configured");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/**
 * Atomically reserves one request and a conservative token budget in Postgres.
 * The reservation is serialized per participant/month by the database RPC.
 */
export async function checkAiUsageAllowance(userId: string, featureKey = "unknown"): Promise<UsageDecision> {
  const admin = serviceClient();
  const { data, error } = await admin.rpc("reserve_ai_usage", {
    p_user_id: userId,
    p_feature_key: featureKey,
    p_reserved_tokens: 12000,
  });
  if (error || !data) {
    console.error("Atomic AI usage reservation failed", error);
    throw new Error("Usage controls are temporarily unavailable");
  }

  return {
    allowed: Boolean(data.allowed),
    reason: data.reason,
    reservationId: data.reservationId,
    requestsUsed: Number(data.requestsUsed ?? 0),
    requestsLimit: Number(data.requestsLimit ?? 120),
    tokensUsed: Number(data.tokensUsed ?? 0),
    tokensLimit: Number(data.tokensLimit ?? 300000),
    costUsed: Number(data.costUsed ?? 0),
    costLimit: Number(data.costLimit ?? 2),
    warningPercent: Number(data.warningPercent ?? 80),
  };
}

export async function recordAiUsage(input: {
  reservationId: string;
  featureKey?: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  estimatedCostUsd?: number;
  durationMs?: number;
  provider?: string;
  model?: string;
  outcome?: "success" | "error" | "blocked";
}) {
  if (!input.reservationId) throw new Error("AI usage reservation is required");
  const admin = serviceClient();
  const inputTokens = Math.max(0, Math.floor(input.inputTokens ?? 0));
  const outputTokens = Math.max(0, Math.floor(input.outputTokens ?? 0));
  const reportedTotal = Math.max(0, Math.floor(input.totalTokens ?? 0));
  const totalTokens = reportedTotal > 0 ? reportedTotal : inputTokens + outputTokens;
  const { error } = await admin.rpc("finalize_ai_usage", {
    p_reservation_id: input.reservationId,
    p_input_tokens: inputTokens,
    p_output_tokens: outputTokens,
    p_total_tokens: totalTokens,
    p_estimated_cost_usd: Math.max(0, input.estimatedCostUsd ?? 0),
    p_duration_ms: input.durationMs == null ? null : Math.max(0, Math.floor(input.durationMs)),
    p_provider: input.provider ?? "lovable",
    p_model: input.model ?? null,
    p_outcome: input.outcome ?? "success",
  });
  if (error) {
    console.error("Could not finalize AI usage reservation", error);
    throw new Error("Could not record AI usage");
  }
}

/** Release a reservation when the AI gateway explicitly rejects the request. */
export async function releaseAiUsageReservation(reservationId?: string) {
  if (!reservationId) return;
  const admin = serviceClient();
  const { error } = await admin.rpc("release_ai_usage_reservation", {
    p_reservation_id: reservationId,
  });
  if (error) console.error("Could not release AI usage reservation", error);
}
