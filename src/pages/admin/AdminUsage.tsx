import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Activity, ArrowLeft, Database, Loader2, RefreshCw, Save, ShieldCheck, Sparkles, Users } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

type StorageBalance = { user_id: string; bytes_used: number };
type UsagePolicy = {
  ai_enabled: boolean;
  hard_limit_enabled: boolean;
  monthly_ai_requests: number;
  monthly_ai_tokens: number;
  monthly_ai_cost_usd: number;
  monthly_storage_bytes: number;
  warning_percent: number;
};
type UsageOverride = {
  user_id: string;
  ai_enabled: boolean | null;
  monthly_ai_requests: number | null;
  monthly_ai_tokens: number | null;
  monthly_ai_cost_usd: number | null;
  monthly_storage_bytes: number | null;
  hard_limit_enabled: boolean | null;
  note: string;
};

type UsageEvent = {
  id: string;
  user_id: string;
  event_type: string;
  feature_key: string;
  total_tokens: number;
  estimated_cost_usd: number;
  bytes_delta: number;
  outcome: string;
  created_at: string;
};

const AdminUsage = () => {
  const [events, setEvents] = useState<UsageEvent[]>([]);
  const [storageBalances, setStorageBalances] = useState<StorageBalance[]>([]);
  const [limits, setLimits] = useState<UsagePolicy | null>(null);
  const [overrides, setOverrides] = useState<UsageOverride[]>([]);
  const [policyDraft, setPolicyDraft] = useState<UsagePolicy>({
    ai_enabled: true, hard_limit_enabled: true, monthly_ai_requests: 120,
    monthly_ai_tokens: 300000, monthly_ai_cost_usd: 2, monthly_storage_bytes: 104857600, warning_percent: 80,
  });
  const [overrideUserId, setOverrideUserId] = useState("");
  const [overrideAiEnabled, setOverrideAiEnabled] = useState("inherit");
  const [overrideRequests, setOverrideRequests] = useState("");
  const [overrideTokens, setOverrideTokens] = useState("");
  const [overrideCost, setOverrideCost] = useState("");
  const [overrideHardLimit, setOverrideHardLimit] = useState("inherit");
  const [overrideStorage, setOverrideStorage] = useState("");
  const [saving, setSaving] = useState(false);
  const [controlMessage, setControlMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const monthStart = useMemo(() => {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  }, []);

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const client = supabase as any;
      const [usage, controls, storage] = await Promise.all([
        client.from("resource_usage_events")
          .select("id,user_id,event_type,feature_key,total_tokens,estimated_cost_usd,bytes_delta,outcome,created_at")
          .gte("created_at", monthStart)
          .order("created_at", { ascending: false })
          .limit(1000),
        supabase.functions.invoke("admin-resource-usage"),
        client.from("resource_usage_storage_balances").select("user_id,bytes_used"),
      ]);
      if (usage.error) throw usage.error;
      if (controls.error) throw controls.error;
      if (storage.error) throw storage.error;
      setEvents(usage.data ?? []);
      setLimits(controls.data?.policy ?? null);
      setOverrides(controls.data?.overrides ?? []);
      if (controls.data?.policy) {
        const saved = controls.data.policy;
        setPolicyDraft({
          ai_enabled: Boolean(saved.ai_enabled),
          hard_limit_enabled: Boolean(saved.hard_limit_enabled),
          monthly_ai_requests: Number(saved.monthly_ai_requests ?? 120),
          monthly_ai_tokens: Number(saved.monthly_ai_tokens ?? 300000),
          monthly_ai_cost_usd: Number(saved.monthly_ai_cost_usd ?? 2),
          monthly_storage_bytes: Number(saved.monthly_storage_bytes ?? 104857600),
          warning_percent: Number(saved.warning_percent ?? 80),
        });
      }
      setStorageBalances(storage.data ?? []);
    } catch (err) {
      console.error("Could not load admin resource usage", err);
      setError("Platform usage could not be loaded. Confirm the resource-usage migration is applied and your admin access is active.");
    } finally {
      setLoading(false);
    }
  };

  const savePolicy = async () => {
    setSaving(true);
    setControlMessage("");
    try {
      const { error } = await supabase.functions.invoke("admin-resource-usage", {
        body: { action: "update_policy", policy: policyDraft },
      });
      if (error) throw error;
      setControlMessage("Platform limits saved.");
      await load();
    } catch (err) {
      console.error("Could not save resource policy", err);
      setControlMessage("Could not save platform limits. Check the function deployment and admin access.");
    } finally {
      setSaving(false);
    }
  };

  const saveOverride = async () => {
    setSaving(true);
    setControlMessage("");
    try {
      const override = {
        user_id: overrideUserId.trim(),
        ai_enabled: overrideAiEnabled === "inherit" ? null : overrideAiEnabled === "enabled",
        monthly_ai_requests: overrideRequests.trim() ? Number(overrideRequests) : null,
        monthly_ai_tokens: overrideTokens.trim() ? Number(overrideTokens) : null,
        monthly_ai_cost_usd: overrideCost.trim() ? Number(overrideCost) : null,
        hard_limit_enabled: overrideHardLimit === "inherit" ? null : overrideHardLimit === "enabled",
        monthly_storage_bytes: overrideStorage.trim() ? Number(overrideStorage) : null,
        note: "Updated from the admin resource controls",
      };
      const { error } = await supabase.functions.invoke("admin-resource-usage", {
        body: { action: "upsert_override", override },
      });
      if (error) throw error;
      setControlMessage("Participant override saved.");
      setOverrideUserId("");
      setOverrideRequests("");
      setOverrideTokens("");
      setOverrideCost("");
      setOverrideHardLimit("inherit");
      setOverrideStorage("");
      setOverrideAiEnabled("inherit");
      await load();
    } catch (err) {
      console.error("Could not save participant override", err);
      setControlMessage("Could not save override. Confirm the participant ID and admin access.");
    } finally {
      setSaving(false);
    }
  };

  const deleteOverride = async (userId: string) => {
    setSaving(true);
    setControlMessage("");
    try {
      const { error } = await supabase.functions.invoke("admin-resource-usage", {
        body: { action: "delete_override", user_id: userId },
      });
      if (error) throw error;
      setControlMessage("Participant override removed.");
      await load();
    } catch (err) {
      console.error("Could not remove participant override", err);
      setControlMessage("Could not remove participant override.");
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => { void load(); }, []);

  const ai = events.filter((event) => event.event_type === "ai_request");
  const storage = events.filter((event) => event.event_type.startsWith("storage_"));
  const users = new Set(events.map((event) => event.user_id));
  const tokens = ai.reduce((sum, event) => sum + Number(event.total_tokens ?? 0), 0);
  const cost = ai.reduce((sum, event) => sum + Number(event.estimated_cost_usd ?? 0), 0);
  const bytes = storage.reduce((sum, event) => sum + Number(event.bytes_delta ?? 0), 0);
  const currentStorageBytes = storageBalances.reduce((sum, balance) => sum + Number(balance.bytes_used ?? 0), 0);
  const features = Object.entries(ai.reduce<Record<string, { requests: number; tokens: number }>>((acc, event) => {
    const key = event.feature_key || "unknown";
    acc[key] ??= { requests: 0, tokens: 0 };
    acc[key].requests += 1;
    acc[key].tokens += Number(event.total_tokens ?? 0);
    return acc;
  }, {})).sort((a, b) => b[1].requests - a[1].requests);

  return (
    <div className="min-h-screen pt-24 pb-14 font-poppins">
      <div className="container mx-auto max-w-6xl px-4 space-y-6">
        <div className="flex items-center justify-between gap-3">
          <Button asChild variant="ghost" size="sm"><Link to="/admin"><ArrowLeft className="mr-2 h-4 w-4" />Admin dashboard</Link></Button>
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}><RefreshCw className={`mr-2 h-4 w-4 ${loading ? "animate-spin" : ""}`} />Refresh</Button>
        </div>
        <div><p className="text-sm font-semibold uppercase tracking-wider text-primary">Platform operations</p><h1 className="text-3xl font-bold">Resource & AI Usage</h1><p className="text-muted-foreground mt-1">Participant-attributed resource activity for the current month. Infrastructure totals remain separate.</p></div>
        {loading ? <div className="flex justify-center py-16"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div> : error ? <Card><CardContent className="py-8 text-center text-muted-foreground">{error}</CardContent></Card> : (
          <>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <Card><CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><Users className="h-4 w-4" />Active participants</CardTitle></CardHeader><CardContent><p className="text-3xl font-bold tabular-nums">{users.size}</p></CardContent></Card>
              <Card><CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><Sparkles className="h-4 w-4" />AI requests</CardTitle></CardHeader><CardContent><p className="text-3xl font-bold tabular-nums">{ai.length}</p><p className="text-xs text-muted-foreground mt-1">Default cap: {limits?.monthly_ai_requests ?? "—"} per participant</p></CardContent></Card>
              <Card><CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><Activity className="h-4 w-4" />Tokens recorded</CardTitle></CardHeader><CardContent><p className="text-3xl font-bold tabular-nums">{tokens.toLocaleString()}</p><p className="text-xs text-muted-foreground mt-1">Default cap: {Number(limits?.monthly_ai_tokens ?? 0).toLocaleString()} per participant</p></CardContent></Card>
              <Card><CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><Database className="h-4 w-4" />Current participant storage</CardTitle></CardHeader><CardContent><p className="text-3xl font-bold tabular-nums">{currentStorageBytes.toLocaleString()} B</p><p className="text-xs text-muted-foreground mt-1">{storageBalances.length} participants · {bytes.toLocaleString()} B net change this month</p><p className="text-xs text-muted-foreground mt-1">Default cap: {Number(limits?.monthly_storage_bytes ?? 104857600).toLocaleString()} B per participant</p></CardContent></Card>
            </div>
            <Card>
              <CardHeader><CardTitle className="flex items-center gap-2"><ShieldCheck className="h-5 w-5" />Platform resource controls</CardTitle><p className="text-sm text-muted-foreground">Changes are saved through an administrator-only server function. The global AI switch overrides participant-level AI exceptions.</p><p className="text-xs text-muted-foreground">AI cost caps are only enforceable when reliable provider cost data is captured; request and token caps remain the dependable usage controls.</p></CardHeader>
              <CardContent className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={policyDraft.ai_enabled} onChange={(e) => setPolicyDraft((p) => ({ ...p, ai_enabled: e.target.checked }))} />AI enabled platform-wide</label>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={policyDraft.hard_limit_enabled} onChange={(e) => setPolicyDraft((p) => ({ ...p, hard_limit_enabled: e.target.checked }))} />Enforce hard limits</label>
                  <label className="text-sm">Monthly AI request limit<input className="mt-1 w-full rounded-md border bg-background px-3 py-2" type="number" min="0" value={policyDraft.monthly_ai_requests} onChange={(e) => setPolicyDraft((p) => ({ ...p, monthly_ai_requests: Number(e.target.value) }))} /></label>
                  <label className="text-sm">Monthly AI token limit<input className="mt-1 w-full rounded-md border bg-background px-3 py-2" type="number" min="0" value={policyDraft.monthly_ai_tokens} onChange={(e) => setPolicyDraft((p) => ({ ...p, monthly_ai_tokens: Number(e.target.value) }))} /></label>
                  <label className="text-sm">Monthly AI cost limit (USD)<input className="mt-1 w-full rounded-md border bg-background px-3 py-2" type="number" min="0" step="0.01" value={policyDraft.monthly_ai_cost_usd} onChange={(e) => setPolicyDraft((p) => ({ ...p, monthly_ai_cost_usd: Number(e.target.value) }))} /></label>
                  <label className="text-sm">Per-participant storage cap (bytes)<input className="mt-1 w-full rounded-md border bg-background px-3 py-2" type="number" min="0" value={policyDraft.monthly_storage_bytes} onChange={(e) => setPolicyDraft((p) => ({ ...p, monthly_storage_bytes: Number(e.target.value) }))} /></label>
                  <label className="text-sm">Warning threshold (%)<input className="mt-1 w-full rounded-md border bg-background px-3 py-2" type="number" min="1" max="100" value={policyDraft.warning_percent} onChange={(e) => setPolicyDraft((p) => ({ ...p, warning_percent: Number(e.target.value) }))} /></label>
                </div>
                <Button onClick={() => void savePolicy()} disabled={saving}><Save className="mr-2 h-4 w-4" />Save platform limits</Button>
                <div className="border-t pt-4 space-y-3">
                  <h3 className="font-semibold">Participant override</h3>
                  <p className="text-xs text-muted-foreground">Use the participant's Supabase user ID. Leave a numeric field blank to inherit the platform default; choose Inherit to remove an AI enabled/disabled override.</p>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    <label className="text-sm sm:col-span-2">Participant user ID<input className="mt-1 w-full rounded-md border bg-background px-3 py-2" value={overrideUserId} onChange={(e) => setOverrideUserId(e.target.value)} placeholder="UUID" /></label>
                    <label className="text-sm">AI access<select className="mt-1 w-full rounded-md border bg-background px-3 py-2" value={overrideAiEnabled} onChange={(e) => setOverrideAiEnabled(e.target.value)}><option value="inherit">Inherit platform</option><option value="enabled">Enable for participant</option><option value="disabled">Disable for participant</option></select></label>
                    <label className="text-sm">Monthly requests<input className="mt-1 w-full rounded-md border bg-background px-3 py-2" type="number" min="0" value={overrideRequests} onChange={(e) => setOverrideRequests(e.target.value)} placeholder="Default" /></label>
                    <label className="text-sm">Monthly tokens<input className="mt-1 w-full rounded-md border bg-background px-3 py-2" type="number" min="0" value={overrideTokens} onChange={(e) => setOverrideTokens(e.target.value)} placeholder="Default" /></label>
                    <label className="text-sm">Monthly cost cap (USD)<input className="mt-1 w-full rounded-md border bg-background px-3 py-2" type="number" min="0" step="0.01" value={overrideCost} onChange={(e) => setOverrideCost(e.target.value)} placeholder="Default" /></label>
                    <label className="text-sm">Hard limits<select className="mt-1 w-full rounded-md border bg-background px-3 py-2" value={overrideHardLimit} onChange={(e) => setOverrideHardLimit(e.target.value)}><option value="inherit">Inherit platform</option><option value="enabled">Enforce</option><option value="disabled">Exempt participant</option></select></label>
                    <label className="text-sm">Storage cap (bytes)<input className="mt-1 w-full rounded-md border bg-background px-3 py-2" type="number" min="0" value={overrideStorage} onChange={(e) => setOverrideStorage(e.target.value)} placeholder="Default" /></label>
                  </div>
                  <Button variant="outline" onClick={() => void saveOverride()} disabled={saving || !overrideUserId.trim()}>Save participant override</Button>
                </div>
                {controlMessage && <p className="text-sm text-muted-foreground" role="status">{controlMessage}</p>}
                <div className="space-y-2">
                  <h3 className="font-semibold text-sm">Existing overrides ({overrides.length})</h3>
                  {overrides.length === 0 ? <p className="text-xs text-muted-foreground">No participant overrides configured.</p> : overrides.map((item) => <div key={item.user_id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-xs"><div><p className="font-medium">{item.user_id}</p><p className="text-muted-foreground">AI: {item.ai_enabled === null ? "Inherit" : item.ai_enabled ? "Enabled" : "Disabled"} · Requests: {item.monthly_ai_requests ?? "Default"} · Tokens: {item.monthly_ai_tokens ?? "Default"} · Cost: {item.monthly_ai_cost_usd ?? "Default"} USD · Storage: {item.monthly_storage_bytes ?? "Default"} bytes · Hard limits: {item.hard_limit_enabled === null ? "Inherit" : item.hard_limit_enabled ? "On" : "Off"}</p></div><Button size="sm" variant="ghost" disabled={saving} onClick={() => void deleteOverride(item.user_id)}>Remove</Button></div>)}
                </div>
              </CardContent>
            </Card>
            <Card><CardHeader><CardTitle>AI usage by feature</CardTitle></CardHeader><CardContent>
              {features.length === 0 ? <p className="text-sm text-muted-foreground">No AI usage has been recorded this month.</p> : <div className="space-y-3">{features.map(([key, value]) => <div key={key} className="flex items-center justify-between gap-3 border-b border-border pb-3 last:border-0"><div><p className="font-medium">{key.replaceAll("-", " ")}</p><p className="text-xs text-muted-foreground">{value.tokens.toLocaleString()} tokens</p></div><Badge variant="secondary">{value.requests} requests</Badge></div>)}</div>}
            </CardContent></Card>
            <Card><CardHeader><CardTitle>Recent participant activity</CardTitle></CardHeader><CardContent>
              {events.length === 0 ? <p className="text-sm text-muted-foreground">No resource events recorded this month.</p> : <div className="space-y-3">{events.slice(0,50).map((event) => <div key={event.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3 last:border-0"><div><p className="text-sm font-medium">{event.feature_key.replaceAll("-", " ")}</p><p className="text-xs text-muted-foreground">Participant {event.user_id.slice(0,8)}… · {new Date(event.created_at).toLocaleString()}</p></div><div className="flex items-center gap-2"><Badge variant={event.outcome === "success" ? "secondary" : "outline"}>{event.outcome}</Badge><span className="text-xs text-muted-foreground">{Number(event.total_tokens ?? 0).toLocaleString()} tokens</span></div></div>)}</div>}
            </CardContent></Card>
            <p className="text-xs text-muted-foreground">This view currently reports events recorded by the application and is capped at the latest 1,000 rows for the selected month. It does not replace Lovable Cloud's infrastructure billing and storage metrics.</p>
          </>
        )}
      </div>
    </div>
  );
};

export default AdminUsage;
