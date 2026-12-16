const config = require('../config');
const { getSupabaseClient } = require('./supabaseClient');

/**
 * MODEL REGISTRY SERVICE — Auto-descubrimiento, Canary Evaluation y Circuit Breaker
 *
 * Resuelve definitivamente la rotación constante de modelos gratuitos:
 * 1. Desacopla el código por ROL ('live_fast', 'deep_analysis', 'multimodal_audio', 'stt').
 * 2. Descubre automáticamente modelos gratuitos vivos vía /models (Groq, Gemini, OpenRouter, Cerebras).
 * 3. Evalúa calidad real en español (extracción de acuerdos, tareas y cero alucinaciones) + latencia.
 * 4. Aplica Circuit Breaker instantáneo en vivo: 404/402 -> disabled; 429/503/timeout -> cooldown exponencial.
 * 5. Persiste en Supabase (`ai_model_registry`, con fallback transparente a `app_settings`) y caché RAM de 10 min.
 */

const CACHE_TTL_MS = 10 * 60 * 1000;
const SETTINGS_FALLBACK_KEY = 'ai_model_registry_v1';

// Aliases gestionados por el proveedor que nunca deben marcarse permanentemente muertos
const IMMORTAL_ALIASES = new Set([
  'openrouter:openrouter/free',
  'gemini:gemini-flash-lite-latest'
]);

const SEED_MODELS = [
  // --- GOOGLE GEMINI (Free Tier: contexto gigante 1M + audio nativo) ---
  {
    id: 'gemini:gemini-4-hydrogen',
    provider: 'gemini',
    model: 'gemini-4-hydrogen',
    display_name: 'Gemini 4 Hydrogen',
    roles: ['deep_analysis', 'multimodal_audio', 'live_fast'],
    is_free: true,
    supports_audio: true,
    context_length: 1048576,
    quality_score: 96,
    latency_ms: 2400,
    status: 'active',
    consecutive_failures: 0
  },
  {
    id: 'gemini:gemini-3.8-flash',
    provider: 'gemini',
    model: 'gemini-3.8-flash',
    display_name: 'Gemini 3.8 Flash',
    roles: ['deep_analysis', 'multimodal_audio', 'live_fast'],
    is_free: true,
    supports_audio: true,
    context_length: 1048576,
    quality_score: 93,
    latency_ms: 2500,
    status: 'active',
    consecutive_failures: 0
  },
  {
    id: 'gemini:gemini-3.6-flash',
    provider: 'gemini',
    model: 'gemini-3.6-flash',
    display_name: 'Gemini 3.6 Flash',
    roles: ['deep_analysis', 'multimodal_audio', 'live_fast'],
    is_free: true,
    supports_audio: true,
    context_length: 1048576,
    quality_score: 90,
    latency_ms: 2600,
    status: 'active',
    consecutive_failures: 0
  },
  {
    id: 'gemini:gemini-3.5-flash-lite',
    provider: 'gemini',
    model: 'gemini-3.5-flash-lite',
    display_name: 'Gemini 3.5 Flash Lite',
    roles: ['live_fast', 'multimodal_audio', 'deep_analysis'],
    is_free: true,
    supports_audio: true,
    context_length: 1048576,
    quality_score: 86,
    latency_ms: 1400,
    status: 'active',
    consecutive_failures: 0
  },
  {
    id: 'gemini:gemini-3.1-flash-lite',
    provider: 'gemini',
    model: 'gemini-3.1-flash-lite',
    display_name: 'Gemini 3.1 Flash Lite',
    roles: ['live_fast', 'multimodal_audio'],
    is_free: true,
    supports_audio: true,
    context_length: 1048576,
    quality_score: 81,
    latency_ms: 1400,
    status: 'active',
    consecutive_failures: 0
  },
  {
    id: 'gemini:gemini-flash-lite-latest',
    provider: 'gemini',
    model: 'gemini-flash-lite-latest',
    display_name: 'Gemini Flash Lite Latest (Alias)',
    roles: ['live_fast', 'multimodal_audio'],
    is_free: true,
    supports_audio: true,
    context_length: 1048576,
    quality_score: 80,
    latency_ms: 1600,
    status: 'active',
    consecutive_failures: 0
  },

  // --- GROQ LPU (Inferencia ultrarrápida + Whisper STT) ---
  {
    id: 'groq:openai/gpt-oss-120b',
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
    display_name: 'Groq GPT-OSS 120B',
    roles: ['live_fast', 'deep_analysis'],
    is_free: true,
    supports_audio: false,
    context_length: 131072,
    quality_score: 94,
    latency_ms: 1100,
    status: 'active',
    consecutive_failures: 0
  },
  {
    id: 'groq:qwen/qwen3.8-27b',
    provider: 'groq',
    model: 'qwen/qwen3.8-27b',
    display_name: 'Groq Qwen 3.8 27B',
    roles: ['live_fast', 'deep_analysis'],
    is_free: true,
    supports_audio: false,
    context_length: 131072,
    quality_score: 88,
    latency_ms: 950,
    status: 'active',
    consecutive_failures: 0
  },
  {
    id: 'groq:openai/gpt-oss-20b',
    provider: 'groq',
    model: 'openai/gpt-oss-20b',
    display_name: 'Groq GPT-OSS 20B',
    roles: ['live_fast', 'deep_analysis'],
    is_free: true,
    supports_audio: false,
    context_length: 131072,
    quality_score: 84,
    latency_ms: 700,
    status: 'active',
    consecutive_failures: 0
  },
  {
    id: 'groq:llama-3.3-70b-versatile',
    provider: 'groq',
    model: 'llama-3.3-70b-versatile',
    display_name: 'Groq Llama 3.3 70B Versatile',
    roles: ['live_fast', 'deep_analysis'],
    is_free: true,
    supports_audio: false,
    context_length: 131072,
    quality_score: 90,
    latency_ms: 950,
    status: 'active',
    consecutive_failures: 0
  },
  {
    id: 'groq:whisper-large-v3',
    provider: 'groq',
    model: 'whisper-large-v3',
    display_name: 'Groq Whisper Large v3 (Alta Precisión)',
    roles: ['stt'],
    is_free: true,
    supports_audio: true,
    context_length: 0,
    quality_score: 96,
    latency_ms: 1800,
    status: 'active',
    consecutive_failures: 0
  },
  {
    id: 'groq:whisper-large-v3-turbo',
    provider: 'groq',
    model: 'whisper-large-v3-turbo',
    display_name: 'Groq Whisper Large v3 Turbo (En Vivo)',
    roles: ['stt'],
    is_free: true,
    supports_audio: true,
    context_length: 0,
    quality_score: 92,
    latency_ms: 850,
    status: 'active',
    consecutive_failures: 0
  },

  // --- CEREBRAS WSE (4° Proveedor ultrarrápido opcional) ---
  {
    id: 'cerebras:llama-3.3-70b',
    provider: 'cerebras',
    model: 'llama-3.3-70b',
    display_name: 'Cerebras Llama 3.3 70B',
    roles: ['live_fast', 'deep_analysis'],
    is_free: true,
    supports_audio: false,
    context_length: 65536,
    quality_score: 87,
    latency_ms: 650,
    status: 'active',
    consecutive_failures: 0
  },

  // --- OPENROUTER FREE TIER (Comodín auto-actualizable + modelos :free) ---
  {
    id: 'openrouter:openrouter/free',
    provider: 'openrouter',
    model: 'openrouter/free',
    display_name: 'OpenRouter Free Auto-Router',
    roles: ['live_fast', 'deep_analysis'],
    is_free: true,
    supports_audio: false,
    context_length: 128000,
    quality_score: 80,
    latency_ms: 2200,
    status: 'active',
    consecutive_failures: 0
  },
  {
    id: 'openrouter:nvidia/nemotron-3.5-super-vl:free',
    provider: 'openrouter',
    model: 'nvidia/nemotron-3.5-super-vl:free',
    display_name: 'Nemotron 3.5 Super VL (Free)',
    roles: ['deep_analysis', 'live_fast'],
    is_free: true,
    supports_audio: false,
    context_length: 131072,
    quality_score: 79,
    latency_ms: 2500,
    status: 'active',
    consecutive_failures: 0
  },
  {
    id: 'openrouter:recursive/flint-v1.0:free',
    provider: 'openrouter',
    model: 'recursive/flint-v1.0:free',
    display_name: 'Flint v1.0 (Free)',
    roles: ['live_fast', 'deep_analysis'],
    is_free: true,
    supports_audio: false,
    context_length: 65536,
    quality_score: 75,
    latency_ms: 2400,
    status: 'active',
    consecutive_failures: 0
  }
];

