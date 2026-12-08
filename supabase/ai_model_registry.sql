-- ==============================================================================
-- PROACTUR AI: REGISTRO DINÁMICO DE MODELOS GRATUITOS + CIRCUIT BREAKER + RANKING
-- Ejecutar en Supabase -> SQL Editor
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.ai_model_registry (
  id TEXT PRIMARY KEY, -- Formato: provider:model (ej. gemini:gemini-4-hydrogen)
  provider TEXT NOT NULL, -- 'gemini' | 'groq' | 'openrouter' | 'cerebras'
  model TEXT NOT NULL,
  display_name TEXT NOT NULL,
  roles TEXT[] NOT NULL DEFAULT ARRAY['live_fast', 'deep_analysis']::TEXT[],
  is_free BOOLEAN NOT NULL DEFAULT true,
  supports_audio BOOLEAN NOT NULL DEFAULT false,
  context_length INTEGER NOT NULL DEFAULT 32768,
  quality_score NUMERIC(5,2) NOT NULL DEFAULT 60.00, -- 0 a 100 medido por Canary Eval
  latency_ms INTEGER NOT NULL DEFAULT 2000,
  status TEXT NOT NULL DEFAULT 'active', -- 'active' | 'cooldown' | 'disabled'
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  cooldown_until TIMESTAMPTZ,
  last_error TEXT,
  last_tested_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_model_registry_status_score
  ON public.ai_model_registry (status, quality_score DESC);

CREATE INDEX IF NOT EXISTS idx_ai_model_registry_provider
  ON public.ai_model_registry (provider);

-- Seguridad: habilitar RLS y restringir acceso directo solo al backend (service_role)
ALTER TABLE public.ai_model_registry ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Solo backend service_role ai_model_registry" ON public.ai_model_registry;
CREATE POLICY "Solo backend service_role ai_model_registry" ON public.ai_model_registry
  FOR ALL USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');
