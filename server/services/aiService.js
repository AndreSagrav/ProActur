const zlib = require('zlib');
const config = require('../config');
const modelRegistryService = require('./modelRegistryService');

const WHISPER_GLOSSARY_CCTV =
  'HikCentral, HikCentral Professional, iVMS-4200, PCNVR, DeepinMind, Hikvision, NVR, DVR.';
const WHISPER_GLOSSARY_TELECOM =
  'VSOL, OLT, ONU, ONT, GPON, XGPON, XGS-PON, ODN, OMCI, OAM, SFP, IPTV, IGMP, IGMPv2, STB, VLAN, SIP, RTP, RTCP, NAT, ALG, DHCPv6, SLAAC, dBm, Huawei, ZTE, Wireshark.';
const WHISPER_GLOSSARY_GENERAL =
  'ProActur, Costa Rica, SINPE Móvil, BAC Credomatic, Banco Popular, Wink, EDUS, CCSS.';

class AIService {
  constructor() {
    this.geminiModel = config.GEMINI_MODEL || 'gemini-4-hydrogen';
    this.openRouterModel = config.OPENROUTER_MODEL || 'openrouter/free';
    this.groqModel = config.GROQ_CHAT_MODEL || 'openai/gpt-oss-120b';
    this.cerebrasModel = config.CEREBRAS_MODEL || 'llama-3.3-70b';
    this.timeoutMs = 120000;
    this._whisperCooldownUntil = new Map();
  }

    /**
   * FLOTA DINÁMICA DE MODELOS INTELIGENTES Y ROBUSTOS PARA LABOR EJECUTIVA:
   * Respaldada por ModelRegistryService (auto-descubrimiento + Canary Eval + Circuit Breaker).
   */
  getGeminiModels() {
    return [
      'gemini-4-hydrogen',
      'gemini-3.8-flash',
      'gemini-3.6-flash',
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite',
      'gemini-flash-lite-latest',
      'gemini-3-flash-preview'
    ];
  }

  getExecutiveModels() {
    return [
      // 1. Google Gemini (Free Tier: contexto gigante 1M y capacidad multimodal)
      { provider: 'gemini', model: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
      { provider: 'gemini', model: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
      { provider: 'gemini', model: 'gemini-3.6-flash', name: 'Gemini 3.6 Flash' },
      { provider: 'gemini', model: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash Lite' },
      { provider: 'gemini', model: 'gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash Lite' },
      { provider: 'gemini', model: 'gemini-flash-lite-latest', name: 'Gemini Flash Lite Latest' },
      // 2. Groq LPU (Ultra-rápido, infraestructura independiente de Google)
      { provider: 'groq', model: 'openai/gpt-oss-120b', name: 'Groq GPT-OSS 120B' },
      { provider: 'groq', model: 'qwen/qwen3.8-27b', name: 'Groq Qwen 3.8 27B' },
      { provider: 'groq', model: 'openai/gpt-oss-20b', name: 'Groq GPT-OSS 20B' },
      // 3. Cerebras WSE (Opcional ultrarrápido si CEREBRAS_API_KEY está configurada)
      { provider: 'cerebras', model: this.cerebrasModel, name: `Cerebras ${this.cerebrasModel}` },
      // 4. OpenRouter Free Tier (Comodín auto-actualizable openrouter/free + modelos :free)
      { provider: 'openrouter', model: 'openrouter/free', name: 'OpenRouter Free Auto-Router' },
      { provider: 'openrouter', model: 'nvidia/nemotron-3.5-super-vl:free', name: 'Nemotron 3.5 Super VL (Free)' },
      { provider: 'openrouter', model: 'recursive/flint-v1.0:free', name: 'Flint v1.0 (Free)' }
    ];
  }

  getAvailableProviders() {
    return {
      gemini: {
        name: 'Google Gemini',
        model: this.geminiModel,
        configured: Boolean(config.GEMINI_API_KEY),
        type: 'multimodal (audio nativo + contexto 1M)'
      },
      groq: {
        name: 'Groq LPU (Ultra-Fast)',
        model: this.groqModel,
        configured: Boolean(config.GROQ_API_KEY),
        type: 'inferencia ultrarrápida + whisper v3'
      },
      cerebras: {
        name: 'Cerebras WSE (Ultra-Fast)',
        model: this.cerebrasModel,
        configured: Boolean(config.CEREBRAS_API_KEY),
        type: 'inferencia ultrarrápida independiente'
      },
      openrouter: {
        name: 'OpenRouter (Free Auto-Router)',
        model: 'openrouter/free',
        configured: Boolean(config.OPENROUTER_API_KEY),
        type: 'agregador multi-modelo auto-actualizable'
      }
    };
  }

  buildWhisperPrompt(meetingTitle = '') {
    // NUNCA inyectar listas de marcas (HikCentral, etc.) ni texto previo de la transcripción en prompt:
    // Whisper repite literalmente las listas del prompt durante pausas o ruido de fondo.
    const cleanTitle = (meetingTitle && !this.isGenericTitle(meetingTitle)) ? meetingTitle.trim() : '';
    if (!cleanTitle) return '';
    if (/hikcentral|ivms|pcnvr|deepinmind|fallos\s+en\s+transcripci[oó]n|alucinaciones\s+de\s+whisper/i.test(cleanTitle)) {
      return '';
    }
    return cleanTitle.slice(0, 80);
  }

  /**
   * Elimina bucles de alucinación de Whisper (palabras/frases repetidas en cadena) y ecos del prompt.
   */
  collapseWhisperLoops(text) {
    if (!text || typeof text !== 'string') return '';
    let out = text;
    // Ecos del prompt de glosario y listas filtradas literalmente por Whisper
    out = out.replace(/\b(?:Vocabulario clave|Contexto previo)\s*[:,]?\s*(?:etc\.?)?/gi, ' ');
    out = out.replace(/\bHikCentral\s*,\s*HikCentral\s+Professional[\s\S]{0,140}?(?:DVR|NVR|DeepinMind|PCNVR)\.?/gi, ' ');
    out = out.replace(/\b(?:HikCentral\s+Professional|iVMS-4200|PCNVR|DeepinMind)(?:\s*[,;/]\s*(?:HikCentral(?:\s+Professional)?|iVMS-4200|PCNVR|DeepinMind|Hikvision|NVR|DVR)){2,}\.?/gi, ' ');
    out = out.replace(/\bV-?SOL\s*,\s*(?:INCE\s*,\s*)?OLT\s*,\s*ONU\s*,\s*ONT[\s\S]{0,200}?(?:Wireshark|RTP)\.?/gi, ' ');
    out = out.replace(/\b(?:sose\s+of\s+this|for\s+the\s+musical\s+service|the\s+lord\s+has\s+fulfilled|tla[-\s]?tv)\b/gi, ' ');
    // Dos pasadas para limpiar bucles anidados (ej. "Tema no no no. Tema no no no. Tema no no no")
    // sin recortar nunca subcadenas dentro de palabras (anclado por (?<![\p{L}\p{N}])).
    for (let pass = 0; pass < 2; pass++) {
      for (let n = 4; n >= 1; n--) {
        const phrase = n === 1
          ? `([\\p{L}\\p{N}'’-]+)`
          : `([\\p{L}\\p{N}'’-]+(?:[\\s.,;:!?¡¿…]+[\\p{L}\\p{N}'’-]+){${n - 1}})`;
        const re = new RegExp(`(?<![\\p{L}\\p{N}])${phrase}(?:[\\s.,;:!?¡¿…]+\\1){2,}(?![\\p{L}\\p{N}])`, 'giu');
        out = out.replace(re, '$1');
      }
    }
    // Muletillas residuales de silencio consecutivas
    out = out.replace(/(?:(?<![\p{L}\p{N}])(?:Tema|y|ah|eh|Gracias)(?![\p{L}\p{N}])[\s.,!¡]*){4,}/giu, ' ');
    return out.replace(/\s{2,}/g, ' ').trim();
  }

  buildMeetingPrompt(meetingTitle, rawText) {
    return `
Eres ProActur AI, un asistente ejecutivo y compañero de equipo proactivo de clase mundial.
Tu trabajo es escuchar/leer esta reunión y generar un análisis exhaustivo, estructurado y de alto impacto.

${rawText ? `Notas o transcripción previa provista:\n${rawText}\n` : ''}

REGLA DE IDIOMA Y FIDELIDAD:
- La reunión o audio puede estar en español, inglés, chino u otro idioma, o mezclado. Compréndela en su idioma original y redacta SIEMPRE "title", "summary", "keyTopics", "keyDecisions", "actionItems", "proactiveAdvice" y "tags" en ESPAÑOL profesional.
- Conserva "transcript" limpia en el idioma original hablado (eliminando repeticiones o muletillas sin sentido de silencio).

Debes responder ÚNICAMENTE con un objeto JSON válido (sin markdown, sin bloques de código \`\`\`json, solo el JSON puro) con la siguiente estructura exacta:
{
  "title": "${(meetingTitle && !this.isGenericTitle(meetingTitle)) ? meetingTitle : 'Título ejecutivo conciso (máximo 5 a 7 palabras) que sintetice con precisión el tema central de la reunión'}",
  "summary": "Resumen ejecutivo de 2 o 3 párrafos claros y directos",
  "keyTopics": ["Tema 1", "Tema 2", "Tema 3"],
  "keyDecisions": [
    "Decisión 1 acordada",
    "Decisión 2 acordada"
  ],
  "actionItems": [
    {
      "task": "Descripción clara de la tarea a realizar",
      "assignee": "Nombre del responsable (o 'Por asignar' si no se especifica)",
      "priority": "Alta | Media | Baja",
      "deadline": "Fecha límite o 'Pendiente de definir'",
      "completed": false
    }
  ],
  "proactiveAdvice": [
    "Consejo proactivo o alerta de riesgo que el equipo debería considerar para esta reunión"
  ],
  "transcript": "Transcripción textual completa y limpia de lo hablado o notas de la reunión",
  "tags": ["Categoría1", "Categoría2"]
}
`;
  }

    /**
   * Extractor de JSON 100% resiliente: nunca falla ante bloques de texto,
   * markdown, comas finales o prefacios generados por cualquier LLM.
   */
  cleanJsonResponse(rawText) {
    if (!rawText) return null;

    let clean = rawText
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    // 1. Intento directo
    try {
      const parsed = JSON.parse(clean);
      return this.normalizeParsedResponse(parsed);
    } catch (_) {}

    // 2. Extracción quirúrgica entre la primera llave { y la última }
    try {
      const firstBrace = clean.indexOf('{');
      const lastBrace = clean.lastIndexOf('}');
      if (firstBrace !== -1 && lastBrace > firstBrace) {
        let jsonSubstring = clean.substring(firstBrace, lastBrace + 1);
        jsonSubstring = jsonSubstring.replace(/,\s*([}\]])/g, '$1');
        const parsed = JSON.parse(jsonSubstring);
        return this.normalizeParsedResponse(parsed);
      }
    } catch (_) {}

    // 3. Extracción heurística por expresiones regulares si el JSON está truncado
    try {
      const summaryMatch = clean.match(/"summary"\s*:\s*"([^"]+)"/i);
      const decisionsMatch = clean.match(/"keyDecisions"\s*:\s*\[([^\]]*)\]/i);
      const adviceMatch = clean.match(/"proactiveAdvice"\s*:\s*\[([^\]]*)\]/i);

      let keyDecisions = [];
      if (decisionsMatch && decisionsMatch[1]) {
        keyDecisions = decisionsMatch[1].split(',').map(s => s.replace(/"/g, '').trim()).filter(Boolean);
      }

      let proactiveAdvice = [];
      if (adviceMatch && adviceMatch[1]) {
        proactiveAdvice = adviceMatch[1].split(',').map(s => s.replace(/"/g, '').trim()).filter(Boolean);
      }

      if (summaryMatch && summaryMatch[1]) {
        return {
          summary: summaryMatch[1],
          keyTopics: ["Puntos clave tratados"],
          keyDecisions,
          actionItems: [],
          proactiveAdvice: proactiveAdvice.length > 0 ? proactiveAdvice : ["Monitorear seguimiento de acuerdos hablados."]
        };
      }
    } catch (_) {}

    return null;
  }

  isGenericTitle(title) {
    if (!title || typeof title !== 'string') return true;
    const clean = title.trim();
    if (clean.length < 3) return true;
    const lower = clean.toLowerCase();
    const genericPatterns = [
      /^reuni[oó]n\s*(en\s*vivo|grabada|sin\s*t[ií]tulo)?\s*(\d+[/.-]\d+.*)?$/i,
      /^reuni[oó]n\s*\d+[/.-]\d+.*$/i,
      /^ej\.\s*sincronizaci[oó]n/i,
      /^ejemplo/i,
      /^nueva reuni[oó]n/i,
      /^notas de reuni[oó]n/i,
      /^sin t[ií]tulo/i,
      /^t[ií]tulo conciso/i
    ];
    return genericPatterns.some(p => p.test(clean)) || lower === 'reunión' || lower === 'reunion';
  }

  normalizeParsedResponse(parsed) {
    if (!parsed || typeof parsed !== 'object') return null;
    const normalizedTitle = (parsed.title && typeof parsed.title === 'string' && !this.isGenericTitle(parsed.title))
      ? parsed.title.trim()
      : undefined;

    return {
      title: normalizedTitle,
      summary: parsed.summary || 'Resumen en proceso de estructuración...',
      keyTopics: Array.isArray(parsed.keyTopics) ? parsed.keyTopics : [],
      keyDecisions: Array.isArray(parsed.keyDecisions) ? parsed.keyDecisions : [],
      actionItems: Array.isArray(parsed.actionItems) ? parsed.actionItems.map(item => ({
        task: item.task || 'Tarea acordada',
        assignee: item.assignee || 'Por asignar',
        priority: item.priority || 'Alta',
        deadline: item.deadline || 'Pendiente',
        completed: Boolean(item.completed)
      })) : [],
      proactiveAdvice: Array.isArray(parsed.proactiveAdvice) ? parsed.proactiveAdvice : [],
      ...(typeof parsed.transcript === 'string' && parsed.transcript.trim() ? { transcript: parsed.transcript.trim() } : {}),
      ...(typeof parsed.fidelityScore === 'number' ? { fidelityScore: parsed.fidelityScore } : {}),
      ...(Array.isArray(parsed.correctionsMade) ? { correctionsMade: parsed.correctionsMade } : {})
    };
  }

  /**
   * Respaldo local determinista (Cero Fallo Absoluto):
   * Si todos los proveedores externos fallan (ej. corte de internet o caída de API global),
   * el sistema sintetiza y extrae tareas y acuerdos localmente sin dejar la pantalla en blanco.
   */
  generateDeterministicFallback(text, meetingTitle, userNotes) {
    const combined = [text, userNotes].filter(Boolean).join('. ');
    const sentences = combined.split(/[.\n]+/).map(s => s.trim()).filter(s => s.length > 8);

    const actionKeywords = /entregar|revisar|enviar|validar|aprobar|diseñar|preparar|llamar|coordinar|hacer/i;
    const decisionKeywords = /acordamos|se decide|definido|aprobado|fijado|quedamos en|compromiso/i;
    const daysKeywords = /lunes|martes|miércoles|miercoles|jueves|viernes|sábado|sabado|domingo|mañana|hoy/i;

    const actionItems = [];
    const keyDecisions = [];

    sentences.forEach(s => {
      if (decisionKeywords.test(s)) {
        keyDecisions.push(s);
      } else if (actionKeywords.test(s)) {
        const dayMatch = s.match(daysKeywords);
        actionItems.push({
          task: s,
          assignee: 'Por asignar',
          priority: 'Alta',
          deadline: dayMatch ? dayMatch[0] : 'Próximamente',
          completed: false
        });
      }
    });

    const summaryText = sentences.slice(0, 3).join('. ');

    return {
      summary: summaryText ? (summaryText + ' (Procesado por motor local resiliente).') : 'Sesión activa. Detectando acuerdos y tareas conforme se conversa...',
      keyTopics: ['Seguimiento de sesión'],
      keyDecisions: keyDecisions.slice(0, 5),
      actionItems: actionItems.slice(0, 5),
      proactiveAdvice: ['Verificar asignaciones y plazos identificados en esta sección.'],
      transcript: text || userNotes || ''
    };
  }
  filterWhisperHallucinations(text) {
    if (!text || typeof text !== 'string') return '';
    const cleaned = this.collapseWhisperLoops(text.trim());
    if (!cleaned) return '';

    const globalHallucinations = [
      /^subt[íi]tulos realizados por.*$/i,
      /^subtitles?\s+by.*$/i,
      /^transcribed\s+by.*$/i,
      /^amara\.org$/i,
      /^gracias por ver.*$/i,
      /^thanks?\s+for\s+watching.*$/i,
      /^(?:please\s+)?suscr[íi]bete.*$/i,
      /^please\s+subscribe.*$/i,
      /^all\s+rights\s+reserved.*$/i,
      /^m[úu]sica$/i,
      /^\[(?:m[úu]sica|music|applause|aplausos|silence|silencio|laughter)\]$/i,
      /^tla[-\s]?tv$/i,
      /\bsose\s+of\s+this\b/i,
      /\bfor\s+the\s+musical\s+service\b/i,
      /\bthe\s+lord\s+has\s+fulfilled\b/i,
      /\btla[-\s]?tv\b/i,
      /^[\s.,…\-_!?¡¿]+$/
    ];
    if (globalHallucinations.some(p => p.test(cleaned))) return '';

    // Descartar alucinaciones cortas típicas de Whisper ante silencio o ruido ambiental
    const normalizedShort = cleaned
      .replace(/[¡!¿?.,;:…"'()[\]]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (normalizedShort.length <= 45) {
      const shortSilenceNoise = [
        /^(?:(?:la\s+)?baja\s+y\s+)?(?:muchas\s+)?gracias(?:\s+a\s+todos)?$/i,
        /^(?:gracias(?:\s+gracias)*)$/i,
        /^(?:ok|s[ií]|bueno|bien|vale)\s+gracias$/i,
        /^(?:hasta\s+luego|nos\s+vemos|adi[oó]s|de\s+nada)$/i,
        /^(?:thank\s+you|thanks(?:\s+for\s+watching)?|bye|you|tema|tema\s+no|tla[-\s]?tv)$/i
      ];
      if (shortSilenceNoise.some(p => p.test(normalizedShort))) return '';
    }

    return cleaned;
  }

  /**
   * Normaliza errores fonéticos frecuentes de ASR para términos técnicos del dominio.
   */
  normalizeDomainTerminology(text) {
    if (!text || typeof text !== 'string') return '';
    const hasCctvContext = /\b(?:hikvision|cctv|c[aá]mara(?:s)?\s+de\s+seguridad|videovigilancia|grabador\s+(?:nvr|dvr))\b/i.test(text);
    const cctvReplacements = [
      [/\b(?:XEMERAL|Getic\s+Central|Psy\s*Central|Hic\s+Central|Hik\s+Central|KDIC\s+Central)\b/gi, 'HikCentral'],
      [/\b(?:IBMS|IBM\s+S)\b/gi, 'iVMS-4200'],
      [/\bPCNBR\b/gi, 'PCNVR'],
      [/\bDeepming\b/gi, 'DeepinMind']
    ];
    const telecomReplacements = [
      [/\bBILAM\b/gi, 'VLAN'],
      [/\bIGNP\b/gi, 'IGMP'],
      [/\bIGMP\s*B2\b/gi, 'IGMPv2'],
      [/\bWai[-\s]?Mashar\b/gi, 'Wireshark'],
      [/\bEgoiyuu?\b/gi, 'ONU'],
      [/\bOvanuels?\b/gi, 'ONUs'],
      [/\bGpong\b/gi, 'GPON'],
      [/\bXJS[-\s]?PON\b/gi, 'XGS-PON'],
      [/\bDFCB6\b/gi, 'DHCPv6'],
      [/\bIPUES\s*6\b/gi, 'IPv6'],
      [/\bVODR1600\b/gi, 'VODN1600'],
      [/\bn\s*=\s*0\s*,\s*o\s*=\s*1\b/gi, 'M=0, O=1']
    ];
    let out = text;
    if (hasCctvContext) {
      for (const [pattern, replacement] of cctvReplacements) {
        out = out.replace(pattern, replacement);
      }
    }
    for (const [pattern, replacement] of telecomReplacements) {
      out = out.replace(pattern, replacement);
    }
    return out;
  }

  /**
   * Detecta frases contaminadas generadas por alucinaciones de cierre/bajas al inicio de sesión.
   */
  isPoisonedLiveItem(text) {
    if (!text || typeof text !== 'string') return false;
    const trimmed = text.trim();
    if (!trimmed) return true;
    return /gesti[oó]n de bajas|tr[aá]mites de bajas|bajas administrativas|bajas mencionadas|revisar las bajas|la sesi[oó]n (?:ha |haya )?conclu(?:y[oó]|ido)|finalizaci[oó]n formal de la sesi[oó]n|cierre de reuni[oó]n|cierre definitivo de la sesi[oó]n|cierre de ciclo acad[eé]mico|agradecimientos finales|agradecimiento(?:s)? y cortes[ií]a inicial|comentarios informales de cierre|comentarios de cierre|archivar la sesi[oó]n|transcripci[oó]n actual est[aá] incompleta|despedida y cierre formal|^inicio de la? sesi[oó]n$|continuar con la exposici[oó]n|mantener la (?:sesi[oó]n|transmisi[oó]n) abierta|mantener la interacci[oó]n en el chat|continuar la transmisi[oó]n|fomento de interacci[oó]n de la audiencia|mientras el orador formula las preguntas finales|mientras el orador contin[uú]a su intervenci[oó]n/i.test(trimmed);
  }

  sanitizeSummaryText(summary) {
    if (!summary || typeof summary !== 'string') return '';
    const lines = summary
      .split(/\r?\n/)
      .map(line => {
        const trimmed = line.trim();
        if (!trimmed) return '';
        const sentences = trimmed
          .split(/(?<=[.!?])\s+(?=[A-ZÁÉÍÓÚÑ¡¿🔴📋📌•-])/)
          .filter(sentence => !this.isPoisonedLiveItem(sentence));
        return this.normalizeDomainTerminology(sentences.join(' ').trim());
      })
      .filter(Boolean);

    let formatted = lines
      .map((line, idx) => {
        const isBullet = /^[•\-*]\s+/.test(line);
        const prevIsBullet = idx > 0 && /^[•\-*]\s+/.test(lines[idx - 1]);
        const prevIsHeader = idx > 0 && /^(?:📌|📋)\s*/.test(lines[idx - 1]);
        if (idx === 0) return line;
        return (isBullet && (prevIsBullet || prevIsHeader)) ? `\n${line}` : `\n\n${line}`;
      })
      .join('')
      .trim();

    if (formatted.length > 1400) {
      const compactLines = formatted.split(/\r?\n/).filter(Boolean);
      const nowLine = compactLines.find(l => l.startsWith('🔴')) || compactLines[0] || '';
      const bullets = compactLines.filter(l => /^[•\-*]\s+/.test(l)).slice(0, 6);
      if (bullets.length > 0) {
        const rebuilt = [nowLine, '📌 EVOLUCIÓN Y SÍNTESIS:', ...bullets].filter(Boolean).join('\n');
        formatted = rebuilt.slice(0, 1400).trim();
      } else {
        const cut = formatted.slice(0, 1397);
        const lastPeriod = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf(' '));
        formatted = (lastPeriod > 500 ? cut.slice(0, lastPeriod + 1) : cut).trim();
      }
    }

    return formatted;
  }

  sanitizePreviousContext(previousContext) {
    if (!previousContext || typeof previousContext !== 'object') return null;
    const rawTitle = typeof previousContext.title === 'string' ? previousContext.title.trim() : '';
    const cleanTitle = (rawTitle && !this.isPoisonedLiveItem(rawTitle))
      ? this.normalizeDomainTerminology(rawTitle)
      : '';

    const pickLatestSlice = (arr) => {
      if (!Array.isArray(arr)) return [];
      return arr.length > 25 ? arr.slice(-40).reverse() : arr;
    };

    return {
      ...previousContext,
      title: cleanTitle || undefined,
      summary: this.sanitizeSummaryText(previousContext.summary || ''),
      keyTopics: this.mergeUniqueStrings([], pickLatestSlice(previousContext.keyTopics), 16),
      keyDecisions: this.mergeUniqueStrings([], pickLatestSlice(previousContext.keyDecisions), 16),
      actionItems: this.mergeActionItems([], pickLatestSlice(previousContext.actionItems), 14),
      proactiveAdvice: this.mergeUniqueStrings([], pickLatestSlice(previousContext.proactiveAdvice), 12)
    };
  }

  normalizeCompareKey(text) {
    return String(text || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\w\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  extractSignificantTokens(text) {
    const stopWords = new Set([
      'de', 'la', 'el', 'los', 'las', 'en', 'para', 'por', 'con', 'una', 'uno',
      'unos', 'unas', 'del', 'al', 'que', 'como', 'sobre', 'entre', 'se', 'su',
      'sus', 'sin', 'ante', 'tras', 'hacia', 'desde', 'hasta', 'durante', 'mediante'
    ]);
    const key = this.normalizeCompareKey(text);
    const tokens = key.split(' ').filter(w => w.length > 2 && !stopWords.has(w));
    return new Set(tokens);
  }

  isSemanticallyDuplicate(tokensA, tokensB) {
    if (!tokensA || !tokensB || tokensA.size === 0 || tokensB.size === 0) return false;
    let intersection = 0;
    for (const token of tokensA) {
      if (tokensB.has(token)) intersection += 1;
    }
    const union = tokensA.size + tokensB.size - intersection;
    if (union > 0 && (intersection / union) >= 0.55) return true;
    const minSize = Math.min(tokensA.size, tokensB.size);
    return minSize >= 3 && (intersection / minSize) >= 0.8;
  }

  mergeUniqueStrings(prevList = [], newList = [], maxItems = 16) {
    const result = [];
    const seenKeys = new Set();
    const keptTokenSets = [];
    // Priorizar ítems recientes primero y luego previos útiles, depurando ruido y redundancias
    const candidates = [
      ...(Array.isArray(newList) ? newList : []),
      ...(Array.isArray(prevList) ? prevList : [])
    ];

    for (const item of candidates) {
      if (typeof item !== 'string') continue;
      const cleaned = this.normalizeDomainTerminology(item.trim());
      if (!cleaned || this.isPoisonedLiveItem(cleaned)) continue;

      const key = this.normalizeCompareKey(cleaned);
      if (!key || seenKeys.has(key)) continue;

      const tokens = this.extractSignificantTokens(cleaned);
      if (keptTokenSets.some(existing => this.isSemanticallyDuplicate(tokens, existing))) {
        continue;
      }

      seenKeys.add(key);
      keptTokenSets.push(tokens);
      result.push(cleaned);
      if (result.length >= maxItems) break;
    }
    return result;
  }

  mergeActionItems(prevItems = [], newItems = [], maxItems = 14) {
    const result = [];
    const seenKeys = new Set();
    const keptTokenSets = [];
    const candidates = [
      ...(Array.isArray(newItems) ? newItems : []),
      ...(Array.isArray(prevItems) ? prevItems : [])
    ];

    for (const raw of candidates) {
      if (!raw) continue;
      const rawTask = typeof raw === 'string' ? raw : (raw.task || raw.text || raw.title || '');
      const cleanTask = this.normalizeDomainTerminology(String(rawTask).trim());
      if (!cleanTask || this.isPoisonedLiveItem(cleanTask)) continue;

      const item = typeof raw === 'string'
        ? { task: cleanTask, assignee: 'Por asignar', priority: 'Alta', deadline: 'Pendiente', completed: false }
        : {
            task: cleanTask,
            assignee: raw.assignee || 'Por asignar',
            priority: raw.priority || 'Alta',
            deadline: raw.deadline || 'Pendiente',
            completed: Boolean(raw.completed)
          };

      const key = this.normalizeCompareKey(item.task);
      if (!key || seenKeys.has(key)) continue;

      const tokens = this.extractSignificantTokens(item.task);
      if (keptTokenSets.some(existing => this.isSemanticallyDuplicate(tokens, existing))) {
        continue;
      }

      seenKeys.add(key);
      keptTokenSets.push(tokens);
      result.push(item);
      if (result.length >= maxItems) break;
    }
    return result;
  }

  appendTranscriptDelta(baseTranscript = '', delta = '') {
    const base = (baseTranscript || '').trim();
    const next = (delta || '').trim();
    if (!next) return base;
    if (!base) return next;
    // Evitar duplicar si el final ya contiene exactamente este fragmento
    const baseTail = this.normalizeCompareKey(base.slice(-Math.max(next.length + 20, 80)));
    const nextKey = this.normalizeCompareKey(next);
    if (nextKey && baseTail.includes(nextKey)) {
      return base;
    }
    return `${base} ${next}`.trim();
  }

  _extractTechnicalKeywords(text = '') {
    const rawStr = String(text || '');
    const stopWords = new Set([
      'como', 'cual', 'cuales', 'quien', 'quienes', 'cuando', 'donde', 'porque', 'para',
      'sobre', 'entre', 'este', 'esta', 'estos', 'estas', 'todo', 'toda', 'todos', 'todas',
      'algo', 'dijo', 'dijeron', 'hablo', 'hablaron', 'reunion', 'reuniones', 'seminario',
      'clase', 'resumen', 'tema', 'temas', 'selecciona', 'opcion', 'opciones', 'puede',
      'puedes', 'pueden', 'solo', 'sola', 'parte', 'siempre', 'posible', 'forma', 'elementos',
      'diferencia', 'siguiente', 'siguientes', 'respuesta', 'respuestas', 'correcta', 'incorrecta',
      'pregunta', 'preguntas', 'sistema', 'tambien', 'tiene', 'tienen', 'permite', 'permiten',
      'dobby', 'favor', 'dime', 'explica', 'explicame', 'buscar', 'busca', 'internet',
      'transcripcion', 'transcripciones', 'ultimos', 'ultimo', 'ultima', 'dias', 'semana',
      'video', 'equipo', 'equipos', 'falla', 'fallas', 'valor', 'valores', 'parametro',
      'parametros', 'protocolo', 'protocolos', 'configuracion', 'comando', 'comandos',
      'indica', 'segun', 'exacto', 'exactos', 'exacta', 'prueba', 'debe', 'deben',
      'capacitacion', 'sesion', 'sesiones', 'material', 'materiales', 'escenario',
      'escenarios', 'tecnico', 'tecnica', 'tecnicos', 'archivo', 'archivos', 'usuario',
      'red', 'redes', 'puerto', 'puertos', 'canal', 'canales', 'modo', 'modos', 'caso',
      'casos', 'punto', 'puntos', 'paso', 'pasos', 'usando', 'desde', 'hasta', 'antes',
      'despues', 'hacer', 'realizar', 'nivel', 'nombre', 'modelo', 'tipo'
    ]);

    const shortTechWhitelist = new Set([
      'onu', 'olt', 'odn', 'sip', 'nat', 'alg', 'mru', 'lcp', 'stb', 'pon', 'p2p',
      'dfs', 'ac', 'ap', 'ra', 'rx', 'tx', 'qos', 'cli', 'wan', 'lan', 'dns', 'arp',
      'mac', 'ip', 'tv', 'db', 'dbm', 'ns', 'nm', 'acs', 'cpe', 'tr', 'voip', 'iptv',
      'igmp', 'stun', 'otdr', 'ince', 'vlan', 'dhcp', 'gpon', 'epon', 'omci', 'vsol',
      'wifi', 'soap', 'http', 'udp', 'tcp', 'rtp', 'rtcp', 'pppoe', 'slaac', 'ipv4',
      'ipv6', 'onus'
    ]);

    const norm = this.normalizeCompareKey(rawStr);
    const rawIdentifiers = [];
    // Capturar códigos compuestos como tr-069 -> tr069, m=0, o=1, 25dB, etc.
    const compactMatches = rawStr.match(/[a-zA-Z0-9]+(?:[-_.][a-zA-Z0-9]+)+|[a-zA-Z]=[01]/g) || [];
    for (const cm of compactMatches) {
      const collapsed = this.normalizeCompareKey(cm).replace(/\s+/g, '');
      if (collapsed.length >= 3) rawIdentifiers.push(collapsed);
      if (cm.includes('_')) rawIdentifiers.push(cm.toLowerCase());
    }

    const candidates = [...norm.split(' '), ...rawIdentifiers].filter(Boolean);
    const keywords = [];
    const seen = new Set();
    const rareTechTokens = new Set();

    for (const token of candidates) {
      if (!token || seen.has(token)) continue;
      if (stopWords.has(token)) continue;

      const isWhitelisted = shortTechWhitelist.has(token);
      const hasDigit = /\d/.test(token);
      const hasUnderscore = token.includes('_');
      const keep = isWhitelisted || (hasDigit && token.length >= 3) || token.length >= 4;
      if (!keep) continue;

      seen.add(token);
      keywords.push(token);

      if (isWhitelisted || hasDigit || hasUnderscore || token.length >= 7) {
        rareTechTokens.add(token);
      }
    }

    return { keywords, rareTechTokens };
  }

  _countTokenMatches(normText = '', token = '', maxCap = 3) {
    if (!normText || !token) return 0;
    if (token.length <= 3) {
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(?:^|[^a-z0-9_])${escaped}(?:$|[^a-z0-9_])`, 'g');
      let count = 0;
      while (re.exec(normText) !== null) {
        count += 1;
        if (count >= maxCap) break;
      }
      return count;
    }
    if (!normText.includes(token)) return 0;
    return Math.min(maxCap, normText.split(token).length - 1);
  }

  buildSmartTranscriptContext(transcript = '', question = '', maxChars = 90000) {
    const text = (transcript || '').trim();
    if (!text) return 'Transcripción no disponible aún.';
    if (text.length <= maxChars) return text;

    const { keywords, rareTechTokens } = this._extractTechnicalKeywords(question);

    const hasKeywords = keywords.length > 0;
    const headSize = Math.floor(maxChars * (hasKeywords ? 0.08 : 0.14)); // Apertura
    const tailSize = Math.floor(maxChars * (hasKeywords ? 0.12 : 0.36)); // Lo más reciente
    const middleBudget = Math.max(200, maxChars - headSize - tailSize);

    const head = text.slice(0, headSize);
    const tail = text.slice(-tailSize);
    const middleText = text.slice(headSize, text.length - tailSize);

    const chunkSize = maxChars <= 5000 ? 650 : (maxChars <= 15000 ? 1100 : 1800);
    const stride = hasKeywords ? Math.max(300, Math.floor(chunkSize * 0.55)) : chunkSize;
    const chunks = [];
    for (let i = 0; i < middleText.length; i += stride) {
      const slice = middleText.slice(i, i + chunkSize);
      const norm = this.normalizeCompareKey(slice);
      let score = 0;
      for (const kw of keywords) {
        const matches = this._countTokenMatches(norm, kw, 3);
        if (matches > 0) {
          score += (rareTechTokens.has(kw) ? 16 : 8) + matches * 2;
        }
      }
      chunks.push({ idx: i, slice, score });
      if (i + chunkSize >= middleText.length) break;
    }

    // Seleccionar los mejores chunks sin solapamiento excesivo
    let selected = [];
    if (hasKeywords && chunks.some(c => c.score > 0)) {
      const ranked = [...chunks].sort((a, b) => b.score - a.score);
      let used = 0;
      for (const c of ranked) {
        if (used + c.slice.length > middleBudget) break;
        const overlapsExisting = selected.some(s => Math.abs(s.idx - c.idx) < chunkSize * 0.6);
        if (overlapsExisting) continue;
        selected.push(c);
        used += c.slice.length;
      }
      selected.sort((a, b) => a.idx - b.idx);
    } else {
      const step = Math.max(1, Math.floor(chunks.length / Math.max(1, Math.floor(middleBudget / chunkSize))));
      let used = 0;
      for (let i = 0; i < chunks.length; i += step) {
        if (used + chunks[i].slice.length > middleBudget) break;
        selected.push(chunks[i]);
        used += chunks[i].slice.length;
      }
    }

    const middleFormatted = selected.map(c => c.slice).join('\n[...]\n');
    return `[INICIO DE LA SESIÓN]\n${head}\n\n[FRAGMENTOS RELEVANTES INTERMEDIOS]\n${middleFormatted}\n\n[PARTE MÁS RECIENTE / CIERRE]\n${tail}`;
  }

  buildLivePrompt(meetingTitle, recentTranscript, newChunkText = '', previousContext = null, userNotes = '', audioOnlyMode = false) {
    return `
Eres ProActur AI, el copiloto ejecutivo y tomador de notas experto de una sesión o reunión EN CURSO EN TIEMPO REAL.
Tu misión es tomar notas completas, precisas y acumulativas conforme avanza la sesión SIN inventar contenido.

Título de la sesión: ${meetingTitle || 'Sesión en vivo'}
Estado acumulado previo (consérvalo integrado con lo nuevo, eliminando repeticiones y cualquier relleno sin sustento):
- Resumen acumulado previo: ${JSON.stringify(previousContext?.summary || '')}
- Temas clave previos: ${JSON.stringify(previousContext?.keyTopics || [])}
- Decisiones previas: ${JSON.stringify(previousContext?.keyDecisions || [])}
- Tareas/Compromisos previos: ${JSON.stringify(previousContext?.actionItems || [])}
- Consejos/Alertas previos: ${JSON.stringify(previousContext?.proactiveAdvice || [])}

${userNotes ? `Notas manuales del usuario:\n${userNotes}\n` : ''}
${recentTranscript ? `Contexto reciente de la conversación:\n${recentTranscript}\n` : ''}
${newChunkText ? `LO ÚLTIMO HABLADO AHORA MISMO (Analiza e incorpora esto al instante):\n"${newChunkText}"\n` : (audioOnlyMode ? 'AUDIO ADJUNTO DIRECTO DE ESTE BLOQUE: Escucha atentamente el clip adjunto, transcríbelo fielmente en "transcript" e intégralo al resumen.' : 'Analiza el audio y notas provistas de la sesión.')}

INSTRUCCIONES CRÍTICAS:
1. PROHIBIDO decir "la sesión concluyó", "cierre de reunión", "finalización formal", "gestión de bajas" o "agradecimientos finales": la reunión sigue EN VIVO en curso.
2. En "summary" (máximo 170 palabras), usa siempre este formato limpio:
   - Primera línea: "🔴 AHORA: [1 frase concreta sobre lo que se está tratando en este momento]"
   - Debajo: "📌 EVOLUCIÓN Y SÍNTESIS:" seguido de 1 a 6 viñetas ("•") concretas según evidencia real. Al avanzar la reunión, consolida los temas anteriores y añade los bloques nuevos sin quedar estancado en el inicio.
3. Respeta estrictamente la terminología real del tema principal de esta sesión. PROHIBIDO centrar la minuta en herramientas ajenas (como HikCentral o iVMS) si solo hubo 1 o 2 menciones sueltas o ruido de glosario, y PROHIBIDO resumir quejas del micrófono o "fallos de transcripción" cuando haya tema técnico o de negocio real.
4. CERO RELLENO CORPORATIVO, PERO SÍ RIGOR EN DECISIONES Y TAREAS:
   - PROHIBIDO poner meta-decisiones sobre la llamada en "keyDecisions" ("Mantener la sesión abierta", "Continuar con la exposición", "Mantener la interacción en el chat", "Continuar la transmisión").
   - En reuniones de negocio, "keyDecisions" guarda acuerdos tomados y "actionItems" guarda compromisos con responsable/plazo.
   - En CAPACITACIONES, CURSOS O SESIONES TÉCNICAS, NO dejes vacíos estos campos: "keyDecisions" DEBE extraer las reglas técnicas clave, criterios de diseño, umbrales obligatorios y conclusiones operativas enseñadas (ej. topología de conexiones, límites de potencia, modos de operación), y "actionItems" DEBE extraer procedimientos prácticos, pasos de configuración y validaciones de diagnóstico explicadas en la sesión. Si no hay contenido real todavía, devuelve [].
5. ${audioOnlyMode
  ? 'AUDIO ADJUNTO DIRECTO: Escucha con máxima atención el clip de audio adjunto y transcribe en "transcript" TODO lo hablado palabra por palabra en su idioma ORIGINAL. Si el clip contiene únicamente silencio o ruido ininteligible sin palabras claras, devuelve "transcript": "" y conserva exactamente el resumen previo sin inventar nada.'
  : 'NO devuelvas campo "transcript" porque el servidor ya conserva la transcripción íntegra.'}
6. IDIOMA: La sesión puede estar en inglés, chino, español u otro idioma. Comprende el idioma original y redacta SIEMPRE en ESPAÑOL profesional. Ignora ruido o repeticiones sin sentido del reconocimiento de voz: no las conviertas en acuerdos ni tareas.

Devuelve ÚNICAMENTE un JSON válido (sin markdown) con este formato exacto:
{
  "title": "Título ejecutivo conciso (máximo 5 a 7 palabras) del tema central real",
  "summary": "🔴 AHORA: Frase breve y fiel de lo actual.\n\n📌 EVOLUCIÓN Y SÍNTESIS:\n• Punto clave real 1\n• Punto clave real 2",
  "keyTopics": ["Tema real tratado"],
  "keyDecisions": ["Conclusión o acuerdo real"],
  "actionItems": [
    {
      "task": "Descripción clara del compromiso real",
      "assignee": "Responsable asignado o 'Por asignar'",
      "priority": "Alta | Media | Baja",
      "deadline": "Fecha límite o 'Pendiente'",
      "completed": false
    }
  ],
  "proactiveAdvice": [
    "Nota analítica o alerta relevante basada en lo hablado"
  ]${audioOnlyMode ? ',\n  "transcript": "Transcripción fiel del clip de audio (o vacío si fue silencio)"' : ''}
}
`;
  }

  async transcribeWithGroq(audioBuffer, mimeType = 'audio/webm', timeoutMsOrOpts = 12000) {
    const opts = typeof timeoutMsOrOpts === 'object' && timeoutMsOrOpts !== null
      ? timeoutMsOrOpts
      : { timeoutMs: timeoutMsOrOpts };
    const returnStatus = Boolean(opts.returnStatus);
    const finish = (text, failed, reason) => (returnStatus ? { text, failed, reason } : text);

    if (!config.GROQ_API_KEY) {
      return finish('', true, 'no_key');
    }
    if (!audioBuffer || audioBuffer.length < 400) {
      return finish('', false, 'empty_audio');
    }

    const timeoutMs = Number(opts.timeoutMs) || 12000;
    const whisperModel = opts.model || config.GROQ_WHISPER_MODEL || 'whisper-large-v3-turbo';
    const promptHint = (opts.prompt || '').trim();

    const coolUntil = this._whisperCooldownUntil?.get(whisperModel) || 0;
    if (Date.now() < coolUntil) {
      console.warn(`[Groq Whisper Cooldown] ${whisperModel} en pausa (${Math.ceil((coolUntil - Date.now()) / 1000)}s restantes).`);
      return finish('', true, 'cooldown');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const FormData = require('form-data');
      const form = new FormData();

      let ext = 'webm';
      const cleanType = String(mimeType || 'audio/webm').split(';')[0].trim() || 'audio/webm';
      if (cleanType.includes('mp4') || cleanType.includes('m4a')) {
        ext = 'm4a';
      } else if (cleanType.includes('wav')) {
        ext = 'wav';
      } else if (cleanType.includes('ogg')) {
        ext = 'ogg';
      }

      form.append('file', audioBuffer, {
        filename: `audio.${ext}`,
        contentType: cleanType
      });
      form.append('model', whisperModel);
      // Detección automática de idioma: forzar 'es' en capacitaciones en inglés/chino producía texto basura.
      // El texto se conserva en su idioma original (máxima fidelidad) y todo el análisis se entrega en español.
      const forcedLang = (opts.language || config.WHISPER_LANGUAGE || '').trim();
      if (forcedLang && forcedLang !== 'auto') {
        form.append('language', forcedLang);
      }
      form.append('temperature', '0');
      form.append('response_format', 'verbose_json');
      if (promptHint) {
        form.append('prompt', promptHint.slice(0, 600));
      }

      const headers = {
        'Authorization': `Bearer ${config.GROQ_API_KEY}`,
        ...form.getHeaders()
      };

      const buffer = form.getBuffer();
      headers['Content-Length'] = buffer.length;

      const response = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: headers,
        body: buffer,
        signal: controller.signal
      });

      clearTimeout(timer);

      if (!response.ok) {
        const errText = await response.text();
        if (response.status === 429) {
          const retryHeader = parseInt(response.headers.get('retry-after') || '90', 10);
          const cooldownSec = Number.isFinite(retryHeader) ? Math.min(180, Math.max(30, retryHeader)) : 90;
          this._whisperCooldownUntil?.set(whisperModel, Date.now() + cooldownSec * 1000);
        }
        console.warn(`[Groq Whisper Error ${response.status} (${whisperModel})]:`, errText);
        return finish('', true, response.status === 429 ? 'http_429' : 'http_error');
      }

      const data = await response.json();
      let text = '';
      if (Array.isArray(data.segments) && data.segments.length > 0) {
        // Filtro equilibrado: bloquea bucles/silencios sin descartar inglés técnico con acento
        text = data.segments
          .filter(seg => {
            const noSpeech = Number(seg.no_speech_prob) || 0;
            const logprob = Number(seg.avg_logprob);
            const compression = Number(seg.compression_ratio) || 0;
            if (noSpeech > 0.78) return false;
            if (!Number.isNaN(logprob) && logprob < -1.35) return false;
            if (noSpeech > 0.58 && (Number.isNaN(logprob) || logprob < -0.95)) return false;
            if (compression > 2.4) return false;
            return true;
          })
          .map(seg => (seg.text || '').trim())
          .filter(Boolean)
          .join(' ');
      } else {
        text = (data.text || '').trim();
      }
      text = this.collapseWhisperLoops(text);
      console.log(`[Groq Whisper OK (${whisperModel}${data.language ? ', idioma ' + data.language : ''})]: Transcritos ${text.length} caracteres`);
      return finish(text, false, text ? 'ok' : 'silence');
    } catch (err) {
      clearTimeout(timer);
      const isTimeout = err.name === 'AbortError';
      console.warn('[Groq Whisper Warn]:', isTimeout ? `Timeout (${timeoutMs}ms)` : err.message);
      return finish('', true, isTimeout ? 'timeout' : 'network_error');
    }
  }

  async analyzeLiveWithCerebras(prompt, specificModel = null, timeoutMs = 5500) {
    const key = config.CEREBRAS_API_KEY;
    if (!key) throw new Error('CEREBRAS_API_KEY no configurada');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const modelToUse = specificModel || this.cerebrasModel || 'llama-3.3-70b';

    try {
      const response = await fetch('https://api.cerebras.ai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${key}`
        },
        body: JSON.stringify({
          model: modelToUse,
          messages: [
            { role: 'system', content: 'Eres un copiloto ejecutivo en tiempo real de clase mundial. Responde estrictamente con JSON valido sin markdown.' },
            { role: 'user', content: prompt }
          ],
          temperature: 0.1,
          response_format: { type: 'json_object' }
        }),
        signal: controller.signal
      });

      clearTimeout(timer);
      if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Cerebras Error (${response.status}): ${errText}`);
      }

      const data = await response.json();
      const content = data.choices?.[0]?.message?.content;
      return this.cleanJsonResponse(content);
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  }

  async analyzeLiveWithGroq(prompt, specificModel = null, timeoutMs = 5500) {
    const key = config.GROQ_API_KEY;
    if (!key) throw new Error('GROQ_API_KEY no configurada');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const modelToUse = specificModel || config.GROQ_CHAT_MODEL || 'openai/gpt-oss-120b';
    const isReasoningModel = /gpt-oss|deepseek-r1|qwq/i.test(modelToUse);
    const reqBody = {
      model: modelToUse,
      messages: [
        { role: 'system', content: 'Eres un copiloto ejecutivo en tiempo real de clase mundial. Responde estrictamente con JSON valido sin markdown.' },
        { role: 'user', content: prompt }
      ],
      temperature: 0.1
    };
    if (!isReasoningModel) {
      reqBody.response_format = { type: 'json_object' };
    }
    if (/qwen3\.8-27b/i.test(modelToUse)) {
      reqBody.max_tokens = 1800;
    }

    try {
      const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${key}`
        },
        body: JSON.stringify(reqBody),
        signal: controller.signal
      });

