import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { z } from "npm:zod@3";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const PolicySchema = z.object({
  ai_enabled: z.boolean().optional(),
  monthly_ai_requests: z.number().int().min(0).max(1000000).optional(),
  monthly_ai_tokens: z.number().int().min(0).max(1000000000).optional(),
  monthly_ai_cost_usd: z.number().min(0).max(100000).optional(),
  monthly_storage_bytes: z.number().int().min(0).max(100000000000).optional(),
  warning_percent: z.number().int().min(1).max(100).optional(),
  hard_limit_enabled: z.boolean().optional(),
}).strict();

const OverrideSchema = z.object({
  user_id: z.string().uuid(),
  ai_enabled: z.boolean().nullable().optional(),
  monthly_ai_requests: z.number().int().min(0).max(1000000).nullable().optional(),
  monthly_ai_tokens: z.number().int().min(0).max(1000000000).nullable().optional(),
  monthly_ai_cost_usd: z.number().min(0).max(100000).nullable().optional(),
  monthly_storage_bytes: z.number().int().min(0).max(100000000000).nullable().optional(),
  hard_limit_enabled: z.boolean().nullable().optional(),
  note: z.string().max(500).optional(),
}).strict();

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Authentication required" }, 401);

    const url = Deno.env.get("SUPABASE_URL") ?? "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    if (!url || !anonKey || !serviceKey) throw new Error("Admin resource controls are not configured");

    const userClient = createClient(url, anonKey, { global: { headers: { Authorization: authHeader } } });
    const { data: { user }, error: authError } = await userClient.auth.getUser();
    if (authError || !user) return json({ error: "Unauthorized" }, 401);

    const { data: isAdmin, error: roleError } = await userClient.rpc("has_role", {
      _user_id: user.id,
      _role: "admin",
    });
    if (roleError || !isAdmin) return json({ error: "Administrator access is required" }, 403);

    const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

    const rawBody = req.method === "POST" ? await req.text() : "";
    if (req.method === "GET" || !rawBody.trim()) {
      const [{ data: policy, error: policyError }, { data: overrides, error: overridesError }] = await Promise.all([
        admin.from("resource_usage_policy").select("*").eq("policy_key", "default").single(),
        admin.from("resource_usage_user_overrides").select("*").order("updated_at", { ascending: false }).limit(500),
      ]);
      if (policyError || overridesError) throw new Error("Could not load resource usage controls");
      return json({ policy, overrides });
    }

    if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }

    if (body?.action === "update_policy") {
      const parsed = PolicySchema.safeParse(body.policy);
      if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) {
        return json({ error: "Invalid platform resource policy" }, 400);
      }
      const { data, error } = await admin.from("resource_usage_policy")
        .update({ ...parsed.data, updated_at: new Date().toISOString() })
        .eq("policy_key", "default")
        .select("*")
        .single();
      if (error) throw new Error("Could not update platform resource policy");
      return json({ policy: data });
    }

    if (body?.action === "upsert_override") {
      const parsed = OverrideSchema.safeParse(body.override);
      if (!parsed.success) return json({ error: "Invalid participant override" }, 400);
      const { user_id, ...fields } = parsed.data;
      if (Object.keys(fields).length === 0) return json({ error: "Provide at least one override field" }, 400);
      const { data, error } = await admin.from("resource_usage_user_overrides")
        .upsert({ user_id, ...fields, updated_at: new Date().toISOString() }, { onConflict: "user_id" })
        .select("*")
        .single();
      if (error) throw new Error("Could not save participant override");
      return json({ override: data });
    }

    if (body?.action === "delete_override") {
      const userId = z.string().uuid().safeParse(body.user_id);
      if (!userId.success) return json({ error: "A valid participant user ID is required" }, 400);
      const { error } = await admin.from("resource_usage_user_overrides").delete().eq("user_id", userId.data);
      if (error) throw new Error("Could not remove participant override");
      return json({ success: true });
    }

    return json({ error: "Unknown resource control action" }, 400);
  } catch (error) {
    console.error("Admin resource usage error:", error);
    return json({ error: error instanceof Error ? error.message : "Resource controls failed" }, 500);
  }
});
