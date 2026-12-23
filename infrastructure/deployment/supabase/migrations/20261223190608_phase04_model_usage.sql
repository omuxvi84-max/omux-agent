-- Applied to Supabase project omux-ai (cfqztbkcjmvrainaxgrn) as migration
-- 20261223190608_phase04_model_usage. Kept here for repository traceability.

CREATE TABLE IF NOT EXISTS public.model_usage (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    provider text NOT NULL,
    model text NOT NULL,
    prompt_tokens integer,
    completion_tokens integer,
    total_tokens integer,
    latency_ms integer NOT NULL,
    status text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS model_usage_user_created_idx
    ON public.model_usage (user_id, created_at DESC);

ALTER TABLE public.model_usage ENABLE ROW LEVEL SECURITY;

CREATE POLICY model_usage_insert_own ON public.model_usage
    FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());

CREATE POLICY model_usage_read_own ON public.model_usage
    FOR SELECT TO authenticated USING (user_id = auth.uid());