      clearTimeout(timer);
      if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Groq Error (${response.status}): ${errText}`);
      }

      const data = await response.json();
      const content = data.choices?.[0]?.message?.content;
      return this.cleanJsonResponse(content);
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  }

  async analyzeLiveWithOpenRouter(prompt, specificModel = null, timeoutMs = 5500) {
    const key = config.OPENROUTER_API_KEY;
    if (!key) throw new Error('OPENROUTER_API_KEY no configurada');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const modelToUse = specificModel || this.openRouterModel || 'nvidia/nemotron-3.5-super-vl:free';

    try {
      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${key}`
        },
        body: JSON.stringify({
          model: modelToUse,
          messages: [
            { role: 'system', content: 'Eres un copiloto ejecutivo en tiempo real. Responde únicamente en JSON válido.' },
            { role: 'user', content: prompt }
          ],
          temperature: 0.1
        }),
        signal: controller.signal
      });

      clearTimeout(timer);
      if (!response.ok) {
        const errText = await response.text();
        throw new Error(`OpenRouter Error (${response.status}): ${errText}`);
      }

      const data = await response.json();
      const content = data.choices?.[0]?.message?.content;
      return this.cleanJsonResponse(content);
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  }

  async analyzeLiveWithGemini(prompt, audioBuffer, mimeType, activeTranscript, requestedModel = null, forceAudio = false, timeoutMs = 5500) {
    const key = config.GEMINI_API_KEY;
    if (!key) throw new Error('GEMINI_API_KEY no configurada');

    const geminiModels = requestedModel ? [requestedModel] : this.getGeminiModels();
    let lastGeminiError = null;

    for (const modelName of geminiModels) {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;
      const parts = [];

      if ((forceAudio || !activeTranscript) && audioBuffer) {
        parts.push({
          inlineData: {
            mimeType: mimeType || 'audio/webm',
            data: audioBuffer.toString('base64')
          }
        });
      }
      parts.push({ text: prompt });

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': key
          },
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: {
              temperature: 0.2,
              responseMimeType: 'application/json'
            }
          }),
          signal: controller.signal
        });

        clearTimeout(timer);
        if (!response.ok) {
          const errorText = await response.text();
          console.warn(`[Gemini Family] ${modelName} falló (${response.status}), probando modelo hermano...`);
          lastGeminiError = new Error(`Gemini ${modelName} (${response.status}): ${errorText}`);
          continue;
        }

        const data = await response.json();
        const contentText = data.candidates?.[0]?.content?.parts?.[0]?.text;
        const parsed = this.cleanJsonResponse(contentText);
        if (parsed) return parsed;
      } catch (err) {
        clearTimeout(timer);
        lastGeminiError = err;
        console.warn(`[Gemini Family] Error con ${modelName} (${err.message}), conmutando al siguiente...`);
      }
    }

    throw lastGeminiError || new Error('Ningún modelo de la familia Gemini respondió con éxito.');
  }

  async analyzeLiveMeeting({ meetingTitle, transcript, newTranscriptChunk, userNotes, audioBuffer, mimeType, previousContext, language = 'auto' }) {
    const startedAt = Date.now();
    // Presupuesto estricto de tiempo total (16.5s) para responder por debajo del timeout del cliente (25s) y Vercel (60s)
    const TOTAL_LIVE_BUDGET_MS = 16500;
    const getRemainingMs = () => TOTAL_LIVE_BUDGET_MS - (Date.now() - startedAt);

    const cleanPreviousContext = this.sanitizePreviousContext(previousContext);
    const cleanMeetingTitle = (meetingTitle && !this.isPoisonedLiveItem(meetingTitle))
      ? this.normalizeDomainTerminology(meetingTitle)
      : '';
    const baseTranscript = this.collapseWhisperLoops(this.normalizeDomainTerminology((transcript || '').trim()));
    let speechDelta = (newTranscriptChunk || '').trim();
    let whisperText = '';
    let whisperEngineUsed = null;
    let whisperFailed = false;
    const hasIncomingAudio = Boolean(audioBuffer && audioBuffer.length >= 400);

    // 1. Transcribir SIEMPRE el nuevo fragmento de audio entrante distinguiendo silencio (HTTP 200) vs fallo (429/timeout)
    if (hasIncomingAudio) {
      const primaryWhisperModel = config.GROQ_WHISPER_MODEL || 'whisper-large-v3-turbo';
      const fallbackWhisperModel = primaryWhisperModel === 'whisper-large-v3-turbo' ? 'whisper-large-v3' : 'whisper-large-v3-turbo';
      const whisperPrompt = this.buildWhisperPrompt(cleanMeetingTitle || cleanPreviousContext?.title, baseTranscript);

      try {
        const whisperTimeout = Math.min(6200, Math.max(2500, getRemainingMs()));
        const primaryRes = await this.transcribeWithGroq(audioBuffer, mimeType, {
          timeoutMs: whisperTimeout,
          model: primaryWhisperModel,
          prompt: whisperPrompt,
          language,
          returnStatus: true
        });
        whisperText = this.filterWhisperHallucinations(primaryRes?.text || '');
        if (whisperText) whisperEngineUsed = primaryWhisperModel;
        whisperFailed = Boolean(primaryRes?.failed);
      } catch (wErr) {
        whisperFailed = true;
        console.warn(`[Whisper Live Warn] (${primaryWhisperModel}):`, wErr.message);
      }

      // Solo intentar Whisper fallback si el primario realmente FALLÓ (429/timeout/error), nunca sobre silencio HTTP 200
      if (!whisperText && whisperFailed && getRemainingMs() >= 4500) {
        try {
          const fallbackTimeout = Math.min(4500, Math.max(2000, getRemainingMs() - 1500));
          const fallbackRes = await this.transcribeWithGroq(audioBuffer, mimeType, {
            timeoutMs: fallbackTimeout,
            model: fallbackWhisperModel,
            prompt: whisperPrompt,
            language,
            returnStatus: true
          });
          whisperText = this.filterWhisperHallucinations(fallbackRes?.text || '');
          if (whisperText) {
            whisperEngineUsed = fallbackWhisperModel;
            whisperFailed = false;
            console.log(`[Whisper Live Fallback OK] (${fallbackWhisperModel})`);
          } else {
            whisperFailed = Boolean(fallbackRes?.failed);
          }
        } catch (fErr) {
          whisperFailed = true;
          console.warn(`[Whisper Live Fallback Warn] (${fallbackWhisperModel}):`, fErr.message);
        }
      }

      if (whisperText) {
        console.log('[Whisper Live Delta]', whisperText.substring(0, 120));
      }
    }

    // Priorizar Whisper si transcribió contenido real; si no, usar delta de SpeechRecognition
    const rawDeltaText = whisperText || this.filterWhisperHallucinations(speechDelta);
    const deltaText = this.normalizeDomainTerminology(rawDeltaText);
    const fullAccumulatedTranscript = this.appendTranscriptDelta(baseTranscript, deltaText);
    const notesText = (userNotes || '').trim();
    const hasPrevSummary = Boolean(cleanPreviousContext?.summary && cleanPreviousContext.summary.trim().length > 20);
    const needMultimodalAudio = Boolean(!deltaText && !notesText && hasIncomingAudio && whisperFailed);

    // 2. Si no hay nada nuevo ni previo ni audio entrante, estado de espera limpio
    if (!fullAccumulatedTranscript && !notesText && !audioBuffer) {
      return {
        summary: 'Escuchando sesión en vivo...',
        keyTopics: cleanPreviousContext?.keyTopics || [],
        keyDecisions: cleanPreviousContext?.keyDecisions || [],
        actionItems: cleanPreviousContext?.actionItems || [],
        proactiveAdvice: cleanPreviousContext?.proactiveAdvice?.length > 0
          ? cleanPreviousContext.proactiveAdvice
          : ['Habla al micrófono o escribe notas para que ProActur tome apuntes y acuerdos en tiempo real.'],
        transcript: '',
        lastChunkTranscript: '',
        deltaWords: 0,
        transcriptionEngine: 'idle'
      };
    }

    // 3. Omitir LLM si Whisper confirmó silencio (no hubo voz ni fallo real) o no llegó audio ni texto nuevo
    if (!deltaText && hasPrevSummary && !notesText && !needMultimodalAudio) {
      return {
        title: cleanPreviousContext?.title,
        summary: cleanPreviousContext.summary,
        keyTopics: cleanPreviousContext?.keyTopics || [],
        keyDecisions: cleanPreviousContext?.keyDecisions || [],
        actionItems: cleanPreviousContext?.actionItems || [],
        proactiveAdvice: cleanPreviousContext?.proactiveAdvice || [],
        transcript: fullAccumulatedTranscript,
        lastChunkTranscript: '',
        deltaWords: 0,
        transcriptionEngine: hasIncomingAudio ? 'whisper-silence' : 'idle'
      };
    }

    // Mantener contexto reciente ágil (4500 chars) para no degradar latencia/foco de modelos live_fast
    const recentTranscript = fullAccumulatedTranscript.slice(-4500);
    const prompt = this.buildLivePrompt(cleanMeetingTitle || cleanPreviousContext?.title, recentTranscript, deltaText, cleanPreviousContext, notesText, needMultimodalAudio);

    // 4. Selección dinámica vía ModelRegistry + Circuit Breaker:
    // - Si ya hay texto (Whisper / SpeechRecognition / notas), usa ranking 'live_fast'
    // - Si Whisper no devolvió texto pero llegó audio real, rescata transcribiendo directamente con Gemini Audio
    let liveModels = await modelRegistryService.getModelsForRole(
      needMultimodalAudio ? 'multimodal_audio' : 'live_fast',
      { maxCount: needMultimodalAudio ? 3 : 6 }
    );

    if (needMultimodalAudio && !liveModels.some(m => m.provider === 'gemini')) {
      liveModels = this.getGeminiModels().slice(0, 3).map(m => ({ provider: 'gemini', model: m }));
    }

    if (needMultimodalAudio && recentTranscript && !hasPrevSummary) {
      const fastTextBackup = await modelRegistryService.getModelsForRole('live_fast', {
        maxCount: 1,
        excludeProviders: ['gemini']
      });
      liveModels = [...liveModels, ...fastTextBackup];
    }

    // Garantizar siempre un piso mínimo si el registro no devolviera candidatos
    if (liveModels.length === 0) {
      liveModels = this.getExecutiveModels().slice(0, 5);
    }

    for (const item of liveModels) {
      const remaining = getRemainingMs();
      if (remaining < 1800) {
        console.warn(`[Live AI] Presupuesto de tiempo alcanzado (${Date.now() - startedAt}ms), pasando a respaldo determinista.`);
        break;
      }

      const { provider, model } = item;
      const attemptTimeout = Math.min(
        (provider === 'gemini' && needMultimodalAudio) ? 9000 : 4800,
        Math.max(1800, remaining - 400)
      );

      const callStartedAt = Date.now();
      try {
        let result = null;
        if (provider === 'groq' && config.GROQ_API_KEY) {
          result = await this.analyzeLiveWithGroq(prompt, model, attemptTimeout);
        } else if (provider === 'cerebras' && config.CEREBRAS_API_KEY) {
          result = await this.analyzeLiveWithCerebras(prompt, model, attemptTimeout);
        } else if (provider === 'openrouter' && config.OPENROUTER_API_KEY) {
          result = await this.analyzeLiveWithOpenRouter(prompt, model, attemptTimeout);
        } else if (provider === 'gemini' && config.GEMINI_API_KEY) {
          result = await this.analyzeLiveWithGemini(
            prompt,
            needMultimodalAudio ? audioBuffer : null,
            mimeType,
            deltaText || recentTranscript || notesText,
            model,
            needMultimodalAudio,
            attemptTimeout
          );
        } else {
          continue;
        }

        if (result && result.summary) {
          modelRegistryService.recordSuccess(provider, model, Date.now() - callStartedAt);
          const modelChunkText = !deltaText && result.transcript && result.transcript.length > 5
            ? this.normalizeDomainTerminology(this.filterWhisperHallucinations(result.transcript))
            : '';

          // Si era modo audio puro y Gemini tampoco detectó voz clara, conservar estado previo sin inventar resumen
          if (needMultimodalAudio && !modelChunkText && hasPrevSummary) {
            await modelRegistryService.flushPendingWrites(800);
            return {
              title: cleanPreviousContext?.title,
              summary: cleanPreviousContext.summary,
              keyTopics: cleanPreviousContext?.keyTopics || [],
              keyDecisions: cleanPreviousContext?.keyDecisions || [],
              actionItems: cleanPreviousContext?.actionItems || [],
              proactiveAdvice: cleanPreviousContext?.proactiveAdvice || [],
              transcript: fullAccumulatedTranscript,
              lastChunkTranscript: '',
              deltaWords: 0,
              transcriptionEngine: 'silence-or-unintelligible'
            };
          }

          const mergedTopics = this.mergeUniqueStrings(cleanPreviousContext?.keyTopics, result.keyTopics, 16);
          const mergedDecisions = this.mergeUniqueStrings(cleanPreviousContext?.keyDecisions, result.keyDecisions, 16);
          const mergedActions = this.mergeActionItems(cleanPreviousContext?.actionItems, result.actionItems, 14);
          const mergedAdvice = this.mergeUniqueStrings(cleanPreviousContext?.proactiveAdvice, result.proactiveAdvice, 12);
          const finalTranscript = modelChunkText
            ? this.appendTranscriptDelta(fullAccumulatedTranscript, modelChunkText)
            : fullAccumulatedTranscript;

          const sanitizedSummary = this.sanitizeSummaryText(result.summary);
          const safeSummary = (sanitizedSummary && sanitizedSummary.length >= 30)
            ? sanitizedSummary
            : (cleanPreviousContext?.summary || sanitizedSummary || result.summary);

          const safeTitle = (result.title && !this.isPoisonedLiveItem(result.title))
            ? this.normalizeDomainTerminology(result.title)
            : cleanPreviousContext?.title;

          const effectiveDelta = deltaText || modelChunkText;
          const deltaWords = effectiveDelta ? effectiveDelta.split(/\s+/).filter(Boolean).length : 0;
          const transcriptionEngine = whisperEngineUsed || (modelChunkText ? `gemini-audio:${model}` : (speechDelta ? 'browser-speech' : 'text-only'));

          await modelRegistryService.flushPendingWrites(800);
          return {
            ...result,
            title: safeTitle,
            summary: safeSummary,
            keyTopics: mergedTopics,
            keyDecisions: mergedDecisions,
            actionItems: mergedActions,
            proactiveAdvice: mergedAdvice,
            transcript: finalTranscript,
            lastChunkTranscript: effectiveDelta,
            deltaWords,
            transcriptionEngine
          };
        }

        modelRegistryService.recordFailure(provider, model, 'Respuesta vacía o JSON inválido');
      } catch (err) {
        modelRegistryService.recordFailure(provider, model, err.message);
        console.warn(`[Live AI] ${provider} (${model}) no disponible (${err.message}), probando alternativa...`);
      }
    }

    // 5. Motor determinista local preservando estado previo + transcripción íntegra
    console.warn('[AI Engine] Activando motor determinista local preservando acumulado...');
    await modelRegistryService.flushPendingWrites(800);
    const fallback = this.generateDeterministicFallback(deltaText || recentTranscript, cleanMeetingTitle, notesText);
    const fallbackDeltaWords = deltaText ? deltaText.split(/\s+/).filter(Boolean).length : 0;
    return {
      ...fallback,
      title: cleanPreviousContext?.title || cleanMeetingTitle || undefined,
      summary: (cleanPreviousContext?.summary && cleanPreviousContext.summary.length > 40)
        ? cleanPreviousContext.summary
        : this.sanitizeSummaryText(fallback.summary),
      keyTopics: this.mergeUniqueStrings(cleanPreviousContext?.keyTopics, fallback.keyTopics, 16),
      keyDecisions: this.mergeUniqueStrings(cleanPreviousContext?.keyDecisions, fallback.keyDecisions, 16),
      actionItems: this.mergeActionItems(cleanPreviousContext?.actionItems, fallback.actionItems, 14),
      proactiveAdvice: this.mergeUniqueStrings(cleanPreviousContext?.proactiveAdvice, fallback.proactiveAdvice, 12),
      transcript: fullAccumulatedTranscript,
      lastChunkTranscript: deltaText,
      deltaWords: fallbackDeltaWords,
      transcriptionEngine: whisperEngineUsed || 'none'
    };
  }

  async processWithGemini({ audioBuffer, mimeType, rawText, meetingTitle }) {
    const key = config.GEMINI_API_KEY;
    if (!key) throw new Error('GEMINI_API_KEY no configurada');

    const prompt = this.buildMeetingPrompt(meetingTitle, rawText);
    const geminiModels = this.getGeminiModels();
    let lastError = null;

    for (const modelName of geminiModels) {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;
      const parts = [];

      if (audioBuffer) {
        parts.push({
          inlineData: {
            mimeType: mimeType || 'audio/webm',
            data: audioBuffer.toString('base64')
          }
        });
      }
      parts.push({ text: prompt });

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25000);

      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': key
          },
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: {
              temperature: 0.2,
              responseMimeType: 'application/json'
            }
          }),
          signal: controller.signal
        });

        clearTimeout(timer);

        if (!response.ok) {
          const errText = await response.text();
          console.warn(`[Gemini Finalize] ${modelName} falló (${response.status}), probando siguiente...`);
          lastError = new Error(`Error Gemini ${modelName} (${response.status}): ${errText}`);
          continue;
        }

        const data = await response.json();
        const raw = data.candidates?.[0]?.content?.parts?.[0]?.text;
        const parsed = this.cleanJsonResponse(raw);
        if (parsed) return parsed;
      } catch (err) {
        clearTimeout(timer);
        lastError = err;
        console.warn(`[Gemini Finalize] Error ${modelName}: ${err.message}`);
      }
    }

    throw lastError || new Error('Ningún modelo Gemini pudo procesar la reunión.');
  }

  // --- 2. LLAMADA CON OPENROUTER (Texto / Notas) ---
  async processWithOpenRouter({ rawText, meetingTitle }) {
    const key = config.OPENROUTER_API_KEY;
    if (!key) throw new Error('OPENROUTER_API_KEY no configurada');

    const prompt = this.buildMeetingPrompt(meetingTitle, rawText);
    const models = ['nvidia/nemotron-3.5-super-vl:free', 'recursive/flint-v1.0:free'];
    let lastError = null;

    for (const modelName of models) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20000);

      try {
        const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${key}`,
            'HTTP-Referer': 'https://proactur.local',
            'X-Title': 'ProActur AI'
          },
          body: JSON.stringify({
            model: modelName,
            messages: [
              { role: 'system', content: 'Eres un asistente ejecutivo experto en estructurar minutas de reunión en formato JSON estricto.' },
              { role: 'user', content: prompt }
            ],
            temperature: 0.2
          }),
          signal: controller.signal
        });

        clearTimeout(timer);
        if (!response.ok) {
          const err = await response.text();
          console.warn(`[OpenRouter Finalize] ${modelName} falló (${response.status}), probando siguiente...`);
          lastError = new Error(`Error OpenRouter ${modelName} (${response.status}): ${err}`);
          continue;
        }

        const data = await response.json();
        const raw = data.choices?.[0]?.message?.content;
        const parsed = this.cleanJsonResponse(raw);
        if (parsed) return parsed;
      } catch (err) {
        clearTimeout(timer);
        lastError = err;
        console.warn(`[OpenRouter Finalize] Error ${modelName}: ${err.message}`);
      }
    }

    throw lastError || new Error('Ningún modelo OpenRouter pudo procesar la reunión.');
  }

  // --- 3. LLAMADA CON GROQ (Inferencia Rápida) ---
  async processWithGroq({ rawText, meetingTitle }) {
    const key = config.GROQ_API_KEY;
    if (!key) throw new Error('GROQ_API_KEY no configurada');

    const prompt = this.buildMeetingPrompt(meetingTitle, rawText);
    const models = ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b'];
    let lastError = null;

    for (const modelName of models) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20000);

      try {
        const isReasoningModel = /gpt-oss|deepseek-r1|qwq/i.test(modelName);
        const bodyObj = {
          model: modelName,
          messages: [
            { role: 'system', content: 'Eres un asistente ejecutivo que responde estrictamente en JSON.' },
            { role: 'user', content: prompt }
          ],
          temperature: 0.2
        };
        if (!isReasoningModel) {
          bodyObj.response_format = { type: 'json_object' };
        }
        if (/qwen3\.8-27b/i.test(modelName)) {
          bodyObj.max_tokens = 1800;
        }
        const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${key}`
          },
          body: JSON.stringify(bodyObj),
          signal: controller.signal
        });

        clearTimeout(timer);
        if (!response.ok) {
          const err = await response.text();
          console.warn(`[Groq Finalize] ${modelName} falló (${response.status}), probando siguiente...`);
          lastError = new Error(`Error Groq ${modelName} (${response.status}): ${err}`);
          continue;
        }

        const data = await response.json();
        const raw = data.choices?.[0]?.message?.content;
        const parsed = this.cleanJsonResponse(raw);
        if (parsed) return parsed;
      } catch (err) {
        clearTimeout(timer);
        lastError = err;
        console.warn(`[Groq Finalize] Error ${modelName}: ${err.message}`);
      }
    }

    throw lastError || new Error('Ningún modelo Groq pudo procesar la reunión.');
  }

  /**
   * Ejecuta una llamada JSON estricta usando un modelo específico del registro con Circuit Breaker.
   */
  async _callJsonModel(provider, model, prompt, systemPrompt, timeoutMs = 15000) {
    const start = Date.now();
    try {
      let parsed = null;
      if (provider === 'gemini' && config.GEMINI_API_KEY) {
        parsed = await this.analyzeLiveWithGemini(`${systemPrompt}\n\n${prompt}`, null, null, 'text', model, false, timeoutMs);
      } else if (provider === 'groq' && config.GROQ_API_KEY) {
        parsed = await this.analyzeLiveWithGroq(`${systemPrompt}\n\n${prompt}`, model, timeoutMs);
      } else if (provider === 'cerebras' && config.CEREBRAS_API_KEY) {
        parsed = await this.analyzeLiveWithCerebras(`${systemPrompt}\n\n${prompt}`, model, timeoutMs);
      } else if (provider === 'openrouter' && config.OPENROUTER_API_KEY) {
        parsed = await this.analyzeLiveWithOpenRouter(`${systemPrompt}\n\n${prompt}`, model, timeoutMs);
      }

      if (parsed) {
        modelRegistryService.recordSuccess(provider, model, Date.now() - start);
        return { parsed, provider, model, latencyMs: Date.now() - start };
      }
      modelRegistryService.recordFailure(provider, model, 'JSON inválido en pasada profunda');
      return null;
    } catch (err) {
      modelRegistryService.recordFailure(provider, model, err.message);
      throw err;
    }
  }

  /**
   * DOBLE PASADA DE NIVEL MUNDIAL (Síntesis Profunda + Auditor Crítico Multi-Proveedor):
   * - Pasada 1: Modelo de contexto gigante ('deep_analysis' #1, ej. Gemini 4 Hydrogen / 3.8 Flash)
   *   analiza la transcripción completa sin recortes.
   * - Pasada 2 (LLM-as-a-Judge): Un segundo modelo de OTRO proveedor independiente audita el borrador
   *   contra la transcripción real para eliminar alucinaciones, rescatar compromisos omitidos y evaluar calidad.
   */
  async auditAndRefineMeeting({ draft = {}, transcript = '', userNotes = '', meetingTitle = '', timeBudgetMs = 28000 }) {
    const startedAt = Date.now();
    const getRemainingMs = () => timeBudgetMs - (Date.now() - startedAt);
    const cleanTranscript = this.collapseWhisperLoops(this.normalizeDomainTerminology((transcript || '').trim()));
    const cleanNotes = (userNotes || '').trim();
    const isMetaFailureText = (txt) => /fallos\s+en\s+transcripci[oó]n|bucles\s+fon[eé]ticos|alucinaciones\s+de\s+whisper|audio\s+distorsionado/i.test(String(txt || ''));
    const safeDraftTitle = (!isMetaFailureText(draft.title) && !isMetaFailureText(meetingTitle)) ? (meetingTitle || draft.title || '') : '';
    const safeDraftSummary = !isMetaFailureText(draft.summary) ? (draft.summary || '') : '';

    if (cleanTranscript.length < 100 && cleanNotes.length < 40) {
      return {
        ...draft,
        transcript: cleanTranscript || draft.transcript || '',
        qualityAudit: { audited: false, reason: 'Transcripción demasiado corta para auditoría profunda' }
      };
    }

    const deepModels = await modelRegistryService.getModelsForRole('deep_analysis', { maxCount: 6 });
    if (deepModels.length === 0) {
      return { ...draft, transcript: cleanTranscript || draft.transcript || '' };
    }

    // --- PASADA 1: SÍNTESIS PROFUNDA SOBRE TRANSCRIPCIÓN COMPLETA ---
    let pass1Result = null;
    let pass1Meta = null;

    const buildPass1Prompt = (maxChars) => {
      const scopedTranscript = cleanTranscript.length > maxChars
        ? this.buildSmartTranscriptContext(cleanTranscript, `${safeDraftTitle} acuerdos decisiones tareas configuracion procedimientos conclusiones`, maxChars)
        : cleanTranscript;

      return `Eres el Analista Ejecutivo Senior de ProActur AI. Realiza una REVISIÓN PROFUNDA, RIGUROSA Y FIEL de la siguiente reunión o capacitación completa.

TÍTULO PRELIMINAR: ${safeDraftTitle || 'Sin título'}
${cleanNotes ? `NOTAS MANUALES DEL USUARIO:\n${cleanNotes}\n` : ''}
BORRADOR PREVIO EN VIVO (puede estar incompleto o requerir consolidación):
- Resumen previo: ${JSON.stringify(safeDraftSummary)}
- Decisiones previas: ${JSON.stringify(draft.keyDecisions || [])}
- Tareas previas: ${JSON.stringify(draft.actionItems || [])}

TRANSCRIPCIÓN REAL (${cleanTranscript.length} caracteres):
"""
${scopedTranscript}
"""

REGLAS DE EXCELENCIA:
0. IDIOMA: La transcripción puede estar en inglés u otro idioma, o mezclada. Compréndela en su idioma original y redacta TODO el JSON en ESPAÑOL profesional. Descarta ruido del reconocimiento de voz (bucles, frases inconexas) y quejas incidentales del micrófono: nunca los conviertas en tema central, acuerdos ni tareas.
1. PROHIBIDO META-REPORTES Y FALSOS TEMAS: PROHIBIDO titular o resumir la sesión como "Fallos de transcripción ASR", "Bucles de Whisper" o "Audio distorsionado" si existe contenido temático real. Asimismo, NO centres la minuta en HikCentral / Hikvision si solo hubo 1 o 2 menciones aisladas.
2. FIDELIDAD ABSOLUTA: Basa cada frase, cifra, nombre, regla, decisión y tarea ÚNICAMENTE en lo que realmente aparece en la transcripción o las notas. CERO invenciones.
3. PROFUNDIDAD EJECUTIVA: Sintetiza en "summary" un resumen estructurado, claro y completo (2 a 3 párrafos o bloques bien articulados) cubriendo objetivo, hallazgos/temas centrales y conclusiones.
4. COBERTURA OBLIGATORIA DE DECISIONES Y TAREAS:
   - En reuniones: "keyDecisions" extrae acuerdos tomados y "actionItems" compromisos con responsable y plazo.
   - En capacitaciones, cursos o sesiones técnicas: "keyDecisions" DEBE extraer SIEMPRE las reglas técnicas clave, criterios de diseño, umbrales obligatorios y conclusiones operativas explicadas; y "actionItems" DEBE extraer SIEMPRE procedimientos prácticos, pasos de configuración y validaciones técnicas recomendadas. Nunca los dejes vacíos si la sesión enseña reglas o pasos concretos.

Devuelve ÚNICAMENTE un JSON válido (sin markdown):
{
  "title": "Título ejecutivo conciso (4 a 7 palabras)",
  "summary": "Resumen ejecutivo profundo y fiel a lo hablado",
  "keyTopics": ["Tema / Módulo 1", "Tema / Módulo 2"],
  "keyDecisions": ["Decisión o conclusión verificable 1"],
  "actionItems": [
    { "task": "Compromiso concreto", "assignee": "Responsable o 'Por asignar'", "priority": "Alta | Media | Baja", "deadline": "Plazo o 'Pendiente'", "completed": false }
  ],
  "proactiveAdvice": ["Evaluación crítica, alerta de riesgo o recomendación accionable"]
}`;
    };

    const pass1System = 'Eres un analista ejecutivo de primer nivel mundial. Responde estrictamente con JSON válido sin markdown.';

    for (const candidate of deepModels.slice(0, 3)) {
      const rem = getRemainingMs();
      if (rem < 6000) break;
      const maxChars = (candidate.contextLength || 0) >= 500000 ? 180000 : 34000;
      const attemptMs = Math.min(14000, Math.max(5500, rem - 7000));
      try {
        const res = await this._callJsonModel(
          candidate.provider,
          candidate.model,
          buildPass1Prompt(maxChars),
          pass1System,
          attemptMs
        );
        if (res?.parsed?.summary) {
          pass1Result = res.parsed;
          pass1Meta = { provider: res.provider, model: res.model, latencyMs: res.latencyMs };
          break;
        }
      } catch (err) {
        console.warn(`[Deep Pass 1] Falló ${candidate.provider}:${candidate.model}:`, err.message);
      }
    }

    const baseSynthesis = pass1Result || {
      title: draft.title || meetingTitle,
      summary: draft.summary || '',
      keyTopics: Array.isArray(draft.keyTopics) ? draft.keyTopics : [],
      keyDecisions: Array.isArray(draft.keyDecisions) ? draft.keyDecisions : [],
      actionItems: Array.isArray(draft.actionItems) ? draft.actionItems : [],
      proactiveAdvice: Array.isArray(draft.proactiveAdvice) ? draft.proactiveAdvice : []
    };

    // --- PASADA 2: AUDITOR CRÍTICO INDEPENDIENTE (OTRO PROVEEDOR) ---
    let finalOutput = { ...baseSynthesis };
    let auditMeta = {
      audited: false,
      synthesizedBy: pass1Meta ? `${pass1Meta.provider}:${pass1Meta.model}` : 'live-draft',
      auditedBy: null,
      fidelityScore: null,
      correctionsCount: 0,
      durationMs: Date.now() - startedAt
    };

    if (getRemainingMs() >= 6500) {
      // Buscar el mejor modelo de un proveedor DISTINTO al de la Pasada 1 para auditoría cruzada real
      const crossModels = await modelRegistryService.getModelsForRole('deep_analysis', {
        maxCount: 3,
        excludeProviders: pass1Meta ? [pass1Meta.provider] : []
      });
      const auditorPool = crossModels.length > 0 ? crossModels : deepModels.filter(m => !pass1Meta || m.model !== pass1Meta.model).slice(0, 2);

      for (const auditor of auditorPool.slice(0, 2)) {
        const rem = getRemainingMs();
        if (rem < 4500) break;

        const maxAuditChars = (auditor.contextLength || 0) >= 500000 ? 150000 : 28000;
        const evidenceTranscript = cleanTranscript.length > maxAuditChars
          ? this.buildSmartTranscriptContext(cleanTranscript, `${baseSynthesis.title || ''} ${(baseSynthesis.keyDecisions || []).join(' ')}`, maxAuditChars)
          : cleanTranscript;

        const auditorPrompt = `Eres un AUDITOR CRÍTICO DE CALIDAD Y FIDELIDAD para minutas ejecutivas.
Tu trabajo es comparar la MINUTA BORRADOR contra la TRANSCRIPCIÓN REAL y devolver una versión CORREGIDA Y PERFECTA.

MINUTA BORRADOR A AUDITAR:
${JSON.stringify({
  title: baseSynthesis.title,
  summary: baseSynthesis.summary,
  keyTopics: baseSynthesis.keyTopics,
  keyDecisions: baseSynthesis.keyDecisions,
  actionItems: baseSynthesis.actionItems,
  proactiveAdvice: baseSynthesis.proactiveAdvice
})}

${cleanNotes ? `NOTAS MANUALES DEL USUARIO:\n${cleanNotes}\n` : ''}
TRANSCRIPCIÓN REAL (FUENTE DE VERDAD):
"""
${evidenceTranscript}
"""

LISTA DE VERIFICACIÓN OBLIGATORIA:
0. La transcripción puede estar en otro idioma: verifica contra el original y entrega TODO en ESPAÑOL. Elimina ítems que provengan de ruido, listas filtradas de marcas (como HikCentral/iVMS sin relación real con la sesión) o quejas incidentales del micrófono.
1. PROHIBIDO convertir el título o el resumen en un meta-reporte sobre "fallos ASR" o "bucles de Whisper" si hay contenido sustantivo en la sesión.
2. ELIMINA o CORRIGE cualquier dato, cifra, fecha, nombre o acuerdo en el borrador que NO esté respaldado por el tema real de la transcripción/notas (cero alucinaciones).
3. RESCATA decisiones clave (acuerdos O reglas técnicas, criterios obligatorios y conclusiones de capacitación en "keyDecisions") y tareas/procedimientos prácticos ("actionItems") que se explicaron en la transcripción y faltaron en el borrador.
4. EVALÚA la calidad con un "fidelityScore" (0 a 100) y enlista brevemente qué corregiste o confirmaste en "correctionsMade".

Devuelve ÚNICAMENTE un JSON válido (sin markdown):
{
  "title": "Título ejecutivo definitivo (4 a 7 palabras)",
  "summary": "Resumen ejecutivo final verificado contra la transcripción",
  "keyTopics": ["Tema verificado 1"],
  "keyDecisions": ["Decisión verificada 1"],
  "actionItems": [
    { "task": "Tarea verificada", "assignee": "Responsable o 'Por asignar'", "priority": "Alta | Media | Baja", "deadline": "Plazo o 'Pendiente'", "completed": false }
  ],
  "proactiveAdvice": ["Evaluación crítica final, riesgos detectados o puntos ambiguos sin responsable"],
  "fidelityScore": 95,
  "correctionsMade": ["Ajuste 1 o 'Minuta 100% consistente con la transcripción'"]
}`;

        try {
          const auditTimeout = Math.min(11000, Math.max(4000, rem - 800));
          const auditRes = await this._callJsonModel(
            auditor.provider,
            auditor.model,
            auditorPrompt,
            'Eres un auditor crítico de transcripciones. Responde estrictamente con JSON válido sin markdown.',
            auditTimeout
          );

          if (auditRes?.parsed?.summary) {
            const p = auditRes.parsed;
            finalOutput = {
              title: (p.title && !this.isGenericTitle(p.title)) ? p.title : baseSynthesis.title,
              summary: p.summary,
              keyTopics: (Array.isArray(p.keyTopics) && p.keyTopics.length > 0) ? p.keyTopics : baseSynthesis.keyTopics,
              keyDecisions: (Array.isArray(p.keyDecisions) && p.keyDecisions.length > 0) ? p.keyDecisions : baseSynthesis.keyDecisions,
              actionItems: (Array.isArray(p.actionItems) && p.actionItems.length > 0) ? p.actionItems : baseSynthesis.actionItems,
              proactiveAdvice: (Array.isArray(p.proactiveAdvice) && p.proactiveAdvice.length > 0) ? p.proactiveAdvice : baseSynthesis.proactiveAdvice
            };

            // Extraer score y correcciones desde el raw o campos opcionales si cleanJsonResponse normalizó
            auditMeta = {
              audited: true,
              synthesizedBy: pass1Meta ? `${pass1Meta.provider}:${pass1Meta.model}` : 'live-draft',
              auditedBy: `${auditRes.provider}:${auditRes.model}`,
              fidelityScore: typeof p.fidelityScore === 'number' ? Math.max(0, Math.min(100, Math.round(p.fidelityScore))) : 92,
              correctionsMade: Array.isArray(p.correctionsMade) ? p.correctionsMade.slice(0, 6) : [],
              durationMs: Date.now() - startedAt
            };
            break;
          }
        } catch (auditErr) {
          console.warn(`[Deep Pass 2 Auditor] Falló ${auditor.provider}:${auditor.model}:`, auditErr.message);
        }
      }
    }

    await modelRegistryService.flushPendingWrites(1000);
    return {
      ...finalOutput,
      transcript: cleanTranscript || draft.transcript || '',
      qualityAudit: auditMeta
    };
  }

  classifySessionType(meeting = {}, { force = false } = {}) {
    const validTypes = ['capacitacion', 'certificacion', 'curso', 'taller', 'reunion'];
    if (!force && meeting?.sessionType && validTypes.includes(meeting.sessionType)) {
      return meeting.sessionType;
    }

    const text = [
      meeting?.title || '',
      meeting?.summary || '',
      Array.isArray(meeting?.keyTopics) ? meeting.keyTopics.join(' ') : '',
      Array.isArray(meeting?.tags) ? meeting.tags.join(' ') : '',
      String(meeting?.transcript || '').slice(0, 4000)
    ].join(' ');

    if (/\b(?:certificaci[oó]n|certification|examen|exam|bcia|hcna|hcia|ccna|simulacro|cuestionario\s+de\s+aprobaci[oó]n)\b/i.test(text)) {
      return 'certificacion';
    }
    if (meeting?.source === 'merged-series' || /\b(?:capacitaci[oó]n|training|troubleshooting|diccionario|instructor|diapositiva|slides?|ppt|m[oó]dulo|jornada|webinar|q&a|chat\s*box)\b/i.test(text)) {
      return 'capacitacion';
    }
    if (/\b(?:curso|seminario|clase|lecci[oó]n|cap[ií]tulo|chapter|temario|course|seminar)\b/i.test(text)) {
      return 'curso';
    }
    if (/\b(?:taller|laboratorio|workshop|pr[aá]ctica\s+guiada)\b/i.test(text)) {
      return 'taller';
    }
    return 'reunion';
  }

  _formatSupportMaterialsContext(materials = [], maxChars = 90000, query = '') {
    if (!Array.isArray(materials) || materials.length === 0) return '';
    const labels = {
      pdf: 'PDF / PRESENTACIÓN VISUAL',
      image: 'IMAGEN / DIAPOSITIVA',
      youtube: 'VIDEO YOUTUBE VISTO POR IA',
      video: 'VIDEO ANALIZADO VISUALMENTE POR IA',
      link: 'ENLACE TÉCNICO',
      text: 'DOCUMENTO DE TEXTO'
    };

    const hasQuery = Boolean(query && String(query).trim().length >= 3);
    let orderedMaterials = materials.map((m, idx) => ({ m, idx, score: 0 }));

    if (hasQuery && materials.length > 1) {
      const { keywords, rareTechTokens } = this._extractTechnicalKeywords(query);
      orderedMaterials = materials.map((m, idx) => {
        if (!m || typeof m !== 'object') return { m, idx, score: -1 };
        const titleNorm = this.normalizeCompareKey(m.title || '');
        const summaryInsightsNorm = this.normalizeCompareKey([
          m.summary || '',
          Array.isArray(m.visualInsights) ? m.visualInsights.join(' ') : ''
        ].join(' '));
        const contentNorm = this.normalizeCompareKey([
          String(m.extractedContent || '').slice(0, 28000),
          String(m.transcript || '').slice(0, 14000)
        ].join(' '));

        let score = 0;
        for (const kw of keywords) {
          const isRare = rareTechTokens.has(kw);
          if (titleNorm && this._countTokenMatches(titleNorm, kw, 1) > 0) {
            score += isRare ? 28 : 14;
          }
          if (summaryInsightsNorm && this._countTokenMatches(summaryInsightsNorm, kw, 1) > 0) {
            score += isRare ? 20 : 10;
          }
          if (contentNorm && this._countTokenMatches(contentNorm, kw, 1) > 0) {
            score += isRare ? 24 : 12;
          }
        }
        if (m.visualAnalyzed || String(m.extractedContent || '').length >= 400) {
          score += 12;
        }
        return { m, idx, score };
      }).sort((a, b) => b.score - a.score || a.idx - b.idx);
    }

    const perItemBudget = Math.max(450, Math.floor(maxChars / Math.max(orderedMaterials.length, 1)));
    const blocks = [];
    let totalLen = 0;

    for (let i = 0; i < orderedMaterials.length; i++) {
      const m = orderedMaterials[i].m;
      if (!m || typeof m !== 'object') continue;
      const tag = labels[m.kind] || 'MATERIAL DE APOYO';
      const insights = Array.isArray(m.visualInsights) && m.visualInsights.length > 0
        ? `Hallazgos visuales / diagramas:\n${m.visualInsights.slice(0, 10).map(v => `  • ${v}`).join('\n')}`
        : '';
      const rawContent = String(m.extractedContent || '').trim();
      const rawTranscript = String(m.transcript || '').trim();
      const hasDistinctTranscript = rawTranscript && rawTranscript.length > 40 && rawTranscript !== rawContent;

      const remainingTotal = Math.max(0, maxChars - totalLen);
      const remainingItems = Math.max(1, orderedMaterials.length - i);
      const dynamicBudget = Math.max(350, Math.floor(remainingTotal / remainingItems));
      const itemMaxBudget = (hasQuery && i === 0 && orderedMaterials.length > 1 && maxChars <= 10000)
        ? Math.min(maxChars, Math.max(perItemBudget, Math.floor(maxChars * 0.55)))
        : Math.max(perItemBudget, dynamicBudget);

      const overhead = (m.title || '').length + (m.summary || '').length + insights.length + 180;
      const remainingBudget = Math.max(400, itemMaxBudget - overhead);
      const contentBudget = hasDistinctTranscript ? Math.floor(remainingBudget * 0.45) : remainingBudget;
      const transcriptBudget = hasDistinctTranscript ? Math.max(300, remainingBudget - contentBudget) : 0;

      let slicedContent = rawContent;
      if (rawContent.length > contentBudget) {
        slicedContent = (hasQuery && contentBudget >= 600)
          ? this.buildSmartTranscriptContext(rawContent, query, contentBudget)
          : `${rawContent.slice(0, contentBudget)}... [recortado]`;
      }

      let slicedTranscript = '';
      if (hasDistinctTranscript) {
        if (rawTranscript.length > transcriptBudget) {
          slicedTranscript = (hasQuery && transcriptBudget >= 600)
            ? this.buildSmartTranscriptContext(rawTranscript, query, transcriptBudget)
            : `${rawTranscript.slice(0, transcriptBudget)}... [recortado]`;
        } else {
          slicedTranscript = rawTranscript;
        }
      }

      const block = [
        `--- [${tag} #${i + 1}: "${m.title || 'Sin título'}"] ---`,
        m.url ? `URL: ${m.url}` : null,
        m.visualAnalyzed ? 'Analizado visualmente (diapositivas/diagramas/video): Sí' : null,
        m.summary ? `Síntesis: ${m.summary}` : null,
        insights || null,
        slicedContent ? `Contenido extraído:\n${slicedContent}` : null,
        slicedTranscript ? `Transcripción del video:\n${slicedTranscript}` : null
      ].filter(Boolean).join('\n');

      if (totalLen + block.length > maxChars && blocks.length > 0) break;
      blocks.push(block);
      totalLen += block.length + 2;
    }

    const joined = blocks.join('\n\n');
    if (joined.length > maxChars) {
      return `${joined.slice(0, Math.max(120, maxChars - 18))}\n... [recortado]`;
    }
    return joined;
  }

  _buildTopMaterialsFocusBlock(rankedMeetings = [], query = '', maxChars = 6500) {
    if (!Array.isArray(rankedMeetings) || rankedMeetings.length === 0 || maxChars <= 0) {
      return { block: '', includedKeys: new Set() };
    }

    const uniqueByKey = new Map();
    for (const r of rankedMeetings) {
      const mats = Array.isArray(r?.meeting?.supportMaterials) ? r.meeting.supportMaterials : [];
      for (const sm of mats) {
        if (!sm || typeof sm !== 'object') continue;
        const key = this.normalizeCompareKey(sm.title || '') || String(sm.id || '').trim();
        if (!key) continue;
        const prev = uniqueByKey.get(key);
        const curRichness = (sm.visualAnalyzed ? 100000 : 0) + String(sm.extractedContent || '').length + String(sm.transcript || '').length;
        const prevRichness = prev
          ? ((prev.visualAnalyzed ? 100000 : 0) + String(prev.extractedContent || '').length + String(prev.transcript || '').length)
          : -1;
        if (!prev || curRichness > prevRichness) {
          uniqueByKey.set(key, sm);
        }
      }
    }

    if (uniqueByKey.size === 0) {
      return { block: '', includedKeys: new Set() };
    }

    const { keywords, rareTechTokens } = this._extractTechnicalKeywords(query || '');
    const scored = [];
    let idx = 0;

    for (const [key, m] of uniqueByKey.entries()) {
      const titleNorm = this.normalizeCompareKey(m.title || '');
      const summaryInsightsNorm = this.normalizeCompareKey([
        m.summary || '',
        Array.isArray(m.visualInsights) ? m.visualInsights.join(' ') : ''
      ].join(' '));
      const contentNorm = this.normalizeCompareKey([
        String(m.extractedContent || '').slice(0, 28000),
        String(m.transcript || '').slice(0, 14000)
      ].join(' '));

      let score = 0;
      let matchScore = 0;
      for (const kw of keywords) {
        const isRare = rareTechTokens.has(kw);
        if (titleNorm && this._countTokenMatches(titleNorm, kw, 1) > 0) {
          const pts = isRare ? 28 : 14;
          score += pts;
          matchScore += pts;
        }
        if (summaryInsightsNorm && this._countTokenMatches(summaryInsightsNorm, kw, 1) > 0) {
          const pts = isRare ? 20 : 10;
          score += pts;
          matchScore += pts;
        }
        if (contentNorm && this._countTokenMatches(contentNorm, kw, 1) > 0) {
          const pts = isRare ? 24 : 12;
          score += pts;
          matchScore += pts;
        }
      }

      if (m.visualAnalyzed || String(m.extractedContent || '').length >= 400) {
        score += 12;
      }

      scored.push({ key, m, score, matchScore, idx: idx++ });
    }

    scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
    const matched = scored.filter(s => s.matchScore > 0);
    const selectedEntries = matched.length > 0
      ? matched.slice(0, 4)
      : scored.filter(s => s.m.visualAnalyzed || String(s.m.extractedContent || '').length >= 400).slice(0, 2);

    if (selectedEntries.length === 0) {
      return { block: '', includedKeys: new Set() };
    }

    const block = this._formatSupportMaterialsContext(selectedEntries.map(s => s.m), maxChars, query);
    const includedKeys = new Set(selectedEntries.map(s => s.key));
    return { block, includedKeys };
  }

  _extractYoutubeId(rawUrl = '') {
    const str = String(rawUrl || '').trim();
    if (!str) return null;
    try {
      const u = new URL(str);
      const host = u.hostname.replace(/^www\./i, '').toLowerCase();
      if (host === 'youtu.be') {
        const id = u.pathname.replace(/^\/+/, '').split('/')[0];
        return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
      }
      if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
        const vParam = u.searchParams.get('v');
        if (vParam && /^[a-zA-Z0-9_-]{11}$/.test(vParam)) return vParam;
        const pathMatch = u.pathname.match(/^\/(?:shorts|live|embed)\/([a-zA-Z0-9_-]{11})/);
        if (pathMatch) return pathMatch[1];
      }
    } catch (_) {}
    return null;
  }

  _isSafeExternalUrl(rawUrl = '') {
    try {
      const u = new URL(String(rawUrl || '').trim());
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
      if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false;
      if (/^(?:127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|::1$)/.test(host)) return false;
      if (/^172\.(?:1[6-9]|2\d|3[0-1])\./.test(host)) return false;
      if (/^f[cd][0-9a-f]{2}:/i.test(host)) return false;
      return true;
    } catch (_) {
      return false;
    }
  }

  _normalizeRemoteDownloadUrl(rawUrl = '') {
    const str = String(rawUrl || '').trim();
    const gdriveMatch = str.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i);
    if (gdriveMatch) {
      return `https://drive.usercontent.google.com/download?id=${gdriveMatch[1]}&export=download&confirm=t`;
    }
    const gdriveOpen = str.match(/drive\.google\.com\/open\?id=([a-zA-Z0-9_-]+)/i);
    if (gdriveOpen) {
      return `https://drive.usercontent.google.com/download?id=${gdriveOpen[1]}&export=download&confirm=t`;
    }
    const gdriveUc = str.match(/drive\.google\.com\/uc\?(?:[^#]*&)?id=([a-zA-Z0-9_-]+)/i);
    if (gdriveUc) {
      return `https://drive.usercontent.google.com/download?id=${gdriveUc[1]}&export=download&confirm=t`;
    }
    return str;
  }

  async _callGeminiMultimodalJson(parts = [], timeoutMs = 38000, options = {}) {
    const {
      maxModels = 5,
      perModelTimeoutMs = 26000,
      strictMaxModels = false
    } = options || {};
    const key = config.GEMINI_API_KEY;
    if (!key) throw new Error('GEMINI_API_KEY no configurada para análisis visual.');

    let rankedGemini = await modelRegistryService.getModelsForRole('deep_analysis', {
      onlyProviders: ['gemini'],
      maxCount: maxModels
    }).catch(() => []);

    const pool = [...(rankedGemini || [])];
    const seen = new Set(pool.map(m => m?.model).filter(Boolean));
    const fallbackList = this.getGeminiModels();

    for (const gm of fallbackList) {
      if (gm && !seen.has(gm)) {
        seen.add(gm);
        pool.push({ provider: 'gemini', model: gm, name: gm });
      }
    }
    const targetCap = strictMaxModels ? maxModels : Math.max(maxModels, 8);
    const candidates = pool.slice(0, targetCap);

    const startedAt = Date.now();
    let lastError = null;

    for (const entry of candidates) {
      const rem = timeoutMs - (Date.now() - startedAt);
      if (rem < 5000) break;

      const modelName = entry.model;
      const callStart = Date.now();
      const controller = new AbortController();
      const modelTimeout = Math.max(4000, Math.min(perModelTimeoutMs, rem - 500));
      const timer = setTimeout(() => controller.abort(), modelTimeout);

      try {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;
        const generationConfig = {
          temperature: 0.15,
          responseMimeType: 'application/json',
          maxOutputTokens: 4096
        };
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': key
          },
          body: JSON.stringify({
            contents: [{ role: 'user', parts }],
            generationConfig
          }),
          signal: controller.signal
        });
        clearTimeout(timer);

        if (!res.ok) {
          const errText = await res.text();
          const msg = `Gemini API error (${res.status}): ${errText.slice(0, 200)}`;
          modelRegistryService.recordFailure('gemini', modelName, msg);
          lastError = new Error(msg);
          continue;
        }

        const payload = await res.json();
        const rawText = (payload.candidates?.[0]?.content?.parts || [])
          .map(p => p?.text || '')
          .join('')
          .trim();
        const parsed = this._extractRawJsonObject(rawText);
        if (parsed) {
          modelRegistryService.recordSuccess('gemini', modelName, Date.now() - callStart);
          return { parsed, model: modelName, provider: 'gemini' };
        }
        modelRegistryService.recordFailure('gemini', modelName, 'JSON inválido en análisis multimodal');
      } catch (err) {
        clearTimeout(timer);
        modelRegistryService.recordFailure('gemini', modelName, err.message);
        lastError = err;
      }
    }

    throw lastError || new Error('Google Gemini está saturado temporalmente (503).');
  }

  _extractPdfTextFallback(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) return '';
    try {
      const rawLatin = buffer.toString('latin1');
      const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
      const decodedChunks = [];
      let match;
      let count = 0;

      const extractStringsFromPdfOps = (opsText) => {
        const out = [];
        const btMatches = opsText.match(/BT[\s\S]*?ET/g) || [opsText];
        for (const block of btMatches) {
          const strRegex = /\(((?:\\.|[^\\()])+)\)/g;
          let sm;
          while ((sm = strRegex.exec(block)) !== null) {
            const unescaped = sm[1]
              .replace(/\\n/g, '\n')
              .replace(/\\r/g, ' ')
              .replace(/\\t/g, ' ')
              .replace(/\\\(/g, '(')
              .replace(/\\\)/g, ')')
              .replace(/\\\\/g, '\\');
            const printable = unescaped.replace(/[^\x20-\x7E\u00C0-\u024F\n]/g, ' ').trim();
            if (printable && /[a-zA-Z0-9]{2,}/.test(printable)) {
              out.push(printable);
            }
          }
        }
        return out.join(' ');
      };

      while ((match = streamRegex.exec(rawLatin)) !== null && count < 1500) {
        count++;
        const rawStream = match[1];
        if (!rawStream || rawStream.length > 2 * 1024 * 1024) continue;
        const streamBuf = Buffer.from(rawStream, 'latin1');
        let textLayer = '';

        if (/\bBT\b[\s\S]*?\b(?:Tj|TJ)\b/.test(rawStream)) {
          textLayer = extractStringsFromPdfOps(rawStream);
        } else {
          let inflated = null;
          try {
            inflated = zlib.inflateSync(streamBuf);
          } catch (_) {
            try { inflated = zlib.inflateRawSync(streamBuf); } catch (__) {}
          }
          if (inflated) {
            const infStr = inflated.toString('latin1');
            if (/\b(?:BT|Tj|TJ)\b/.test(infStr)) {
              textLayer = extractStringsFromPdfOps(infStr);
            }
          }
        }

        if (textLayer && textLayer.length >= 4) {
          decodedChunks.push(textLayer);
          if (decodedChunks.join(' ').length > 36000) break;
        }
      }

      return decodedChunks.join('\n').replace(/\s+/g, ' ').trim().slice(0, 35000);
    } catch (_) {
      return '';
    }
  }

  async _callOpenAICompatVisionJson({ provider, endpoint, apiKey, model, prompt, mimeType, base64Data, timeoutMs = 18000 }) {
    if (!apiKey) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const callStart = Date.now();

    try {
      const headers = {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      };
      if (provider === 'openrouter') {
        headers['HTTP-Referer'] = 'https://pro-actur.vercel.app';
        headers['X-Title'] = 'ProActur AI';
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64Data}` } }
              ]
            }
          ],
          temperature: 0.15
        }),
        signal: controller.signal
      });
      clearTimeout(timer);

      if (!res.ok) {
        const errText = await res.text();
        modelRegistryService.recordFailure(provider, model, `${provider} API error (${res.status}): ${errText.slice(0, 150)}`);
        return null;
      }

      const data = await res.json();
      const rawText = data.choices?.[0]?.message?.content || '';
      const parsed = this._extractRawJsonObject(rawText);
      if (parsed) {
        modelRegistryService.recordSuccess(provider, model, Date.now() - callStart);
        return { parsed, model, provider };
      }
      return null;
    } catch (err) {
      clearTimeout(timer);
      modelRegistryService.recordFailure(provider, model, err.message);
      return null;
    }
  }

  async _uploadBufferToGeminiFiles(buffer, mimeType, displayName = 'material_video', timeoutMs = 24000) {
    const key = config.GEMINI_API_KEY;
    if (!key) throw new Error('GEMINI_API_KEY no configurada para subir video multimodal.');
    const startedAt = Date.now();
    const controller = new AbortController();
    const uploadTimer = setTimeout(() => controller.abort(), Math.min(timeoutMs, 20000));

    let fileObj = null;
    try {
      const uploadRes = await fetch('https://generativelanguage.googleapis.com/upload/v1beta/files?uploadType=media', {
        method: 'POST',
        headers: {
          'x-goog-api-key': key,
          'Content-Type': mimeType || 'video/mp4',
          'X-Goog-Upload-Protocol': 'raw',
          'X-Goog-Upload-File-Name': encodeURIComponent(String(displayName || 'material_video').slice(0, 120))
        },
        body: buffer,
        signal: controller.signal
      });
      if (!uploadRes.ok) {
        const errText = await uploadRes.text().catch(() => '');
        throw new Error(`Gemini Files upload (${uploadRes.status}): ${errText.slice(0, 180)}`);
      }
      const payload = await uploadRes.json();
      fileObj = payload?.file || payload;
    } finally {
      clearTimeout(uploadTimer);
    }

    if (!fileObj?.name || !fileObj?.uri) {
      throw new Error('Gemini Files API no devolvió URI válida para el video.');
    }

    while (fileObj.state === 'PROCESSING' && (Date.now() - startedAt) < timeoutMs) {
      await new Promise(r => setTimeout(r, 1500));
      const checkCtrl = new AbortController();
      const checkTimer = setTimeout(() => checkCtrl.abort(), 4000);
      try {
        const stRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/${fileObj.name}`, {
          headers: { 'x-goog-api-key': key },
          signal: checkCtrl.signal
        });
        if (stRes.ok) {
          const stData = await stRes.json();
          if (stData?.state) fileObj = stData;
        }
      } catch (_) {
      } finally {
        clearTimeout(checkTimer);
      }
    }

    if (fileObj.state === 'FAILED') {
      throw new Error('Gemini no pudo decodificar el archivo de video.');
    }

    return {
      name: fileObj.name,
      uri: fileObj.uri,
      mimeType: fileObj.mimeType || mimeType
    };
  }

  _deleteGeminiFile(fileName) {
    const key = config.GEMINI_API_KEY;
    if (!key || !fileName) return;
    fetch(`https://generativelanguage.googleapis.com/v1beta/${fileName}`, {
      method: 'DELETE',
      headers: { 'x-goog-api-key': key }
    }).catch(() => {});
  }

  async initGeminiResumableUpload({ fileName = 'material', mimeType = 'application/pdf', sizeBytes = 0, origin = '' } = {}) {
    const key = config.GEMINI_API_KEY;
    if (!key) throw new Error('GEMINI_API_KEY no configurada para subir archivos.');
    const size = Number(sizeBytes) || 0;
    if (size <= 0 || size > 55 * 1024 * 1024) {
      throw new Error('El tamaño del archivo debe ser mayor a 0 y máximo 55 MB.');
    }

    const headers = {
      'x-goog-api-key': key,
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(size),
      'X-Goog-Upload-Header-Content-Type': mimeType || 'application/pdf',
      'Content-Type': 'application/json'
    };
    if (origin && typeof origin === 'string' && origin.trim()) {
      headers['Origin'] = origin.trim();
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch('https://generativelanguage.googleapis.com/upload/v1beta/files', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          file: { display_name: String(fileName || 'material').slice(0, 120) }
        }),
        signal: controller.signal
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`No se pudo iniciar subida a Gemini (${res.status}): ${errText.slice(0, 160)}`);
      }
      const rawUploadUrl = res.headers.get('x-goog-upload-url');
      if (!rawUploadUrl) {
        throw new Error('Gemini no devolvió URL de subida resumable.');
      }
      const safeUploadUrl = rawUploadUrl.includes(key) ? null : rawUploadUrl;
      const chunkGranularity = Number(res.headers.get('x-goog-upload-chunk-granularity')) || 8388608;
      return { uploadUrl: safeUploadUrl, chunkGranularity };
    } finally {
      clearTimeout(timer);
    }
  }

  async uploadGeminiResumableChunk({ uploadUrl, chunkBuffer, offset = 0, isFinal = false } = {}) {
    if (typeof uploadUrl !== 'string' || !uploadUrl.startsWith('https://generativelanguage.googleapis.com/upload/v1beta/files')) {
      throw new Error('URL de subida resumable inválida.');
    }
    if (!chunkBuffer || !chunkBuffer.length) {
      throw new Error('Fragmento de archivo vacío.');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const res = await fetch(uploadUrl, {
        method: 'POST',
        headers: {
          'Content-Length': String(chunkBuffer.length),
          'X-Goog-Upload-Offset': String(Number(offset) || 0),
          'X-Goog-Upload-Command': isFinal ? 'upload, finalize' : 'upload'
        },
        body: chunkBuffer,
        signal: controller.signal
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Error subiendo bloque (${res.status}): ${errText.slice(0, 160)}`);
      }
      if (!isFinal) {
        return { ok: true, nextOffset: (Number(offset) || 0) + chunkBuffer.length };
      }
      const payload = await res.json().catch(() => ({}));
      return { ok: true, file: payload?.file || payload };
    } finally {
      clearTimeout(timer);
    }
  }

  async waitForGeminiFileActive(fileName, timeoutMs = 18000) {
    const key = config.GEMINI_API_KEY;
    if (!key || !fileName) return null;
    const startedAt = Date.now();
    let fileObj = null;

    while ((Date.now() - startedAt) < timeoutMs) {
      const c = new AbortController();
      const t = setTimeout(() => c.abort(), 4500);
      try {
        const stRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/${fileName}`, {
          headers: { 'x-goog-api-key': key },
          signal: c.signal
        });
        if (stRes.ok) {
          fileObj = await stRes.json().catch(() => null);
          if (!fileObj || fileObj.state === 'ACTIVE') return fileObj;
          if (fileObj.state === 'FAILED') {
            throw new Error('Gemini no pudo procesar este archivo.');
          }
        }
      } catch (err) {
        if (err?.message?.includes('Gemini no pudo procesar')) throw err;
      } finally {
        clearTimeout(t);
      }
      await new Promise(r => setTimeout(r, 1500));
    }
    return fileObj;
  }

  async _fetchYoutubeMetadataAndCaptions(videoId, canonicalYtUrl) {
    let title = '';
    let author = '';
    let lengthSeconds = 0;
    let description = '';
    let captionText = '';
    let captionTracks = [];

    const fetchWithAbort = (url, opts = {}, ms = 4500) => {
      const c = new AbortController();
      const t = setTimeout(() => c.abort(), ms);
      return fetch(url, { ...opts, signal: c.signal }).finally(() => clearTimeout(t));
    };

    const innerTubeAndroidPromise = fetchWithAbort(
      'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoId,
          context: {
            client: {
              clientName: 'ANDROID',
              clientVersion: '20.10.38',
              hl: 'es',
              gl: 'CR'
            }
          }
        })
      },
      4500
    ).then(r => (r.ok ? r.json() : null)).catch(() => null);

    const innerTubeIosPromise = fetchWithAbort(
      'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoId,
          context: {
            client: {
              clientName: 'IOS',
              clientVersion: '20.10.4',
              hl: 'es',
              gl: 'CR'
            }
          }
        })
      },
      4500
    ).then(r => (r.ok ? r.json() : null)).catch(() => null);

    const oembedPromise = fetchWithAbort(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalYtUrl)}&format=json`,
      {},
      3500
    ).then(r => (r.ok ? r.json() : null)).catch(() => null);

    const [itAndRes, itIosRes, oeRes] = await Promise.allSettled([innerTubeAndroidPromise, innerTubeIosPromise, oembedPromise]);
    const itAnd = itAndRes.status === 'fulfilled' ? itAndRes.value : null;
    const itIos = itIosRes.status === 'fulfilled' ? itIosRes.value : null;
    const oe = oeRes.status === 'fulfilled' ? oeRes.value : null;

    for (const it of [itIos, itAnd]) {
      if (it?.videoDetails) {
        if (!title && it.videoDetails.title) title = String(it.videoDetails.title).trim();
        if (!author && it.videoDetails.author) author = String(it.videoDetails.author).trim();
        if (!lengthSeconds && it.videoDetails.lengthSeconds) lengthSeconds = Number(it.videoDetails.lengthSeconds) || 0;
        if (!description && it.videoDetails.shortDescription) description = String(it.videoDetails.shortDescription).trim();
      }
      if (captionTracks.length === 0 && Array.isArray(it?.captions?.playerCaptionsTracklistRenderer?.captionTracks)) {
        captionTracks = it.captions.playerCaptionsTracklistRenderer.captionTracks;
      }
    }

    if (!title && oe?.title) title = String(oe.title).trim();
    if (!author && oe?.author_name) author = String(oe.author_name).trim();

    if (captionTracks.length === 0) {
      try {
        const htmlRes = await fetchWithAbort(
          canonicalYtUrl,
          { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ProActurAI/1.0)', 'Accept-Language': 'es,en;q=0.9' } },
          4000
        );
        if (htmlRes.ok) {
          const html = await htmlRes.text();
          if (!title) {
            const tm = html.match(/<title>([^<]+)<\/title>/i);
            if (tm) title = tm[1].replace(/\s*-\s*YouTube\s*$/i, '').trim();
          }
          if (!description) {
            const dm = html.match(/"shortDescription":"((?:\\.|[^"\\])*)"/);
            if (dm) {
              try { description = JSON.parse(`"${dm[1]}"`); } catch (_) { description = dm[1]; }
            }
          }
          const cm = html.match(/"captionTracks":(\[[\s\S]*?\])/);
          if (cm) {
            try { captionTracks = JSON.parse(cm[1]); } catch (_) {}
          }
        }
      } catch (_) {}
    }

    if (Array.isArray(captionTracks) && captionTracks.length > 0) {
      const preferred =
        captionTracks.find(t => /^es/i.test(t.languageCode || '')) ||
        captionTracks.find(t => /^en/i.test(t.languageCode || '')) ||
        captionTracks[0];
      if (preferred?.baseUrl) {
        try {
          const capUrl = String(preferred.baseUrl).replace(/\\u0026/g, '&');
          const capRes = await fetchWithAbort(capUrl, {}, 4500);
          if (capRes.ok) {
            const xml = await capRes.text();
            captionText = xml
              .replace(/<[^>]+>/g, ' ')
              .replace(/&amp;/g, '&')
              .replace(/&#39;/g, "'")
              .replace(/&quot;/g, '"')
              .replace(/&lt;/g, '<')
              .replace(/&gt;/g, '>')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 180000);
          }
        } catch (_) {}
      }
    }

    return { title, author, lengthSeconds, description, captionText };
  }

  _computeMaterialRecordingMatch(materialObj = {}, meetingContext = {}) {
    const recParts = [
      meetingContext?.title && !this.isGenericTitle(meetingContext.title) ? meetingContext.title : '',
      meetingContext?.summary || '',
      Array.isArray(meetingContext?.keyTopics) ? meetingContext.keyTopics.join(' ') : '',
      meetingContext?.transcriptSample || ''
    ].filter(Boolean);
    const recText = recParts.join(' ').trim();

    if (recText.length < 40) {
      return {
        status: 'sin_grabacion',
        score: 0,
        reason: 'La sesión aún no tiene grabación o transcripción suficiente para comparar automáticamente.',
        matchedTopics: [],
        missingOrMismatch: ''
      };
    }

    const matParts = [
      materialObj?.title || '',
      materialObj?.summary || '',
      Array.isArray(materialObj?.visualInsights) ? materialObj.visualInsights.join(' ') : '',
      String(materialObj?.extractedContent || '').slice(0, 18000),
      String(materialObj?.transcript || '').slice(0, 18000)
    ].filter(Boolean);
    const matText = matParts.join(' ').trim();

    if (matText.length < 25) {
      return {
        status: 'no_coincide',
        score: 0,
        reason: 'No se pudo extraer contenido suficiente del material para validar coincidencia con la grabación.',
        matchedTopics: [],
        missingOrMismatch: 'Contenido del material vacío o ilegible.'
      };
    }

    const recTokens = this.extractSignificantTokens(recText);
    const matTokens = this.extractSignificantTokens(matText);
    const matches = [];
    for (const tok of recTokens) {
      if (tok.length >= 3 && matTokens.has(tok)) matches.push(tok);
    }

    const denom = Math.max(8, Math.min(recTokens.size, 60));
    const rawScore = Math.round((matches.length / denom) * 100);
    const score = Math.max(0, Math.min(100, rawScore));

    let status = 'no_coincide';
    if (score >= 45 || matches.length >= 6) {
      status = 'coincide';
    } else if (score >= 20 || matches.length >= 2) {
      status = 'parcial';
    }

    const topMatched = matches.slice(0, 6);
    const reason = status === 'coincide'
      ? `Coincidencia temática alta detectada por términos clave (${matches.length} términos compartidos con la grabación).`
      : status === 'parcial'
        ? `Coincidencia parcial con la grabación (${matches.length} términos compartidos); puede cubrir solo una parte o tema adyacente.`
        : `Baja o nula coincidencia temática entre el material y lo grabado en esta sesión (${matches.length} términos en común).`;

    return {
      status,
      score,
      reason,
      matchedTopics: topMatched,
      missingOrMismatch: status === 'no_coincide'
        ? 'El vocabulario y tema principal del material difieren de la grabación actual.'
        : ''
    };
  }

  /**
   * ANALIZADOR MULTIMODAL DE MATERIAL DE APOYO VISUAL:
   * - PDFs / Presentaciones e Imágenes: Gemini inspecciona diapositivas, diagramas, topologías, tablas y comandos CLI.
   * - Enlaces de YouTube: Gemini mira el video directamente (fileData fileUri) o extrae subtítulos + metadatos como respaldo.
   * - Enlaces Web o PDFs remotos (ej. Google Drive): descarga/inspecciona automáticamente sin inventar contenido.
   */
  async analyzeSupportMaterial({ fileBuffer = null, mimeType = null, fileName = null, url = null, userNote = '', meetingContext = {}, geminiFileUri = null, geminiFileName = null, sizeBytes = 0, fallbackText = '', deadlineMs = 0 } = {}) {
    const cleanUrl = url ? String(url).trim() : '';
    const cleanGeminiUri = geminiFileUri ? String(geminiFileUri).trim() : '';
    if (!fileBuffer && !cleanUrl && !cleanGeminiUri) {
      throw new Error('Debes adjuntar un archivo (PDF, video, imagen o texto) o pegar un enlace web / YouTube.');
    }

    const keyTopicsStr = Array.isArray(meetingContext?.keyTopics) && meetingContext.keyTopics.length > 0
      ? meetingContext.keyTopics.slice(0, 12).join(', ')
      : '';
    const sampleStr = meetingContext?.transcriptSample
      ? String(meetingContext.transcriptSample).trim().slice(0, 2600)
      : '';

    const sessionCtxHint = [
      meetingContext?.title ? `Sesión: "${meetingContext.title}"` : '',
      meetingContext?.summary ? `Resumen: ${String(meetingContext.summary).slice(0, 400)}` : '',
      keyTopicsStr ? `Temas clave: ${keyTopicsStr}` : '',
      sampleStr ? `Muestra de transcripción grabada:\n${sampleStr}` : '',
      userNote ? `Nota del usuario: ${userNote}` : ''
    ].filter(Boolean).join('\n');

    const buildVisualPrompt = (sourceDesc) => `Eres un Analista Técnico Multimodal de Élite en ProActur AI.
