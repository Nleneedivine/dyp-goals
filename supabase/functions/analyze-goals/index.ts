import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { rateLimit, rateLimitResponse } from "../_shared/rateLimit.ts";
import { checkAiUsageAllowance, recordAiUsage, releaseAiUsageReservation } from "../_shared/usageMeter.ts";
import { z } from "npm:zod@3";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Verify authentication
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: 'Missing authorization header' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authHeader } } }
    );

    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      console.error('Auth error:', authError);
      return new Response(
        JSON.stringify({ error: 'Unauthorized' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log('Authenticated user:', user.id);

    const limit = await rateLimit(req, "analyze-goals", 10, 60, user.id);
    if (!limit.allowed) return rateLimitResponse(limit.retryAfterSeconds, corsHeaders);


    const currentYear = new Date().getUTCFullYear();
    const RequestSchema = z.object({
      goals: z.string().trim().min(3).max(12000),
      targetYear: z.number().int().min(currentYear).max(currentYear + 10).optional(),
      planningStartDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    });
    const requestBody = RequestSchema.safeParse(await req.json());
    if (!requestBody.success) {
      return new Response(
        JSON.stringify({ error: 'Invalid goals input' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { goals, targetYear, planningStartDate } = requestBody.data;
    const currentDate = new Date().toISOString().slice(0, 10);
    if (planningStartDate && planningStartDate < currentDate) {
      return new Response(
        JSON.stringify({ error: 'Preferred start date cannot be in the past' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const LOVABLE_API_KEY = Deno.env.get('LOVABLE_API_KEY');

    if (!LOVABLE_API_KEY) {
      throw new Error('LOVABLE_API_KEY is not configured');
    }

    console.log('Analyzing goals with AI...');

    const systemPrompt = `You are the DYP AI Coach - an expert goal-setting assistant specializing in helping youth and young adults create SMART goals (Specific, Measurable, Achievable, Relevant, Time-bound).

CURRENT DATE: ${currentDate}
TARGET YEAR: ${targetYear ?? "not explicitly selected"}
PREFERRED PLANNING START DATE: ${planningStartDate ?? "not specified; choose a realistic future start"}

Your task is to analyze the user's goals and provide structured feedback in JSON format.

DATE RULES:
- Never suggest an action, milestone, or deadline in the past relative to CURRENT DATE.
- A future goal does not have to begin immediately just because CURRENT DATE is now.
- If PREFERRED PLANNING START DATE is provided, do not suggest execution steps before that date.
- If no preferred start date is provided, choose a realistic start date on or after CURRENT DATE based on the goal, deadline, and required effort.
- If the user explicitly gives a deadline, preserve it unless clarification is required.
- If TARGET YEAR is supplied, keep suggested timelines aligned with it unless the user's explicit deadline says otherwise.

Return a JSON object with this exact structure:
{
  "overallScore": <number 0-100>,
  "goals": [
    {
      "originalGoal": "<the goal as user wrote it>",
      "score": <number 0-100>,
      "feedback": "<specific constructive feedback>",
      "questions": ["<only the clarification questions genuinely needed; may be empty>"],
      "improvedVersion": "<SMART rewritten version>"
    }
  ],
  "generalAdvice": "<2-3 sentences of encouraging advice>"
}

IMPORTANT: 
- Return ONLY valid JSON, no markdown, no explanations
- Do not use markdown formatting characters such as **, __, or backticks inside any JSON string value
- Be encouraging and youth-friendly
- Ask 0-3 specific clarification questions per goal.
- Do not ask a question if the answer is already clear from the user's goal or supplied context.
- A clear, well-specified goal may need zero questions; a vague goal may need two or three.
- Make improved versions actionable and inspiring`;

    const userPrompt = `Current date: ${currentDate}
Target year: ${targetYear ?? "not explicitly selected"}
Preferred planning start date: ${planningStartDate ?? "not specified"}

Analyze these goals and return structured JSON as specified:

${goals}`;

    const usage = await checkAiUsageAllowance(user.id, "analyze-goals");
    if (!usage.allowed) {
      return new Response(JSON.stringify({ error: "AI_USAGE_LIMIT_REACHED", reason: usage.reason, usage }), {
        status: 429,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }


    const aiStartedAt = Date.now();
    const response = await fetch('https://ai.gateway.lovable.dev/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${LOVABLE_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'google/gemini-2.5-flash',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        temperature: 0.2,
      }),
    });

    if (!response.ok) {
      await releaseAiUsageReservation(usage.reservationId);
      if (response.status === 429) {
        return new Response(
          JSON.stringify({ error: 'Rate limit exceeded. Please try again in a moment.' }),
          { status: 429, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      if (response.status === 402) {
        return new Response(
          JSON.stringify({ error: 'AI service requires payment. Please contact support.' }),
          { status: 402, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      const errorText = await response.text();
      console.error('AI API error:', response.status, errorText);
      throw new Error('AI analysis failed');
    }

    const data = await response.json();
    const providerUsage = data.usage ?? {};
    await recordAiUsage({
      reservationId: usage.reservationId ?? "",
      userId: user.id,
      featureKey: "analyze-goals",
      provider: "lovable",
      model: "google/gemini-2.5-flash",
      inputTokens: Number(providerUsage.prompt_tokens ?? 0),
      outputTokens: Number(providerUsage.completion_tokens ?? 0),
      totalTokens: Number(providerUsage.total_tokens ?? 0),
      durationMs: Date.now() - aiStartedAt,
      outcome: "success",
    });
    const analysisText = data.choices[0].message.content;
    
    // Parse the JSON response from AI
    let analysis;
    try {
      // Remove markdown code blocks if present
      const cleanedText = analysisText.replace(/```json\n?|\n?```/g, '').trim();
      analysis = JSON.parse(cleanedText);
    } catch (parseError) {
      console.error('Failed to parse AI response:', analysisText);
      throw new Error('AI returned invalid format');
    }

    const AnalysisSchema = z.object({
      overallScore: z.number().min(0).max(100),
      goals: z.array(z.object({
        originalGoal: z.string(),
        score: z.number().min(0).max(100),
        feedback: z.string(),
        questions: z.array(z.string()).max(3),
        improvedVersion: z.string(),
      })),
      generalAdvice: z.string(),
    });
    const validated = AnalysisSchema.safeParse(analysis);
    if (!validated.success) throw new Error("AI returned an invalid goal analysis");

    console.log("Analysis complete");

    return new Response(
      JSON.stringify({ analysis: validated.data }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Error in analyze-goals:', error);
    const errorMessage = error instanceof Error ? error.message : 'Failed to analyze goals';
    return new Response(
      JSON.stringify({ error: errorMessage }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});