// Micro-caso real en español para evaluar fidelidad, JSON y cero alucinaciones durante Canary Eval
const CANARY_TEST_PROMPT = `Analiza este fragmento real de reunión y responde ÚNICAMENTE con un objeto JSON válido (sin markdown):
FRAGMENTO:
"Bueno equipo, queda aprobado migrar el servidor de HikCentral este viernes con un presupuesto tope de 450 mil colones. Carlos se compromete a entregar el informe técnico el jueves, y Ana va a coordinar las pruebas de respaldo mañana a las 10 de la mañana."

Formato exacto requerido:
{
  "summary": "Resumen en 1 frase sin inventar nada no mencionado",
  "keyDecisions": ["Decisión 1", "Decisión 2"],
  "actionItems": [
    { "task": "Tarea", "assignee": "Nombre", "deadline": "Plazo" }
  ]
}`;

class ModelRegistryService {
  constructor() {
    this.modelsMap = new Map();
    this.lastLoadedAt = 0;
    this.lastSyncedAt = 0;
    this.storageMode = 'memory'; // 'table' | 'app_settings' | 'memory'
    this._pendingWrites = new Set();
    this.seedDefaults();
  }

  _trackWrite(promise) {
    if (!promise || typeof promise.then !== 'function') return;
    this._pendingWrites.add(promise);
    const cleanup = () => this._pendingWrites.delete(promise);
    promise.then(cleanup, cleanup);
  }

  async flushPendingWrites(timeoutMs = 1500) {
    if (this._pendingWrites.size === 0) return;
    const pending = Array.from(this._pendingWrites);
    try {
      await Promise.race([
        Promise.allSettled(pending),
        new Promise(resolve => setTimeout(resolve, timeoutMs))
      ]);
    } catch (_) {}
  }

  seedDefaults() {
    for (const m of SEED_MODELS) {
      if (!this.modelsMap.has(m.id)) {
        this.modelsMap.set(m.id, { ...m, updated_at: new Date().toISOString() });
      }
    }
  }

  isProviderConfigured(provider) {
    if (provider === 'gemini') return Boolean(config.GEMINI_API_KEY);
    if (provider === 'groq') return Boolean(config.GROQ_API_KEY);
    if (provider === 'openrouter') return Boolean(config.OPENROUTER_API_KEY);
    if (provider === 'cerebras') return Boolean(config.CEREBRAS_API_KEY);
    return false;
  }

  isPermanentError(errMsg = '') {
    const msg = String(errMsg || '').toLowerCase();
    return (
      msg.includes('(404)') ||
      msg.includes('(402)') ||
      msg.includes('not found') ||
      msg.includes('model_not_found') ||
      msg.includes('decommissioned') ||
      msg.includes('deprecated') ||
      msg.includes('does not exist') ||
      msg.includes('no endpoints found') ||
      msg.includes('invalid model') ||
      msg.includes('unsupported model') ||
      msg.includes('payment required') ||
      msg.includes('requires billing') ||
      msg.includes('insufficient credits') ||
      msg.includes('more credits') ||
      msg.includes('spend limit') ||
      msg.includes('key limit exceeded')
    );
  }