Analiza VISUAL y TEXTUALMENTE el siguiente material de apoyo (${sourceDesc}) adjunto a una capacitación/sesión.
${sessionCtxHint ? `\nCONTEXTO Y GRABACIÓN DE LA SESIÓN:\n${sessionCtxHint}\n` : ''}
EXTRAE CON FIDELIDAD ABSOLUTA EN ESPAÑOL:
1. "title": Título claro y descriptivo del material o presentación.
2. "summary": Síntesis ejecutiva clara (2 a 4 oraciones) de lo que enseña o muestra el material.
3. "visualInsights": Arreglo (máx 10 ítems) describiendo diagramas de arquitectura, flujos de red/señalización, topologías, diapositivas clave, capturas, pantallas o tablas visuales mostradas.
4. "extractedContent": Texto estructurado detallado con TODOS los comandos CLI, parámetros técnicos, umbrales numéricos, protocolos, modelos de equipos, tablas y pasos clave visibles en las láminas/video/documento. NO resumas en exceso ni omitas datos técnicos críticos; cero invenciones.
5. "transcript": Transcripción fiel y detallada de lo explicado/hablado en el video en su idioma original (si es video y no hay subtítulos adjuntos; en PDF/imagen dejar cadena vacía "").
6. "recordingMatch": Compara objetivamente este material contra la "Muestra de transcripción grabada" y temas de la sesión. Devuelve un objeto evaluando si corresponden al mismo tema/capacitación:
   - "status": "coincide" | "parcial" | "no_coincide" | "sin_grabacion" (usa "sin_grabacion" solo si no hay muestra de transcripción ni resumen de sesión).
   - "score": entero de 0 a 100 indicando grado de coincidencia temática/técnica.
   - "reason": 1 o 2 oraciones claras explicando por qué coincide o por qué no coincide con la grabación.
   - "matchedTopics": arreglo de hasta 5 temas o términos que sí coinciden entre ambos.
   - "missingOrMismatch": si status es "parcial" o "no_coincide", describe qué diferencia hay o qué tema diferente trata el material; si coincide, cadena vacía "".

