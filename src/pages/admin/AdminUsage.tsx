import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Activity, ArrowLeft, Database, Loader2, RefreshCw, Sparkles, Users } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

type StorageBalance = { user_id: string; bytes_used: number };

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
  // Policy rows are introduced by migration 0007 and are not in the generated client types yet.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [limits, setLimits] = useState<any>(null);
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
      const [usage, policy, storage] = await Promise.all([
        client.from("resource_usage_events")
          .select("id,user_id,event_type,feature_key,total_tokens,estimated_cost_usd,bytes_delta,outcome,created_at")
          .gte("created_at", monthStart)
          .order("created_at", { ascending: false })
          .limit(1000),
        client.from("resource_usage_policy").select("*").eq("policy_key", "default").maybeSingle(),
        client.from("resource_usage_storage_balances").select("user_id,bytes_used"),
      ]);
      if (usage.error) throw usage.error;
      if (policy.error) throw policy.error;
      if (storage.error) throw storage.error;
      setEvents(usage.data ?? []);
      setLimits(policy.data);
      setStorageBalances(storage.data ?? []);
    } catch (err) {
      console.error("Could not load admin resource usage", err);
      setError("Platform usage could not be loaded. Confirm the resource-usage migration is applied and your admin access is active.");
    } finally {
      setLoading(false);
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