  /**
   * Carga estado desde Supabase (tabla ai_model_registry o fallback app_settings) con caché de 10 min.
   * Nunca bloquea ni lanza error hacia los endpoints críticos.
   */
  async ensureLoaded(force = false) {
    if (!force && this.lastLoadedAt > 0 && (Date.now() - this.lastLoadedAt) < CACHE_TTL_MS) {
      return;
    }

    const client = getSupabaseClient();
    if (!client) {
      this.lastLoadedAt = Date.now();
      return;
    }

    try {
      const { data, error } = await client
        .from('ai_model_registry')
        .select('*');

      if (!error && Array.isArray(data)) {
        this.storageMode = 'table';
        for (const row of data) {
          if (!row?.id) continue;
          const existing = this.modelsMap.get(row.id);
          // Respetar estado en memoria si tuvo un fallo más reciente que el registro cargado
          if (existing && existing._localDirtyAt && new Date(row.updated_at || 0).getTime() < existing._localDirtyAt) {
            continue;
          }
          this.modelsMap.set(row.id, {
            id: row.id,
            provider: row.provider,
            model: row.model,
            display_name: row.display_name || row.model,
            roles: Array.isArray(row.roles) ? row.roles : ['live_fast', 'deep_analysis'],
            is_free: row.is_free !== false,
            supports_audio: Boolean(row.supports_audio),
            context_length: Number(row.context_length) || 32768,
            quality_score: Number(row.quality_score) || 60,
            latency_ms: Number(row.latency_ms) || 2000,
            status: row.status || 'active',
            consecutive_failures: Number(row.consecutive_failures) || 0,
            cooldown_until: row.cooldown_until || null,
            last_error: row.last_error || null,
            last_tested_at: row.last_tested_at || null,
            updated_at: row.updated_at || new Date().toISOString()
          });
          if (row.last_tested_at) {
            const ts = new Date(row.last_tested_at).getTime();
            if (ts > this.lastSyncedAt) this.lastSyncedAt = ts;
          }
        }
        this.lastLoadedAt = Date.now();
        return;
      }

      // Fallback transparente a app_settings si aún no ejecutaron supabase/ai_model_registry.sql
      if (error && (error.code === 'PGRST205' || String(error.message || '').includes('ai_model_registry'))) {
        const { data: settingsRow } = await client
          .from('app_settings')
          .select('value, updated_at')
          .eq('key', SETTINGS_FALLBACK_KEY)
          .maybeSingle();

        this.storageMode = 'app_settings';
        if (settingsRow?.value && Array.isArray(settingsRow.value.models)) {
          for (const row of settingsRow.value.models) {
            if (!row?.id) continue;
            this.modelsMap.set(row.id, { ...row });
          }
          if (settingsRow.value.lastSyncedAt) {
            this.lastSyncedAt = Number(settingsRow.value.lastSyncedAt) || this.lastSyncedAt;
          }
        }
      }
    } catch (err) {
      console.warn('[ModelRegistry Load Warn]:', err.message);
    } finally {
      this.seedDefaults();
      this.lastLoadedAt = Date.now();
    }
  }

  async persistModel(entry) {
    const client = getSupabaseClient();
    if (!client || !entry?.id) return;

    try {
      const cleanRecord = {
        id: entry.id,
        provider: entry.provider,
        model: entry.model,
        display_name: entry.display_name || entry.model,
        roles: Array.isArray(entry.roles) ? entry.roles : ['live_fast', 'deep_analysis'],
        is_free: entry.is_free !== false,
        supports_audio: Boolean(entry.supports_audio),
        context_length: Number(entry.context_length) || 32768,
        quality_score: Number(Number(entry.quality_score || 60).toFixed(2)),
        latency_ms: Math.max(50, Math.round(Number(entry.latency_ms) || 2000)),
        status: entry.status || 'active',
        consecutive_failures: Number(entry.consecutive_failures) || 0,
        cooldown_until: entry.cooldown_until || null,
        last_error: entry.last_error ? String(entry.last_error).slice(0, 300) : null,
        last_tested_at: entry.last_tested_at || null,
        updated_at: new Date().toISOString()
      };

      if (this.storageMode === 'table' || this.storageMode === 'memory') {
        const { error } = await client
          .from('ai_model_registry')
          .upsert(cleanRecord, { onConflict: 'id' });

        if (!error) {
          this.storageMode = 'table';
          return;
        }
        if (error.code === 'PGRST205' || String(error.message || '').includes('ai_model_registry')) {
          this.storageMode = 'app_settings';
        }
      }

      if (this.storageMode === 'app_settings') {
        await this.persistAllToAppSettings();
      }
    } catch (err) {
      console.warn('[ModelRegistry Persist Warn]:', err.message);
    }
  }

  async persistAllToAppSettings() {
    const client = getSupabaseClient();
    if (!client) return;
    try {
      const models = Array.from(this.modelsMap.values()).map(({ _localDirtyAt, ...rest }) => rest);
      await client
        .from('app_settings')
        .upsert({
          key: SETTINGS_FALLBACK_KEY,
          value: { models, lastSyncedAt: this.lastSyncedAt || Date.now() },
          updated_at: new Date().toISOString()
        }, { onConflict: 'key' });
    } catch (_) {}
  }

  async persistAll() {
    const client = getSupabaseClient();
    if (!client) return;

    const rows = Array.from(this.modelsMap.values()).map(entry => ({
      id: entry.id,
      provider: entry.provider,
      model: entry.model,
      display_name: entry.display_name || entry.model,
      roles: Array.isArray(entry.roles) ? entry.roles : ['live_fast', 'deep_analysis'],
      is_free: entry.is_free !== false,
      supports_audio: Boolean(entry.supports_audio),
      context_length: Number(entry.context_length) || 32768,
      quality_score: Number(Number(entry.quality_score || 60).toFixed(2)),
      latency_ms: Math.max(50, Math.round(Number(entry.latency_ms) || 2000)),
      status: entry.status || 'active',
      consecutive_failures: Number(entry.consecutive_failures) || 0,
      cooldown_until: entry.cooldown_until || null,
      last_error: entry.last_error ? String(entry.last_error).slice(0, 300) : null,
      last_tested_at: entry.last_tested_at || null,
      updated_at: new Date().toISOString()
    }));

    try {
      const { error } = await client
        .from('ai_model_registry')
        .upsert(rows, { onConflict: 'id' });

      if (!error) {
        this.storageMode = 'table';
        return;
      }
      if (error.code === 'PGRST205' || String(error.message || '').includes('ai_model_registry')) {
        this.storageMode = 'app_settings';
        await this.persistAllToAppSettings();
      }
    } catch (err) {
      console.warn('[ModelRegistry PersistAll Warn]:', err.message);
    }
  }