Devuelve ÚNICAMENTE JSON válido (sin markdown):
{
  "title": "Título del material",
  "summary": "Resumen breve y preciso",
  "visualInsights": ["Diagrama/Diapositiva 1: ..."],
  "extractedContent": "Contenido técnico completo, comandos y parámetros extraídos",
  "transcript": "Transcripción hablada del video si aplica, o vacío",
  "recordingMatch": {
    "status": "coincide",
    "score": 90,
    "reason": "Explicación breve de la coincidencia o discrepancia",
    "matchedTopics": ["Tema compartido 1"],
    "missingOrMismatch": ""
  }
}`;

    let kind = 'link';
    let finalTitle = fileName || cleanUrl || 'Material de apoyo';
    let finalMime = mimeType || null;
    let finalSize = fileBuffer ? fileBuffer.length : 0;
    let visualAnalyzed = false;
    let analyzedBy = null;
    let parsed = null;
    let rawFallbackText = '';
    let fullTranscript = '';

    const totalStart = Date.now();
    const effectiveDeadline = (deadlineMs && deadlineMs > totalStart) ? deadlineMs : (totalStart + 45000);
    const getRemMs = () => effectiveDeadline - Date.now();

    const analyzeVisualBinary = async (buf, safeMime, label) => {
      const prompt = buildVisualPrompt(`${safeMime}, "${label}"`);
      const geminiBudget = Math.min(24000, Math.max(8000, getRemMs() - 10000));
      let geminiErr = null;

      try {
        const res = await this._callGeminiMultimodalJson([
          { text: prompt },
          { inlineData: { mimeType: safeMime, data: buf.toString('base64') } }
        ], geminiBudget, { maxModels: 3, perModelTimeoutMs: 15000, strictMaxModels: true });
        if (res?.parsed) return { ...res, visualAnalyzed: true };
      } catch (gErr) {
        geminiErr = gErr;
      }

      // Respaldo cross-provider cuando todo Gemini sufre pico 503/429 o timeout
      if (safeMime.startsWith('image/') && getRemMs() >= 7000) {
        const base64Data = buf.toString('base64');
        const visionFallbacks = [
          config.GROQ_API_KEY ? {
            provider: 'groq',
            endpoint: 'https://api.groq.com/openai/v1/chat/completions',
            apiKey: config.GROQ_API_KEY,
            model: 'meta-llama/llama-4-scout-17b-16e-instruct'
          } : null,
          config.GROQ_API_KEY ? {
            provider: 'groq',
            endpoint: 'https://api.groq.com/openai/v1/chat/completions',
            apiKey: config.GROQ_API_KEY,
            model: 'meta-llama/llama-4-maverick-17b-128e-instruct'
          } : null,
          config.OPENROUTER_API_KEY ? {
            provider: 'openrouter',
            endpoint: 'https://openrouter.ai/api/v1/chat/completions',
            apiKey: config.OPENROUTER_API_KEY,
            model: 'openrouter/free'
          } : null
        ].filter(Boolean);

        for (const vf of visionFallbacks) {
          if (getRemMs() < 5000) break;
          const vRes = await this._callOpenAICompatVisionJson({
            ...vf,
            prompt,
            mimeType: safeMime,
            base64Data,
            timeoutMs: Math.min(14000, getRemMs() - 1000)
          });
          if (vRes?.parsed) return { ...vRes, visualAnalyzed: true };
        }
      }

      if (safeMime === 'application/pdf') {
        const extractedPdfText = this._extractPdfTextFallback(buf);
        if (extractedPdfText.length >= 80) {
          rawFallbackText = extractedPdfText.slice(0, 22000);
          let txtRes = null;
          if (getRemMs() >= 5500) {
            try {
              txtRes = await analyzeTextStructured(
                extractedPdfText,
                label,
                false,
                Math.min(10000, Math.max(4500, getRemMs() - 1500))
              );
            } catch (_) {}
          }
          return {
            parsed: txtRes?.parsed || null,
            provider: null,
            model: txtRes?.model || 'pdf-local-fallback',
            visualAnalyzed: false
          };
        }
        throw geminiErr || new Error('Google Gemini está saturado temporalmente (503) para analizar este PDF. Intenta nuevamente en 10-20 segundos.');
      }

      throw geminiErr || new Error('Los proveedores de visión están saturados temporalmente (503). Intenta nuevamente en unos segundos.');
    };

    const analyzeTextStructured = async (textPayload, label, useSearch = false, timeBudgetMs = 24000) => {
      const clipped = String(textPayload || '').slice(0, 45000);
      rawFallbackText = clipped.slice(0, 22000);
      const prompt = `${buildVisualPrompt(`texto/enlace "${label}"`)}\n\nCONTENIDO EXTRAÍDO DE LA FUENTE:\n"""\n${clipped}\n"""`;
      const qRes = await this._runLongContextQuery(
        prompt,
        '',
        prompt.slice(0, 24000),
        {
          useGoogleSearch: useSearch,
          preferWebSearch: false,
          webSearchQuery: label,
          returnMeta: true,
          timeBudgetMs: Math.max(3500, timeBudgetMs)
        }
      );
      return {
        parsed: this._extractRawJsonObject(qRes?.answer || ''),
        model: qRes?.model ? `${qRes.provider}:${qRes.model}` : null
      };
    };

    if (cleanGeminiUri) {
      const lowerName = String(fileName || '').toLowerCase();
      const isVid = (mimeType && mimeType.startsWith('video/')) || /\.(mp4|webm|mov|m4v|mkv)$/i.test(lowerName);
      const isImg = !isVid && ((mimeType && mimeType.startsWith('image/')) || /\.(png|jpe?g|webp|gif)$/i.test(lowerName));
      kind = isVid ? 'video' : (isImg ? 'image' : 'pdf');
      finalMime = mimeType || (isVid ? 'video/mp4' : (isImg ? 'image/png' : 'application/pdf'));
      finalSize = Number(sizeBytes) || 0;

      const hasPdfFallback = !isVid && fallbackText && String(fallbackText).trim().length >= 80;
      let geminiErr = null;
      try {
        if (isVid && geminiFileName) {
          await this.waitForGeminiFileActive(geminiFileName, Math.min(10000, Math.max(2000, getRemMs() - 20000)));
        }
        const prompt = buildVisualPrompt(`${finalMime}, "${finalTitle}"`);
        const reserveMs = hasPdfFallback ? 9500 : 1500;
        const geminiBudget = Math.min(28000, Math.max(8000, getRemMs() - reserveMs));
        const res = await this._callGeminiMultimodalJson(
          [{ text: prompt }, { fileData: { mimeType: finalMime, fileUri: cleanGeminiUri } }],
          geminiBudget,
          { maxModels: 3, perModelTimeoutMs: Math.min(18000, geminiBudget), strictMaxModels: true }
        );
        parsed = res?.parsed || null;
        analyzedBy = res?.model ? `gemini:${res.model}` : null;
        visualAnalyzed = Boolean(parsed);
        if (isVid && typeof parsed?.transcript === 'string' && parsed.transcript.trim().length > 20) {
          fullTranscript = parsed.transcript.trim();
        }
      } catch (err) {
        geminiErr = err;
      } finally {
        if (geminiFileName) this._deleteGeminiFile(geminiFileName);
      }

      if (!parsed && hasPdfFallback) {
        rawFallbackText = String(fallbackText).slice(0, 22000);
        if (getRemMs() >= 5500) {
          try {
            const txtRes = await analyzeTextStructured(
              String(fallbackText),
              finalTitle,
              false,
              Math.min(10000, Math.max(4500, getRemMs() - 1500))
            );
            if (txtRes?.parsed) {
              parsed = txtRes.parsed;
              analyzedBy = txtRes.model || 'pdf-text-fallback';
              visualAnalyzed = false;
            }
          } catch (_) {}
        }
        if (!analyzedBy) analyzedBy = 'pdf-local-fallback';
      }

      if (!parsed && !rawFallbackText) {
        throw geminiErr || new Error('No se pudo analizar el archivo en el tiempo disponible. Intenta de nuevo.');
      }
    } else if (fileBuffer && fileBuffer.length > 0) {
      const lowerName = String(fileName || '').toLowerCase();
      const isTextFile = (mimeType && (mimeType.startsWith('text/') || mimeType === 'application/json')) ||
        /\.(txt|md|csv|json|log)$/i.test(lowerName);

      if (isTextFile) {
        kind = 'text';
        finalMime = mimeType || 'text/plain';
        const decoded = fileBuffer.toString('utf8');
        const txtRes = await analyzeTextStructured(decoded, finalTitle, false);
        parsed = txtRes.parsed;
        analyzedBy = txtRes.model;
      } else {
        const isVideo = (mimeType && mimeType.startsWith('video/')) || /\.(mp4|webm|mov|m4v|mkv)$/i.test(lowerName);
        const isImage = !isVideo && ((mimeType && mimeType.startsWith('image/')) || /\.(png|jpe?g|webp|gif)$/i.test(lowerName));
        kind = isVideo ? 'video' : (isImage ? 'image' : 'pdf');
        finalMime = mimeType || (isVideo ? 'video/mp4' : (isImage ? 'image/png' : 'application/pdf'));

        if (isVideo || fileBuffer.length > 12 * 1024 * 1024) {
          let uploaded = null;
          let largeErr = null;
          try {
            const uploadBudget = Math.min(18000, Math.max(8000, getRemMs() - 18000));
            uploaded = await this._uploadBufferToGeminiFiles(fileBuffer, finalMime, finalTitle, uploadBudget);
            const prompt = buildVisualPrompt(`${finalMime}, "${finalTitle}"`);
            const geminiBudget = Math.min(24000, Math.max(8000, getRemMs() - 9500));
            const res = await this._callGeminiMultimodalJson(
              [{ text: prompt }, { fileData: { mimeType: uploaded.mimeType || finalMime, fileUri: uploaded.uri } }],
              geminiBudget,
              { maxModels: 3, perModelTimeoutMs: Math.min(16000, geminiBudget), strictMaxModels: true }
            );
            parsed = res?.parsed || null;
            analyzedBy = res?.model ? `gemini:${res.model}` : null;
            visualAnalyzed = Boolean(parsed);
            if (isVideo && typeof parsed?.transcript === 'string' && parsed.transcript.trim().length > 20) {
              fullTranscript = parsed.transcript.trim();
            }
          } catch (err) {
            largeErr = err;
          } finally {
            if (uploaded?.name) this._deleteGeminiFile(uploaded.name);
          }

          if (!parsed && !isVideo && finalMime === 'application/pdf') {
            const extractedPdfText = this._extractPdfTextFallback(fileBuffer);
            if (extractedPdfText.length >= 80) {
              rawFallbackText = extractedPdfText.slice(0, 22000);
              if (getRemMs() >= 5500) {
                try {
                  const txtRes = await analyzeTextStructured(
                    extractedPdfText,
                    finalTitle,
                    false,
                    Math.min(10000, Math.max(4500, getRemMs() - 1500))
                  );
                  if (txtRes?.parsed) {
                    parsed = txtRes.parsed;
                    analyzedBy = txtRes.model || 'pdf-text-fallback';
                    visualAnalyzed = false;
                  }
                } catch (_) {}
              }
              if (!analyzedBy) analyzedBy = 'pdf-local-fallback';
            }
          }

          if (!parsed && !rawFallbackText) {
            throw largeErr || new Error('No se pudo analizar el archivo grande antes del límite de tiempo.');
          }
        } else {
          const visRes = await analyzeVisualBinary(fileBuffer, finalMime, finalTitle);
          parsed = visRes?.parsed || null;
          analyzedBy = visRes?.provider ? `${visRes.provider}:${visRes.model}` : (visRes?.model || null);
          visualAnalyzed = visRes?.visualAnalyzed !== false && Boolean(parsed);
        }
      }
    } else if (cleanUrl) {
      if (!this._isSafeExternalUrl(cleanUrl)) {
        throw new Error('URL inválida o bloqueada por seguridad. Usa un enlace público http:// o https://.');
      }

      const ytId = this._extractYoutubeId(cleanUrl);
      if (ytId) {
        kind = 'youtube';
        const canonicalYtUrl = `https://www.youtube.com/watch?v=${ytId}`;

        // A. Extracción rápida paralela (InnerTube + oEmbed + Subtítulos) en máx ~6s
        const ytMeta = await this._fetchYoutubeMetadataAndCaptions(ytId, canonicalYtUrl);
        if (ytMeta.title) finalTitle = ytMeta.title;
        if (ytMeta.captionText) fullTranscript = ytMeta.captionText;

        // B. Visión nativa de Gemini sobre el video, reservando fallback rápido si todos los modelos Gemini fallan
        const ytPrompt = buildVisualPrompt(`Video de YouTube "${finalTitle}" (${canonicalYtUrl})`);
        const visionBudget = Math.min(26000, Math.max(0, getRemMs() - 9500));
        let ytVisRes = null;

        if (visionBudget >= 9000 && config.GEMINI_API_KEY) {
          const videoPart = { fileData: { fileUri: canonicalYtUrl } };
          if (ytMeta.lengthSeconds > 1800) {
            videoPart.videoMetadata = { fps: 0.05 };
          } else if (ytMeta.lengthSeconds > 600) {
            videoPart.videoMetadata = { fps: 0.1 };
          }
          try {
            ytVisRes = await this._callGeminiMultimodalJson(
              [{ text: ytPrompt }, videoPart],
              visionBudget,
              { maxModels: 3, perModelTimeoutMs: Math.min(15000, visionBudget), strictMaxModels: true }
            );
          } catch (vErr) {
            const msg = String(vErr?.message || '');
            if (videoPart.videoMetadata && msg.includes('400') && getRemMs() >= 15000) {
              try {
                const retryBudget = Math.min(14000, getRemMs() - 8000);
                ytVisRes = await this._callGeminiMultimodalJson(
                  [{ text: ytPrompt }, { fileData: { fileUri: canonicalYtUrl } }],
                  retryBudget,
                  { maxModels: 2, perModelTimeoutMs: retryBudget, strictMaxModels: true }
                );
              } catch (_) {}
            }
          }
        }

        if (ytVisRes?.parsed) {
          parsed = ytVisRes.parsed;
          analyzedBy = `gemini:${ytVisRes.model}`;
          visualAnalyzed = true;
          if (!fullTranscript && typeof parsed.transcript === 'string' && parsed.transcript.trim().length > 20) {
            fullTranscript = parsed.transcript.trim();
          }
        } else {
          // C. Respaldo rápido garantizado antes de los 60s de Vercel con subtítulos, descripción y Groq
          const durationMin = ytMeta.lengthSeconds > 0 ? Math.round(ytMeta.lengthSeconds / 60) : 0;
          const combinedYt = [
            `Video: ${finalTitle}${ytMeta.author ? ` (Canal: ${ytMeta.author})` : ''}${durationMin ? ` | Duración: ~${durationMin} min` : ''}`,
            ytMeta.description ? `Descripción:\n${ytMeta.description}` : '',
            ytMeta.captionText ? `Transcripción / Subtítulos:\n${ytMeta.captionText}` : ''
          ].filter(Boolean).join('\n\n');

          if (combinedYt.length < 30) {
            throw new Error('No se pudo acceder al video de YouTube (puede ser privado, restringido o demasiado largo para carga directa). Si tienes el PDF o subtítulos, súbelos aquí.');
          }

          rawFallbackText = combinedYt.slice(0, 45000);
          if (getRemMs() >= 5000) {
            try {
              const txtRes = await analyzeTextStructured(
                combinedYt,
                finalTitle,
                false,
                Math.min(9000, Math.max(4500, getRemMs() - 1500))
              );
              parsed = txtRes.parsed;
              analyzedBy = txtRes.model;
            } catch (_) {}
          }
          visualAnalyzed = false;
        }
      } else {
        // Enlace web, PDF/Imagen o Video directo remoto (incluye enlaces públicos de Google Drive)
        const fetchUrl = this._normalizeRemoteDownloadUrl(cleanUrl);
        const c = new AbortController();
        const t = setTimeout(() => c.abort(), 22000);
        const resp = await fetch(fetchUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; ProActurAI/1.0)',
            'Accept': 'application/pdf,video/*,image/*,text/html,text/plain,*/*'
          },
          signal: c.signal
        }).finally(() => clearTimeout(t));

        if (!resp.ok) {
          throw new Error(`El enlace respondió con estado HTTP ${resp.status}. Verifica que sea público.`);
        }

        const cType = (resp.headers.get('content-type') || '').toLowerCase();
        const contentDisp = resp.headers.get('content-disposition') || '';
        const dispMatch = contentDisp.match(/filename\*?=(?:UTF-8''|")?([^";\r\n"]+)/i);
        if (dispMatch?.[1]) {
          try {
            const decodedName = decodeURIComponent(dispMatch[1].trim());
            if (decodedName) finalTitle = decodedName;
          } catch (_) {}
        }

        const arrBuf = await resp.arrayBuffer();
        const remoteBuf = Buffer.from(arrBuf);
        finalSize = remoteBuf.length;

        const isPdfMagic = remoteBuf.slice(0, 5).toString('utf8') === '%PDF-';
        const isMp4Magic = remoteBuf.length > 12 && remoteBuf.slice(4, 8).toString('ascii') === 'ftyp';
        const isWebmMagic = remoteBuf.length > 4 && remoteBuf[0] === 0x1a && remoteBuf[1] === 0x45 && remoteBuf[2] === 0xdf && remoteBuf[3] === 0xa3;
        const isRemoteVideo = cType.startsWith('video/') || /\.(mp4|webm|mov|m4v|mkv)(?:\?|$)/i.test(cleanUrl) || isMp4Magic || isWebmMagic;
        const isRemotePdf = !isRemoteVideo && (cType.includes('application/pdf') || isPdfMagic || /\.pdf(?:\?|$)/i.test(cleanUrl));
        const isRemoteImage = !isRemoteVideo && (cType.startsWith('image/') || /\.(png|jpe?g|webp)(?:\?|$)/i.test(cleanUrl));

        if (isRemoteVideo) {
          if (remoteBuf.length > 90 * 1024 * 1024) {
            throw new Error('El video remoto supera 90 MB (límite de descarga en 60s). Súbelo a YouTube como "No listado" y pega el enlace de YouTube aquí para analizarlo sin límite de tamaño.');
          }
          kind = 'video';
          finalMime = cType.startsWith('video/')
            ? cType.split(';')[0]
            : ((isWebmMagic || /\.webm(?:\?|$)/i.test(cleanUrl)) ? 'video/webm' : 'video/mp4');
          try {
            const urlPathName = decodeURIComponent(new URL(cleanUrl).pathname.split('/').pop() || '');
            if (urlPathName && !/^(?:uc|view|download)$/i.test(urlPathName) && finalTitle === cleanUrl) {
              finalTitle = urlPathName;
            }
          } catch (_) {}

          if (remoteBuf.length <= 15 * 1024 * 1024) {
            const visRes = await analyzeVisualBinary(remoteBuf, finalMime, finalTitle);
            parsed = visRes?.parsed || null;
            analyzedBy = visRes?.provider ? `${visRes.provider}:${visRes.model}` : (visRes?.model || null);
            visualAnalyzed = visRes?.visualAnalyzed !== false && Boolean(parsed);
          } else {
            let uploadedFile = null;
            try {
              const uploadBudget = Math.min(20000, Math.max(8000, getRemMs() - 14000));
              uploadedFile = await this._uploadBufferToGeminiFiles(remoteBuf, finalMime, finalTitle, uploadBudget);
              const vidPrompt = buildVisualPrompt(`${finalMime}, "${finalTitle}"`);
              const geminiBudget = Math.max(10000, getRemMs() - 1500);
              const vidRes = await this._callGeminiMultimodalJson(
                [{ text: vidPrompt }, { fileData: { mimeType: uploadedFile.mimeType || finalMime, fileUri: uploadedFile.uri } }],
                geminiBudget,
                { maxModels: 2, perModelTimeoutMs: Math.min(20000, geminiBudget), strictMaxModels: true }
              );
              parsed = vidRes?.parsed || null;
              analyzedBy = vidRes?.model ? `gemini:${vidRes.model}` : null;
              visualAnalyzed = Boolean(parsed);
            } finally {
              if (uploadedFile?.name) this._deleteGeminiFile(uploadedFile.name);
            }
          }

          if (typeof parsed?.transcript === 'string' && parsed.transcript.trim().length > 20) {
            fullTranscript = parsed.transcript.trim();
          }
        } else if (isRemotePdf || isRemoteImage) {
          if (remoteBuf.length > 50 * 1024 * 1024) {
            throw new Error('El PDF/imagen remoto supera los 50 MB permitidos para análisis directo.');
          }
          kind = isRemoteImage ? 'image' : 'pdf';
          finalMime = isRemotePdf ? 'application/pdf' : (cType.split(';')[0] || 'image/png');
          try {
            const urlPathName = decodeURIComponent(new URL(cleanUrl).pathname.split('/').pop() || '');
            if (urlPathName && !/^(?:uc|view|download)$/i.test(urlPathName) && finalTitle === cleanUrl) finalTitle = urlPathName;
          } catch (_) {}

          if (remoteBuf.length <= 12 * 1024 * 1024) {
            const visRes = await analyzeVisualBinary(remoteBuf, finalMime, finalTitle);
            parsed = visRes?.parsed || null;
            analyzedBy = visRes?.provider ? `${visRes.provider}:${visRes.model}` : (visRes?.model || null);
            visualAnalyzed = visRes?.visualAnalyzed !== false && Boolean(parsed);
          } else {
            let uploadedPdf = null;
            try {
              const uploadBudget = Math.min(20000, Math.max(8000, getRemMs() - 14000));
              uploadedPdf = await this._uploadBufferToGeminiFiles(remoteBuf, finalMime, finalTitle, uploadBudget);
              const pdfPrompt = buildVisualPrompt(`${finalMime}, "${finalTitle}"`);
              const geminiBudget = Math.max(10000, getRemMs() - 1500);
              const pdfRes = await this._callGeminiMultimodalJson(
                [{ text: pdfPrompt }, { fileData: { mimeType: uploadedPdf.mimeType || finalMime, fileUri: uploadedPdf.uri } }],
                geminiBudget,
                { maxModels: 5, perModelTimeoutMs: Math.min(20000, geminiBudget) }
              );
              parsed = pdfRes?.parsed || null;
              analyzedBy = pdfRes?.model ? `gemini:${pdfRes.model}` : null;
              visualAnalyzed = Boolean(parsed);
            } finally {
              if (uploadedPdf?.name) this._deleteGeminiFile(uploadedPdf.name);
            }
          }
        } else {
          kind = 'link';
          const htmlOrText = remoteBuf.toString('utf8');
          const htmlTitle = htmlOrText.match(/<title[^>]*>([^<]+)<\/title>/i);
          if (htmlTitle) finalTitle = htmlTitle[1].replace(/\s+/g, ' ').trim().slice(0, 120);
          const cleanPageText = htmlOrText
            .replace(/<script[\s\S]*?<\/script>/gi, ' ')
            .replace(/<style[\s\S]*?<\/style>/gi, ' ')
            .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          const txtRes = await analyzeTextStructured(
            cleanPageText || `URL de referencia: ${cleanUrl}\n${sessionCtxHint}`,
            finalTitle,
            true
          );
          parsed = txtRes.parsed;
          analyzedBy = txtRes.model;
        }
      }
    }

    await modelRegistryService.flushPendingWrites(1000);

    const resolvedTitle = (parsed?.title && typeof parsed.title === 'string' && parsed.title.trim())
      ? parsed.title.trim().slice(0, 140)
      : String(finalTitle).slice(0, 140);
    const cleanedTranscript = fullTranscript ? String(fullTranscript).trim().slice(0, 180000) : '';
    const transcriptWords = cleanedTranscript ? cleanedTranscript.split(/\s+/).filter(Boolean).length : 0;

    const baseMaterial = {
      id: `mat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      kind,
      title: resolvedTitle,
      url: cleanUrl || null,
      mimeType: finalMime,
      sizeBytes: finalSize,
      addedAt: new Date().toISOString(),
      visualAnalyzed: Boolean(visualAnalyzed),
      analyzedBy,
      summary: (parsed?.summary && typeof parsed.summary === 'string')
        ? parsed.summary.trim().slice(0, 1200)
        : (rawFallbackText ? rawFallbackText.slice(0, 500) : 'Material de apoyo indexado para consulta IA.'),
      visualInsights: Array.isArray(parsed?.visualInsights)
        ? parsed.visualInsights.filter(Boolean).map(v => String(v).trim()).slice(0, 12)
        : [],
      extractedContent: (parsed?.extractedContent && typeof parsed.extractedContent === 'string')
        ? parsed.extractedContent.trim().slice(0, 120000)
        : rawFallbackText.slice(0, 120000),
      transcript: cleanedTranscript,
      transcriptWords
    };

    const lexicalMatch = this._computeMaterialRecordingMatch(baseMaterial, meetingContext);
    const validStatuses = new Set(['coincide', 'parcial', 'no_coincide', 'sin_grabacion']);
    const aiMatch = parsed?.recordingMatch;
    let recordingMatch = lexicalMatch;

    if (lexicalMatch.status !== 'sin_grabacion' && aiMatch && typeof aiMatch === 'object') {
      const normalizedStatus = String(aiMatch.status || '').trim().toLowerCase();
      if (validStatuses.has(normalizedStatus) && normalizedStatus !== 'sin_grabacion') {
        const rawAiScore = Number(aiMatch.score);
        recordingMatch = {
          status: normalizedStatus,
          score: Number.isFinite(rawAiScore) ? Math.max(0, Math.min(100, Math.round(rawAiScore))) : lexicalMatch.score,
          reason: typeof aiMatch.reason === 'string' && aiMatch.reason.trim()
            ? aiMatch.reason.trim().slice(0, 400)
            : lexicalMatch.reason,
          matchedTopics: Array.isArray(aiMatch.matchedTopics)
            ? aiMatch.matchedTopics.filter(Boolean).map(t => String(t).trim()).slice(0, 6)
            : lexicalMatch.matchedTopics,
          missingOrMismatch: typeof aiMatch.missingOrMismatch === 'string'
            ? aiMatch.missingOrMismatch.trim().slice(0, 350)
            : lexicalMatch.missingOrMismatch
        };
      }
    }

    return {
      ...baseMaterial,
      recordingMatch
    };
  }

  _extractRawJsonObject(rawText) {
    if (!rawText || typeof rawText !== 'string') return null;
    const stripped = rawText
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    try {
      return JSON.parse(stripped);
    } catch (_) {
      const start = stripped.indexOf('{');
      const end = stripped.lastIndexOf('}');
      if (start !== -1 && end > start) {
        try {
          return JSON.parse(stripped.slice(start, end + 1));
        } catch (__) {
          return null;
        }
      }
      return null;
    }
  }

  /**
   * 3ª COMPROBACIÓN FORENSE Y BÚSQUEDA WEB PARA GRABACIONES PREVIAS O CRÍTICAS:
   * 1. Limpia bucles y corrupciones fonéticas ASR heredadas.
   * 2. Re-audita con Doble Pasada (auditAndRefineMeeting).
   * 3. Ejecuta Pasada 3 forense con Grounding en Google Search para validar acrónimos,
   *    equipos, normas, cifras y separar ruido ASR de hechos reales.
   */
  async tripleVerifyMeeting(meeting, { timeBudgetMs = 46000 } = {}) {
    if (!meeting || typeof meeting !== 'object') {
      throw new Error('Se requiere la reunión a verificar');
    }

    const startedAt = Date.now();
    const getRemainingMs = () => timeBudgetMs - (Date.now() - startedAt);

    const rawTranscript = typeof meeting.transcript === 'string' ? meeting.transcript : '';
    const cleanedTranscript = this.collapseWhisperLoops(this.normalizeDomainTerminology(rawTranscript.trim()));
    const userNotes = typeof meeting.userNotes === 'string' ? meeting.userNotes.trim() : '';
    const isMetaFailureText = (txt) => /fallos\s+en\s+transcripci[oó]n|bucles\s+fon[eé]ticos|alucinaciones\s+de\s+whisper|audio\s+distorsionado/i.test(String(txt || ''));
    const baseSummary = !isMetaFailureText(meeting.summary) && typeof meeting.summary === 'string' ? meeting.summary.trim() : '';
    const cleanSeedTitle = !isMetaFailureText(meeting.title) ? (meeting.title || '') : '';

    if (cleanedTranscript.length < 40 && userNotes.length < 20 && baseSummary.length < 20) {
      throw new Error('La reunión no tiene suficiente transcripción o resumen para ejecutar la 3ª comprobación.');
    }

    // Pasadas 1 + 2 sobre la transcripción ya saneada (si el título/resumen previo era meta-fallo ASR, regenerar desde cero)
    const pass12Budget = Math.min(22000, Math.max(9000, Math.floor(timeBudgetMs * 0.45)));
    const pass12Result = await this.auditAndRefineMeeting({
      draft: {
        title: cleanSeedTitle,
        summary: baseSummary,
        keyTopics: Array.isArray(meeting.keyTopics) ? meeting.keyTopics : [],
        keyDecisions: Array.isArray(meeting.keyDecisions) ? meeting.keyDecisions : [],
        actionItems: Array.isArray(meeting.actionItems) ? meeting.actionItems : [],
        proactiveAdvice: Array.isArray(meeting.proactiveAdvice) ? meeting.proactiveAdvice : []
      },
      transcript: cleanedTranscript,
      userNotes,
      meetingTitle: cleanSeedTitle,
      timeBudgetMs: pass12Budget
    });

    let workingTranscript = pass12Result.transcript || cleanedTranscript || rawTranscript;
    let finalTitle = (pass12Result.title && !this.isGenericTitle(pass12Result.title) && !isMetaFailureText(pass12Result.title))
      ? pass12Result.title
      : (cleanSeedTitle || 'Sesión Técnica Auditada');
    let finalSummary = pass12Result.summary || baseSummary;
    let finalTopics = Array.isArray(pass12Result.keyTopics) ? pass12Result.keyTopics : (meeting.keyTopics || []);
    let finalDecisions = Array.isArray(pass12Result.keyDecisions) ? pass12Result.keyDecisions : (meeting.keyDecisions || []);
    let finalActions = Array.isArray(pass12Result.actionItems) ? pass12Result.actionItems : (meeting.actionItems || []);
    let finalAdvice = Array.isArray(pass12Result.proactiveAdvice) ? [...pass12Result.proactiveAdvice] : [];

    // Pasada 3: Auditoría forense + verificación web de términos técnicos/entidades
    const materialsCtx = this._formatSupportMaterialsContext(meeting.supportMaterials || [], 25000);
    const buildPass3Prompt = (maxChars) => {
      const scopedTranscript = workingTranscript.length > maxChars
        ? this.buildSmartTranscriptContext(
            workingTranscript,
            `${finalTitle} siglas marcas modelos protocolos normas precios acuerdos tareas`,
            maxChars
          )
        : workingTranscript;

      return `Eres el Auditor Forense Senior de ProActur AI (Pasada 3 — Máxima Exigencia y Verificación Web).
Tu misión es revisar una grabación (que pudo provenir de versiones previas de Whisper con errores fonéticos o bucles) y verificar la minuta contra la transcripción real, el material visual adjunto y fuentes web reales cuando aplique.

TÍTULO ACTUAL: ${finalTitle}
${userNotes ? `NOTAS MANUALES DEL USUARIO:\n${userNotes}\n` : ''}
MINUTA CONSOLIDADA DE PASADAS 1 Y 2:
- Resumen: ${JSON.stringify(finalSummary)}
- Temas clave: ${JSON.stringify(finalTopics)}
- Decisiones: ${JSON.stringify(finalDecisions)}
- Tareas: ${JSON.stringify(finalActions)}
${materialsCtx ? `\nMATERIAL DE APOYO VISUAL ADJUNTO (PDFs / Diapositivas / Videos):\n${materialsCtx}\n` : ''}
TRANSCRIPCIÓN SANEADA (${workingTranscript.length} caracteres):
"""
${scopedTranscript}
"""

INSTRUCCIONES DE PASADA 3 (CRÍTICAS):
1. FOCO EN EL CONTENIDO REAL (NUNCA META-INFORME ASR): Ignora quejas del micrófono, bucles y menciones aisladas sin relación con el tema principal (como 1-2 menciones o ruido de HikCentral/iVMS en una capacitación de redes/GPON/OLT). PROHIBIDO titular o resumir la sesión como "Fallos de transcripción ASR" o "Audio distorsionado" si existe contenido técnico o de negocio real.
2. CORRECCIÓN FONÉTICA ASR: Detecta posibles términos técnicos, protocolos, marcas, modelos o acrónimos mal transcritos por audio (ej. BILAM->VLAN, IGNP->IGMP, Egoiyu->ONU, Wai-Mashar->Wireshark, XJS-PON->XGS-PON, DFCB6->DHCPv6, etc.) SOLO si el contexto real de la sesión los respalda. Lístalos en "asrCorrections".
3. VERIFICACIÓN FÁCTICA Y WEB: Contrasta ÚNICAMENTE afirmaciones técnicas reales enseñadas en el tema principal (normas, protocolos, capacidades de equipos, flujos). PROHIBIDO validar listas filtradas o poner "audio distorsionado" en "verifiedFacts".
4. DETECCIÓN DE RUIDO RESIDUAL: Si ves fragmentos incoherentes o quejas de grabación, repórtalos brevemente en "noiseWarnings" y asegúrate de que NO entren al título, resumen, decisiones ni tareas.
5. MINUTA DEFINITIVA EN ESPAÑOL: Entrega en "keyDecisions" acuerdos reales O reglas técnicas, criterios y conclusiones clave enseñadas; y en "actionItems" compromisos O procedimientos prácticos, pasos de configuración y validaciones técnicas recomendadas. Cero invenciones.

Responde ÚNICAMENTE con un objeto JSON válido (sin markdown):
{
  "title": "Título ejecutivo definitivo",
  "summary": "Resumen ejecutivo auditado y enriquecido con claridad",
  "keyTopics": ["Tema 1", "Tema 2"],
  "keyDecisions": ["Acuerdo verificado 1"],
  "actionItems": [
    { "task": "Acción concreta", "assignee": "Responsable o null", "dueDate": "Fecha o null", "priority": "alta|media|baja", "completed": false }
  ],
  "proactiveAdvice": ["Recomendación o alerta estratégica verificada"],
  "asrCorrections": [
    { "heard": "término mal oído en texto", "corrected": "término técnico real", "reason": "justificación contextual breve" }
  ],
  "verifiedFacts": [
    { "claim": "afirmación técnica o dato clave", "status": "confirmado|corregido|incierto", "detail": "evidencia o aclaración breve" }
  ],
  "noiseWarnings": ["Advertencia de ruido/bucle o 'Sin ruido residual relevante'"],
  "confidenceScore": 95
}`;
    };

    const fullPrompt = buildPass3Prompt(180000);
    const compactPrompt = buildPass3Prompt(28000);
    const searchSeed = `${finalTitle} ${(finalTopics || []).slice(0, 4).join(' ')}`.trim();

    let pass3Res = null;
    let parsed3 = null;
    const remForPass3 = getRemainingMs();
    if (remForPass3 >= 7000) {
      try {
        pass3Res = await this._runLongContextQuery(
          fullPrompt,
          '',
          compactPrompt,
          {
            useGoogleSearch: true,
            preferWebSearch: true,
            webSearchQuery: searchSeed,
            returnMeta: true,
            timeBudgetMs: Math.max(7000, remForPass3 - 1000)
          }
        );
        parsed3 = this._extractRawJsonObject(pass3Res?.answer || '');
      } catch (p3Err) {
        console.warn('[TripleVerify Pass 3 Warn]:', p3Err.message);
      }
    }

    const asrCorrections = Array.isArray(parsed3?.asrCorrections)
      ? parsed3.asrCorrections
          .filter(c => c && typeof c.heard === 'string' && typeof c.corrected === 'string' && c.heard.trim() && c.corrected.trim())
          .slice(0, 12)
      : [];

    // Aplicar de forma segura correcciones ASR verificadas cuando aparecen literalmente como palabra completa en la transcripción
    for (const corr of asrCorrections) {
      const heard = corr.heard.trim();
      const corrected = corr.corrected.trim();
      if (heard.length >= 3 && heard.toLowerCase() !== corrected.toLowerCase() && /^[a-zA-Z0-9À-ÿ\-_. ]+$/.test(heard)) {
        const escaped = heard.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        try {
          workingTranscript = workingTranscript.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), corrected);
        } catch (_) {}
      }
    }

    if (parsed3) {
      if (parsed3.title && !this.isGenericTitle(parsed3.title)) finalTitle = parsed3.title;
      if (typeof parsed3.summary === 'string' && parsed3.summary.trim().length > 25) finalSummary = parsed3.summary.trim();
      if (Array.isArray(parsed3.keyTopics) && parsed3.keyTopics.length > 0) finalTopics = parsed3.keyTopics;
      if (Array.isArray(parsed3.keyDecisions) && parsed3.keyDecisions.length > 0) finalDecisions = parsed3.keyDecisions;
      if (Array.isArray(parsed3.actionItems) && parsed3.actionItems.length > 0) finalActions = parsed3.actionItems;
      if (Array.isArray(parsed3.proactiveAdvice) && parsed3.proactiveAdvice.length > 0) finalAdvice = [...parsed3.proactiveAdvice];
    }

    const verifiedFacts = Array.isArray(parsed3?.verifiedFacts)
      ? parsed3.verifiedFacts.filter(f => f && f.claim).slice(0, 10)
      : [];
    const noiseWarnings = Array.isArray(parsed3?.noiseWarnings)
      ? parsed3.noiseWarnings.filter(Boolean).slice(0, 6)
      : [];

    const confidenceScore = typeof parsed3?.confidenceScore === 'number'
      ? Math.max(0, Math.min(100, Math.round(parsed3.confidenceScore)))
      : (pass12Result.qualityAudit?.fidelityScore || 88);

    const existingTags = Array.isArray(meeting.tags) ? meeting.tags : [];
    const nextTags = existingTags.includes('verificada-3p') ? existingTags : [...existingTags, 'verificada-3p'];

    const auditSummaryNote = `[3ª Comprobación] Confianza ${confidenceScore}/100` +
      (asrCorrections.length > 0 ? ` · ${asrCorrections.length} términos ASR corregidos` : '') +
      (pass3Res?.grounded ? ' · Verificado con Web' : '');
    const cleanedAdvice = finalAdvice.filter(a => typeof a === 'string' && !a.startsWith('[3ª Comprobación]'));
    finalAdvice = [auditSummaryNote, ...cleanedAdvice].slice(0, 8);

    const report = {
      tripleVerified: true,
      verifiedAt: new Date().toISOString(),
      confidenceScore,
      durationMs: Date.now() - startedAt,
      pass1Model: pass12Result.qualityAudit?.synthesizedBy || null,
      pass2Model: pass12Result.qualityAudit?.auditedBy || null,
      pass3Model: pass3Res?.model || null,
      pass3Provider: pass3Res?.provider || null,
      grounded: Boolean(pass3Res?.grounded),
      sources: Array.isArray(pass3Res?.sources) ? pass3Res.sources.slice(0, 6) : [],
      transcriptCharsBefore: rawTranscript.length,
      transcriptCharsAfter: workingTranscript.length,
      asrCorrections,
      verifiedFacts,
      noiseWarnings,
      pass2Corrections: pass12Result.qualityAudit?.correctionsMade || []
    };

    const meetingPatch = {
      title: finalTitle,
      summary: finalSummary,
      keyTopics: finalTopics,
      keyDecisions: finalDecisions,
      actionItems: finalActions,
      proactiveAdvice: finalAdvice,
      transcript: workingTranscript,
      sessionType: this.classifySessionType({
        ...meeting,
        title: finalTitle,
        summary: finalSummary,
        keyTopics: finalTopics,
        transcript: workingTranscript
      }),
      tags: nextTags,
      qualityAudit: {
        ...(meeting.qualityAudit || {}),
        ...(pass12Result.qualityAudit || {}),
        ...report
      }
    };

    await modelRegistryService.flushPendingWrites(1000);
    return { meetingPatch, report };
  }

  /**
   * Router Inteligente de Procesamiento de Reuniones (Whisper v3 Alta Precisión + Doble Pasada Auditada)
   */
  async processMeeting(options) {
    const { audioBuffer, mimeType, meetingTitle, rawText, language = 'auto' } = options;

    // 1. Si hay audioBuffer, preferir Groq Whisper Large v3 (máxima precisión multilingüe + glosario) y si falla usar Gemini multimodal
    if (audioBuffer) {
      let transcribedText = '';
      if (config.GROQ_API_KEY) {
        const promptHint = this.buildWhisperPrompt(meetingTitle || '', rawText || '');
        try {
          transcribedText = await this.transcribeWithGroq(audioBuffer, mimeType, {
            timeoutMs: 25000,
            model: config.GROQ_WHISPER_MODEL || 'whisper-large-v3-turbo',
            prompt: promptHint,
            language
          });
        } catch (wErr) {
          console.warn('[AI] Groq Whisper primario falló:', wErr.message);
        }
        if (!transcribedText) {
          try {
            transcribedText = await this.transcribeWithGroq(audioBuffer, mimeType, {
              timeoutMs: 18000,
              model: (config.GROQ_WHISPER_MODEL === 'whisper-large-v3' ? 'whisper-large-v3-turbo' : 'whisper-large-v3'),
              prompt: promptHint,
              language
            });
          } catch (_) {}
        }
      }

      if (transcribedText) {
        options.rawText = (rawText ? rawText + '\n' : '') + transcribedText;
        options.audioBuffer = null;
      } else if (config.GEMINI_API_KEY) {
        try {
          return await this.processWithGemini(options);
        } catch (geminiErr) {
          throw new Error('No se pudo procesar el audio ni con Whisper v3 ni con Gemini: ' + geminiErr.message);
        }
      } else {
        throw new Error('No se pudo transcribir el audio (ni Whisper ni Gemini disponibles).');
      }
    }

    // 2. Con transcripción o texto listo, ejecutar Doble Pasada de nivel mundial (Síntesis Profunda + Auditor Crítico)
    if (options.rawText && options.rawText.trim().length >= 100) {
      try {
        const refined = await this.auditAndRefineMeeting({
          draft: { title: meetingTitle || '' },
          transcript: options.rawText,
          meetingTitle: meetingTitle || '',
          timeBudgetMs: 32000
        });
        if (refined && refined.summary && refined.summary.length > 20) {
          return refined;
        }
      } catch (refErr) {
        console.warn('[AI ProcessMeeting Double-Pass Warn]:', refErr.message);
      }
    }

    // 3. Fallback clásico en cascada sobre proveedores configurados
    const attempts = [];
    if (config.GEMINI_API_KEY) attempts.push('gemini');
    if (config.GROQ_API_KEY) attempts.push('groq');
    if (config.OPENROUTER_API_KEY) attempts.push('openrouter');

    let lastError = null;
    for (const provider of attempts) {
      try {
        if (provider === 'openrouter') return await this.processWithOpenRouter(options);
        if (provider === 'groq') return await this.processWithGroq(options);
        if (provider === 'gemini') return await this.processWithGemini(options);
      } catch (err) {
        console.warn(`[AI] Falló ${provider}: ${err.message}. Intentando siguiente proveedor...`);
        lastError = err;
      }
    }

    throw lastError || new Error('No hay proveedores de IA configurados o disponibles.');
  }

  /**
   * Formatea una fecha ISO en zona horaria de Costa Rica con día de la semana y antigüedad.
   */
  _formatMeetingDateCR(dateInput, nowMs = Date.now()) {
    if (!dateInput) return { formatted: 'Fecha no registrada', daysAgo: 999, weekdayNorm: '' };
    const d = new Date(dateInput);
    if (Number.isNaN(d.getTime())) {
      return { formatted: String(dateInput), daysAgo: 999, weekdayNorm: '' };
    }
    const diffMs = Math.max(0, nowMs - d.getTime());
    const daysAgo = Math.floor(diffMs / (24 * 60 * 60 * 1000));
    let formatted = d.toISOString();
    let weekdayNorm = '';
    try {
      formatted = d.toLocaleString('es-CR', {
        timeZone: 'America/Costa_Rica',
        weekday: 'long',
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
      const wk = d.toLocaleString('es-CR', { timeZone: 'America/Costa_Rica', weekday: 'long' });
      weekdayNorm = this.normalizeCompareKey(wk);
    } catch (_) {}
    const rel = daysAgo === 0 ? 'hoy' : daysAgo === 1 ? 'ayer (hace 1 día)' : `hace ${daysAgo} días`;
    return { formatted: `${formatted} [${rel}]`, daysAgo, weekdayNorm };
  }

  /**
   * Puntúa y ordena reuniones para una pregunta concreta combinando:
   * - Recencia (prioridad fuerte a últimos 4-7 días y referencias temporales como "ayer", "últimos 3 días")
   * - Coincidencia de día de la semana mencionado
   * - Relevancia semántica por palabras clave en título, resumen, temas, acuerdos Y transcripción completa
   */
  _rankMeetingsForQuestion(meetingsList = [], question = '', history = []) {
    const nowMs = Date.now();
    const historyUserText = (Array.isArray(history) ? history : [])
      .filter(h => h && h.role === 'user' && h.text)
      .slice(-2)
      .map(h => h.text)
      .join(' ');
    const combinedQuery = `${question || ''} ${historyUserText}`.trim();
    const normQuery = this.normalizeCompareKey(combinedQuery);

    const asksRecent = /\b(hoy|ayer|antier|anteayer|ultimos?|reciente|recientes|ultima|ultimas|esta semana|dias|pasados?|capacitacion|seminario|clase|jornada|transcripcion|transcripciones)\b/.test(normQuery);
    const weekdays = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'];
    const mentionedWeekdays = new Set(weekdays.filter(w => normQuery.includes(w)));

    const { keywords, rareTechTokens } = this._extractTechnicalKeywords(combinedQuery);

    const sortedNewest = [...(meetingsList || [])].sort(
      (a, b) => new Date(b?.createdAt || b?.date || 0).getTime() - new Date(a?.createdAt || a?.date || 0).getTime()
    );

    const scoreTokensAgainstFields = (kwList, rareSet, titleMetaNorm, materialsNorm, transcriptNorm, hasMaterials) => {
      let kwScore = 0;
      let txHits = 0;
      let matMatched = false;

      for (const kw of kwList) {
        const isRare = rareSet.has(kw);
        if (titleMetaNorm && this._countTokenMatches(titleMetaNorm, kw, 1) > 0) {
          kwScore += isRare ? 22 : 12;
        }
        if (materialsNorm && this._countTokenMatches(materialsNorm, kw, 1) > 0) {
          matMatched = true;
          kwScore += isRare ? 26 : 14;
        }
        if (transcriptNorm) {
          const occurrences = this._countTokenMatches(transcriptNorm, kw, 2);
          if (occurrences > 0) {
            txHits += occurrences;
            kwScore += isRare ? 14 : 6;
          }
        }
      }

      if (hasMaterials && matMatched) {
        kwScore += 10;
      }

      return { kwScore, txHits };
    };

    const evaluated = sortedNewest.map((m, idx) => {
      const dateInfo = this._formatMeetingDateCR(m.createdAt || m.date, nowMs);
      const cleanTranscript = this.collapseWhisperLoops(this.normalizeDomainTerminology((m.transcript || '').trim()));
      const hasMaterials = Array.isArray(m.supportMaterials) && m.supportMaterials.length > 0;

      const titleMetaNorm = this.normalizeCompareKey([
        m.title,
        m.summary,
        m.sessionType,
        ...(Array.isArray(m.keyTopics) ? m.keyTopics : []),
        ...(Array.isArray(m.keyDecisions) ? m.keyDecisions : []),
        ...(Array.isArray(m.actionItems) ? m.actionItems.map(a => `${a.task || ''} ${a.assignee || ''}`) : []),
        ...(Array.isArray(m.tags) ? m.tags : [])
      ].filter(Boolean).join(' '));

      const materialsNorm = hasMaterials
        ? this.normalizeCompareKey(
            m.supportMaterials.map(sm => [
              sm.title || '',
              sm.summary || '',
              Array.isArray(sm.visualInsights) ? sm.visualInsights.join(' ') : '',
              (sm.extractedContent || '').slice(0, 30000),
              (sm.transcript || '').slice(0, 15000)
            ].join(' ')).join(' ')
          )
        : '';

      const transcriptNorm = cleanTranscript ? this.normalizeCompareKey(cleanTranscript) : '';

      const { kwScore, txHits } = scoreTokensAgainstFields(
        keywords,
        rareTechTokens,
        titleMetaNorm,
        materialsNorm,
        transcriptNorm,
        hasMaterials
      );

      // Bonus por recencia real (especialmente últimos 4 días para análisis de jornadas recientes)
      let recencyScore = 0;
      if (dateInfo.daysAgo <= 4) recencyScore = asksRecent ? 65 : 36;
      else if (dateInfo.daysAgo <= 7) recencyScore = asksRecent ? 35 : 22;
      else if (dateInfo.daysAgo <= 14) recencyScore = 10;
      else if (idx < 5) recencyScore = 8;

      if (mentionedWeekdays.size > 0 && dateInfo.weekdayNorm && mentionedWeekdays.has(dateInfo.weekdayNorm)) {
        recencyScore += 40;
      }

      // Bonus si tiene transcripción real rica
      const hasRichTranscript = cleanTranscript.length >= 80;
      const transcriptBonus = hasRichTranscript ? 12 : 0;

      return {
        meeting: m,
        cleanTranscript,
        dateInfo,
        keywordScore: kwScore,
        transcriptHits: txHits,
        score: kwScore + recencyScore + transcriptBonus,
        recencyIndex: idx,
        _fields: { titleMetaNorm, materialsNorm, transcriptNorm, hasMaterials }
      };
    });

    // Cobertura garantizada para preguntas multi-parte (ej. exámenes de 2 a 7 sub-preguntas numeradas)
    const rawQ = String(question || '').trim();
    const subParts = rawQ
      .split(/(?=(?:^|\n|\s)(?:\d+[).:-]|[•*-])\s+)/)
      .map(s => s.trim())
      .filter(s => s.length >= 18)
      .slice(0, 7);

    if (subParts.length >= 2) {
      const coveredMeetings = new Map();
      for (const sub of subParts) {
        const { keywords: subKws, rareTechTokens: subRare } = this._extractTechnicalKeywords(sub);
        if (subKws.length === 0) continue;

        let bestItem = null;
        let bestSubScore = 0;
        for (const item of evaluated) {
          const { kwScore: subScore } = scoreTokensAgainstFields(
            subKws,
            subRare,
            item._fields.titleMetaNorm,
            item._fields.materialsNorm,
            item._fields.transcriptNorm,
            item._fields.hasMaterials
          );
          if (subScore >= 18 && subScore > bestSubScore) {
            bestSubScore = subScore;
            bestItem = item;
          }
        }

        if (bestItem) {
          const key = bestItem.meeting.id || bestItem.recencyIndex;
          coveredMeetings.set(key, (coveredMeetings.get(key) || 0) + 1);
        }
      }

      for (const item of evaluated) {
        const key = item.meeting.id || item.recencyIndex;
        if (coveredMeetings.has(key)) {
          item.score += 180;
        }
      }
    }

    return evaluated
      .map(({ _fields, ...rest }) => rest)
      .sort((a, b) => b.score - a.score || a.recencyIndex - b.recencyIndex);
  }

  /**
   * Limpia entidades HTML básicas y etiquetas para extraer resultados web reales.
   */
  _decodeHtmlEntities(str = '') {
    return String(str || '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Búsqueda web real multi-fuente (Tavily opcional + DuckDuckGo Web HTML + Wikipedia ES/EN + DDG Instant Answer).
   * Acepta un string o un arreglo de hasta 3 consultas contextualizadas.
   */
  async _searchWebReal(queriesOrString, timeoutMs = 3600) {
    const rawList = Array.isArray(queriesOrString) ? queriesOrString : [queriesOrString];
    const queries = [...new Set(
      rawList
        .map(q => String(q || '').replace(/[¿?¡!]/g, ' ').replace(/\s+/g, ' ').trim())
        .filter(q => q.length >= 3)
    )].slice(0, 2);

    if (queries.length === 0) return { contextText: '', sources: [] };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const snippets = [];
    const sources = [];
    const seenUrls = new Set();

    const addSourceAndSnippet = (title, uri, snippetText, tag = 'Web') => {
      const cleanSnippet = String(snippetText || '').replace(/\s+/g, ' ').trim();
      const cleanTitle = String(title || 'Referencia Web').replace(/\s+/g, ' ').trim().slice(0, 120);
      if (cleanSnippet && cleanSnippet.length >= 15) {
        snippets.push(`• [${tag} · ${cleanTitle}]: ${cleanSnippet.slice(0, 460)}`);
      }
      if (uri && /^https?:\/\//i.test(uri) && !seenUrls.has(uri)) {
        seenUrls.add(uri);
        sources.push({ title: cleanTitle, uri });
      }
    };

    try {
      const tasks = [];

      // 1. Tavily API (opcional, gratis 1,000 req/mes si TAVILY_API_KEY está configurada)
      if (config.TAVILY_API_KEY) {
        tasks.push(
          fetch('https://api.tavily.com/search', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              api_key: config.TAVILY_API_KEY,
              query: queries[0],
              search_depth: 'basic',
              max_results: 4,
              include_answer: true
            }),
            signal: controller.signal
          }).then(async (r) => {
            if (!r.ok) return;
            const data = await r.json().catch(() => null);
            if (data?.answer) {
              addSourceAndSnippet('Síntesis Tavily', queries[0] ? `https://duckduckgo.com/?q=${encodeURIComponent(queries[0])}` : '', data.answer, 'Web');
            }
            if (Array.isArray(data?.results)) {
              for (const item of data.results.slice(0, 4)) {
                addSourceAndSnippet(item.title, item.url, item.content, 'Tavily');
              }
            }
          }).catch(() => {})
        );
      }

      // 2. DuckDuckGo Web Search HTML real (sin API key, búsqueda web general completa)
      for (const q of queries) {
        tasks.push(
          fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
              'Accept-Language': 'es,en;q=0.9'
            },
            signal: controller.signal
          }).then(async (r) => {
            if (!r.ok) return;
            const html = await r.text().catch(() => '');
            if (!html) return;
            const linkRe = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
            const snippetRe = /<(?:a|div)[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/gi;
            const links = [];
            let m;
            while ((m = linkRe.exec(html)) !== null && links.length < 4) {
              let rawHref = m[1] || '';
              if (rawHref.startsWith('//')) rawHref = `https:${rawHref}`;
              try {
                const parsedUrl = new URL(rawHref, 'https://duckduckgo.com');
                const uddg = parsedUrl.searchParams.get('uddg');
                if (uddg) rawHref = decodeURIComponent(uddg);
              } catch (_) {}
              links.push({ url: rawHref, title: this._decodeHtmlEntities(m[2]) });
            }
            const snips = [];
            while ((m = snippetRe.exec(html)) !== null && snips.length < 4) {
              snips.push(this._decodeHtmlEntities(m[1]));
            }
            for (let i = 0; i < links.length; i++) {
              addSourceAndSnippet(links[i].title, links[i].url, snips[i] || '', 'Web');
            }
          }).catch(() => {})
        );
      }

      // 3. Wikipedia ES + EN y DDG Instant Answer en paralelo sobre la consulta principal
      const primaryQ = queries[0];
      tasks.push(
        fetch(
          `https://api.duckduckgo.com/?q=${encodeURIComponent(primaryQ)}&format=json&no_html=1&skip_disambig=1`,
          { signal: controller.signal }
        ).then(r => (r.ok ? r.json() : null)).then(ddg => {
          if (ddg?.AbstractText) {
            addSourceAndSnippet(ddg.Heading || 'Resumen Web', ddg.AbstractURL || '', ddg.AbstractText, 'Instant');
          }
        }).catch(() => {})
      );

      for (const lang of ['es', 'en']) {
        tasks.push(
          fetch(
            `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(primaryQ)}&srlimit=2&utf8=1&format=json`,
            { signal: controller.signal }
          ).then(r => (r.ok ? r.json() : null)).then(wiki => {
            if (!Array.isArray(wiki?.query?.search)) return;
            for (const hit of wiki.query.search.slice(0, 2)) {
              const cleanSnippet = this._decodeHtmlEntities(hit.snippet || '');
              const url = `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(String(hit.title || '').replace(/\s+/g, '_'))}`;
              addSourceAndSnippet(hit.title, url, cleanSnippet, `Wikipedia ${lang.toUpperCase()}`);
            }
          }).catch(() => {})
        );
      }

      await Promise.allSettled(tasks);
    } catch (_) {
    } finally {
      clearTimeout(timer);
    }

    const uniqueSnippets = snippets.slice(0, 8);
    return {
      contextText: uniqueSnippets.length > 0
        ? `\n\nDOSSIER DE INVESTIGACIÓN WEB EN TIEMPO REAL (úsalos para complementar/verificar y cita las fuentes):\n${uniqueSnippets.join('\n')}`
        : '',
      sources: sources.slice(0, 6)
    };
  }

  /**
   * Alias de compatibilidad hacia atrás para _searchWebReal.
   */
  async _fetchQuickWebContext(query, timeoutMs = 3000) {
    return this._searchWebReal(query, timeoutMs);
  }

  /**
   * Paso 1 del Bucle Agéntico (Investigación Contextual):
   * Analiza en <2.5s la pregunta + pistas de la reunión, infiere el dominio real,
   * detecta términos deformados por ASR y formula consultas web precisas en el idioma óptimo.
   */
  async _planContextualResearch({ question, contextBrief = '', timeBudgetMs = 2800 }) {
    const cleanQ = String(question || '').trim();
    const fallbackPlan = {
      domain: 'General',
      needsWebResearch: cleanQ.length >= 6,
      missingFromTranscript: '',
      asrHypotheses: [],
      searchQueries: cleanQ ? [cleanQ.slice(0, 120)] : []
    };
    if (cleanQ.length < 4) return fallbackPlan;

    let fastPool = [];
    try {
      fastPool = await modelRegistryService.getModelsForRole('live_fast', { maxCount: 2 });
    } catch (_) {}
    if (!fastPool || fastPool.length === 0) {
      fastPool = this.getExecutiveModels().filter(m => m.provider === 'groq' || m.provider === 'cerebras').slice(0, 2);
    }

    const plannerPrompt = `Eres un Investigador Contextual de Élite. Analiza la pregunta y las pistas de la reunión para planificar una búsqueda en internet ultra-precisa ANTES de responder.

CONTEXTO BREVE DE LA REUNIÓN:
${String(contextBrief || 'Sin contexto adicional').slice(0, 3200)}

PREGUNTA DEL USUARIO:
"${cleanQ}"

INSTRUCCIONES:
1. Infere el dominio real de la reunión (ej. logística/transporte, telecomunicaciones GPON/IPTV, videovigilancia, finanzas, software, etc.).
2. Si un nombre, marca o concepto clave en la pregunta NO aparece definido en el contexto O parece distorsionado fonéticamente por reconocimiento de voz (ASR), propón de 1 a 3 hipótesis fonéticas/contextuales plausibles (ej. si el audio en inglés dice "THE ERISH IS NOW ON THE TRANSPORT" y "$15.000", piensa en términos reales parecidos como "The Iris", "The Irish", sistemas/servicios de transporte, etc.).
3. Genera 1 a 2 consultas de búsqueda web cortas (4 a 9 palabras), combinando el concepto + pistas del dominio (usa inglés si las frases clave del audio están en inglés).

Responde ÚNICAMENTE con un objeto JSON válido (sin markdown):
{
  "domain": "dominio real inferido",
  "needsWebResearch": true,
  "missingFromTranscript": "qué dato o definición falta o tiene ruido ASR",
  "asrHypotheses": ["posible término real 1", "posible término real 2"],
  "searchQueries": ["consulta web contextual 1", "consulta web alternativa 2"]
}`;

    const startedAt = Date.now();
    for (const m of fastPool) {
      const rem = timeBudgetMs - (Date.now() - startedAt);
      if (rem < 1100) break;
      const timeout = Math.max(1000, Math.min(2600, rem));
      const callStart = Date.now();
      try {
        let raw = null;
        if (m.provider === 'groq' && config.GROQ_API_KEY) {
          raw = await this.callGroq(plannerPrompt, 'Responde estrictamente en JSON válido.', m.model, timeout);
        } else if (m.provider === 'cerebras' && config.CEREBRAS_API_KEY) {
          raw = await this.callCerebras(plannerPrompt, 'Responde estrictamente en JSON válido.', m.model, timeout);
        } else if (m.provider === 'gemini' && config.GEMINI_API_KEY) {
          raw = await this.callGeminiText(plannerPrompt, 'Responde estrictamente en JSON válido.', m.model, { timeoutMs: timeout });
        } else if (m.provider === 'openrouter' && config.OPENROUTER_API_KEY) {
          raw = await this.callOpenRouter(plannerPrompt, 'Responde estrictamente en JSON válido.', m.model, timeout);
        }
        const parsed = this._extractRawJsonObject(raw || '');
        if (parsed && typeof parsed === 'object') {
          modelRegistryService.recordSuccess(m.provider, m.model, Date.now() - callStart);
          const queries = Array.isArray(parsed.searchQueries)
            ? parsed.searchQueries.map(q => String(q || '').trim()).filter(q => q.length >= 3).slice(0, 2)
            : [];
          return {
            domain: String(parsed.domain || 'General').trim(),
            needsWebResearch: parsed.needsWebResearch !== false,
            missingFromTranscript: String(parsed.missingFromTranscript || '').trim(),
            asrHypotheses: Array.isArray(parsed.asrHypotheses)
              ? parsed.asrHypotheses.map(h => String(h || '').trim()).filter(Boolean).slice(0, 3)
              : [],
            searchQueries: queries.length > 0 ? queries : fallbackPlan.searchQueries
          };
        }
      } catch (err) {
        modelRegistryService.recordFailure(m.provider, m.model, err.message);
      }
    }
    return fallbackPlan;
  }

  /**
   * Ejecuta Planificación Contextual + Búsqueda Web Real en paralelo/cascada rápida (~3-5.5s),
   * devolviendo un dossier listo para inyectar a Gemini, Groq, Cerebras u OpenRouter.
   */
  async _buildContextualResearchDossier({ question, contextBrief = '', timeBudgetMs = 6200 }) {
    const startedAt = Date.now();
    const plan = await this._planContextualResearch({
      question,
      contextBrief,
      timeBudgetMs: Math.min(2800, Math.floor(timeBudgetMs * 0.45))
    });

    const rem = timeBudgetMs - (Date.now() - startedAt);
    let webRes = { contextText: '', sources: [] };
    if (plan.needsWebResearch && plan.searchQueries.length > 0 && rem >= 1500) {
      webRes = await this._searchWebReal(plan.searchQueries, Math.min(3500, rem));
    }

    const parts = [];
    if (plan.domain && plan.domain !== 'General') {
      parts.push(`Dominio contextual detectado: ${plan.domain}`);
    }
    if (plan.missingFromTranscript) {
      parts.push(`Vacío o posible ruido ASR detectado: ${plan.missingFromTranscript}`);
    }
    if (plan.asrHypotheses && plan.asrHypotheses.length > 0) {
      parts.push(`Hipótesis fonéticas/contextuales a evaluar: ${plan.asrHypotheses.join(' | ')}`);
    }
    if (webRes.contextText) {
      parts.push(webRes.contextText.trim());
    }

    return {
      plan,
      webSources: Array.isArray(webRes.sources) ? webRes.sources : [],
      dossierBlock: parts.length > 0
        ? `\nDOSSIER DE INTELIGENCIA E INVESTIGACIÓN CONTEXTUAL:\n${parts.join('\n')}\n`
        : ''
    };
  }
  /**
   * Construye el prompt maestro multi-reunión con transcripciones completas (hasta 260K chars en Gemini 1M),
   * trazabilidad por reunión/fecha, historial conversacional y soporte explícito de búsqueda web Google Search.
   */
  _buildSecondBrainPrompt({
    question,
    rankedMeetings = [],
    notesList = [],
    history = [],
    financeBrief = '',
    researchDossier = '',
    persona = 'second_brain',
    maxTotalTranscriptChars = 260000,
    maxTotalMaterialsChars = 90000,
    maxFocusMaterialsChars = null,
    maxMeetingsWithTranscript = 12,
    maxMetadataMeetings = 25,
    maxNoteChars = 1500,
    maxNotesCount = 16,
    maxHistoryItems = 8
  }) {
    const nowCR = (() => {
      try {
        return new Date().toLocaleString('es-CR', {
          timeZone: 'America/Costa_Rica',
          weekday: 'long',
          year: 'numeric',
          month: 'long',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit'
        });
      } catch (_) {
        return new Date().toISOString();
      }
    })();

    const historyUserText = (Array.isArray(history) ? history : [])
      .filter(h => h && h.role === 'user' && h.text)
      .slice(-2)
      .map(h => h.text)
      .join(' ');
    const queryForSmartSlice = `${question || ''} ${historyUserText}`.trim();

    // Seleccionar qué reuniones llevarán transcripción completa/inteligente
    const withTranscript = rankedMeetings.filter(r => r.cleanTranscript.length > 0);
    const chosenForTranscript = withTranscript.slice(0, maxMeetingsWithTranscript);

    const totalChosenChars = chosenForTranscript.reduce((acc, r) => acc + r.cleanTranscript.length, 0);
    const totalScore = chosenForTranscript.reduce((acc, r) => acc + Math.max(10, r.score), 0) || 1;
    const minPerMeeting = maxTotalTranscriptChars >= 100000
      ? 6000
      : Math.min(2500, Math.floor(maxTotalTranscriptChars / Math.max(1, chosenForTranscript.length)));

    let transcriptsIncludedCount = 0;
    let totalTranscriptCharsInjected = 0;

    // Presupuesto asignado a cada reunión elegida
    const transcriptMap = new Map();
    for (const r of chosenForTranscript) {
      const key = r.meeting.id || r.recencyIndex;
      let textToInclude = r.cleanTranscript;
      if (totalChosenChars > maxTotalTranscriptChars) {
        const proportional = Math.floor((Math.max(10, r.score) / totalScore) * maxTotalTranscriptChars);
        const budget = Math.max(minPerMeeting, Math.min(r.cleanTranscript.length, proportional));
        textToInclude = this.buildSmartTranscriptContext(r.cleanTranscript, queryForSmartSlice, budget);
      }
      transcriptMap.set(key, textToInclude);
      transcriptsIncludedCount++;
      totalTranscriptCharsInjected += textToInclude.length;
    }

    const focusBudget = (maxFocusMaterialsChars !== null && maxFocusMaterialsChars !== undefined)
      ? Number(maxFocusMaterialsChars)
      : (maxTotalMaterialsChars >= 50000 ? 22000 : (maxTotalMaterialsChars >= 18000 ? 10000 : 5800));
    const topMatFocus = this._buildTopMaterialsFocusBlock(rankedMeetings, queryForSmartSlice, focusBudget);
    const seenMatTitles = new Set(topMatFocus.includedKeys);

    // Presupuesto estricto para material visual/PDFs solo en las reuniones principales seleccionadas (sin duplicar PDFs ya incluidos)
    const withMaterials = rankedMeetings.filter(r => Array.isArray(r.meeting.supportMaterials) && r.meeting.supportMaterials.length > 0);
    const chosenForMaterials = withMaterials.slice(0, maxMeetingsWithTranscript);
    const totalMatScore = chosenForMaterials.reduce((acc, r) => acc + Math.max(10, r.score), 0) || 1;
    const minMatBudget = chosenForMaterials.length > 0 && maxTotalMaterialsChars > 0
      ? Math.min(1800, Math.floor(maxTotalMaterialsChars / chosenForMaterials.length))
      : 0;
    const materialsMap = new Map();
    if (maxTotalMaterialsChars > 0) {
      for (const r of chosenForMaterials) {
        const key = r.meeting.id || r.recencyIndex;
        const filteredMats = (r.meeting.supportMaterials || []).filter(sm => {
          if (!sm || typeof sm !== 'object') return false;
          const mKey = this.normalizeCompareKey(sm.title || '') || String(sm.id || '').trim();
          return !mKey || !seenMatTitles.has(mKey);
        });
        if (filteredMats.length === 0) continue;

        const proportionalMat = Math.floor((Math.max(10, r.score) / totalMatScore) * maxTotalMaterialsChars);
        const matBudget = Math.max(minMatBudget, proportionalMat);
        const formattedMat = this._formatSupportMaterialsContext(
          filteredMats,
          matBudget,
          queryForSmartSlice
        );
        if (formattedMat) {
          materialsMap.set(key, formattedMat);
          for (const sm of filteredMats) {
            const mKey = this.normalizeCompareKey(sm.title || '') || String(sm.id || '').trim();
            if (mKey) seenMatTitles.add(mKey);
          }
        }
      }
    }

    // Construir bloque de reuniones combinando transcripciones + materiales de apoyo dentro de sus presupuestos
    const topMeetings = rankedMeetings.slice(0, maxMetadataMeetings);
    const meetingsContext = topMeetings.map((r, idx) => {
      const m = r.meeting;
      const key = m.id || r.recencyIndex;
      const injectedTranscript = transcriptMap.get(key);
      const topics = Array.isArray(m.keyTopics) && m.keyTopics.length > 0
        ? this.normalizeDomainTerminology(m.keyTopics.join(', '))
        : '';
      const cleanSummary = m.summary ? this.normalizeDomainTerminology(m.summary) : 'No disponible';
      const decisions = Array.isArray(m.keyDecisions) && m.keyDecisions.length > 0
        ? m.keyDecisions.map(d => `  • ${this.normalizeDomainTerminology(String(d || ''))}`).join('\n')
        : '';
      const tasks = Array.isArray(m.actionItems) && m.actionItems.length > 0
        ? m.actionItems.map(a => `  • ${this.normalizeDomainTerminology(String(a.task || a || ''))} [Resp: ${a.assignee || 'Por asignar'} | Plazo: ${a.deadline || 'Pendiente'} | Estado: ${a.completed ? 'Completada' : 'Pendiente'}]`).join('\n')
        : '';
      const advice = Array.isArray(m.proactiveAdvice) && m.proactiveAdvice.length > 0
        ? m.proactiveAdvice.map(a => `  • ${this.normalizeDomainTerminology(String(a || ''))}`).join('\n')
        : '';
      const materialsBlock = materialsMap.get(key) || '';

      return [
        `=== REUNIÓN #${idx + 1}: "${m.title || 'Sin título'}" ===`,
        `Fecha: ${r.dateInfo.formatted}${m.sessionType ? ` | Tipo: ${m.sessionType}` : ''}`,
        topics ? `Temas clave: ${topics}` : null,
        `Resumen ejecutivo: ${cleanSummary}`,
        decisions ? `Decisiones y acuerdos:\n${decisions}` : null,
        tasks ? `Tareas y compromisos:\n${tasks}` : null,
        advice ? `Alertas / consejos:\n${advice}` : null,
        injectedTranscript
          ? `TRANSCRIPCIÓN DETALLADA (${r.cleanTranscript.length} caracteres totales${injectedTranscript.length < r.cleanTranscript.length ? `, mostrando ${injectedTranscript.length} más relevantes` : ', COMPLETA'}):\n"""\n${injectedTranscript}\n"""`
          : (r.cleanTranscript.length > 0 ? `(Transcripción archivada de ${r.cleanTranscript.length} chars; no seleccionada por presupuesto)` : `(Sin transcripción textual registrada)`),
        materialsBlock ? `MATERIAL DE APOYO VISUAL ADJUNTO:\n${materialsBlock}` : null
      ].filter(Boolean).join('\n');
    }).join('\n\n');

    const recentNotes = (notesList || []).slice(0, maxNotesCount);
    const notesContext = recentNotes.map((n, idx) => {
      const cleanNote = n.contentText ? n.contentText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().substring(0, maxNoteChars) : 'Dibujo o nota manuscrita';
      return [
        `Libreta/Nota #${idx + 1}: "${n.title || 'Sin título'}" (${n.updatedAt || n.createdAt || 'sin fecha'})`,
        n.tags?.length ? `Etiquetas: ${n.tags.join(', ')}` : null,
        `Contenido: ${cleanNote}`
      ].filter(Boolean).join('\n');
    }).join('\n---\n');

    const recentHistory = (Array.isArray(history) ? history : [])
      .slice(-Math.max(1, maxHistoryItems))
      .map(h => `${h.role === 'user' ? 'César' : (persona === 'dobby' ? 'Dobby' : 'Asistente')}: ${h.text}`)
      .join('\n');

    const personaHeader = persona === 'dobby'
      ? `Eres Dobby, el Copiloto Ejecutivo de Élite, Analista Senior de Transcripciones y Director Financiero (CFO) personal de César Andrés en Costa Rica.
Hablas SIEMPRE en primera persona ("revisé tus transcripciones", "verifiqué en internet", "encontré en la reunión del..."). NUNCA te refieras a ti mismo en tercera persona.
Tu tono es natural, humano, directo, riguroso y de primer nivel mundial (español de Costa Rica/Latinoamérica profesional).`
      : `Eres el "Segundo Cerebro" (Second Brain) de ProActur AI: un Analista Ejecutivo y Técnico de Primer Nivel Mundial con acceso íntegro a las transcripciones completas de reuniones, minutas, tareas y libretas de César Andrés.`;

    const prompt = `${personaHeader}

FECHA Y HORA ACTUAL (Costa Rica): ${nowCR}

PREGUNTA PRIORITARIA DE CÉSAR (responde directa y completamente TODOS los incisos solicitados, sin cambiarla por un briefing genérico):
"${question}"
${topMatFocus.block ? `\nEVIDENCIA DIRECTA DE PDFs / MATERIALES VISUALES MÁS RELEVANTES (PRIORIDAD MÁXIMA — FUENTE OFICIAL):\n${topMatFocus.block}\n` : ''}${financeBrief ? `\n${financeBrief}\n` : ''}
ARCHIVO DE REUNIONES Y TRANSCRIPCIONES (${rankedMeetings.length} registradas; ${transcriptsIncludedCount} con transcripción detallada inyectada):
${meetingsContext || 'No hay reuniones registradas aún.'}

LIBRETAS Y NOTAS CANVAS (${recentNotes.length}):
${notesContext || 'No hay libretas registradas aún.'}
${recentHistory ? `\nHISTORIAL RECIENTE DE ESTA CONVERSACIÓN:\n${recentHistory}\n` : ''}${researchDossier ? `\n${researchDossier}\n` : ''}
CONSULTA ACTUAL DE CÉSAR:
"${question}"

ESTÁNDAR OBLIGATORIO DE EXCELENCIA (PRIMER NIVEL MUNDIAL):
1. LECTURA EXHAUSTIVA Y TRAZABILIDAD: Analiza las TRANSCRIPCIONES REALES, material adjunto y libretas palabra por palabra. Cita SIEMPRE el título y fecha de cada reunión (y "[Material de apoyo: Título]" si aplica). Comprende audio en inglés u otro idioma ignorando bucles o relleno del resumen en vivo, y responde SIEMPRE en español.
2. CERO INVENCIONES Y CERO PREMISAS MEZCLADAS: PROHIBIDO inventar citas ("En la reunión se dijo...") o validar preguntas que mezclan protocolos incompatibles (ej. aclarar desde la primera línea que SIP es VoIP y el video multicast IPTV usa IGMP/IGMPv2).
3. ANÁLISIS CONTEXTUAL Y BÚSQUEDA WEB CUANDO FALTE INFORMACIÓN O HAYA RUIDO ASR:
   - Si la transcripción SÍ responde lo preguntado, respóndelo con precisión y profundidad directa sin inventar conjeturas innecesarias.
   - SOLO si un concepto/término no quedó definido en la reunión o suena deformado por ASR, analiza las pistas del entorno (idioma, montos, vocabulario cercano) para deducir interpretaciones probables y usa Google Search / el Dossier Web para ofrecer la mejor respuesta fundamentada de acuerdo con el contexto de la reunión, separando claramente:
     * **Según tus transcripciones / notas:** (hechos verificables)
     * **Análisis contextual / verificación en internet:** (hipótesis ASR y explicación investigada, citando fuentes)
4. PREGUNTAS DE EVALUACIÓN O OPCIÓN MÚLTIPLE:
   - Prioriza siempre los **PDFs / materiales oficiales** por encima de transcripciones ruidosas de audio y responde con rigor técnico estricto.
   - PROHIBIDO elegir una opción solo porque una palabra suelta aparezca en un resumen: verifica la **mecánica exacta del protocolo, dirección del tráfico, capa del error y sintaxis CLI del fabricante** para cada alternativa (ej.: una VLAN incorrecta da timeout, nunca SIP 403 Forbidden; STUN sirve para Connection Request ACS→CPE tras NAT, no para que la ONU envíe Inform en WAN tipo TR-069; en V-SOL se usa DHCP Option 138 CAPWAP y "show ip igmp snooping statistics", mientras Cisco usa Option 43, Huawei usa "display ..." y ZTE usa "show igmp mp-statistics" / "mvlan").
   - Respeta negaciones ("NOT", "NO", "excepto") y preguntas de múltiples respuestas ("Two-answer Question" / "Select all that apply") entregando exactamente el número de letras solicitado.
   - Si el dato exacto no está literal en los PDFs/transcripciones, usa el estándar técnico/RFC/fabricante real antes que forzar una frase sin relación del resumen.
   - Inicia de inmediato con **Respuesta correcta: [Letra(s)]. [Texto]**, justifícala con evidencia real y explica por qué cada otra opción es incorrecta.
5. FINANZAS PERSONALES (si la pregunta involucra cuentas/deudas/inversiones en Costa Rica): Aplica rigor de CFO (priorizar liquidación de deuda cara como Wink Crédito al 32% anual en CRC, proteger liquidez operativa y evaluar CDPs o fondos a la vista de Banco Popular / BAC).
6. CALIDAD DE REDACCIÓN: Responde en español claro, profundo, estructurado y accionable (subtítulos breves, viñetas, tablas y negritas). Sin relleno genérico ni disculpas robóticas.`;

    return {
      prompt,
      transcriptsIncludedCount,
      totalTranscriptCharsInjected
    };
  }

  /**
   * Respaldo determinista local (Cero Fallo): si todas las APIs remotas cayeran a la vez,
   * rescata fragmentos literales relevantes de las transcripciones para nunca dejar al usuario sin respuesta.
   */
  _buildLocalTranscriptFallback(question = '', rankedMeetings = []) {
    if (!rankedMeetings || rankedMeetings.length === 0) {
      return 'No fue posible conectar con los modelos remotos en este instante y aún no hay reuniones guardadas en el historial.';
    }
    const matFocus = this._buildTopMaterialsFocusBlock(rankedMeetings, question, 1400);
    const top = rankedMeetings.slice(0, 4);
    const lines = [
      '⚠️ Los proveedores remotos de IA no respondieron en este instante, pero rescaté estos fragmentos directos de tus registros locales/nube:\n'
    ];
    if (matFocus.block) {
      lines.push(`**Material oficial más relevante para tu consulta:**\n${matFocus.block}\n`);
    }
    for (const r of top) {
      const m = r.meeting;
      const matBlock = !matFocus.block && Array.isArray(m.supportMaterials) && m.supportMaterials.length > 0
        ? this._formatSupportMaterialsContext(m.supportMaterials, 550, question)
        : '';
      const txExcerpt = r.cleanTranscript
        ? this.buildSmartTranscriptContext(r.cleanTranscript, question, matBlock ? 450 : 750)
        : '';
      const body = [
        matBlock ? `Material de apoyo:\n${matBlock}` : '',
        txExcerpt || m.summary || 'Sin resumen'
      ].filter(Boolean).join('\n\n');
      lines.push(`• **${m.title || 'Reunión'}** (${r.dateInfo.formatted}):\n${body}\n`);
    }
    lines.push('Intenta repetir la consulta en unos segundos para el análisis profundo completo.');
    return lines.join('\n');
  }

  /**
   * Segundo Cerebro de Primer Nivel:
   * - Lee transcripciones completas y materiales visuales multi-reunión (con presupuesto por proveedor)
   * - Selecciona dinámicamente el mejor modelo gratuito vivo vía ModelRegistryService + Circuit Breaker
   * - Activa Google Search Grounding nativo para despejar dudas técnicas o validar hechos en la web
   */
  async askSecondBrain(question, meetingsList, notesList = [], options = {}) {
    const {
      history = [],
      returnMeta = false,
      persona = 'second_brain',
      financeBrief = '',
      timeBudgetMs = 42000
    } = options || {};

    const startedAt = Date.now();
    const totalBudgetMs = Math.max(12000, Number(timeBudgetMs) || 42000);
    const rankedMeetings = this._rankMeetingsForQuestion(meetingsList || [], question, history);

    // Contexto compacto reservado SOLO si Gemini falla y hay que investigar para Groq/Cerebras/OpenRouter
    const contextBrief = rankedMeetings.slice(0, 4).map((r, i) => {
      const m = r.meeting;
      const matNames = Array.isArray(m.supportMaterials) && m.supportMaterials.length > 0
        ? `Materiales: ${m.supportMaterials.map(sm => sm.title).filter(Boolean).join(', ')}`
        : '';
      const snippet = r.cleanTranscript ? this.buildSmartTranscriptContext(r.cleanTranscript, question, 1000) : '';
      return `Reunión #${i + 1}: "${m.title || 'Sin título'}" (${r.dateInfo.formatted})\nTemas: ${(m.keyTopics || []).join(', ')}\nResumen: ${m.summary || ''}\n${matNames}\nExtracto: ${snippet}`;
    }).join('\n---\n');

    const fullBuilt = this._buildSecondBrainPrompt({
      question,
      rankedMeetings,
      notesList,
      history,
      financeBrief,
      persona,
      maxTotalTranscriptChars: 115000,
      maxTotalMaterialsChars: 65000,
      maxFocusMaterialsChars: 22000,
      maxMeetingsWithTranscript: 8,
      maxMetadataMeetings: 12,
      maxNoteChars: 900,
      maxNotesCount: 14,
      maxHistoryItems: 8
    });

    const compactBuilt = this._buildSecondBrainPrompt({
      question,
      rankedMeetings,
      notesList,
      history,
      financeBrief,
      persona,
      maxTotalTranscriptChars: 16000,
      maxTotalMaterialsChars: 14000,
      maxFocusMaterialsChars: 10000,
      maxMeetingsWithTranscript: 6,
      maxMetadataMeetings: 8,
      maxNoteChars: 300,
      maxNotesCount: 8,
      maxHistoryItems: 6
    });

    const groqBuilt = this._buildSecondBrainPrompt({
      question,
      rankedMeetings,
      notesList,
      history,
      financeBrief,
      persona,
      maxTotalTranscriptChars: 2800,
      maxTotalMaterialsChars: 3200,
      maxFocusMaterialsChars: 5600,
      maxMeetingsWithTranscript: 4,
      maxMetadataMeetings: 6,
      maxNoteChars: 120,
      maxNotesCount: 2,
      maxHistoryItems: 3
    });

    const microBuilt = this._buildSecondBrainPrompt({
      question,
      rankedMeetings,
      notesList,
      history,
      financeBrief,
      persona,
      maxTotalTranscriptChars: 1200,
      maxTotalMaterialsChars: 0,
      maxFocusMaterialsChars: 4200,
      maxMeetingsWithTranscript: 3,
      maxMetadataMeetings: 4,
      maxNoteChars: 0,
      maxNotesCount: 0,
      maxHistoryItems: 2
    });

    const localFallback = this._buildLocalTranscriptFallback(question, rankedMeetings);
    const remainingForQuery = Math.max(10000, totalBudgetMs - (Date.now() - startedAt));

    const result = await this._runLongContextQuery(
      fullBuilt.prompt,
      localFallback,
      compactBuilt.prompt,
      {
        ultraCompactPrompt: groqBuilt.prompt,
        microPrompt: microBuilt.prompt,
        useGoogleSearch: true,
        preferWebSearch: true,
        webSearchQuery: question,
        researchContextBrief: contextBrief,
        returnMeta: true,
        timeBudgetMs: remainingForQuery
      }
    );

    if (returnMeta) {
      return {
        ...result,
        meetingsAnalyzed: rankedMeetings.length,
        transcriptsAnalyzed: fullBuilt.transcriptsIncludedCount,
        transcriptCharsAnalyzed: fullBuilt.totalTranscriptCharsInjected,
        notesAnalyzed: (notesList || []).length
      };
    }

    return typeof result === 'string' ? result : result?.answer;
  }

  _buildSessionQueryPrompt({
    mode = 'archive',
    question,
    title,
    date = '',
    summary = '',
    keyTopics = [],
    keyDecisions = [],
    actionItems = [],
    proactiveAdvice = [],
    userNotes = '',
    transcript = '',
    supportMaterials = [],
    relatedMeetingsContext = '',
    researchDossier = '',
    history = [],
    maxTranscriptChars = 55000,
    maxMaterialsChars = null
  }) {
    const cleanTopics = this.mergeUniqueStrings([], keyTopics, 18);
    const cleanDecisions = this.mergeUniqueStrings([], keyDecisions, 18);
    const cleanTasks = this.mergeActionItems([], actionItems, 14);
    const cleanAdvice = this.mergeUniqueStrings([], proactiveAdvice, 10);

    const topicsStr = cleanTopics.join(', ');
    const decisionsStr = cleanDecisions.map(d => `- ${d}`).join('\n');
    const tasksStr = cleanTasks
      .map(a => `- ${a.task} (Resp: ${a.assignee || 'Por asignar'}, Plazo: ${a.deadline || 'Pendiente'})`)
      .join('\n');
    const adviceStr = cleanAdvice.map(a => `- ${a}`).join('\n');
    const cleanSessionTranscript = this.collapseWhisperLoops(this.normalizeDomainTerminology((transcript || '').trim()));
    const transcriptContext = this.buildSmartTranscriptContext(cleanSessionTranscript, question, maxTranscriptChars);
    const materialsBudget = maxMaterialsChars !== null && maxMaterialsChars !== undefined
      ? maxMaterialsChars
      : (maxTranscriptChars >= 100000 ? 45000 : 12000);
    const materialsContext = this._formatSupportMaterialsContext(
      supportMaterials,
      materialsBudget,
      question
    );
    const recentHistory = (Array.isArray(history) ? history : [])
      .slice(-6)
      .map(h => `${h.role === 'user' ? 'Usuario' : 'Copiloto'}: ${h.text}`)
      .join('\n');

    const header = mode === 'live'
      ? 'Eres ProActur AI, Copiloto Ejecutivo en vivo escuchando esta sesión.'
      : 'Eres ProActur AI, Copiloto Ejecutivo analizando el registro completo de esta sesión.';

    return `
${header}

PREGUNTA PRIORITARIA DEL USUARIO (responde directamente todos los puntos solicitados):
"${question}"

SESIÓN:
- TÍTULO: ${title || 'Sesión'}
${date ? `- FECHA: ${date}\n` : ''}- TEMAS CLAVE: ${topicsStr || 'No especificados'}
- RESUMEN: ${summary || 'No disponible'}
- ACUERDOS Y DECISIONES:
${decisionsStr || 'Ninguno registrado.'}
- TAREAS Y COMPROMISOS:
${tasksStr || 'Ninguna registrada.'}
- ALERTAS / CONSEJOS:
${adviceStr || 'Ninguno.'}
${userNotes ? `- NOTAS DEL USUARIO:\n${userNotes}\n` : ''}
- TRANSCRIPCIÓN (${cleanSessionTranscript.length} caracteres totales):
"""
${transcriptContext}
"""
${materialsContext ? `\nMATERIAL DE APOYO VISUAL ADJUNTO DE ESTA SESIÓN (PDFs, diapositivas, videos de YouTube y enlaces analizados por IA):\n"""\n${materialsContext}\n"""\n` : ''}${relatedMeetingsContext ? `\nOTRAS GRABACIONES RELACIONADAS DEL HISTORIAL (úsalas si el tema consultado no se vio en la sesión actual; cita siempre título y fecha exactos):\n${relatedMeetingsContext}\n` : ''}
${recentHistory ? `HISTORIAL RECIENTE:\n${recentHistory}\n` : ''}${researchDossier ? `\n${researchDossier}\n` : ''}PREGUNTA DEL USUARIO:
"${question}"

INSTRUCCIONES:
1. Responde directo, claro y SIEMPRE en español (si la transcripción está en inglés u otro idioma, tradúcela y cita con fidelidad; ignora frases de relleno del resumen automático si no están respaldadas por la transcripción).
2. CERO INVENCIONES Y CERO PREMISAS FALSAS: PROHIBIDO inventar citas ("en la sesión dijeron...") o aceptar premisas técnicas mezcladas (ej. aclarar desde la primera línea que SIP es VoIP y el video multicast IPTV usa IGMP/IGMPv2).
3. ANÁLISIS CONTEXTUAL Y DECODIFICACIÓN ASR: Si la transcripción responde lo consultado, contesta directo con rigor. SOLO si un término no quedó definido o tiene ruido fonético ASR (ej. "118 ringings"→"180 Ringing", "PicoLT"→"OLT"), deduce las pistas del entorno (idioma, cifras, tema) y plantea interpretaciones probables aclarando con "(hipótesis contextual / ASR)", contrastando también con "[Material de apoyo: Título]".
4. CRUCE CON OTRAS SESIONES: Si se incluye el bloque OTRAS GRABACIONES RELACIONADAS porque el tema sí se vio en otra reunión del historial, indícalo al inicio ("Esto no se vio en esta sesión, pero sí consta en [Título] ([Fecha]):") y responde con base en esos pasajes.
5. VERIFICACIÓN EN INTERNET Y RIGOR TÉCNICO EN EXÁMENES: Cuando la grabación no contenga la explicación completa, usa Google Search o el Dossier Web para entregar la mejor respuesta fundamentada. Prioriza siempre PDFs oficiales sobre transcripciones ruidosas y PROHIBIDO elegir una opción de examen solo porque una palabra suelta aparezca en un resumen: verifica protocolo, dirección del tráfico, capa del error y sintaxis CLI del fabricante (ej. VLAN mal = timeout, no 403; STUN = Connection Request tras NAT, no Inform en WAN TR-069; V-SOL usa Option 138 y show ip igmp snooping statistics vs Cisco Option 43, Huawei display y ZTE show igmp mp-statistics / mvlan). Respeta negaciones ("NOT") y preguntas múltiples ("Two-answer Question"). En opción múltiple abre con **Respuesta correcta: [Letra(s)]. [Texto]** y justifica por qué las demás opciones son incorrectas.
`;
  }

  async askLiveSession({
    question,
    title = 'Sesión en Vivo',
    transcript = '',
    summary = '',
    keyTopics = [],
    keyDecisions = [],
    actionItems = [],
    proactiveAdvice = [],
    userNotes = '',
    history = []
  }) {
    if (!question || !question.trim()) {
      throw new Error('Pregunta requerida');
    }

    const contextBrief = `Sesión en vivo: "${title}"\nTemas: ${(keyTopics || []).join(', ')}\nResumen: ${summary}\nExtracto: ${this.buildSmartTranscriptContext(transcript, question, 1800)}`;

    const baseArgs = {
      mode: 'live',
      question,
      title,
      summary,
      keyTopics,
      keyDecisions,
      actionItems,
      proactiveAdvice,
      userNotes,
      transcript,
      history
    };
    const fullPrompt = this._buildSessionQueryPrompt({ ...baseArgs, maxTranscriptChars: 240000 });
    const compactPrompt = this._buildSessionQueryPrompt({ ...baseArgs, maxTranscriptChars: 32000 });

    return await this._runLongContextQuery(
      fullPrompt,
      summary || 'Sesión activa en curso.',
      compactPrompt,
      {
        useGoogleSearch: true,
        preferWebSearch: true,
        webSearchQuery: question,
        researchContextBrief: contextBrief,
        returnMeta: true,
        timeBudgetMs: 40000
      }
    );
  }

  async _runLongContextQuery(prompt, fallbackSummary = '', compactPrompt = null, options = {}) {
    const {
      ultraCompactPrompt = null,
      microPrompt = null,
      useGoogleSearch = false,
      preferWebSearch = false,
      webSearchQuery = '',
      researchContextBrief = '',
      preloadedWebSources = [],
      returnMeta = false,
      timeBudgetMs = 42000,
      maxSingleCallTimeoutMs = 14000,
      maxOutputTokens = null,
      preferFrontier = false,
      responseMimeType = null
    } = options;
    const startedAt = Date.now();
    const getRemainingMs = () => timeBudgetMs - (Date.now() - startedAt);
    const groqOrSmallPrompt = compactPrompt || prompt;
    let fallbackWebCache = null;

    const clipPromptPreservingTail = (text = '', maxChars = 58000, tailKeep = 7000) => {
      const str = String(text || '');
      if (str.length <= maxChars) return str;
      const safeTail = Math.min(tailKeep, Math.floor(maxChars * 0.35));
      const headLen = Math.max(1000, maxChars - safeTail - 12);
      return `${str.slice(0, headLen)}\n...\n${str.slice(-safeTail)}`;
    };

    const appendWebSafely = (baseText = '', extraWebText = '', maxChars = 58000, tailKeep = 7000) => {
      const str = String(baseText || '');
      const cleanExtra = extraWebText ? String(extraWebText).slice(0, 2500) : '';
      if (!cleanExtra) return clipPromptPreservingTail(str, maxChars, tailKeep);
      if (str.length + cleanExtra.length <= maxChars) {
        return `${str}\n${cleanExtra}`;
      }
      const markerIdx = str.lastIndexOf('\nCONSULTA ACTUAL');
      const altIdx = markerIdx !== -1 ? markerIdx : str.lastIndexOf('\nPREGUNTA DEL USUARIO');
      if (altIdx > 1000) {
        const tailBlock = `${cleanExtra}\n${str.slice(altIdx)}`;
        const headBudget = Math.max(1000, maxChars - tailBlock.length - 12);
        if (tailBlock.length < maxChars - 1200) {
          return `${str.slice(0, headBudget)}\n...\n${tailBlock}`;
        }
      }
      return clipPromptPreservingTail(str, maxChars, tailKeep);
    };

    const buildGroqSafePrompt = (basePrompt, extraWebText = '') => {
      const sourceText = String(ultraCompactPrompt || basePrompt || '');
      return appendWebSafely(sourceText, extraWebText, 16500, 4500);
    };

    const buildStandardSafePrompt = (basePrompt, extraWebText = '') => {
      return appendWebSafely(basePrompt, extraWebText, 58000, 7500);
    };

    const mergeSources = (extraSources = []) => {
      const seen = new Set();
      const out = [];
      for (const s of [...(Array.isArray(preloadedWebSources) ? preloadedWebSources : []), ...(Array.isArray(extraSources) ? extraSources : [])]) {
        if (!s || !s.uri || seen.has(s.uri)) continue;
        seen.add(s.uri);
        out.push(s);
      }
      return out.slice(0, 6);
    };

    // Obtener los mejores modelos activos del registro dinámico para análisis profundo (saltando caídos/429 en 0 ms)
    const rankedDeep = await modelRegistryService.getModelsForRole('deep_analysis', { maxCount: 10 });
    const basePool = rankedDeep.length > 0 ? [...rankedDeep] : this.getExecutiveModels().slice(0, 8);

    // Garantizar comodín inmortal openrouter/free al final si OpenRouter está configurado
    if (config.OPENROUTER_API_KEY && !basePool.some(m => m.provider === 'openrouter' && m.model === 'openrouter/free')) {
      basePool.push({
        provider: 'openrouter',
        model: 'openrouter/free',
        name: 'OpenRouter Free Auto-Router'
      });
    }

    const isWeakModel = (m) => /lite|mini|20b|8b|openrouter\/free|:free$/i.test(String(m?.model || ''));
    const sortFrontier = (arr) => preferFrontier
      ? [...arr].sort((a, b) => Number(isWeakModel(a)) - Number(isWeakModel(b)))
      : arr;

    const hasNonGemini = basePool.some(m => m.provider !== 'gemini');
    const geminiOnly = sortFrontier(basePool.filter(m => m.provider === 'gemini'));
    const nonGeminiOnly = sortFrontier(basePool.filter(m => m.provider !== 'gemini'));
    const orderedBasePool = sortFrontier(basePool);
    const cappedGemini = hasNonGemini ? geminiOnly.slice(0, 2) : geminiOnly;

    // Priorizar máximo 2 modelos Gemini al inicio si usa Google Search o contexto >36K, reservando siempre ventana para Groq/OpenRouter/Cerebras
    const orderedPool = (preferWebSearch || (useGoogleSearch && prompt.length > 36000))
      ? [...cappedGemini, ...nonGeminiOnly]
      : (() => {
          let gCount = 0;
          return orderedBasePool.filter(m => {
            if (m.provider !== 'gemini') return true;
            gCount += 1;
            return !hasNonGemini || gCount <= 2;
          });
        })();

    let geminiSearchCount = 0;
    const models = orderedPool.map(m => {
      const allowSearch = Boolean(useGoogleSearch && m.provider === 'gemini' && geminiSearchCount < 1);
      if (allowSearch) geminiSearchCount++;
      return {
        provider: m.provider,
        model: m.model,
        name: m.name || `${m.provider} (${m.model})`,
        allowSearch
      };
    });

    const wrapResult = async (answer, meta) => {
      await modelRegistryService.flushPendingWrites(1200);
      return returnMeta ? { answer, ...meta } : answer;
    };
    const isToolUnsupportedErr = (msg = '') => {
      const lower = String(msg || '').toLowerCase();
      if (lower.includes('(429)') || lower.includes('quota') || lower.includes('resource_exhausted') || lower.includes('(503)') || lower.includes('abort')) {
        return false;
      }
      return lower.includes('(400)') || lower.includes('google_search') || lower.includes('tool') || lower.includes('invalid_argument') || lower.includes('not supported');
    };

    const getWebSupplement = async () => {
      if (fallbackWebCache !== null) return fallbackWebCache;
      if (Array.isArray(preloadedWebSources) && preloadedWebSources.length > 0) {
        fallbackWebCache = { contextText: '', sources: preloadedWebSources };
        return fallbackWebCache;
      }
      if (!useGoogleSearch || !webSearchQuery || getRemainingMs() < 10000) {
        fallbackWebCache = { contextText: '', sources: [] };
        return fallbackWebCache;
      }
      if (researchContextBrief && getRemainingMs() >= 14500) {
        const dossier = await this._buildContextualResearchDossier({
          question: webSearchQuery,
          contextBrief: researchContextBrief,
          timeBudgetMs: Math.min(3200, getRemainingMs() - 10500)
        });
        fallbackWebCache = {
          contextText: dossier.dossierBlock || '',
          sources: dossier.webSources || []
        };
      } else {
        fallbackWebCache = await this._searchWebReal(webSearchQuery, Math.min(2200, Math.max(1200, getRemainingMs() - 7500)));
      }
      return fallbackWebCache;
    };

    const geminiReserveMs = hasNonGemini ? 15000 : 1500;

    for (const item of models) {
      const remainingMs = getRemainingMs();
      if (remainingMs < 3500) break;

      const { provider, model, name, allowSearch } = item;
      if (provider === 'gemini' && hasNonGemini && (remainingMs - geminiReserveMs) < 3500) {
        continue;
      }

      const callStart = Date.now();
      try {
        if (provider === 'gemini' && config.GEMINI_API_KEY) {
          const geminiTimeout = Math.min(maxSingleCallTimeoutMs, Math.max(3500, remainingMs - geminiReserveMs));
          try {
            const res = await this.callGeminiText(prompt, '', model, {
              useGoogleSearch: Boolean(allowSearch),
              timeoutMs: geminiTimeout,
              returnMeta: true,
              maxOutputTokens,
              responseMimeType: (!allowSearch && responseMimeType) ? responseMimeType : null
            });
            if (res?.text) {
              modelRegistryService.recordSuccess(provider, model, Date.now() - callStart);
              const combinedSources = mergeSources(res.sources || []);
              return await wrapResult(res.text, {
                model,
                provider: 'gemini',
                grounded: Boolean(res.grounded || combinedSources.length > 0),
                sources: combinedSources
              });
            }
          } catch (gErr) {
            // Reintentar sin google_search SOLO si el error es incompatibilidad de la herramienta y queda margen sobre la reserva
            const remAfter = getRemainingMs();
            if (allowSearch && isToolUnsupportedErr(gErr.message) && (remAfter - geminiReserveMs) >= 4500) {
              console.warn(`[LongContext AI] Reintentando ${name} sin google_search:`, gErr.message);
              const resPlain = await this.callGeminiText(prompt, '', model, {
                useGoogleSearch: false,
                timeoutMs: Math.min(maxSingleCallTimeoutMs, Math.max(3500, remAfter - geminiReserveMs)),
                returnMeta: true,
                maxOutputTokens,
                responseMimeType
              });
              if (resPlain?.text) {
                modelRegistryService.recordSuccess(provider, model, Date.now() - callStart);
                const combinedSources = mergeSources([]);
                return await wrapResult(resPlain.text, {
                  model,
                  provider: 'gemini',
                  grounded: combinedSources.length > 0,
                  sources: combinedSources
                });
              }
            } else {
              throw gErr;
            }
          }
        } else if (provider === 'groq' && config.GROQ_API_KEY) {
          const web = await getWebSupplement();
          if (getRemainingMs() < 3500) break;
          const groqPrompt = buildGroqSafePrompt(groqOrSmallPrompt, web.contextText);
          const groqTimeout = Math.min(14000, Math.max(2500, getRemainingMs() - 1200));
          const ans = await this.callGroq(
            groqPrompt,
            'Eres un asistente ejecutivo y técnico de primer nivel mundial. Analiza las transcripciones con máximo rigor, jamás inventes citas, y usa el dossier web para dar siempre la mejor respuesta fundamentada.',
            model,
            groqTimeout
          );
          if (ans) {
            modelRegistryService.recordSuccess(provider, model, Date.now() - callStart);
            const combinedSources = mergeSources(web.sources);
            return await wrapResult(ans, {
              model,
              provider: 'groq',
              grounded: combinedSources.length > 0,
              sources: combinedSources
            });
          }
        } else if (provider === 'cerebras' && config.CEREBRAS_API_KEY) {
          const web = await getWebSupplement();
          if (getRemainingMs() < 3500) break;
          const nonGroqPrompt = buildStandardSafePrompt(groqOrSmallPrompt, web.contextText);
          const cerTimeout = Math.min(14000, Math.max(2500, getRemainingMs() - 1200));
          const ans = await this.callCerebras(
            nonGroqPrompt,
            'Eres un asistente ejecutivo y técnico de primer nivel mundial. Analiza las transcripciones con máximo rigor, jamás inventes citas, y usa el dossier web para dar siempre la mejor respuesta fundamentada.',
            model,
            cerTimeout
          );
          if (ans) {
            modelRegistryService.recordSuccess(provider, model, Date.now() - callStart);
            const combinedSources = mergeSources(web.sources);
            return await wrapResult(ans, {
              model,
              provider: 'cerebras',
              grounded: combinedSources.length > 0,
              sources: combinedSources
            });
          }
        } else if (provider === 'openrouter' && config.OPENROUTER_API_KEY) {
          const web = await getWebSupplement();
          if (getRemainingMs() < 3500) break;
          const nonGroqPrompt = buildStandardSafePrompt(groqOrSmallPrompt, web.contextText);
          const orTimeout = Math.min(14000, Math.max(2500, getRemainingMs() - 1200));
          const ans = await this.callOpenRouter(
            nonGroqPrompt,
            'Eres un asistente ejecutivo y técnico de primer nivel mundial. Analiza las transcripciones con máximo rigor, jamás inventes citas, y usa el dossier web para dar siempre la mejor respuesta fundamentada.',
            model,
            orTimeout
          );
          if (ans) {
            modelRegistryService.recordSuccess(provider, model, Date.now() - callStart);
            const combinedSources = mergeSources(web.sources);
            return await wrapResult(ans, {
              model,
              provider: 'openrouter',
              grounded: combinedSources.length > 0,
              sources: combinedSources
            });
          }
        }
      } catch (err) {
        modelRegistryService.recordFailure(provider, model, err.message);
        console.warn(`[LongContext AI] Error con ${name}:`, err.message);
      }
    }

    // Rescate paralelo de emergencia (Promise.any) antes de rendirse al fallback local
    if (getRemainingMs() >= 4500) {
      const rescuePrompt = clipPromptPreservingTail(
        microPrompt || ultraCompactPrompt || groqOrSmallPrompt,
        9500,
        3500
      );
      const rescueTimeout = Math.min(7500, Math.max(3000, getRemainingMs() - 900));
      const rescueSys = 'Eres un ingeniero senior y analista técnico. Prioriza los PDFs adjuntos y las reglas reales de protocolo/CLI por encima de ruido de audio. Responde directo y en español.';
      const racers = [];

      if (config.GROQ_API_KEY) {
        const tStart = Date.now();
        racers.push(
          this.callGroq(rescuePrompt, rescueSys, 'llama-3.3-70b-versatile', rescueTimeout).then(ans => {
            if (!ans) throw new Error('Respuesta vacía Groq');
            modelRegistryService.recordSuccess('groq', 'llama-3.3-70b-versatile', Date.now() - tStart);
            return { text: ans, provider: 'groq', model: 'llama-3.3-70b-versatile', sources: [] };
          })
        );
      }
      if (config.GEMINI_API_KEY) {
        const tStart = Date.now();
        racers.push(
          this.callGeminiText(rescuePrompt, '', 'gemini-3.6-flash', {
            useGoogleSearch: false,
            timeoutMs: rescueTimeout,
            returnMeta: true
          }).then(res => {
            if (!res?.text) throw new Error('Respuesta vacía Gemini');
            modelRegistryService.recordSuccess('gemini', 'gemini-3.6-flash', Date.now() - tStart);
            return {
              text: res.text,
              provider: 'gemini',
              model: 'gemini-3.6-flash',
              sources: Array.isArray(res.sources) ? res.sources : []
            };
          })
        );
      }
      if (config.OPENROUTER_API_KEY) {
        const tStart = Date.now();
        racers.push(
          this.callOpenRouter(rescuePrompt, rescueSys, 'openrouter/free', rescueTimeout).then(ans => {
            if (!ans) throw new Error('Respuesta vacía OpenRouter');
            modelRegistryService.recordSuccess('openrouter', 'openrouter/free', Date.now() - tStart);
            return { text: ans, provider: 'openrouter', model: 'openrouter/free', sources: [] };
          })
        );
      }

      if (racers.length > 0) {
        try {
          const winner = await Promise.any(racers);
          if (winner?.text) {
            const combinedSources = mergeSources(winner.sources || []);
            return await wrapResult(winner.text, {
              model: winner.model,
              provider: winner.provider,
              grounded: combinedSources.length > 0,
              sources: combinedSources
            });
          }
        } catch (raceErr) {
          console.warn('[LongContext AI] Rescate paralelo agotado:', raceErr.message);
        }
      }
    }

    const fallbackText = fallbackSummary
      ? fallbackSummary
      : 'No fue posible consultar a los modelos remotos en este instante. Verifica tu conexión e intenta de nuevo.';
    return await wrapResult(fallbackText, { model: 'fallback', provider: 'local', grounded: false, sources: [] });
  }

  async askMeeting(question, meeting, history = [], otherMeetings = [], options = {}) {
    if (!meeting) throw new Error('Se requiere información de la reunión');

    const startedAt = Date.now();
    const totalBudgetMs = Math.max(10000, Number(options?.timeBudgetMs) || 40000);
    const title = meeting.title || 'Reunión sin título';
    const date = meeting.createdAt || meeting.date || 'Fecha no registrada';
    const summary = meeting.summary || 'Sin resumen registrado';

    // Cruce automático con otras sesiones del historial si la pregunta toca temas de otras grabaciones (hasta 5)
    let matchedOthers = [];
    if (Array.isArray(otherMeetings) && otherMeetings.length > 0) {
      const candidates = otherMeetings.filter(m =>
        m &&
        m.id !== meeting.id &&
        (m.title !== meeting.title || m.createdAt !== meeting.createdAt)
      );
      if (candidates.length > 0) {
        const [currentRanked] = this._rankMeetingsForQuestion([meeting], question, history);
        const currentKwScore = currentRanked?.keywordScore || 0;
        const rankedOthers = this._rankMeetingsForQuestion(candidates, question, history);
        matchedOthers = rankedOthers
          .filter(r => r.keywordScore >= 18 && (r.score >= 180 || r.keywordScore >= 24 || r.keywordScore > currentKwScore * 1.35 || currentKwScore < 18))
          .slice(0, 5);
      }
    }

    const buildRelatedCtx = (maxPerMeeting, maxMatPerMeeting = 4000) => {
      if (matchedOthers.length === 0) return '';
      return matchedOthers.map(r => {
        const m = r.meeting;
        const decisions = Array.isArray(m.keyDecisions) && m.keyDecisions.length > 0
          ? m.keyDecisions.slice(0, 8).join('; ')
          : '';
        const excerpt = r.cleanTranscript
          ? this.buildSmartTranscriptContext(r.cleanTranscript, question, maxPerMeeting)
          : '';
        const matCtx = this._formatSupportMaterialsContext(m.supportMaterials || [], maxMatPerMeeting, question);
        return [
          `--- OTRA SESIÓN: "${m.title || 'Reunión'}" | Fecha: ${r.dateInfo.formatted} ---`,
          m.summary ? `Resumen: ${m.summary}` : '',
          decisions ? `Decisiones: ${decisions}` : '',
          excerpt ? `Transcripción relevante:\n${excerpt}` : '',
          matCtx ? `Material visual adjunto:\n${matCtx}` : ''
        ].filter(Boolean).join('\n');
      }).join('\n\n');
    };

    const matNames = Array.isArray(meeting.supportMaterials) && meeting.supportMaterials.length > 0
      ? `Materiales: ${meeting.supportMaterials.map(sm => sm.title).filter(Boolean).join(', ')}`
      : '';
    const contextBrief = `Sesión: "${title}" (${date})\nTemas: ${(meeting.keyTopics || []).join(', ')}\nResumen: ${summary}\n${matNames}\nExtracto: ${this.buildSmartTranscriptContext(meeting.transcript || '', question, 1400)}`;

    const baseArgs = {
      mode: 'archive',
      question,
      title,
      date,
      summary,
      keyTopics: meeting.keyTopics || [],
      keyDecisions: meeting.keyDecisions || [],
      actionItems: meeting.actionItems || [],
      proactiveAdvice: meeting.proactiveAdvice || [],
      transcript: meeting.transcript || 'Transcripción no disponible',
      supportMaterials: Array.isArray(meeting.supportMaterials) ? meeting.supportMaterials : [],
      history: Array.isArray(history) ? history : []
    };

    const fullPrompt = this._buildSessionQueryPrompt({
      ...baseArgs,
      relatedMeetingsContext: buildRelatedCtx(8000, 10000),
      maxTranscriptChars: 110000,
      maxMaterialsChars: 35000
    });
    const compactPrompt = this._buildSessionQueryPrompt({
      ...baseArgs,
      relatedMeetingsContext: buildRelatedCtx(3000, 4000),
      maxTranscriptChars: 16000,
      maxMaterialsChars: 10000
    });
    const groqPrompt = this._buildSessionQueryPrompt({
      ...baseArgs,
      relatedMeetingsContext: buildRelatedCtx(1200, 2200),
      maxTranscriptChars: 4500,
      maxMaterialsChars: 4500
    });

    const remainingForQuery = Math.max(10000, totalBudgetMs - (Date.now() - startedAt));

    return await this._runLongContextQuery(
      fullPrompt,
      `He revisado el registro de "${title}". Sobre tu consulta: ${summary}`,
      compactPrompt,
      {
        ultraCompactPrompt: groqPrompt,
        useGoogleSearch: true,
        preferWebSearch: true,
        webSearchQuery: question,
        researchContextBrief: contextBrief,
        returnMeta: true,
        timeBudgetMs: remainingForQuery
      }
    );
  }


  // --- GENERACIÓN DE TÍTULO EJECUTIVO INTELIGENTE ---
  async generateExecutiveTitle({ transcript, summary, keyTopics, userNotes }) {
    const contextText = [
      summary ? `Resumen: ${summary}` : '',
      keyTopics && keyTopics.length > 0 ? `Temas: ${keyTopics.join(', ')}` : '',
      transcript ? `Transcripción: ${transcript.substring(0, 1200)}` : '',
      userNotes ? `Notas: ${userNotes.substring(0, 500)}` : ''
    ].filter(Boolean).join('\n');

    if (!contextText.trim() || contextText.length < 15) {
      return null;
    }

    const prompt = `Genera un título ejecutivo, conciso y específico (máximo de 4 a 7 palabras) que sintetice la siguiente reunión o sesión de trabajo.
IMPORTANTE: Devuelve ÚNICAMENTE el texto del título (sin comillas, sin prefijos como "Título:", sin puntos finales y sin explicaciones adicionales).

CONTEXTO:
${contextText}`;

    // 1. Groq ultra-rápido (150ms)
    if (config.GROQ_API_KEY) {
      try {
        const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${config.GROQ_API_KEY}`
          },
          body: JSON.stringify({
            model: this.groqModel || 'llama-3.3-70b-versatile',
            messages: [{ role: 'user', content: prompt }],
            temperature: 0.2,
            max_tokens: 30
          })
        });
        if (res.ok) {
          const data = await res.json();
          const title = data.choices?.[0]?.message?.content?.trim().replace(/^["']|["']$/g, '');
          if (title && title.length > 3 && !this.isGenericTitle(title)) return title;
        }
      } catch (err) {
        console.warn('[AI] Groq title gen error:', err.message);
      }
    }

    // 2. Gemini Flash
    if (config.GEMINI_API_KEY) {
      try {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${this.geminiModel}:generateContent`;
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.GEMINI_API_KEY },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
        });
        if (res.ok) {
          const data = await res.json();
          const title = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim().replace(/^["']|["']$/g, '');
          if (title && title.length > 3 && !this.isGenericTitle(title)) return title;
        }
      } catch (err) {
        console.warn('[AI] Gemini title gen error:', err.message);
      }
    }

    // 3. Fallback heurístico inteligente si no hay internet
    if (keyTopics && keyTopics.length > 0 && keyTopics[0].length > 4 && !this.isGenericTitle(keyTopics[0])) {
      return keyTopics[0].substring(0, 50);
    }
    if (summary && summary.length > 15) {
      const firstSentence = summary.split(/[.\n]/)[0].trim();
      if (firstSentence.length > 10 && !this.isGenericTitle(firstSentence)) return firstSentence.substring(0, 55);
    }
    return null;
  }

  // --- FUSIÓN Y SÍNTESIS DE MÚLTIPLES SESIONES (CAPACITACIONES / SERIES) ---
  async mergeMeetings({ meetings, directive = '' }) {
    if (!Array.isArray(meetings) || meetings.length < 2) {
      throw new Error('Se requieren al menos 2 reuniones para realizar la fusión.');
    }

    // Ordenar cronológicamente
    const sorted = [...meetings].sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));

    const sessionsContext = sorted.map((m, idx) => {
      const date = m.createdAt ? new Date(m.createdAt).toLocaleDateString('es-ES') : `Sesión ${idx + 1}`;
      const cleanTx = this.collapseWhisperLoops(this.normalizeDomainTerminology(m.transcript || ''));
      const matBlock = this._formatSupportMaterialsContext(m.supportMaterials || [], 2500);
      return `--- JORNADA / SESIÓN ${idx + 1} (${date}) ---
Título registrado: ${m.title}
Resumen: ${m.summary || 'Sin resumen'}
Temas tratados: ${(m.keyTopics || []).join(', ')}
Decisiones acordadas: ${(m.keyDecisions || []).join(' | ')}
Tareas asignadas: ${(m.actionItems || []).map(t => `${t.task} [${t.assignee || 'Por asignar'}, ${t.deadline || 'Pendiente'}]`).join('; ')}
Transcripción/Notas: ${cleanTx.substring(0, 6000)}${matBlock ? `\nMaterial de apoyo adjunto:\n${matBlock}` : ''}`;
    }).join('\n\n');

    // Conservar TODAS las transcripciones limpias y los materiales visuales de cada jornada en la Minuta Maestra
    const mergedTranscriptParts = sorted.map((m, idx) => {
      const date = m.createdAt ? new Date(m.createdAt).toLocaleDateString('es-ES') : `Sesión ${idx + 1}`;
      const cleanTx = this.collapseWhisperLoops(this.normalizeDomainTerminology((m.transcript || '').trim()));
      return `=== JORNADA ${idx + 1}: ${m.title || 'Sesión'} (${date}) ===\n\n${cleanTx || m.summary || 'Sin transcripción registrada.'}`;
    });
    const fullMergedTranscript = mergedTranscriptParts.join('\n\n').slice(0, 220000);

    const mergedMaterials = [];
    const seenMatKeys = new Set();
    for (const m of sorted) {
      for (const mat of (Array.isArray(m.supportMaterials) ? m.supportMaterials : [])) {
        if (!mat) continue;
        const k = mat.id || `${mat.kind || ''}:${mat.url || mat.title || ''}`;
        if (seenMatKeys.has(k)) continue;
        seenMatKeys.add(k);
        mergedMaterials.push(mat);
      }
    }

    const prompt = `Eres ProActur AI, consultor de inteligencia ejecutiva de clase mundial.
Tu tarea es FUSIONAR Y SINTETIZAR una serie de ${sorted.length} sesiones de trabajo (por ejemplo: jornadas de una capacitación de varios días, módulos formativos o etapas de un proyecto) en una sola MINUTA MAESTRA INTEGRAL Y CONSOLIDADA.

${directive ? `DIRECTRIZ O TEMA PRINCIPAL PROVISTO POR EL USUARIO: "${directive}"\n` : ''}

HISTORIAL DE LAS ${sorted.length} SESIONES A CONSOLIDAR (EN ORDEN CRONOLÓGICO):
${sessionsContext}

DIRECTRICES PARA LA SÍNTESIS CONSOLIDADA:
1. TÍTULO MAESTRO: Genera un título integral de alto impacto que englobe toda la capacitación o ciclo de sesiones (ejemplo: "Capacitación Integral en Mantenimiento Preventivo — Días 1 a 3" o "Serie Estratégica: Planificación y Ejecución Comercial").
2. RESUMEN EJECUTIVO GLOBAL: Redacta una síntesis completa y articulada de 2 a 4 párrafos que narre el progreso a través de las diferentes jornadas, unificando conceptos y conclusiones.
3. CRONOLOGÍA POR JORNADAS (keyTopics): Enlista cada sesión como un módulo temático (ejemplo: "Día 1: Diagnóstico inicial", "Día 2: Implementación práctica", "Día 3: Evaluación y cierre").
4. DECISIONES ACORDADAS (keyDecisions): Unifica todas las decisiones de todas las sesiones, eliminando duplicados y ordenándolas por importancia.
5. PLAN MAESTRO DE ACCIÓN (actionItems): Combina y consolida todas las tareas y compromisos de todas las jornadas, deduplicando tareas idénticas y asegurando que cada una tenga su responsable y prioridad.
6. CONSEJOS PROACTIVOS GLOBALES (proactiveAdvice): Recomendaciones y alertas estratégicas para la adopción y seguimiento de todo lo acordado en la serie.

Devuelve ÚNICAMENTE un objeto JSON válido (sin markdown) con esta estructura exacta:
{
  "title": "Título Maestro de la Serie / Capacitación",
  "summary": "Resumen ejecutivo integral del ciclo completo de sesiones",
  "keyTopics": ["Día/Módulo 1: ...", "Día/Módulo 2: ..."],
  "keyDecisions": ["Decisión integral 1", "Decisión integral 2"],
  "actionItems": [
    {
      "task": "Descripción clara de la tarea",
      "assignee": "Responsable",
      "priority": "Alta | Media | Baja",
      "deadline": "Fecha límite o Pendiente",
      "completed": false
    }
  ],
  "proactiveAdvice": ["Recomendación estratégica para la implementación post-capacitación"],
  "transcript": "Síntesis cronológica y notas consolidadas de las ${sorted.length} jornadas fusionadas."
}`;

    let mergedResult = null;

    // Intento 1: Gemini Flash
    if (config.GEMINI_API_KEY) {
      try {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${this.geminiModel}:generateContent`;
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.GEMINI_API_KEY },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.2, responseMimeType: 'application/json' }
          })
        });
        if (res.ok) {
          const data = await res.json();
          const raw = data.candidates?.[0]?.content?.parts?.[0]?.text;
          mergedResult = this.cleanJsonResponse(raw);
        }
      } catch (err) {
        console.warn('[AI Merge] Gemini falló:', err.message);
      }
    }

    // Intento 2: Groq LPU
    if (!mergedResult && config.GROQ_API_KEY) {
      try {
        const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${config.GROQ_API_KEY}`
          },
          body: JSON.stringify({
            model: this.groqModel || 'llama-3.3-70b-versatile',
            messages: [{ role: 'user', content: prompt }],
            temperature: 0.2,
            response_format: { type: 'json_object' }
          })
        });
        if (res.ok) {
          const data = await res.json();
          const raw = data.choices?.[0]?.message?.content;
          mergedResult = this.cleanJsonResponse(raw);
        }
      } catch (err) {
        console.warn('[AI Merge] Groq falló:', err.message);
      }
    }

    // Fallback determinista local
    if (!mergedResult) {
      const allTasks = [];
      const allDecisions = [];
      sorted.forEach(m => {
        if (Array.isArray(m.actionItems)) allTasks.push(...m.actionItems);
        if (Array.isArray(m.keyDecisions)) allDecisions.push(...m.keyDecisions);
      });
      mergedResult = {
        title: directive || `Capacitación Consolidada: ${sorted.map(s => s.title).join(' / ')}`,
        summary: sorted.map((s, i) => `Jornada ${i + 1} (${s.title}): ${s.summary}`).join('\n\n'),
        keyTopics: sorted.map((s, i) => `Módulo ${i + 1}: ${s.title}`),
        keyDecisions: Array.from(new Set(allDecisions)),
        actionItems: allTasks,
        proactiveAdvice: ['Revisar compromisos y cronograma de seguimiento consolidado.'],
        transcript: sorted.map((s, i) => `[SESIÓN ${i + 1}: ${s.title}]\n${s.transcript || s.summary}`).join('\n\n')
      };
    }

    const sessionType = this.classifySessionType({
      title: directive || mergedResult.title,
      summary: mergedResult.summary,
      keyTopics: mergedResult.keyTopics,
      transcript: fullMergedTranscript,
      source: 'merged-series'
    });

    return {
      ...mergedResult,
      transcript: fullMergedTranscript || mergedResult.transcript || '',
      ...(mergedMaterials.length > 0 ? { supportMaterials: mergedMaterials.slice(0, 12) } : {}),
      sessionType,
      isMergedSeries: true,
      mergedSessionCount: sorted.length,
      mergedFromIds: sorted.map(m => m.id),
      mergedSessionTitles: sorted.map(m => m.title)
    };
  }

  _getDocumentSpec(docType = 'executive_report', formatStyle = 'auto') {
    const DOC_TEMPLATES = {
      executive_report: {
        label: 'Reporte Ejecutivo',
        defaultFormat: 'corporate',
        structure: 'Estructura obligatoria: # Título, Resumen Ejecutivo (2-3 párrafos), Tabla de Hallazgos y Métricas Clave, Decisiones Vinculantes, Riesgos y Mitigaciones, Plan de Acción (tabla con columnas: Acción | Responsable | Prioridad | Plazo) y Próximos Pasos.'
      },
      technical_manual: {
        label: 'Manual Técnico / SOP',
        defaultFormat: 'iso82079',
        structure: 'Estructura obligatoria: # Título del Manual, 1. Objetivo y Alcance, 2. Requisitos Previos / Equipos / Umbrales, 3. Arquitectura y Flujo Operativo, 4. Procedimiento Paso a Paso (numerado con comandos CLI exactos en bloques de código), 5. Tabla de Troubleshooting (Síntoma | Causa Probable | Validación y Solución), 6. Advertencias Críticas y 7. Checklist de Verificación Final.'
      },
      study_guide: {
        label: 'Guía de Estudio y Certificación',
        defaultFormat: 'apa7',
        structure: 'Estructura obligatoria: # Título de la Guía, 1. Mapa de Temas Clave, 2. Desarrollo Técnico Consolidado (combinando grabaciones y material visual adjunto), 3. Tablas Comparativas y Umbrales Memorizables, 4. Errores Comunes y Trampas de Examen, 5. Glosario Técnico, 6. Banco de 10 Preguntas Tipo Examen con Respuestas Justificadas.'
      },
      diagnostic_report: {
        label: 'Informe de Diagnóstico / Troubleshooting',
        defaultFormat: 'ieee',
        structure: 'Estructura obligatoria: # Título del Diagnóstico, 1. Resumen del Incidente/Escenario, 2. Evidencia Observada (logs, trazas, métricas, potencia óptica), 3. Análisis de Causa Raíz, 4. Procedimiento de Validación y Aislamiento, 5. Tabla de Acciones Correctivas y Preventivas y 6. Conclusiones Técnicas.'
      },
      formal_minutes: {
        label: 'Minuta Formal / Acta',
        defaultFormat: 'corporate',
        structure: 'Estructura obligatoria: # Acta / Minuta Formal, Datos Generales (fecha y sesiones), Orden del Día y Temas Tratados, Acuerdos y Resoluciones Numeradas, Matriz de Compromisos (tabla), Pendientes y Próxima Sesión.'
      },
      presentation_deck: {
        label: 'Presentación / Slide Deck',
        defaultFormat: 'presentation',
        structure: 'Estructura obligatoria en formato Diapositivas: # Título de la Presentación, seguido de secciones numeradas "## Diapositiva 1: Portada y Objetivo", "## Diapositiva 2: ...", etc. (8 a 14 diapositivas). Cada diapositiva debe incluir máximo 5 puntos clave concisos, un campo "**Diagrama / Visual sugerido:** ..." y citas "> **Notas del orador:** ..." listas para exponer.'
      },
      custom: {
        label: 'Documento Personalizado',
        defaultFormat: 'corporate',
        structure: 'Sigue rigurosamente el alcance, tono y estructura solicitados en las instrucciones personalizadas del usuario con formato Markdown profesional.'
      }
    };

    const FORMAT_STANDARDS = {
      ieee: {
        label: 'Norma IEEE',
        rules: 'Aplica rigor de formato IEEE para ingeniería/informes técnicos: inicia con "# Título Técnico", sublínea "**Resumen (Abstract):** ..." y "**Palabras clave (Index Terms):** ...", usa numeración romana en secciones principales ("## I. INTRODUCCIÓN", "## II. DESARROLLO TÉCNICO / ARQUITECTURA", "## III. ANÁLISIS Y PROCEDIMIENTOS", "## IV. RESULTADOS Y VERIFICACIÓN", "## V. CONCLUSIONES"), enumera tablas/figuras ("Tabla I", "Tabla II"), usa citas numéricas tipo [1], [2] y cierra con "## REFERENCIAS".'
      },
      apa7: {
        label: 'Norma APA 7ª Ed.',
        rules: 'Aplica estilo de formato APA 7ª Edición: incluye "# Título Principal", "**Resumen:** ..." y "**Palabras clave:** ...", organiza encabezados jerárquicos claros ("## ...", "### ..."), redacta en tono formal objetivo con citas fuente/año entre paréntesis como "(Capacitación ProActur, 2026)" y cierra con "## Referencias" ordenadas con rigor documental.'
      },
      iso82079: {
        label: 'ISO/IEC/IEEE 82079-1 (Manuales / SOP)',
        rules: 'Aplica la norma internacional ISO/IEC/IEEE 82079-1 para documentación técnica e instrucciones de uso: incluye propósito/alcance, audiencia objetivo, avisos de seguridad normalizados en citas ("> **ADVERTENCIA:** ..." o "> **PRECAUCIÓN:** ..." o "> **NOTA:** ..."), requisitos previos y herramientas, pasos de procedimiento inequívocos en verbo imperativo numerados secuencialmente, criterio de verificación post-paso y tabla de diagnóstico de fallas.'
      },
      presentation: {
        label: 'Presentación (Slide Deck)',
        rules: 'Formatea TODO el documento como un guión/deck visual de diapositivas ejecutivas: divide estrictamente cada lámina con "## Diapositiva X: Título Claro", mantén viñetas cortas y escaneables (máximo 5 bullets por lámina), incluye en cada una "**Gráfico / Diagrama sugerido:** ..." y "> **Notas del orador:** ..." con lo que debe explicarse oralmente.'
      },
      corporate: {
        label: 'Ejecutivo Corporativo',
        rules: 'Formatea como documento ejecutivo gerencial moderno de primer nivel: abre con síntesis de alto impacto y puntos clave arriba, utiliza tablas comparativas y matrices de acción claras, subtítulos escaneables y lenguaje directo orientando decisiones.'
      }
    };

    const tplKey = DOC_TEMPLATES[docType] ? docType : 'executive_report';
    const tpl = DOC_TEMPLATES[tplKey];
    const resolvedFormatKey = (formatStyle && formatStyle !== 'auto' && FORMAT_STANDARDS[formatStyle])
      ? formatStyle
      : tpl.defaultFormat;
    const fmt = FORMAT_STANDARDS[resolvedFormatKey] || FORMAT_STANDARDS.corporate;
    return { tplKey, tpl, resolvedFormatKey, fmt };
  }

  _collectDocumentSources(meetings = []) {
    const sorted = Array.isArray(meetings)
      ? [...meetings].sort((a, b) => new Date(a?.createdAt || a?.date || 0) - new Date(b?.createdAt || b?.date || 0))
      : [];

    const uniqueMaterials = [];
    const seenMatKeys = new Set();
    let totalTranscriptChars = 0;
    let totalMaterialsChars = 0;

    for (const m of sorted) {
      totalTranscriptChars += String(m?.transcript || '').trim().length;
      const mats = Array.isArray(m?.supportMaterials) ? m.supportMaterials : [];
      for (const mat of mats) {
        if (!mat || typeof mat !== 'object') continue;
        const urlKey = mat.url ? String(mat.url).trim().toLowerCase() : '';
        const titleKey = this.normalizeCompareKey(mat.title || mat.name || '');
        const key = urlKey || titleKey || mat.id;
        if (!key || seenMatKeys.has(key)) continue;
        seenMatKeys.add(key);
        uniqueMaterials.push(mat);
        totalMaterialsChars += String(mat.summary || '').length + String(mat.extractedContent || '').length + String(mat.transcript || '').length;
      }
    }

    const materialsInventory = uniqueMaterials.length > 0
      ? uniqueMaterials.map((mat, idx) => `${idx + 1}. [${(mat.kind || 'material').toUpperCase()}] ${mat.title || mat.name || 'Sin título'}${mat.url ? ` (${mat.url})` : ''}`).join('\n')
      : '';

    return { sorted, uniqueMaterials, materialsInventory, totalTranscriptChars, totalMaterialsChars };
  }

  // --- GENERADOR PROFESIONAL DE REPORTES, MANUALES TÉCNICOS, GUÍAS Y PRESENTACIONES ---
  async generateStructuredDocument({
    docType = 'executive_report',
    formatStyle = 'auto',
    customTitle = '',
    instructions = '',
    audience = '',
    meetings = [],
    includeWebVerification = true,
    timeBudgetMs = 45000
  } = {}) {
    const { tplKey, tpl, resolvedFormatKey, fmt } = this._getDocumentSpec(docType, formatStyle);
    const {
      sorted,
      uniqueMaterials,
      materialsInventory,
      totalTranscriptChars,
      totalMaterialsChars
    } = this._collectDocumentSources(meetings);

    const cleanInstructions = String(instructions || '').trim();
    const cleanCustomTitle = String(customTitle || '').trim();
    const cleanAudience = String(audience || '').trim();

    if (sorted.length === 0 && !cleanInstructions && !cleanCustomTitle) {
      throw new Error('Selecciona al menos una reunión fuente o escribe instrucciones para generar el documento.');
    }

    const buildSourceBlock = (maxTranscriptTotal, maxMaterialsTotal) => {
      if (sorted.length === 0) return 'No se vincularon reuniones previas; redacta el documento según las instrucciones y verificación técnica.';
      const perMeetingBudget = Math.max(1500, Math.floor(maxTranscriptTotal / sorted.length));
      const queryHint = `${cleanCustomTitle} ${cleanInstructions} ${tpl.label} ${fmt.label}`.trim();

      const sessionsBlock = sorted.map((m, idx) => {
        const dInfo = this._formatMeetingDateCR(m.createdAt || m.date);
        const cleanTx = this.collapseWhisperLoops(this.normalizeDomainTerminology((m.transcript || '').trim()));
        const txExcerpt = cleanTx
          ? (cleanTx.length > perMeetingBudget
              ? this.buildSmartTranscriptContext(cleanTx, queryHint, perMeetingBudget)
              : cleanTx)
          : '';
        const decisions = Array.isArray(m.keyDecisions) && m.keyDecisions.length > 0
          ? m.keyDecisions.map(d => `  - ${d}`).join('\n')
          : '';
        const tasks = Array.isArray(m.actionItems) && m.actionItems.length > 0
          ? m.actionItems.map(a => `  - ${a.task || a} [Resp: ${a.assignee || 'Por asignar'} | Plazo: ${a.deadline || 'Pendiente'} | Prioridad: ${a.priority || 'Media'}]`).join('\n')
          : '';

        return [
          `=== SESIÓN FUENTE #${idx + 1}: "${m.title || 'Sesión'}" ===`,
          `Fecha: ${dInfo.formatted}${m.sessionType ? ` | Categoría: ${m.sessionType}` : ''}`,
          m.summary ? `Resumen ejecutivo: ${m.summary}` : '',
          Array.isArray(m.keyTopics) && m.keyTopics.length > 0 ? `Temas clave: ${m.keyTopics.join(', ')}` : '',
          decisions ? `Decisiones:\n${decisions}` : '',
          tasks ? `Tareas:\n${tasks}` : '',
          txExcerpt ? `Transcripción (${cleanTx.length} chars):\n"""\n${txExcerpt}\n"""` : ''
        ].filter(Boolean).join('\n');
      }).join('\n\n');

      const unifiedMatsBlock = uniqueMaterials.length > 0
        ? this._formatSupportMaterialsContext(uniqueMaterials, maxMaterialsTotal)
        : '';

      return [
        sessionsBlock,
        materialsInventory ? `\n=== INVENTARIO OBLIGATORIO DE MATERIALES Y ENLACES (${uniqueMaterials.length} únicos — CUBRIR TODOS) ===\n${materialsInventory}` : '',
        unifiedMatsBlock ? `\n=== CONTENIDO DETALLADO DE MATERIALES DE APOYO, ARCHIVOS Y VIDEOS ===\n${unifiedMatsBlock}` : ''
      ].filter(Boolean).join('\n');
    };

    const buildDocPrompt = (maxTxTotal, maxMats) => `Eres el Redactor Técnico y Consultor Ejecutivo Senior de ProActur AI.
Tu misión es generar un documento formal, exhaustivo, completo, impecable y listo para entregar o imprimir en español.

CONFIGURACIÓN DEL DOCUMENTO:
- Tipo de documento: ${tpl.label}
- Norma / Estilo de formato solicitado: ${fmt.label}
${cleanCustomTitle ? `- Título solicitado: ${cleanCustomTitle}` : ''}
${cleanAudience ? `- Audiencia / Destinatario: ${cleanAudience}` : ''}
${cleanInstructions ? `- Instrucciones específicas de César:\n${cleanInstructions}` : ''}

ESTRUCTURA DEL TIPO DE DOCUMENTO:
${tpl.structure}

REGLAS DEL ESTILO DE FORMATO (${fmt.label}):
${fmt.rules}

FUENTES REALES DEL PROYECTO (${sorted.length} sesiones seleccionadas, ${uniqueMaterials.length} materiales/enlaces únicos):
${buildSourceBlock(maxTxTotal, maxMats)}

REGLAS CRÍTICAS DE EXCELENCIA:
1. FIDELIDAD TOTAL Y COBERTURA DEL 100%: Basa hechos, comandos, configuraciones, fórmulas, umbrales y acuerdos en las grabaciones y en TODOS los materiales de apoyo listados (PDFs, diapositivas y videos/enlaces de YouTube). No omitas ningún módulo ni ningún material del inventario; integra cada uno en su sección correspondiente citando "[Material de apoyo: Título]". Nunca inventes decisiones, comandos ni logs falsos.
2. PRECISIÓN TÉCNICA SIN RESÚMENES SUPERFICIALES: Conserva comandos CLI exactos, rutas de configuración, rangos numéricos (dBm, ms, VLANs, puertos, códigos SIP/IGMP/TR-069, etc.), tablas de atenuación y pasos completos en orden operativo.
3. CERO PREMISAS TÉCNICAS MEZCLADAS: Respeta siempre la arquitectura real de protocolos (por ejemplo, nunca mezcles SIP VoIP con IPTV multicast IGMP/IGMPv2, ni EPON con GPON).
4. AUDIO ASR ANTIGUO: Decodifica con rigor técnico transparente errores fonéticos de grabaciones viejas ("118 ringings" -> "180 Ringing", "RTD-PP" -> "RTCP", "IGF link" -> "IGMP Leave", "PicoLT" -> "OLT").
5. FORMATO MARKDOWN IMPECABLE: Usa encabezados #, ##, ###, tablas Markdown bien alineadas SIN líneas en blanco entre filas, bloques de código cercados para comandos CLI, citas > y viñetas limpias. Al final incluye una sección de Referencias con los enlaces reales de YouTube y documentos fuente.
6. ENTREGA DIRECTA: Devuelve ÚNICAMENTE el cuerpo completo del documento en Markdown, empezando por el encabezado # de título (sin saludos, sin notas introductorias y sin envolver todo el documento en un bloque de código).`;

    const fullPrompt = buildDocPrompt(200000, 80000);
    const compactPrompt = buildDocPrompt(18000, 9000);
    const fallbackMd = `# ${cleanCustomTitle || tpl.label}\n\nNo fue posible conectar con los modelos remotos para redactar el documento completo en este instante. Intenta nuevamente en unos segundos.`;
    const searchQuery = `${cleanCustomTitle} ${cleanInstructions} ${sorted.map(m => m.title).join(' ')}`.trim().slice(0, 140);

    const res = await this._runLongContextQuery(
      fullPrompt,
      fallbackMd,
      compactPrompt,
      {
        useGoogleSearch: Boolean(includeWebVerification),
        preferWebSearch: Boolean(includeWebVerification),
        webSearchQuery: searchQuery,
        returnMeta: true,
        timeBudgetMs,
        maxSingleCallTimeoutMs: Math.min(34000, Math.max(18000, timeBudgetMs - 10000)),
        maxOutputTokens: 24576,
        preferFrontier: true
      }
    );

    let finalMarkdown = String(res?.answer || fallbackMd).trim();
    if (finalMarkdown.startsWith('```') && finalMarkdown.endsWith('```')) {
      finalMarkdown = finalMarkdown.replace(/^```(?:markdown|md)?\s*/i, '').replace(/\s*```$/i, '').trim();
    }

    const headingMatch = finalMarkdown.match(/^#\s+(.+)$/m);
    const resolvedTitle = cleanCustomTitle
      || (headingMatch ? headingMatch[1].trim().slice(0, 140) : '')
      || `${tpl.label} (${fmt.label})`;

    return {
      title: resolvedTitle,
      docType: tplKey,
      docTypeLabel: tpl.label,
      formatStyle: resolvedFormatKey,
      formatStyleLabel: fmt.label,
      markdown: finalMarkdown,
      model: res?.model || null,
      provider: res?.provider || null,
      grounded: Boolean(res?.grounded),
      sources: Array.isArray(res?.sources) ? res.sources : [],
      coverageStats: {
        meetingsCount: sorted.length,
        materialsCount: uniqueMaterials.length,
        totalTranscriptChars,
        totalMaterialsChars
      },
      sourceMeetings: sorted.map(m => ({ id: m.id, title: m.title || 'Sesión', createdAt: m.createdAt || null })),
      generatedAt: new Date().toISOString()
    };
  }

  // --- GENERACIÓN EDITORIAL MULTI-PASO: 1) PLAN / ÍNDICE ---
  async planStructuredDocument({
    docType = 'executive_report',
    formatStyle = 'auto',
    customTitle = '',
    instructions = '',
    audience = '',
    meetings = [],
    timeBudgetMs = 28000
  } = {}) {
    const { tplKey, tpl, resolvedFormatKey, fmt } = this._getDocumentSpec(docType, formatStyle);
    const {
      sorted,
      uniqueMaterials,
      materialsInventory,
      totalTranscriptChars,
      totalMaterialsChars
    } = this._collectDocumentSources(meetings);

    const cleanInstructions = String(instructions || '').trim();
    const cleanCustomTitle = String(customTitle || '').trim();
    const cleanAudience = String(audience || '').trim();

    if (sorted.length === 0 && !cleanInstructions && !cleanCustomTitle) {
      throw new Error('Selecciona al menos una reunión fuente o escribe instrucciones para planificar el documento.');
    }

    const sessionsBrief = sorted.length > 0
      ? sorted.map((m, idx) => {
          const dInfo = this._formatMeetingDateCR(m.createdAt || m.date);
          const topics = Array.isArray(m.keyTopics) && m.keyTopics.length > 0 ? m.keyTopics.join(' | ') : '';
          const summary = String(m.summary || '').slice(0, 900);
          return `Sesión #${idx + 1}: "${m.title || 'Sesión'}" (${dInfo.formatted})\n${topics ? `Temas: ${topics}\n` : ''}${summary ? `Resumen: ${summary}` : ''}`;
        }).join('\n\n')
      : 'Sin sesiones vinculadas; basarse en las instrucciones del usuario.';

    const allMatIndexes = uniqueMaterials.map((_, idx) => idx + 1);

    const prompt = `Eres el Arquitecto de Documentación Técnica de ProActur AI.
Diseña el índice editorial estructurado (capítulos/secciones) para redactar un documento completo, profundo y de primer nivel en español sin condensar información.

CONFIGURACIÓN:
- Tipo de documento: ${tpl.label}
- Norma / Estilo: ${fmt.label}
${cleanCustomTitle ? `- Título solicitado: ${cleanCustomTitle}` : ''}
${cleanAudience ? `- Audiencia: ${cleanAudience}` : ''}
${cleanInstructions ? `- Instrucciones de César: ${cleanInstructions}` : ''}
- Estructura de referencia: ${tpl.structure}
- Reglas de estilo: ${fmt.rules}

SESIONES FUENTE (${sorted.length}):
${sessionsBrief}

${materialsInventory ? `INVENTARIO NUMERADO DE MATERIALES Y ENLACES (${uniqueMaterials.length} únicos):\n${materialsInventory}\n` : ''}
REGLAS DEL ÍNDICE:
1. Define entre 4 y 8 secciones ("sections") lógicas, secuenciales y bien delimitadas (ej. para manuales largos, un capítulo por bloque temático o arquitectura + capítulo final de checklist/referencia rápida).
2. Si hay materiales numerados del 1 al ${uniqueMaterials.length}, ASIGNA TODOS los números (1..${uniqueMaterials.length}) distribuidos en "targetMaterialIndexes" de las secciones correspondientes, sin dejar ningún material huérfano.
3. Si el tipo es "presentation_deck", divide en 4 a 6 bloques temáticos de diapositivas (ej. "Diapositivas 1–3: ...", "Diapositivas 4–6: ...").
4. Devuelve ÚNICAMENTE un objeto JSON válido (sin markdown ni texto extra) con esta estructura exacta:
{
  "title": "${cleanCustomTitle || 'Título profesional y específico del documento'}",
  "subtitle": "Subtítulo descriptivo breve (programa, ámbito o norma)",
  "intro": "Un párrafo ejecutivo sólido (3-5 líneas) presentando el propósito, alcance y fuentes cubiertas.",
  "sections": [
    {
      "id": "sec-1",
      "title": "Capítulo 1: Título claro del capítulo",
      "focus": "Lista concreta de protocolos, procedimientos, comandos CLI, tablas y temas que deben desarrollarse aquí.",
      "targetMaterialIndexes": [1],
      "includeChecklist": false
    }
  ]
}`;

    const res = await this._runLongContextQuery(
      prompt,
      '',
      prompt,
      {
        useGoogleSearch: false,
        returnMeta: true,
        timeBudgetMs,
        maxSingleCallTimeoutMs: Math.min(20000, Math.max(8000, timeBudgetMs - 4000)),
        maxOutputTokens: 4096,
        preferFrontier: true,
        responseMimeType: 'application/json'
      }
    );

    const parsed = this.cleanJsonResponse(res?.answer);
    const rawSections = parsed?.sections || parsed?.chapters || parsed?.capitulos || parsed?.secciones || parsed?.outline || [];
    let sections = Array.isArray(rawSections)
      ? rawSections
          .filter(s => s && typeof (s.title || s.titulo || s.name) === 'string' && String(s.title || s.titulo || s.name).trim())
          .slice(0, 8)
          .map((s, idx) => {
            const rawIdxs = s.targetMaterialIndexes || s.materials || s.materialIndexes || [];
            return {
              id: String(s.id || `sec-${idx + 1}`).trim(),
              title: String(s.title || s.titulo || s.name).replace(/^#+\s*/, '').trim(),
              focus: String(s.focus || s.description || s.enfoque || 'Desarrollo técnico detallado con evidencia, comandos, tablas y verificaciones.').trim(),
              targetMaterialIndexes: Array.isArray(rawIdxs)
                ? rawIdxs.map(n => Number(n)).filter(n => Number.isInteger(n) && n >= 1 && n <= uniqueMaterials.length)
                : [],
              includeChecklist: Boolean(s.includeChecklist)
            };
          })
      : [];

    const countTokenOverlap = (setA, setB) => {
      if (!setA || !setB || setA.size === 0 || setB.size === 0) return 0;
      let hits = 0;
      for (const tok of setA) if (setB.has(tok)) hits++;
      return hits;
    };

    // Garantizar que ningún material único quede sin asignar emparejando semánticamente por tokens
    if (sections.length > 0 && uniqueMaterials.length > 0) {
      const assigned = new Set(sections.flatMap(s => s.targetMaterialIndexes));
      const secTokenSets = sections.map(s => this.extractSignificantTokens(`${s.title} ${s.focus}`));
      allMatIndexes.forEach((idxNum) => {
        if (assigned.has(idxNum)) return;
        const mat = uniqueMaterials[idxNum - 1];
        const matTokens = this.extractSignificantTokens(`${mat?.title || ''} ${mat?.name || ''} ${mat?.summary || ''}`);
        let bestIdx = 0;
        let bestScore = -1;
        secTokenSets.forEach((sToks, sIdx) => {
          const score = countTokenOverlap(matTokens, sToks);
          if (score > bestScore) {
            bestScore = score;
            bestIdx = sIdx;
          }
        });
        sections[bestIdx].targetMaterialIndexes.push(idxNum);
      });
    }

    // Fallback determinista inteligente agrupado por PDF/tema si la IA no devolvió JSON válido
    if (sections.length === 0) {
      const matEntries = uniqueMaterials.map((mat, idx) => ({ mat, idx1: idx + 1 }));
      const primaries = matEntries.filter(x => String(x.mat?.kind || '').toLowerCase() !== 'youtube');
      const secondaries = matEntries.filter(x => String(x.mat?.kind || '').toLowerCase() === 'youtube');

      if (uniqueMaterials.length > 0 && ['technical_manual', 'study_guide', 'custom'].includes(tplKey) && primaries.length >= 2) {
        const primaryGroups = [];
        if (primaries.length <= 7) {
          primaries.forEach(p => primaryGroups.push([p]));
        } else {
          const groupCount = 7;
          const perGroup = Math.ceil(primaries.length / groupCount);
          for (let i = 0; i < primaries.length; i += perGroup) {
            primaryGroups.push(primaries.slice(i, i + perGroup));
          }
        }

        sections = primaryGroups.map((grp, i) => {
          const titles = grp.map(g => String(g.mat?.title || g.mat?.name || `Módulo ${i + 1}`).trim());
          return {
            id: `sec-${i + 1}`,
            title: `Capítulo ${i + 1}: ${titles.join(' + ')}`,
            focus: `Desarrollar íntegramente ${titles.join(' y ')} con arquitectura, procedimientos paso a paso, comandos CLI exactos, parámetros/umbrales numéricos y tabla de troubleshooting.`,
            targetMaterialIndexes: grp.map(g => g.idx1),
            includeChecklist: false
          };
        });

        // Emparejar videos de YouTube u otros enlaces al capítulo primario más afín por título/tokens
        const primaryTokenSets = sections.map(s => this.extractSignificantTokens(s.title));
        secondaries.forEach(secItem => {
          const secTokens = this.extractSignificantTokens(`${secItem.mat?.title || ''} ${secItem.mat?.summary || ''}`);
          let bestIdx = -1;
          let bestScore = 0;
          primaryTokenSets.forEach((pToks, pIdx) => {
            const score = countTokenOverlap(secTokens, pToks);
            if (score > bestScore) {
              bestScore = score;
              bestIdx = pIdx;
            }
          });
          if (bestIdx === -1) {
            // Si empata a 0, elegir el capítulo primario cuyo índice sea más cercano
            let minDist = Infinity;
            sections.forEach((secObj, sIdx) => {
              const dist = Math.min(...secObj.targetMaterialIndexes.map(pNum => Math.abs(pNum - secItem.idx1)));
              if (dist < minDist) {
                minDist = dist;
                bestIdx = sIdx;
              }
            });
            if (bestIdx === -1) bestIdx = 0;
          }
          sections[bestIdx].targetMaterialIndexes.push(secItem.idx1);
        });

        sections.push({
          id: `sec-${sections.length + 1}`,
          title: `Capítulo ${sections.length + 1}: Referencia Rápida, Checklist de Campo y Preguntas de Verificación`,
          focus: 'Tabla maestra consolidada de puertos, umbrales ópticos, protocolos y códigos críticos; checklist accionable de verificación en campo y banco de preguntas de repaso.',
          targetMaterialIndexes: [],
          includeChecklist: true
        });
      } else {
        const fallbackTitlesByType = {
          technical_manual: [
            'Capítulo 1: Objetivo, Alcance, Requisitos y Arquitectura',
            'Capítulo 2: Procedimientos de Configuración e Implementación Paso a Paso',
            'Capítulo 3: Optimización, Seguridad y Operación Avanzada',
            'Capítulo 4: Troubleshooting, Diagnóstico y Tablas de Fallas',
            'Capítulo 5: Referencia Rápida y Checklist de Verificación en Campo'
          ],
          study_guide: [
            '1. Mapa de Temas Clave y Fundamentos',
            '2. Desarrollo Técnico Consolidado — Módulo I',
            '3. Desarrollo Técnico Consolidado — Módulo II',
            '4. Tablas Comparativas, Umbrales y Errores Comunes',
            '5. Glosario Técnico y Banco de 10 Preguntas Tipo Examen'
          ],
          executive_report: [
            '1. Síntesis Ejecutiva y Contexto',
            '2. Hallazgos, Métricas Clave y Análisis Comparativo',
            '3. Decisiones Vinculantes y Riesgos Identificados',
            '4. Plan de Acción, Responsables y Próximos Pasos'
          ],
          diagnostic_report: [
            'I. Resumen del Escenario y Evidencia Observada',
            'II. Análisis de Causa Raíz por Capas',
            'III. Procedimiento de Validación y Aislamiento',
            'IV. Acciones Correctivas, Preventivas y Conclusiones'
          ]
        };
        const baseTitles = fallbackTitlesByType[tplKey] || fallbackTitlesByType.executive_report;
        const chunkSize = Math.max(1, Math.ceil(allMatIndexes.length / baseTitles.length));
        sections = baseTitles.map((t, idx) => ({
          id: `sec-${idx + 1}`,
          title: t,
          focus: cleanInstructions || 'Desarrollar íntegramente este apartado usando grabaciones y materiales adjuntos.',
          targetMaterialIndexes: allMatIndexes.slice(idx * chunkSize, (idx + 1) * chunkSize),
          includeChecklist: idx === baseTitles.length - 1
        }));
      }
    }

    const fallbackTitle = cleanCustomTitle
      || (sorted.length === 1 ? `${tpl.label}: ${sorted[0].title || 'Sesión'}` : `${tpl.label} — ${fmt.label}`);

    return {
      title: String(parsed?.title || fallbackTitle).replace(/^#+\s*/, '').trim(),
      subtitle: String(parsed?.subtitle || `${tpl.label} · ${fmt.label}`).trim(),
      intro: String(parsed?.intro || `Documento técnico consolidado bajo ${fmt.label} a partir de ${sorted.length} sesión(es) y ${uniqueMaterials.length} material(es) de apoyo.`).trim(),
      sections,
      docType: tplKey,
      docTypeLabel: tpl.label,
      formatStyle: resolvedFormatKey,
      formatStyleLabel: fmt.label,
      coverageStats: {
        meetingsCount: sorted.length,
        materialsCount: uniqueMaterials.length,
        totalTranscriptChars,
        totalMaterialsChars
      },
      sourceMeetings: sorted.map(m => ({ id: m.id, title: m.title || 'Sesión', createdAt: m.createdAt || null })),
      model: res?.model || null,
      provider: res?.provider || null
    };
  }

  // --- GENERACIÓN EDITORIAL MULTI-PASO: 2) REDACCIÓN PROFUNDA POR SECCIÓN ---
  async generateDocumentSection({
    docType = 'executive_report',
    formatStyle = 'auto',
    docTitle = '',
    section = {},
    outline = [],
    previousHeadings = [],
    instructions = '',
    audience = '',
    meetings = [],
    includeWebVerification = true,
    timeBudgetMs = 42000
  } = {}) {
    const cleanSecTitle = String(section?.title || '').replace(/^#+\s*/, '').trim();
    if (!cleanSecTitle) {
      throw new Error('Se requiere el título de la sección a redactar.');
    }

    const { tpl, fmt } = this._getDocumentSpec(docType, formatStyle);
    const { sorted, uniqueMaterials } = this._collectDocumentSources(meetings);

    const targetIdxs = Array.isArray(section?.targetMaterialIndexes)
      ? section.targetMaterialIndexes.map(n => Number(n)).filter(n => Number.isInteger(n) && n >= 1 && n <= uniqueMaterials.length)
      : [];
    const focusedMats = targetIdxs.length > 0
      ? targetIdxs.map(n => uniqueMaterials[n - 1]).filter(Boolean)
      : uniqueMaterials;

    const cleanInstructions = String(instructions || '').trim();
    const cleanAudience = String(audience || '').trim();
    const cleanFocus = String(section?.focus || '').trim();
    const sectionQuery = `${docTitle} ${cleanSecTitle} ${cleanFocus} ${cleanInstructions}`.trim();

    const outlineText = Array.isArray(outline) && outline.length > 0
      ? outline.map((s, idx) => `${idx + 1}. ${s.title || s}${String(s.title || s).trim() === cleanSecTitle ? '  <-- [ESTA SECCIÓN]' : ''}`).join('\n')
      : cleanSecTitle;

    const buildSectionSourceBlock = (maxTxTotal, maxMatsTotal) => {
      if (sorted.length === 0 && focusedMats.length === 0) {
        return 'Sin sesiones previas vinculadas; redacta esta sección con rigor técnico verificable.';
      }
      const perMeetingBudget = sorted.length > 0 ? Math.max(1500, Math.floor(maxTxTotal / sorted.length)) : 0;

      const sessionsBlock = sorted.map((m, idx) => {
        const dInfo = this._formatMeetingDateCR(m.createdAt || m.date);
        const cleanTx = this.collapseWhisperLoops(this.normalizeDomainTerminology((m.transcript || '').trim()));
        const txExcerpt = cleanTx
          ? (cleanTx.length > perMeetingBudget
              ? this.buildSmartTranscriptContext(cleanTx, sectionQuery, perMeetingBudget)
              : cleanTx)
          : '';
        const decisions = Array.isArray(m.keyDecisions) && m.keyDecisions.length > 0
          ? m.keyDecisions.map(d => `  - ${d}`).join('\n')
          : '';
        const tasks = Array.isArray(m.actionItems) && m.actionItems.length > 0
          ? m.actionItems.map(a => `  - ${a.task || a} [Resp: ${a.assignee || 'Por asignar'} | Plazo: ${a.deadline || 'Pendiente'}]`).join('\n')
          : '';

        return [
          `=== SESIÓN #${idx + 1}: "${m.title || 'Sesión'}" (${dInfo.formatted}) ===`,
          m.summary ? `Resumen: ${m.summary}` : '',
          decisions ? `Decisiones:\n${decisions}` : '',
          tasks ? `Tareas:\n${tasks}` : '',
          txExcerpt ? `Extracto focalizado de transcripción:\n"""\n${txExcerpt}\n"""` : ''
        ].filter(Boolean).join('\n');
      }).join('\n\n');

      const matsBlock = focusedMats.length > 0
        ? this._formatSupportMaterialsContext(focusedMats, maxMatsTotal, sectionQuery)
        : '';

      return [
        sessionsBlock,
        matsBlock ? `\n=== MATERIALES DE APOYO ASIGNADOS A ESTA SECCIÓN (${focusedMats.length}) ===\n${matsBlock}` : ''
      ].filter(Boolean).join('\n');
    };

    const prevNote = Array.isArray(previousHeadings) && previousHeadings.length > 0
      ? `Secciones ya redactadas anteriormente (NO repitas su contenido ni sus encabezados):\n- ${previousHeadings.slice(-8).join('\n- ')}`
      : '';

    const buildSectionPrompt = (maxTxTotal, maxMatsTotal) => `Eres el Redactor Técnico Senior de ProActur AI.
Estás redactando EXCLUSIVAMENTE una sección de un documento maestro de primer nivel en español.

DOCUMENTO MAESTRO: "${docTitle || tpl.label}"
- Tipo: ${tpl.label} | Norma: ${fmt.label}
${cleanAudience ? `- Audiencia: ${cleanAudience}` : ''}
${cleanInstructions ? `- Instrucciones generales de César: ${cleanInstructions}` : ''}

ÍNDICE COMPLETO DEL DOCUMENTO:
${outlineText}

${prevNote}

SECCIÓN QUE DEBES REDACTAR AHORA CON MÁXIMO DETALLE:
- Encabezado obligatorio de inicio: ## ${cleanSecTitle}
- Alcance y foco obligatorio: ${cleanFocus || 'Desarrollar exhaustivamente este módulo con procedimientos, umbrales, comandos y tablas.'}
${section?.includeChecklist ? '- Incluye al cierre de esta sección una subsección ### Checklist de Verificación con casillas "- [ ] ..." accionables.\n' : ''}
REGLAS DEL ESTILO (${fmt.label}):
${fmt.rules}

FUENTES FOCALIZADAS PARA ESTA SECCIÓN:
${buildSectionSourceBlock(maxTxTotal, maxMatsTotal)}

REGLAS CRÍTICAS DE CALIDAD EDITORIAL:
1. EXHAUSTIVIDAD TÉCNICA SIN ATALLOS: Desarrolla paso a paso con comandos CLI exactos en bloques \`\`\`bash / \`\`\`text, tablas Markdown bien alineadas SIN líneas en blanco entre filas, rutas de menús exactas, valores numéricos (dBm, puertos, códigos, fórmulas) y citas "[Material de apoyo: Título]". Nunca resumas superficialmente si hay datos concretos en las fuentes.
2. AVISOS NORMALIZADOS: Usa cajas de advertencia en formato blockquote cuando haya riesgos operativos o aclaraciones clave:
   - > **ADVERTENCIA:** ...
   - > **PRECAUCIÓN:** ...
   - > **NOTA:** ...
3. CERO REPETICIÓN Y CERO INVENCIONES: NO escribas el título principal (# ...), NO escribas tablas de contenidos ni saludos, y NO inventes comandos ni logs que no consten en las fuentes o verificación técnica oficial.
4. LIMPIEZA DE ASR Y PROTOCOLOS: Respeta la separación entre protocolos (SIP vs IGMPv2, EPON vs GPON) y corrige errores obvios de transcripción de voz.
5. SALIDA DIRECTA: Empieza tu respuesta EXACTAMENTE con la línea \`## ${cleanSecTitle}\` y usa \`###\` / \`####\` para sus subsecciones.`;

    const fullPrompt = buildSectionPrompt(90000, 48000);
    const compactPrompt = buildSectionPrompt(5500, 11000);
    const fallbackMd = `## ${cleanSecTitle}\n\n> **NOTA:** No fue posible completar la redacción remota de esta sección por saturación temporal del proveedor de IA. Puedes usar "Regenerar" o editar este bloque manualmente.`;

    const res = await this._runLongContextQuery(
      fullPrompt,
      fallbackMd,
      compactPrompt,
      {
        useGoogleSearch: Boolean(includeWebVerification),
        preferWebSearch: Boolean(includeWebVerification),
        webSearchQuery: sectionQuery.slice(0, 140),
        returnMeta: true,
        timeBudgetMs,
        maxSingleCallTimeoutMs: Math.min(30000, Math.max(16000, timeBudgetMs - 10000)),
        maxOutputTokens: 12288,
        preferFrontier: true
      }
    );

    let md = String(res?.answer || fallbackMd).trim();
    if (md.startsWith('```') && md.endsWith('```')) {
      md = md.replace(/^```(?:markdown|md)?\s*/i, '').replace(/\s*```$/i, '').trim();
    }
    // Asegurar que empiece limpiamente con ## Título (eliminando eventual # título maestro repetido)
    md = md.replace(/^#\s+[^\r\n]+\r?\n+/, '').trim();
    if (!/^##\s+/.test(md)) {
      md = `## ${cleanSecTitle}\n\n${md}`;
    }

    return {
      id: String(section?.id || ''),
      title: cleanSecTitle,
      markdown: md,
      model: res?.model || null,
      provider: res?.provider || null,
      grounded: Boolean(res?.grounded),
      sources: Array.isArray(res?.sources) ? res.sources : []
    };
  }

  // --- GENERACIÓN EDITORIAL MULTI-PASO: 3) AUDITORÍA TÉCNICA Y APÉNDICE DE FUENTES ---
  async auditStructuredDocument({
    docTitle = '',
    docType = 'executive_report',
    formatStyle = 'auto',
    markdown = '',
    meetings = [],
    timeBudgetMs = 34000
  } = {}) {
    const cleanMd = String(markdown || '').trim();
    if (!cleanMd) {
      throw new Error('Se requiere el borrador en Markdown para ejecutar la auditoría.');
    }

    const { tpl, fmt } = this._getDocumentSpec(docType, formatStyle);
    const { uniqueMaterials, materialsInventory } = this._collectDocumentSources(meetings);

    const buildAuditPrompt = (maxDraftChars) => {
      const draftSample = cleanMd.length > maxDraftChars
        ? `${cleanMd.slice(0, Math.floor(maxDraftChars * 0.6))}\n\n[... sección intermedia resumida para inspección ...]\n\n${cleanMd.slice(-Math.floor(maxDraftChars * 0.35))}`
        : cleanMd;

      return `Eres el Auditor Técnico y Editor en Jefe de ProActur AI.
Acabas de revisar el borrador completo de "${docTitle || tpl.label}" (${tpl.label} · ${fmt.label}).

Tu tarea NO es reescribir el documento entero: debes generar ÚNICAMENTE el apéndice final de cierre en Markdown con la trazabilidad real de fuentes y una auditoría técnica honesta y útil.

INVENTARIO REAL DE MATERIALES Y ENLACES DEL PROYECTO (${uniqueMaterials.length}):
${materialsInventory || 'No se adjuntaron materiales externos; el documento se basa en la transcripción/instrucciones.'}

BORRADOR GENERADO (${cleanMd.length} caracteres):
"""
${draftSample}
"""

ESTRUCTURA OBLIGATORIA DE TU RESPUESTA (devuelve SOLO estas secciones en Markdown):
## Apéndice A: Inventario de Fuentes y Enlaces de Referencia
- Incluye una tabla Markdown compacta con columnas: \`# | Tipo | Título del material | URL / Referencia | Estado de cobertura\` cubriendo todos los materiales del inventario con sus URLs reales (sin inventar URLs).

## Apéndice B: Auditoría Técnica y Verificación de Consistencia
- Revisa el borrador en busca de: comandos CLI incompletos o con rutas erróneas, años/estándares inconsistentes, posibles residuos fonéticos ASR no corregidos, mezcla indebida de protocolos o materiales del inventario faltantes.
- Presenta una tabla \`Sección / Elemento | Hallazgo detectado | Corrección o validación recomendada\` (si no hay fallos técnicos relevantes, indícalo claramente en una fila confirmando consistencia y cobertura).
- No agregues saludos ni bloques \`\`\`markdown envolviendo la respuesta.`;
    };

    const fullPrompt = buildAuditPrompt(110000);
    const compactPrompt = buildAuditPrompt(12000);

    const deterministicAppendix = [
      '## Apéndice A: Inventario de Fuentes y Enlaces de Referencia',
      uniqueMaterials.length > 0
        ? [
            '| # | Tipo | Título del material | URL / Referencia |',
            '| :-: | :-: | :--- | :--- |',
            ...uniqueMaterials.map((mat, i) => `| ${i + 1} | ${(mat.kind || 'material').toUpperCase()} | ${String(mat.title || mat.name || 'Sin título').replace(/\|/g, '/')} | ${mat.url ? `[${mat.url}](${mat.url})` : 'Archivo adjunto en sesión'} |`)
          ].join('\n')
        : 'Documento basado en las sesiones y notas seleccionadas en ProActur.'
    ].join('\n\n');

    const res = await this._runLongContextQuery(
      fullPrompt,
      deterministicAppendix,
      compactPrompt,
      {
        useGoogleSearch: false,
        returnMeta: true,
        timeBudgetMs,
        maxSingleCallTimeoutMs: Math.min(22000, Math.max(9000, timeBudgetMs - 6000)),
        maxOutputTokens: 4096
      }
    );

    let appendix = String(res?.answer || deterministicAppendix).trim();
    if (appendix.startsWith('```') && appendix.endsWith('```')) {
      appendix = appendix.replace(/^```(?:markdown|md)?\s*/i, '').replace(/\s*```$/i, '').trim();
    }

    return {
      appendixMarkdown: appendix,
      model: res?.model || null,
      provider: res?.provider || null,
      auditedAt: new Date().toISOString()
    };
  }

  async callGroq(prompt, systemPrompt = '', model = null, timeoutMs = 14000) {
    const key = config.GROQ_API_KEY;
    if (!key) throw new Error('GROQ_API_KEY no configurada');

    const targetModel = model || config.GROQ_CHAT_MODEL || 'openai/gpt-oss-120b';
    const messages = [];
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    messages.push({ role: 'user', content: prompt });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const reqBody = {
      model: targetModel,
      messages,
      temperature: 0.2
    };
    if (/qwen3\.8-27b/i.test(targetModel)) {
      reqBody.max_tokens = 3500;
    }

    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${key}`
        },
        body: JSON.stringify(reqBody),
        signal: controller.signal
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Groq API error (${res.status}): ${errText}`);
      }

      const data = await res.json();
      return data.choices?.[0]?.message?.content?.trim() || null;
    } finally {
      clearTimeout(timer);
    }
  }

  async callGeminiText(prompt, systemPrompt = '', model = null, options = {}) {
    const key = config.GEMINI_API_KEY;
    if (!key) throw new Error('GEMINI_API_KEY no configurada');

    const {
      useGoogleSearch = false,
      timeoutMs = 20000,
      returnMeta = false,
      maxOutputTokens = null,
      responseMimeType = null
    } = options;

    const targetModel = model || this.geminiModel || 'gemini-3.6-flash';
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${targetModel}:generateContent`;

    const contents = [];
    const fullText = systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt;
    contents.push({ parts: [{ text: fullText }] });

    const generationConfig = { temperature: 0.2 };
    if (Number.isFinite(maxOutputTokens) && maxOutputTokens > 0) {
      generationConfig.maxOutputTokens = maxOutputTokens;
    }
    if (responseMimeType && !useGoogleSearch) {
      generationConfig.responseMimeType = responseMimeType;
    }

    const body = {
      contents,
      generationConfig
    };
    if (useGoogleSearch) {
      body.tools = [{ google_search: {} }];
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': key
        },
        body: JSON.stringify(body),
        signal: controller.signal
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Gemini API error (${res.status}): ${errText}`);
      }

      const data = await res.json();
      const candidate = data.candidates?.[0];
      const text = (candidate?.content?.parts || [])
        .map(p => p?.text || '')
        .join('')
        .trim() || null;

      if (!returnMeta) return text;

      const groundingMeta = candidate?.groundingMetadata;
      const rawChunks = Array.isArray(groundingMeta?.groundingChunks) ? groundingMeta.groundingChunks : [];
      const seenUris = new Set();
      const sources = [];
      for (const chunk of rawChunks) {
        const uri = chunk?.web?.uri;
        if (!uri || seenUris.has(uri)) continue;
        seenUris.add(uri);
        sources.push({
          title: chunk.web.title || uri,
          uri
        });
        if (sources.length >= 5) break;
      }

      return {
        text,
        grounded: Boolean(sources.length > 0 || (Array.isArray(groundingMeta?.webSearchQueries) && groundingMeta.webSearchQueries.length > 0)),
        sources
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async callCerebras(prompt, systemPrompt = '', model = null, timeoutMs = 9500) {
    const key = config.CEREBRAS_API_KEY;
    if (!key) throw new Error('CEREBRAS_API_KEY no configurada');

    const targetModel = model || this.cerebrasModel || 'llama-3.3-70b';
    const messages = [];
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    messages.push({ role: 'user', content: prompt });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch('https://api.cerebras.ai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${key}`
        },
        body: JSON.stringify({
          model: targetModel,
          messages,
          temperature: 0.2
        }),
        signal: controller.signal
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Cerebras API error (${res.status}): ${errText}`);
      }

      const data = await res.json();
      return data.choices?.[0]?.message?.content?.trim() || null;
    } finally {
      clearTimeout(timer);
    }
  }

  async callOpenRouter(prompt, systemPrompt = '', model = null, timeoutMs = 15000) {
    const key = config.OPENROUTER_API_KEY;
    if (!key) throw new Error('OPENROUTER_API_KEY no configurada');

    const targetModel = model || config.OPENROUTER_MODEL || 'openrouter/free';
    const messages = [];
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    messages.push({ role: 'user', content: prompt });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${key}`,
          'HTTP-Referer': 'https://pro-actur.vercel.app',
          'X-Title': 'ProActur AI'
        },
        body: JSON.stringify({
          model: targetModel,
          messages,
          temperature: 0.2
        }),
        signal: controller.signal
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`OpenRouter API error (${res.status}): ${errText}`);
      }

      const data = await res.json();
      return data.choices?.[0]?.message?.content?.trim() || null;
    } finally {
      clearTimeout(timer);
    }
  }
}

module.exports = new AIService();
