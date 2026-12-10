import { createClient } from "npm:@supabase/supabase-js@2";

type UsageDecision = {
  allowed: boolean;
  reason?: "ai_disabled" | "monthly_request_limit" | "monthly_token_limit" | "monthly_cost_limit";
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

export async function checkAiUsageAllowance(userId: string): Promise<UsageDecision> {
  const admin = serviceClient();
  const [{ data: policy, error: policyError }, { data: override, error: overrideError }] = await Promise.all([
    admin.from("resource_usage_policy").select("*").eq("policy_key", "default").maybeSingle(),
    admin.from("resource_usage_user_overrides").select("*").eq("user_id", userId).maybeSingle(),
  ]);
  if (policyError || overrideError) {
    console.error("Usage policy lookup failed", policyError ?? overrideError);
    throw new Error("Usage controls are temporarily unavailable");
  }

  const effective = {
    aiEnabled: override?.ai_enabled ?? policy?.ai_enabled ?? true,
    requestsLimit: Number(override?.monthly_ai_requests ?? policy?.monthly_ai_requests ?? 120),
    tokensLimit: Number(override?.monthly_ai_tokens ?? policy?.monthly_ai_tokens ?? 300000),
    costLimit: Number(override?.monthly_ai_cost_usd ?? policy?.monthly_ai_cost_usd ?? 2),
    hardLimit: override?.hard_limit_enabled ?? policy?.hard_limit_enabled ?? true,
    warningPercent: Number(policy?.warning_percent ?? 80),
  };

  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const { data: events, error: eventsError } = await admin
    .from("resource_usage_events")
    .select("input_tokens,output_tokens,total_tokens,estimated_cost_usd")
    .eq("user_id", userId)
    .eq("event_type", "ai_request")
    .gte("created_at", monthStart);
  if (eventsError) {
    console.error("Usage history lookup failed", eventsError);
    throw new Error("Usage controls are temporarily unavailable");
  }

  const rows = events ?? [];
  const requestsUsed = rows.length;
  const tokensUsed = rows.reduce((sum, row) => sum + Number(row.total_tokens ?? 0), 0);
  const costUsed = rows.reduce((sum, row) => sum + Number(row.estimated_cost_usd ?? 0), 0);
  const base = {
    requestsUsed, requestsLimit: effective.requestsLimit,
    tokensUsed, tokensLimit: effective.tokensLimit,
    costUsed, costLimit: effective.costLimit,
    warningPercent: effective.warningPercent,
  };

  if (!effective.aiEnabled) return { ...base, allowed: false, reason: "ai_disabled" };
  if (effective.hardLimit && requestsUsed >= effective.requestsLimit) {
    return { ...base, allowed: false, reason: "monthly_request_limit" };
  }
  if (effective.hardLimit && tokensUsed >= effective.tokensLimit) {
    return { ...base, allowed: false, reason: "monthly_token_limit" };
  }
  if (effective.hardLimit && costUsed >= effective.costLimit) {
    return { ...base, allowed: false, reason: "monthly_cost_limit" };
  }
  return { ...base, allowed: true };
}

export async function recordAiUsage(input: {
  userId: string;
  featureKey: string;
  provider?: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  estimatedCostUsd?: number;
  durationMs?: number;
  outcome?: "success" | "error" | "blocked";
}) {
  const admin = serviceClient();
  const inputTokens = Math.max(0, Math.floor(input.inputTokens ?? 0));
  const outputTokens = Math.max(0, Math.floor(input.outputTokens ?? 0));
  const totalTokens = Math.max(0, Math.floor(input.totalTokens ?? inputTokens + outputTokens));
  const { error } = await admin.from("resource_usage_events").insert({
    user_id: input.userId,
    event_type: "ai_request",
    feature_key: input.featureKey,
    provider: input.provider ?? "lovable",
    model: input.model ?? null,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    total_tokens: totalTokens,
    estimated_cost_usd: Math.max(0, input.estimatedCostUsd ?? 0),
    duration_ms: input.durationMs == null ? null : Math.max(0, Math.floor(input.durationMs)),
    outcome: input.outcome ?? "success",
  });
  if (error) {
    console.error("Could not record AI usage", error);
    throw new Error("Could not record AI usage");
  }
}