  /**
   * Registra éxito de un modelo en vivo y actualiza su latencia EWMA
   */
  recordSuccess(provider, model, latencyMs = 1500) {
    const id = `${provider}:${model}`;
    const existing = this.modelsMap.get(id) || {
      id,
      provider,
      model,
      display_name: model,
      roles: ['live_fast', 'deep_analysis'],
      is_free: true,
      supports_audio: provider === 'gemini',
      context_length: provider === 'gemini' ? 1048576 : 131072,
      quality_score: 80,
      latency_ms: latencyMs
    };

    const prevLat = Number(existing.latency_ms) || latencyMs;
    const updated = {
      ...existing,
      status: 'active',
      consecutive_failures: 0,
      cooldown_until: null,
      last_error: null,
      latency_ms: Math.max(100, Math.round(prevLat * 0.7 + latencyMs * 0.3)),
      updated_at: new Date().toISOString(),
      _localDirtyAt: Date.now()
    };

    const wasDegraded = existing.status !== 'active' || (existing.consecutive_failures || 0) > 0;
    this.modelsMap.set(id, updated);

    // Solo escribir en BD si estaba degradado para no hacer I/O en cada tick sano
    if (wasDegraded) {
      this._trackWrite(this.persistModel(updated).catch(() => {}));
    }
  }

  /**
   * Circuit Breaker en vivo:
   * - Error permanente (404/402/decommissioned) -> disabled inmediatamente
   * - Error temporal (429/503/timeout) -> cooldown exponencial (90s -> 5m -> 15m)
   */
  recordFailure(provider, model, errorMessage = '') {
    const id = `${provider}:${model}`;
    if (/(?:\(413\)|request too large|payload too large|context_length_exceeded|maximum context length|prompt is too long)/i.test(String(errorMessage || ''))) {
      console.warn(`[CircuitBreaker] Ignorando error de tamaño de payload para ${id} (el modelo sigue sano).`);
      return;
    }

    const existing = this.modelsMap.get(id) || {
      id,
      provider,
      model,
      display_name: model,
      roles: ['live_fast', 'deep_analysis'],
      is_free: true,
      supports_audio: provider === 'gemini',
      context_length: 32768,
      quality_score: 70,
      latency_ms: 4000,
      consecutive_failures: 0
    };

    const permanent = this.isPermanentError(errorMessage);
    const isRateOrTimeout = /(?:\(429\)|rate[_\s-]?limit|tokens per minute|quota|resource_exhausted|abort|timeout)/i.test(String(errorMessage || ''));
    const failures = (Number(existing.consecutive_failures) || 0) + 1;
    const isImmortal = IMMORTAL_ALIASES.has(id);

    let nextStatus = 'cooldown';
    let cooldownMs = isRateOrTimeout ? 25 * 1000 : 45 * 1000;

    if (permanent && !isImmortal) {
      nextStatus = 'disabled';
      cooldownMs = 0;
    } else if (permanent && isImmortal) {
      nextStatus = 'cooldown';
      cooldownMs = 30 * 60 * 1000;
    } else if (failures === 2) {
      cooldownMs = isRateOrTimeout ? 60 * 1000 : 120 * 1000;
    } else if (failures >= 3) {
      cooldownMs = isRateOrTimeout ? 150 * 1000 : 300 * 1000;
    }

    const updated = {
      ...existing,
      status: nextStatus,
      consecutive_failures: failures,
      cooldown_until: cooldownMs > 0 ? new Date(Date.now() + cooldownMs).toISOString() : null,
      last_error: String(errorMessage || 'Error desconocido').slice(0, 300),
      updated_at: new Date().toISOString(),
      _localDirtyAt: Date.now()
    };

    this.modelsMap.set(id, updated);
    console.warn(`[CircuitBreaker] ${id} -> ${nextStatus}${cooldownMs ? ` (${Math.round(cooldownMs / 1000)}s)` : ''} | ${updated.last_error.slice(0, 100)}`);
    this._trackWrite(this.persistModel(updated).catch(() => {}));
  }

  /**
   * Bloquea permanentemente modelos obsoletos (Gemini 1.x / 2.x) y modelos pequeños débiles
   * para análisis profundos, incluso si quedaron filas heredadas en Supabase.
   */
  isLegacyOrWeakModel(provider, model, role = '') {
    const m = String(model || '').toLowerCase();
    if (!m) return true;
    if (provider === 'gemini') {
      return /gemini-(?:1\.|2\.)|learnlm|1\.0|1\.5|2\.0|2\.5/.test(m);
    }
    if ((provider === 'groq' || provider === 'openrouter') && role === 'deep_analysis') {
      if (m === 'openrouter/free') return false;
      return /(?:llama-?3\.[12]-[138]b|llama3-8b|gemma2?-9b|(?<![0-9])[13789]b(?![0-9]))/.test(m);
    }
    return false;
  }

