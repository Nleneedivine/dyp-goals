import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, Activity, Coins, Database, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { Ui2PageHeader } from "@/components/Ui2PageHeader";
import { useUiMode } from "@/components/UiModeProvider";

type UsageEvent = {
  id: string;
  event_type: string;
  feature_key: string;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
  bytes_delta: number;
  outcome: string;
  created_at: string;
};

type UsagePolicy = {
  monthly_ai_requests: number;
  monthly_ai_tokens: number;
  monthly_ai_cost_usd: number;
  monthly_storage_bytes: number;
  warning_percent: number;
  ai_enabled: boolean;
};

const Usage = () => {
  const { isUi2 } = useUiMode();
  const [events, setEvents] = useState<UsageEvent[]>([]);
  const [policy, setPolicy] = useState<UsagePolicy | null>(null);
  const [storageBytes, setStorageBytes] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const monthStart = useMemo(() => {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  }, []);

  const loadUsage = async () => {
    setLoading(true);
    setError("");
    try {
      // The resource metering tables are introduced by migrations 0007–0009; generated client types predate them.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const client = supabase as any;
      const [eventsResult, policyResult, storageResult] = await Promise.all([
        client.from("resource_usage_events")
          .select("id,event_type,feature_key,input_tokens,output_tokens,total_tokens,estimated_cost_usd,bytes_delta,outcome,created_at")
          .gte("created_at", monthStart)
          .order("created_at", { ascending: false })
          .limit(1000),
        client.from("resource_usage_policy")
          .select("monthly_ai_requests,monthly_ai_tokens,monthly_ai_cost_usd,monthly_storage_bytes,warning_percent,ai_enabled")
          .eq("policy_key", "default")
          .maybeSingle(),
        client.from("resource_usage_storage_balances").select("bytes_used").maybeSingle(),
      ]);
      if (eventsResult.error) throw eventsResult.error;
      if (policyResult.error) throw policyResult.error;
      if (storageResult.error) throw storageResult.error;
      setEvents(eventsResult.data ?? []);
      setPolicy(policyResult.data ?? null);
      setStorageBytes(Number(storageResult.data?.bytes_used ?? 0));
    } catch (err) {
      console.error("Could not load resource usage", err);
      setError("Usage information is not available yet. It will appear after resource metering is enabled.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void loadUsage(); }, []);

  const aiEvents = events.filter((event) => event.event_type === "ai_request");
  const storageEvents = events.filter((event) => event.event_type.startsWith("storage_"));
  const requestCount = aiEvents.length;
  const tokenCount = aiEvents.reduce((sum, event) => sum + Number(event.total_tokens ?? 0), 0);
  const cost = aiEvents.reduce((sum, event) => sum + Number(event.estimated_cost_usd ?? 0), 0);
  const bytes = storageEvents.reduce((sum, event) => sum + Number(event.bytes_delta ?? 0), 0);
  const storageLimit = Number(policy?.monthly_storage_bytes ?? 104857600);
  const storagePercent = storageLimit > 0 ? Math.min(100, storageBytes / storageLimit * 100) : 100;
  const requestLimit = Number(policy?.monthly_ai_requests ?? 120);
  const tokenLimit = Number(policy?.monthly_ai_tokens ?? 300000);
  const requestPercent = requestLimit > 0 ? Math.min(100, requestCount / requestLimit * 100) : 100;
  const tokenPercent = tokenLimit > 0 ? Math.min(100, tokenCount / tokenLimit * 100) : 100;
  const warningPercent = Number(policy?.warning_percent ?? 80);
  const nearingLimit = requestPercent >= warningPercent || tokenPercent >= warningPercent || storagePercent >= warningPercent;
  const fmt = (value: number) => new Intl.NumberFormat().format(value);
  const monthLabel = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(new Date());

  return (
    <div className={`min-h-screen ${isUi2 ? "pt-28 pb-16" : "pt-20 pb-12"} font-poppins`}>
      <div className="container mx-auto max-w-5xl px-4 space-y-6">
        <div className="flex items-center justify-between gap-3">
          <Button asChild variant="ghost" size="sm"><Link to="/profile"><ArrowLeft className="mr-2 h-4 w-4" />Back to Profile</Link></Button>
          <Button variant="outline" size="sm" onClick={() => void loadUsage()} disabled={loading}><RefreshCw className={`mr-2 h-4 w-4 ${loading ? "animate-spin" : ""}`} />Refresh</Button>
        </div>
        {isUi2 ? (
          <Ui2PageHeader eyebrow="Account resources" title="My Usage" description="See your AI activity and resource consumption for the current month." icon={Activity} />
        ) : (
          <div><h1 className="text-3xl font-bold">My Usage</h1><p className="text-muted-foreground mt-1">Your resource activity for {monthLabel}.</p></div>
        )}
        {loading ? (
          <div className="flex justify-center py-16"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
        ) : error ? (
          <Card><CardContent className="py-8 text-center text-muted-foreground">{error}</CardContent></Card>
        ) : (
          <>
            {policy?.ai_enabled === false && <p className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm" role="status">AI features are currently paused by the platform administrator.</p>}
            {nearingLimit && <p className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm" role="status">You are approaching or have reached a resource limit ({warningPercent}% warning threshold). Check your usage before starting another AI task or uploading more files.</p>}
            <div className="grid gap-4 md:grid-cols-3">
              <Card><CardHeader className="pb-2"><CardTitle className="text-sm font-medium flex items-center gap-2"><Sparkles className="h-4 w-4 text-primary" />AI requests</CardTitle></CardHeader><CardContent><div className="text-3xl font-bold tabular-nums">{fmt(requestCount)}</div><p className="text-xs text-muted-foreground mt-1">of {fmt(requestLimit)} monthly requests</p><Progress className="mt-3" value={requestPercent} /></CardContent></Card>
              <Card><CardHeader className="pb-2"><CardTitle className="text-sm font-medium flex items-center gap-2"><Activity className="h-4 w-4 text-primary" />AI tokens</CardTitle></CardHeader><CardContent><div className="text-3xl font-bold tabular-nums">{fmt(tokenCount)}</div><p className="text-xs text-muted-foreground mt-1">of {fmt(tokenLimit)} monthly tokens</p><Progress className="mt-3" value={tokenPercent} /></CardContent></Card>
              <Card><CardHeader className="pb-2"><CardTitle className="text-sm font-medium flex items-center gap-2"><Database className="h-4 w-4 text-primary" />Current storage</CardTitle></CardHeader><CardContent><div className="text-3xl font-bold tabular-nums">{fmt(storageBytes)} B</div><p className="text-xs text-muted-foreground mt-1">of {fmt(storageLimit)} B allowed</p><Progress className="mt-3" value={storagePercent} /><p className="text-xs text-muted-foreground mt-2">Net change this month: {fmt(bytes)} B</p></CardContent></Card>
            </div>
            <Card>
              <CardHeader><CardTitle className="flex items-center gap-2"><Coins className="h-5 w-5 text-primary" />Estimated AI cost</CardTitle></CardHeader>
              <CardContent><div className="text-2xl font-semibold tabular-nums">${cost.toFixed(4)}</div><p className="text-xs text-muted-foreground mt-1">Cost is shown only when the provider reports or the platform calculates a reliable amount. A zero value does not mean AI usage is free.</p></CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Recent activity</CardTitle></CardHeader>
              <CardContent>
                {events.length === 0 ? <p className="text-sm text-muted-foreground">No metered resource activity recorded this month yet.</p> : (
                  <div className="space-y-3">
                    {events.slice(0, 30).map((event) => (
                      <div key={event.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3 last:border-0">
                        <div><p className="font-medium text-sm">{event.feature_key.replaceAll("-", " ")}</p><p className="text-xs text-muted-foreground">{new Date(event.created_at).toLocaleString()}</p></div>
                        <div className="flex items-center gap-2"><Badge variant={event.outcome === "success" ? "secondary" : "outline"}>{event.outcome}</Badge>{event.event_type === "ai_request" && <span className="text-xs text-muted-foreground">{fmt(Number(event.total_tokens ?? 0))} tokens</span>}</div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
            <p className="text-xs text-muted-foreground">Usage is measured from recorded platform events. Infrastructure-wide database and hosting consumption is monitored separately by administrators.</p>
          </>
        )}
      </div>
    </div>
  );
};

export default Usage;