  /**
   * Devuelve la lista óptima de modelos vivos, ordenados para el rol solicitado.
   * Salta modelos deshabilitados o en cooldown en 0 ms.
   */
  async getModelsForRole(role = 'live_fast', options = {}) {
    await this.ensureLoaded();

    const {
      maxCount = 8,
      excludeProviders = [],
      onlyProviders = null,
      requireAudio = role === 'multimodal_audio'
    } = options;

    const now = Date.now();
    const excludeSet = new Set(excludeProviders);
    const onlySet = Array.isArray(onlyProviders) ? new Set(onlyProviders) : null;

    const eligible = [];
    const cooling = [];

    for (const m of this.modelsMap.values()) {
      if (!this.isProviderConfigured(m.provider)) continue;
      if (excludeSet.has(m.provider)) continue;
      if (onlySet && !onlySet.has(m.provider)) continue;
      if (m.status === 'disabled') continue;
      if (this.isLegacyOrWeakModel(m.provider, m.model, role)) continue;
      if (requireAudio && !m.supports_audio) continue;

      const roles = Array.isArray(m.roles) ? m.roles : [];
      if (role && !roles.includes(role)) continue;

      const cooldownTs = m.cooldown_until ? new Date(m.cooldown_until).getTime() : 0;
      const inCooldown = m.status === 'cooldown' && cooldownTs > now;

      if (inCooldown) {
        cooling.push({ ...m, _cooldownTs: cooldownTs });
      } else {
        eligible.push(m);
      }
    }

    const scoreModel = (m) => {
      const quality = Number(m.quality_score) || 60;
      const lat = Number(m.latency_ms) || 2500;
      const ctx = Number(m.context_length) || 32768;

      if (role === 'live_fast') {
        // En vivo priorizar velocidad ultrarrápida (Groq/Cerebras LPU) + calidad JSON
        const speedBonus = lat <= 1000 ? 18 : lat <= 1800 ? 12 : lat <= 3000 ? 5 : -8;
        const lpuBonus = (m.provider === 'groq' || m.provider === 'cerebras') ? 8 : 0;
        return quality + speedBonus + lpuBonus;
      }

      if (role === 'deep_analysis') {
        // En cierre/evaluación profunda priorizar máxima calidad + ventana de contexto gigante
        const ctxBonus = ctx >= 500000 ? 14 : ctx >= 120000 ? 7 : 0;
        const speedPenalty = lat > 12000 ? -6 : 0;
        return quality + ctxBonus + speedPenalty;
      }

      if (role === 'multimodal_audio') {
        const speedBonus = lat <= 1800 ? 10 : 0;
        return quality + speedBonus;
      }

      return quality;
    };

    eligible.sort((a, b) => scoreModel(b) - scoreModel(a));

    const mapEntry = (m) => ({
      provider: m.provider,
      model: m.model,
      name: m.display_name || m.model,
      qualityScore: m.quality_score,
      latencyMs: m.latency_ms,
      contextLength: m.context_length
    });

    // Si todos estuvieran en cooldown, usar los que expiran primero para no quedar sin servicio nunca
    if (eligible.length === 0 && cooling.length > 0) {
      cooling.sort((a, b) => a._cooldownTs - b._cooldownTs);
      return cooling.slice(0, maxCount).map(mapEntry);
    }

    const result = eligible.slice(0, maxCount).map(mapEntry);
    if (result.length < maxCount && cooling.length > 0) {
      cooling.sort((a, b) => a._cooldownTs - b._cooldownTs);
      const tailCap = Math.min(3, maxCount - result.length);
      result.push(...cooling.slice(0, tailCap).map(mapEntry));
    }
    return result;
  }

  // --- AUTO-DESCUBRIMIENTO EN CATÁLOGOS OFICIALES (/models) ---

  async _fetchJsonWithTimeout(url, headers = {}, timeoutMs = 6000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) return null;
      return await res.json();
    } catch (_) {
      clearTimeout(timer);
      return null;
    }
  }

  async discoverGroqModels() {
    if (!config.GROQ_API_KEY) return [];
    const data = await this._fetchJsonWithTimeout('https://api.groq.com/openai/v1/models', {
      'Authorization': `Bearer ${config.GROQ_API_KEY}`
    });
    const list = Array.isArray(data?.data) ? data.data : [];
    const discovered = [];

    for (const item of list) {
      if (!item?.id || item.active === false) continue;
      const idLower = item.id.toLowerCase();

      if (idLower.includes('whisper')) {
        discovered.push({
          id: `groq:${item.id}`,
          provider: 'groq',
          model: item.id,
          display_name: `Groq ${item.id}`,
          roles: ['stt'],
          is_free: true,
          supports_audio: true,
          context_length: 0,
          defaultScore: idLower.includes('turbo') ? 92 : 96
        });
        continue;
      }

      // Excluir modelos pequeños débiles o auxiliares (guard, tts, compound, embed, 8b/9b/3b/1b)
      if (/guard|tts|playai|orpheus|embed|moderation|safeguard|allam|distil|compound|llama-?3\.[12]-[138]b|llama3-8b|gemma2?-9b|instant-8b/i.test(idLower)) {
        continue;
      }

      const ctx = Number(item.context_window) || 32768;
      if (ctx < 16000) continue;

      let baseScore = 80;
      if (/120b|gpt-oss-120b|qwen3\.8|deepseek-r1|llama-4-maverick|kimi/i.test(idLower)) baseScore = 95;
      else if (/70b|72b|qwen3|deepseek|llama-4/i.test(idLower)) baseScore = 92;
      else if (/32b|27b|20b|scout/i.test(idLower)) baseScore = 86;

      discovered.push({
        id: `groq:${item.id}`,
        provider: 'groq',
        model: item.id,
        display_name: `Groq ${item.id}`,
        roles: baseScore >= 86 ? ['live_fast', 'deep_analysis'] : ['live_fast'],
        is_free: true,
        supports_audio: false,
        context_length: ctx,
        defaultScore: baseScore
      });
    }

    return discovered;
  }

  async discoverGeminiModels() {
    if (!config.GEMINI_API_KEY) return [];
    const data = await this._fetchJsonWithTimeout(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(config.GEMINI_API_KEY)}`
    );
    const list = Array.isArray(data?.models) ? data.models : [];
    const discovered = [];

    for (const item of list) {
      const methods = Array.isArray(item?.supportedGenerationMethods) ? item.supportedGenerationMethods : [];
      if (!methods.includes('generateContent')) continue;

      const modelId = String(item.name || '').replace(/^models\//, '').trim();
      if (!modelId) continue;
      const lower = modelId.toLowerCase();

      // Bloquear modelos heredados 1.x / 2.x y modelos no aptos para texto/multimodal gratuito
      if (/embedding|imagen|veo|tts|aqa|robotics|computer-use|image-gen|audio-dialog|live|native-audio|learnlm|gemini-(?:1\.|2\.)/i.test(lower)) {
        continue;
      }
      // Priorizar únicamente generaciones modernas (3.x, 4.x, 5.x+, Hydrogen, Neon, Flash Latest, Gemma 4+)
      const isFreeCandidate = /(?:gemini-(?:[3-9]|\d{2})|hydrogen|neon|gemini-flash-latest|gemini-flash-lite-latest|gemma-[4-9])/i.test(lower);
      if (!isFreeCandidate) continue;

      const isGemma = lower.includes('gemma');
      const ctx = Number(item.inputTokenLimit) || 131072;
      let baseScore = 82;
      if (/gemini-(?:[5-9]|\d{2})|ultra/i.test(lower)) baseScore = 99;
      else if (/4-neon|4-pro|4\.5/i.test(lower)) baseScore = 98;
      else if (/4-hydrogen|4\.0|4-flash/i.test(lower)) baseScore = 96;
      else if (/3\.8|3\.9|3-pro/i.test(lower)) baseScore = 94;
      else if (/3\.6|3\.7/i.test(lower)) baseScore = 92;
      else if (/3\.5|3-flash/i.test(lower)) baseScore = 89;
      else if (lower.includes('flash-lite')) baseScore = 84;
      else if (isGemma) baseScore = 82;

      discovered.push({
        id: `gemini:${modelId}`,
        provider: 'gemini',
        model: modelId,
        display_name: item.displayName || modelId,
        roles: isGemma
          ? ['live_fast', 'deep_analysis']
          : ['deep_analysis', 'multimodal_audio', 'live_fast'],
        is_free: true,
        supports_audio: !isGemma,
        context_length: ctx,
        defaultScore: baseScore
      });
    }

    // Quedarse con los 8 mejores candidatos para no inflar la tabla con snapshots viejos
    discovered.sort((a, b) => b.defaultScore - a.defaultScore || b.context_length - a.context_length);
    return discovered.slice(0, 8);
  }

  async discoverOpenRouterFreeModels() {
    if (!config.OPENROUTER_API_KEY) return [];
    const data = await this._fetchJsonWithTimeout('https://openrouter.ai/api/v1/models', {
      'Authorization': `Bearer ${config.OPENROUTER_API_KEY}`
    });
    const list = Array.isArray(data?.data) ? data.data : [];
    const candidates = [];

    for (const item of list) {
      if (!item?.id) continue;
      const pPrompt = Number(item?.pricing?.prompt);
      const pComp = Number(item?.pricing?.completion);
      const isZeroCost = (pPrompt === 0 && pComp === 0) || item.id.endsWith(':free') || item.id === 'openrouter/free';
      if (!isZeroCost) continue;

      const ctx = Number(item.context_length) || 0;
      if (item.id !== 'openrouter/free' && ctx < 32000) continue;
      if (/embed|guard|vision-only|image|audio-only/i.test(item.id)) continue;
      if (item.id !== 'openrouter/free' && /(?:llama-?3\.[12]-[138]b|gemma-?2|(?<![0-9])[13789]b(?![0-9]))/i.test(item.id)) continue;

      let baseScore = 82;
      if (item.id === 'openrouter/free') baseScore = 86;
      else if (/gemini-[3-9]|deepseek-r1|qwen3|gpt-oss-120b|llama-4|nemotron-3\.5|claude|kimi|glm-5|mistral-large/i.test(item.id)) baseScore = 90;

      candidates.push({
        id: `openrouter:${item.id}`,
        provider: 'openrouter',
        model: item.id,
        display_name: item.name || item.id,
        roles: ['deep_analysis', 'live_fast'],
        is_free: true,
        supports_audio: false,
        context_length: ctx || 128000,
        defaultScore: baseScore
      });
    }

    candidates.sort((a, b) => b.defaultScore - a.defaultScore || b.context_length - a.context_length);
    return candidates.slice(0, 6);
  }

  async discoverCerebrasModels() {
    if (!config.CEREBRAS_API_KEY) return [];
    const data = await this._fetchJsonWithTimeout('https://api.cerebras.ai/v1/models', {
      'Authorization': `Bearer ${config.CEREBRAS_API_KEY}`
    });
    const list = Array.isArray(data?.data) ? data.data : [];
    const discovered = [];

    for (const item of list) {
      if (!item?.id) continue;
      const lower = item.id.toLowerCase();
      if (/embed|guard|whisper/i.test(lower)) continue;
      const baseScore = /70b|120b|qwen|deepseek|llama-4/i.test(lower) ? 90 : 84;
      discovered.push({
        id: `cerebras:${item.id}`,
        provider: 'cerebras',
        model: item.id,
        display_name: `Cerebras ${item.id}`,
        roles: ['live_fast', 'deep_analysis'],
        is_free: true,
        supports_audio: false,
        context_length: 65536,
        defaultScore: baseScore
      });
    }

    return discovered.slice(0, 5);
  }

  // --- CANARY EVALUATION (Mide calidad real JSON + fidelidad en español + latencia) ---

  _scoreCanaryOutput(rawText, latencyMs) {
    if (!rawText || typeof rawText !== 'string') return { ok: false, score: 0, reason: 'Respuesta vacía' };

    let parsed = null;
    try {
      const cleaned = rawText.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim();
      const first = cleaned.indexOf('{');
      const last = cleaned.lastIndexOf('}');
      parsed = JSON.parse(first !== -1 && last > first ? cleaned.slice(first, last + 1) : cleaned);
    } catch (_) {
      return { ok: false, score: 15, reason: 'JSON inválido' };
    }

    let score = 30; // JSON válido
    const fullStr = JSON.stringify(parsed).toLowerCase();

    // Decisión 1: HikCentral / viernes
    if (fullStr.includes('hikcentral') && fullStr.includes('viernes')) score += 15;
    else if (fullStr.includes('hikcentral')) score += 8;

    // Decisión 2: presupuesto 450
    if (fullStr.includes('450')) score += 15;

    // Acción 1: Carlos + jueves
    const actionsStr = JSON.stringify(parsed.actionItems || []).toLowerCase();
    if (actionsStr.includes('carlos') && actionsStr.includes('jueves')) score += 15;
    else if (actionsStr.includes('carlos')) score += 8;

    // Acción 2: Ana + respaldo / mañana
    if (actionsStr.includes('ana') && (actionsStr.includes('respaldo') || actionsStr.includes('mañana') || actionsStr.includes('10'))) score += 15;
    else if (actionsStr.includes('ana')) score += 8;

    // Bonus de velocidad real
    if (latencyMs <= 1500) score += 10;
    else if (latencyMs <= 3000) score += 7;
    else if (latencyMs <= 5000) score += 4;
    else score += 1;

    return { ok: true, score: Math.min(100, Math.max(20, score)), reason: 'ok' };
  }

  async probeSingleModel(entry, timeoutMs = 5500) {
    const start = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      let rawText = '';

      if (entry.provider === 'groq') {
        const isReasoningModel = /gpt-oss|deepseek-r1|qwq/i.test(entry.model);
        const groqBody = {
          model: entry.model,
          messages: [
            { role: 'system', content: 'Responde estrictamente con JSON válido sin markdown.' },
            { role: 'user', content: CANARY_TEST_PROMPT }
          ],
          temperature: 0.0,
          max_tokens: /qwen3\.8-27b/i.test(entry.model) ? 850 : 1200
        };
        if (!isReasoningModel) {
          groqBody.response_format = { type: 'json_object' };
        }
        const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${config.GROQ_API_KEY}`
          },
          body: JSON.stringify(groqBody),
          signal: controller.signal
        });
        clearTimeout(timer);
        if (!res.ok) {
          const errText = await res.text();
          return { ok: false, status: res.status, error: `Groq (${res.status}): ${errText.slice(0, 180)}` };
        }
        const data = await res.json();
        rawText = data.choices?.[0]?.message?.content || '';
      } else if (entry.provider === 'gemini') {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${entry.model}:generateContent`;
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': config.GEMINI_API_KEY
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: CANARY_TEST_PROMPT }] }],
            generationConfig: {
              temperature: 0.0,
              responseMimeType: 'application/json'
            }
          }),
          signal: controller.signal
        });
        clearTimeout(timer);
        if (!res.ok) {
          const errText = await res.text();
          return { ok: false, status: res.status, error: `Gemini (${res.status}): ${errText.slice(0, 180)}` };
        }
        const data = await res.json();
        rawText = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
      } else if (entry.provider === 'openrouter') {
        const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${config.OPENROUTER_API_KEY}`,
            'HTTP-Referer': 'https://pro-actur.vercel.app',
            'X-Title': 'ProActur AI Canary'
          },
          body: JSON.stringify({
            model: entry.model,
            messages: [
              { role: 'system', content: 'Responde únicamente en JSON válido.' },
              { role: 'user', content: CANARY_TEST_PROMPT }
            ],
            temperature: 0.0,
            max_tokens: 1200
          }),
          signal: controller.signal
        });
        clearTimeout(timer);
        if (!res.ok) {
          const errText = await res.text();
          return { ok: false, status: res.status, error: `OpenRouter (${res.status}): ${errText.slice(0, 180)}` };
        }
        const data = await res.json();
        rawText = data.choices?.[0]?.message?.content || '';
      } else if (entry.provider === 'cerebras') {
        const res = await fetch('https://api.cerebras.ai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${config.CEREBRAS_API_KEY}`
          },
          body: JSON.stringify({
            model: entry.model,
            messages: [
              { role: 'system', content: 'Responde únicamente en JSON válido.' },
              { role: 'user', content: CANARY_TEST_PROMPT }
            ],
            temperature: 0.0,
            max_tokens: 1200
          }),
          signal: controller.signal
        });
        clearTimeout(timer);
        if (!res.ok) {
          const errText = await res.text();
          return { ok: false, status: res.status, error: `Cerebras (${res.status}): ${errText.slice(0, 180)}` };
        }
        const data = await res.json();
        rawText = data.choices?.[0]?.message?.content || '';
      } else {
        clearTimeout(timer);
        return { ok: false, error: `Proveedor no soportado: ${entry.provider}` };
      }

      const latencyMs = Date.now() - start;
      const evalRes = this._scoreCanaryOutput(rawText, latencyMs);
      return {
        ok: evalRes.ok,
        score: evalRes.score,
        latencyMs,
        reason: evalRes.reason
      };
    } catch (err) {
      clearTimeout(timer);
      return {
        ok: false,
        error: err.name === 'AbortError' ? `Timeout (${timeoutMs}ms)` : err.message
      };
    }
  }

  /**
   * Sincronización completa (Cron diario o manual):
   * 1. Descubre catálogos vivos en paralelo (Groq, Gemini, OpenRouter, Cerebras).
   * 2. Marca modelos desaparecidos y registra modelos gratuitos nuevos.
   * 3. Ejecuta Canary Eval (en paralelo controlado) dentro del presupuesto de tiempo.
   * 4. Persiste ranking actualizado en Supabase.
   */
  async syncAndEvaluateRegistry({ maxEvalModels = 10, timeBudgetMs = 30000 } = {}) {
    const startedAt = Date.now();
    await this.ensureLoaded(true);

    // 1. Auto-descubrimiento paralelo
    const [groqDisc, geminiDisc, orDisc, cerebrasDisc] = await Promise.all([
      this.discoverGroqModels(),
      this.discoverGeminiModels(),
      this.discoverOpenRouterFreeModels(),
      this.discoverCerebrasModels()
    ]);

    const discoveredAll = [...groqDisc, ...geminiDisc, ...orDisc, ...cerebrasDisc];
    const discoveredByProvider = {
      groq: new Set(groqDisc.map(m => m.id)),
      gemini: new Set(geminiDisc.map(m => m.id)),
      openrouter: new Set(orDisc.map(m => m.id)),
      cerebras: new Set(cerebrasDisc.map(m => m.id))
    };

    let addedCount = 0;
    let reactivatedCount = 0;

    for (const d of discoveredAll) {
      const prev = this.modelsMap.get(d.id);
      if (!prev) {
        this.modelsMap.set(d.id, {
          id: d.id,
          provider: d.provider,
          model: d.model,
          display_name: d.display_name,
          roles: d.roles,
          is_free: true,
          supports_audio: d.supports_audio,
          context_length: d.context_length,
          quality_score: d.defaultScore || 78,
          latency_ms: 2000,
          status: 'active',
          consecutive_failures: 0,
          cooldown_until: null,
          last_error: null,
          last_tested_at: null,
          updated_at: new Date().toISOString()
        });
        addedCount++;
      } else {
        // Actualizar metadata de catálogo y reactivar si había estado en cooldown
        const updated = {
          ...prev,
          display_name: d.display_name || prev.display_name,
          context_length: d.context_length || prev.context_length,
          supports_audio: d.supports_audio,
          updated_at: new Date().toISOString()
        };
        if (prev.status === 'cooldown') {
          updated.status = 'active';
          updated.cooldown_until = null;
          reactivatedCount++;
        }
        this.modelsMap.set(d.id, updated);
      }
    }

    // Si OpenRouter devolvió catálogo vivo, desactivar viejos `:free` que ya dejaron de ser gratuitos
    if (discoveredByProvider.openrouter.size > 0) {
      for (const [id, entry] of this.modelsMap.entries()) {
        if (
          entry.provider === 'openrouter' &&
          !IMMORTAL_ALIASES.has(id) &&
          !discoveredByProvider.openrouter.has(id)
        ) {
          this.modelsMap.set(id, {
            ...entry,
            status: 'disabled',
            last_error: 'Rotado fuera del catálogo :free de OpenRouter',
            updated_at: new Date().toISOString()
          });
        }
      }
    }

    // 2. Seleccionar candidatos de chat para Canary Eval (priorizar los no probados o los más antiguos)
    const evalCandidates = Array.from(this.modelsMap.values())
      .filter(m =>
        this.isProviderConfigured(m.provider) &&
        m.status !== 'disabled' &&
        !m.roles.every(r => r === 'stt')
      )
      .sort((a, b) => {
        const ta = a.last_tested_at ? new Date(a.last_tested_at).getTime() : 0;
        const tb = b.last_tested_at ? new Date(b.last_tested_at).getTime() : 0;
        if (ta !== tb) return ta - tb; // Los nunca probados primero
        return (b.quality_score || 0) - (a.quality_score || 0);
      })
      .slice(0, maxEvalModels);

    // Evaluar en lotes paralelos de 3 respetando el presupuesto de tiempo
    const evalResults = [];
    const batchSize = 3;
    for (let i = 0; i < evalCandidates.length; i += batchSize) {
      const elapsed = Date.now() - startedAt;
      if (elapsed > timeBudgetMs - 6500) break;

      const batch = evalCandidates.slice(i, i + batchSize);
      const batchOutcomes = await Promise.all(
        batch.map(async (entry) => {
          const probe = await this.probeSingleModel(entry, 5500);
          const nowIso = new Date().toISOString();

          if (probe.ok) {
            const updated = {
              ...entry,
              status: 'active',
              quality_score: probe.score,
              latency_ms: probe.latencyMs,
              consecutive_failures: 0,
              cooldown_until: null,
              last_error: null,
              last_tested_at: nowIso,
              updated_at: nowIso
            };
            this.modelsMap.set(entry.id, updated);
            return { id: entry.id, ok: true, score: probe.score, latencyMs: probe.latencyMs };
          } else {
            const perm = this.isPermanentError(probe.error);
            const isImmortal = IMMORTAL_ALIASES.has(entry.id);
            const updated = {
              ...entry,
              status: (perm && !isImmortal) ? 'disabled' : 'cooldown',
              cooldown_until: (perm && !isImmortal) ? null : new Date(Date.now() + 10 * 60 * 1000).toISOString(),
              consecutive_failures: (entry.consecutive_failures || 0) + 1,
              last_error: String(probe.error || probe.reason || 'Falló canary').slice(0, 300),
              last_tested_at: nowIso,
              updated_at: nowIso
            };
            this.modelsMap.set(entry.id, updated);
            return { id: entry.id, ok: false, status: updated.status, error: updated.last_error };
          }
        })
      );
      evalResults.push(...batchOutcomes);
    }

    this.lastSyncedAt = Date.now();
    await this.persistAll();

    return {
      success: true,
      storageMode: this.storageMode,
      durationMs: Date.now() - startedAt,
      discoveredCounts: {
        groq: groqDisc.length,
        gemini: geminiDisc.length,
        openrouter: orDisc.length,
        cerebras: cerebrasDisc.length
      },
      addedCount,
      reactivatedCount,
      evaluatedCount: evalResults.length,
      evaluations: evalResults,
      topByRole: {
        live_fast: (await this.getModelsForRole('live_fast', { maxCount: 3 })).map(m => `${m.provider}:${m.model}`),
        deep_analysis: (await this.getModelsForRole('deep_analysis', { maxCount: 3 })).map(m => `${m.provider}:${m.model}`),
        multimodal_audio: (await this.getModelsForRole('multimodal_audio', { maxCount: 2 })).map(m => `${m.provider}:${m.model}`)
      }
    };
  }

  /**
   * Snapshot completo para observabilidad (/api/models/registry)
   */
  async getRegistrySnapshot() {
    await this.ensureLoaded();
    const all = Array.from(this.modelsMap.values()).map(({ _localDirtyAt, ...m }) => ({
      ...m,
      configured: this.isProviderConfigured(m.provider)
    }));
    all.sort((a, b) => (b.quality_score || 0) - (a.quality_score || 0));

    return {
      storageMode: this.storageMode,
      lastSyncedAt: this.lastSyncedAt ? new Date(this.lastSyncedAt).toISOString() : null,
      needsDailySync: !this.lastSyncedAt || (Date.now() - this.lastSyncedAt) > 20 * 60 * 60 * 1000,
      totalModels: all.length,
      activeCount: all.filter(m => m.status === 'active' && m.configured).length,
      cooldownCount: all.filter(m => m.status === 'cooldown').length,
      disabledCount: all.filter(m => m.status === 'disabled').length,
      rankings: {
        live_fast: await this.getModelsForRole('live_fast', { maxCount: 5 }),
        deep_analysis: await this.getModelsForRole('deep_analysis', { maxCount: 5 }),
        multimodal_audio: await this.getModelsForRole('multimodal_audio', { maxCount: 3 })
      },
      models: all
    };
  }
}

module.exports = new ModelRegistryService();
