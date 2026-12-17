const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const config = require('../config');

const aiService = require('../services/aiService');
const modelRegistryService = require('../services/modelRegistryService');
const notionService = require('../services/notionService');
const storageService = require('../services/storageService');
const { checkSupabaseStatus, keepAliveSupabase, getSupabaseClient } = require('../services/supabaseClient');
const eventService = require('../services/eventService');
const noteService = require('../services/noteService');
const financeService = require('../services/financeService');
const financeStatementService = require('../services/financeStatementService');
const taskService = require('../services/taskService');
const assistantService = require('../services/assistantService');
const edusService = require('../services/edusService');
const bankMailService = require('../services/bankMailService');
const dobyBrowserService = require('../services/dobyBrowserService');
const voiceService = require('../services/voiceService');

const router = express.Router();

// Configurar multer para subida de audio (seguro para serverless)
const uploadDir = process.env.VERCEL ? path.join('/tmp', 'uploads') : path.join(__dirname, '..', '..', 'uploads');
try {
  if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
  }
} catch (err) {
  // Manejo silencioso en filesystem de solo lectura
}

const storage = multer.memoryStorage();
const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 } // 50MB
});

// Health check ampliado con Supabase y estado de proveedores de IA
// Supabase Keep-Alive Endpoint para Vercel Cron, GitHub Actions y Heartbeat proactivo
router.get('/keep-alive', async (req, res) => {
  try {
    const result = await keepAliveSupabase();
    let mailSync = null;
    let modelSync = null;
    const isVercelCron = Boolean(
      req.headers['x-vercel-cron'] ||
      String(req.headers['user-agent'] || '').toLowerCase().includes('vercel-cron')
    );
    if (req.query.sync === '1' || isVercelCron) {
      try {
        await bankMailService.syncFromCloud();
        const cfg = bankMailService.getConfig();
        if (cfg.enabled && cfg.email && cfg.appPassword) {
          mailSync = await bankMailService.syncInbox();
        }
      } catch (e) {
        mailSync = { success: false, error: e.message };
      }
    }
    if (req.query.syncModels !== '0') {
      try {
        const snap = await modelRegistryService.getRegistrySnapshot();
        if (req.query.syncModels === '1' || snap.needsDailySync) {
          modelSync = await modelRegistryService.syncAndEvaluateRegistry({
            maxEvalModels: 8,
            timeBudgetMs: 22000
          });
        } else {
          modelSync = { skipped: true, lastSyncedAt: snap.lastSyncedAt };
        }
      } catch (e) {
        modelSync = { success: false, error: e.message };
      }
    }
    const statusCode = result.success || !result.configured ? 200 : 500;
    res.status(statusCode).json({
      status: result.success ? 'ok' : 'warning',
      timestamp: new Date().toISOString(),
      service: 'ProActur Supabase Keep-Alive',
      ...result,
      mailSync,
      modelSync
    });
  } catch (err) {
    res.status(500).json({
      status: 'error',
      message: err.message,
      timestamp: new Date().toISOString()
    });
  }
});

// Endpoint 24/7 para Vercel Cron o servicio Cron externo (ej. cron-job.org cada 5-15 min)
async function handleCronMailSync(req, res) {
  try {
    const configuredSecret = (config.CRON_SECRET || '').trim();
    if (configuredSecret) {
      const authHeader = req.headers.authorization || '';
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const provided = bearer || String(req.query.secret || '').trim();
      const hashA = crypto.createHash('sha256').update(provided).digest();
      const hashB = crypto.createHash('sha256').update(configuredSecret).digest();
      if (!provided || !crypto.timingSafeEqual(hashA, hashB)) {
        return res.status(401).json({ success: false, error: 'CRON_SECRET inválido' });
      }
    }
    await bankMailService.syncFromCloud();
    const cfg = bankMailService.getConfig();
    if (!cfg.enabled || !cfg.email || !cfg.appPassword) {
      return res.json({ success: true, skipped: true, reason: 'Sincronización de correo deshabilitada o sin configurar' });
    }
    const result = await bankMailService.syncInbox();
    return res.json({ timestamp: new Date().toISOString(), ...result });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
}

router.get('/cron/mail-sync', handleCronMailSync);
router.post('/cron/mail-sync', handleCronMailSync);

// Cron diario / manual de auto-descubrimiento y Canary Eval de modelos gratuitos
async function handleCronModelsSync(req, res) {
  try {
    const configuredSecret = (config.CRON_SECRET || '').trim();
    if (configuredSecret) {
      const authHeader = req.headers.authorization || '';
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const provided = bearer || String(req.query.secret || '').trim();
      const hashA = crypto.createHash('sha256').update(provided).digest();
      const hashB = crypto.createHash('sha256').update(configuredSecret).digest();
      if (!provided || !crypto.timingSafeEqual(hashA, hashB)) {
        return res.status(401).json({ success: false, error: 'CRON_SECRET inválido' });
      }
    }
    const result = await modelRegistryService.syncAndEvaluateRegistry({
      maxEvalModels: Number(req.query.maxEval) || 10,
      timeBudgetMs: 32000
    });
    return res.json({ timestamp: new Date().toISOString(), ...result });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
}

router.get('/cron/models-sync', handleCronModelsSync);
router.post('/cron/models-sync', handleCronModelsSync);

// Inspección y sincronización autenticada del Registro Dinámico de Modelos
router.get('/models/registry', async (req, res) => {
  try {
    const snapshot = await modelRegistryService.getRegistrySnapshot();
    res.json(snapshot);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/models/sync-registry', async (req, res) => {
  try {
    const maxEvalModels = Number(req.body?.maxEvalModels) || 10;
    const result = await modelRegistryService.syncAndEvaluateRegistry({
      maxEvalModels,
      timeBudgetMs: 32000
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/health', async (req, res) => {
  try {
    const supabaseStatus = await checkSupabaseStatus();
    const providers = (typeof aiService.getAvailableProviders === "function") ? aiService.getAvailableProviders() : ["gemini"];
    let registrySummary = null;
    try {
      const snap = await modelRegistryService.getRegistrySnapshot();
      registrySummary = {
        storageMode: snap.storageMode,
        activeCount: snap.activeCount,
        cooldownCount: snap.cooldownCount,
        disabledCount: snap.disabledCount,
        lastSyncedAt: snap.lastSyncedAt,
        topLive: snap.rankings.live_fast.slice(0, 2).map(m => `${m.provider}:${m.model}`),
        topDeep: snap.rankings.deep_analysis.slice(0, 2).map(m => `${m.provider}:${m.model}`)
      };
    } catch (_) {}

    res.json({
      status: 'ok',
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
      activeAiModel: aiService.geminiModel,
      aiProviders: providers,
      modelRegistry: registrySummary,
      supabase: supabaseStatus,
      hasNotionKey: Boolean(process.env.NOTION_API_KEY),
      hasNotionDb: Boolean(process.env.NOTION_DATABASE_ID)
    });
  } catch (err) {
    res.json({
      status: 'ok',
      degraded: true,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
      warning: err.message
    });
  }
});

// Obtener todas las reuniones
router.get('/meetings', async (req, res) => {
  try {
    const meetings = await storageService.getAllMeetings();
    res.json(meetings);
  } catch (err) {
    res.json({
      status: 'ok',
      degraded: true,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
      warning: err.message
    });
  }
});

// Listado de modelos ejecutivos de IA disponibles (100% gratuitos y verificados)
router.get('/meetings/executive-models', (req, res) => {
  try {
    const models = aiService.getExecutiveModels();
    res.json({ models, activeModel: aiService.geminiModel });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/meetings/models', (req, res) => {
  try {
    const models = aiService.getGeminiModels();
    res.json({ models, activeModel: aiService.geminiModel });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Obtener una reunión por ID
router.get('/meetings/:id', async (req, res) => {
  try {
    const meeting = await storageService.getMeetingById(req.params.id);
    if (!meeting) return res.status(404).json({ error: 'Reunión no encontrada' });
    res.json(meeting);
  } catch (err) {
    res.json({
      status: 'ok',
      degraded: true,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
      warning: err.message
    });
  }
});

// Actualizar campos o tareas de una reunión (PATCH)
router.patch('/meetings/:id', async (req, res) => {
  try {
    const { actionItems, title, summary, keyDecisions, keyTopics, proactiveAdvice, transcript, tags, sessionType } = req.body;
    const updated = await storageService.updateMeeting(req.params.id, {
      ...(actionItems !== undefined && { actionItems }),
      ...(title !== undefined && { title }),
      ...(summary !== undefined && { summary }),
      ...(keyDecisions !== undefined && { keyDecisions }),
      ...(keyTopics !== undefined && { keyTopics }),
      ...(proactiveAdvice !== undefined && { proactiveAdvice }),
      ...(transcript !== undefined && { transcript }),
      ...(tags !== undefined && { tags }),
      ...(sessionType !== undefined && { sessionType })
    });

    if (!updated) {
      return res.status(404).json({ error: 'Reunión no encontrada' });
    }

    res.json(updated);
  } catch (err) {
    console.error('[API] Error actualizando reunión:', err);
    res.status(500).json({ error: err.message });
  }
});

// Eliminar una reunión
router.delete('/meetings/:id', async (req, res) => {
  try {
    await storageService.deleteMeeting(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.json({
      status: 'ok',
      degraded: true,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
      warning: err.message
    });
  }
});

// Procesar reunión desde Audio (Micrófono o Archivo)

// Analizar fragmento de reunion en tiempo real (Live Meeting AI Copilot)
router.post('/meetings/live-analyze', upload.single('audio'), async (req, res) => {
  try {
    const { title, transcript, newTranscriptChunk, userNotes, previousContext, audioBase64, audioMimeType, language } = req.body;
    let prev = null;
    if (previousContext) {
      try { prev = typeof previousContext === 'string' ? JSON.parse(previousContext) : previousContext; } catch (_) {}
    }

    // Soportar audio vía multipart (req.file) O vía JSON base64
    let audioBuffer = req.file ? req.file.buffer : null;
    let mimeType = req.file ? req.file.mimetype : null;

    if (!audioBuffer && audioBase64) {
      try {
        audioBuffer = Buffer.from(audioBase64, 'base64');
        mimeType = audioMimeType || 'audio/webm';
      } catch (_) {}
    }

    if (!transcript && !newTranscriptChunk && !audioBuffer && (!userNotes || !userNotes.trim())) {
      return res.status(400).json({ error: 'Se requiere transcripción, fragmento de audio o notas escritas para analizar.' });
    }

    const liveAnalysis = await aiService.analyzeLiveMeeting({
      meetingTitle: title,
      transcript: transcript || '',
      newTranscriptChunk: newTranscriptChunk || '',
      audioBuffer,
      mimeType,
      userNotes: userNotes || "",
      previousContext: prev,
      language: language || 'auto'
    });

    res.json(liveAnalysis);
  } catch (err) {
    console.error('[Live Meeting AI] Error:', err);
    res.status(500).json({ error: err.message });
  }
});

// Checkpoint incremental en la nube mientras la reunión sigue grabando
router.post('/meetings/live-checkpoint', async (req, res) => {
  try {
    const data = req.body || {};
    if (!data.id) {
      return res.status(400).json({ error: 'Se requiere el id de sesión para guardar checkpoint.' });
    }

    const saved = await storageService.saveMeeting({
      id: data.id,
      title: (data.title && data.title.trim()) ? data.title.trim() : 'Sesión en Vivo (En curso)',
      summary: data.summary || 'Grabación en curso... acumulando transcripción y notas.',
      keyTopics: Array.isArray(data.keyTopics) ? data.keyTopics : [],
      keyDecisions: Array.isArray(data.keyDecisions) ? data.keyDecisions : [],
      actionItems: Array.isArray(data.actionItems) ? data.actionItems : [],
      proactiveAdvice: Array.isArray(data.proactiveAdvice) ? data.proactiveAdvice : [],
      transcript: data.transcript || '',
      tags: ['en-vivo'],
      source: 'live-meeting',
      createdAt: data.createdAt || new Date().toISOString()
    });

    res.json({ success: true, id: saved.id, updatedAt: new Date().toISOString(), transcriptLength: (saved.transcript || '').length });
  } catch (err) {
    console.error('[Live Checkpoint Error]:', err);
    res.status(500).json({ error: err.message });
  }
});

// Responder preguntas en vivo sobre la transcripción y notas acumuladas hasta el instante
router.post('/meetings/live-ask', async (req, res) => {
  try {
    const {
      question,
      meetingId,
      title,
      transcript,
      summary,
      keyTopics,
      keyDecisions,
      actionItems,
      proactiveAdvice,
      userNotes,
      history
    } = req.body || {};

    if (!question || !question.trim()) {
      return res.status(400).json({ error: 'Pregunta requerida' });
    }

    let finalTranscript = transcript || '';
    let finalSummary = summary || '';
    let finalTopics = keyTopics || [];
    let finalDecisions = keyDecisions || [];
    let finalActions = actionItems || [];
    let finalAdvice = proactiveAdvice || [];
    let finalTitle = title || 'Sesión en Vivo';

    // Si en el cliente faltara historial o hubiera refrescado, respaldar desde Supabase
    if (meetingId && (!finalTranscript || finalTranscript.length < 50)) {
      const stored = await storageService.getMeetingById(meetingId).catch(() => null);
      if (stored) {
        if ((stored.transcript || '').length > finalTranscript.length) finalTranscript = stored.transcript;
        if (!finalSummary && stored.summary) finalSummary = stored.summary;
        if ((!finalTopics || finalTopics.length === 0) && stored.keyTopics) finalTopics = stored.keyTopics;
        if ((!finalDecisions || finalDecisions.length === 0) && stored.keyDecisions) finalDecisions = stored.keyDecisions;
        if ((!finalActions || finalActions.length === 0) && stored.actionItems) finalActions = stored.actionItems;
        if ((!finalAdvice || finalAdvice.length === 0) && stored.proactiveAdvice) finalAdvice = stored.proactiveAdvice;
        if (stored.title) finalTitle = stored.title;
      }
    }

    const result = await aiService.askLiveSession({
      question,
      title: finalTitle,
      transcript: finalTranscript,
      summary: finalSummary,
      keyTopics: finalTopics,
      keyDecisions: finalDecisions,
      actionItems: finalActions,
      proactiveAdvice: finalAdvice,
      userNotes: userNotes || '',
      history: history || []
    });

    const answer = typeof result === 'string' ? result : result?.answer;
    res.json({
      question,
      answer,
      model: result?.model || null,
      provider: result?.provider || null,
      grounded: Boolean(result?.grounded),
      sources: Array.isArray(result?.sources) ? result.sources : [],
      transcriptLength: finalTranscript.length
    });
  } catch (err) {
    console.error('[Live Ask Error]:', err);
    res.status(500).json({ error: err.message });
  }
});

// Sincronizar automáticamente acuerdos/tareas extraídas hacia el gestor unificado de tareas
async function syncMeetingTasks(savedMeeting) {
  try {
    if (!savedMeeting || !Array.isArray(savedMeeting.actionItems) || savedMeeting.actionItems.length === 0) return;
    const existing = await taskService.getAllTasks().catch(() => []);
    const existingKeys = new Set(
      (existing || [])
        .filter(t => t.meetingId === savedMeeting.id || t.meeting_id === savedMeeting.id)
        .map(t => String(t.title || '').toLowerCase().trim())
    );

    for (const item of savedMeeting.actionItems) {
      const text = typeof item === 'string' ? item : (item.task || item.text || item.title || '');
      const cleanText = text.trim();
      if (cleanText && !existingKeys.has(cleanText.toLowerCase())) {
        existingKeys.add(cleanText.toLowerCase());
        await taskService.createTask({
          title: cleanText,
          priority: 'high',
          source: 'meeting',
          meetingId: savedMeeting.id
        }).catch(() => {});
      }
    }
  } catch (err) {
    console.warn('[TaskSync Warn]', err.message);
  }
}

// Finalizar y guardar reunion analizada en vivo (con titulación automática por IA)
router.post('/meetings/live-finalize', async (req, res) => {
  try {
    const meetingData = req.body;
    let finalTitle = meetingData.title;

    // Si el usuario no especificó un título manual claro, la IA lo genera a partir del contexto
    if (!finalTitle || aiService.isGenericTitle(finalTitle)) {
      if (meetingData.aiTitle && !aiService.isGenericTitle(meetingData.aiTitle)) {
        finalTitle = meetingData.aiTitle;
      } else {
        try {
          const generated = await aiService.generateExecutiveTitle({
            transcript: meetingData.transcript,
            summary: meetingData.summary,
            keyTopics: meetingData.keyTopics,
            userNotes: meetingData.userNotes
          });
          if (generated) finalTitle = generated;
        } catch (titleErr) {
          console.warn('[Live Finalize] Error generando título por IA:', titleErr.message);
        }
      }
    }

    if (!finalTitle || aiService.isGenericTitle(finalTitle)) {
      finalTitle = 'Reunión Ejecutiva ' + new Date().toLocaleDateString('es-ES');
    }

    // Si existía un checkpoint previo en nube con más transcripción, preservar la mayor longitud
    let finalTranscript = meetingData.transcript || '';
    if (meetingData.id) {
      const prev = await storageService.getMeetingById(meetingData.id).catch(() => null);
      if (prev && (prev.transcript || '').length > finalTranscript.length) {
        finalTranscript = prev.transcript;
      }
    }

    // DOBLE PASADA FINAL AUDITADA: síntesis profunda sobre la transcripción completa + auditor crítico multi-proveedor
    let finalSummary = meetingData.summary || 'Resumen de reunion analizada en vivo por ProActur AI';
    let finalTopics = meetingData.keyTopics || [];
    let finalDecisions = meetingData.keyDecisions || [];
    let finalActions = meetingData.actionItems || [];
    let finalAdvice = meetingData.proactiveAdvice || [];
    let qualityAudit = null;

    if (finalTranscript.trim().length >= 120 || (meetingData.userNotes || '').trim().length >= 50) {
      try {
        const refined = await aiService.auditAndRefineMeeting({
          draft: {
            title: finalTitle,
            summary: finalSummary,
            keyTopics: finalTopics,
            keyDecisions: finalDecisions,
            actionItems: finalActions,
            proactiveAdvice: finalAdvice
          },
          transcript: finalTranscript,
          userNotes: meetingData.userNotes || '',
          meetingTitle: finalTitle,
          timeBudgetMs: 26000
        });

        if (refined) {
          if (refined.summary && refined.summary.trim().length > 20) finalSummary = refined.summary.trim();
          if (Array.isArray(refined.keyTopics) && refined.keyTopics.length > 0) finalTopics = refined.keyTopics;
          if (Array.isArray(refined.keyDecisions) && refined.keyDecisions.length > 0) finalDecisions = refined.keyDecisions;
          if (Array.isArray(refined.actionItems) && refined.actionItems.length > 0) finalActions = refined.actionItems;
          if (Array.isArray(refined.proactiveAdvice) && refined.proactiveAdvice.length > 0) finalAdvice = refined.proactiveAdvice;
          if (refined.title && !aiService.isGenericTitle(refined.title) && (!meetingData.title || aiService.isGenericTitle(meetingData.title))) {
            finalTitle = refined.title.trim();
          }
          qualityAudit = refined.qualityAudit || null;
        }
      } catch (auditErr) {
        console.warn('[Live Finalize Audit Warn]:', auditErr.message);
      }
    }

    const finalTags = ['finalizada'];
    if (qualityAudit?.audited) {
      finalTags.push('auditada-ia');
    }

    const detectedType = aiService.classifySessionType({
      title: finalTitle,
      summary: finalSummary,
      keyTopics: finalTopics,
      transcript: finalTranscript,
      tags: finalTags
    });

    const saved = await storageService.saveMeeting({
      ...(meetingData.id ? { id: meetingData.id } : {}),
      title: finalTitle,
      summary: finalSummary,
      keyTopics: finalTopics,
      keyDecisions: finalDecisions,
      actionItems: finalActions,
      proactiveAdvice: finalAdvice,
      transcript: finalTranscript,
      tags: finalTags,
      sessionType: detectedType,
      ...(qualityAudit ? { qualityAudit } : {}),
      source: 'live-meeting',
      createdAt: meetingData.createdAt || new Date().toISOString()
    });

    await syncMeetingTasks(saved);

    res.json({
      ...saved,
      ...(qualityAudit ? { qualityAudit } : {})
    });
  } catch (err) {
    console.error('[Live Meeting Finalize] Error:', err);
    res.status(500).json({ error: err.message });
  }
});

// Procesar audio de reunión (con titulación contextual por IA)
router.post('/meetings/process-audio', upload.single('audio'), async (req, res) => {
  try {
    const { audioBase64, audioMimeType } = req.body || {};

    // Soportar audio vía multipart (req.file) O vía JSON base64
    let audioBuffer = req.file ? req.file.buffer : null;
    let mimeType = req.file ? (req.file.mimetype || 'audio/webm') : null;

    if (!audioBuffer && audioBase64) {
      try {
        audioBuffer = Buffer.from(audioBase64, 'base64');
        mimeType = audioMimeType || 'audio/webm';
      } catch (_) {}
    }

    if (!audioBuffer) {
      return res.status(400).json({ error: 'No se envió ningún archivo de audio.' });
    }

    const rawTitle = req.body.title;
    const meetingTitle = (rawTitle && !aiService.isGenericTitle(rawTitle)) ? rawTitle : null;

    console.log(`[ProActur AI] Procesando audio de reunión: ${audioBuffer.length} bytes (${mimeType})`);

    const result = await aiService.processMeeting({
      audioBuffer,
      mimeType,
      meetingTitle,
      language: req.body?.language || 'auto'
    });

    // Si no había título explícito o el resultado no trajo uno, generamos uno ejecutivo a partir del contexto
    let finalTitle = result.title || meetingTitle;
    if (!finalTitle || aiService.isGenericTitle(finalTitle)) {
      try {
        const generated = await aiService.generateExecutiveTitle({
          summary: result.summary,
          keyTopics: result.keyTopics,
          transcript: result.transcript
        });
        if (generated) finalTitle = generated;
      } catch (_) {}
    }

    if (!finalTitle) {
      finalTitle = 'Reunión Grabada ' + new Date().toLocaleDateString('es-ES');
    }

    // Guardar la reunión analizada en Supabase y local
    const saved = await storageService.saveMeeting({
      ...result,
      title: finalTitle,
      sessionType: aiService.classifySessionType({ ...result, title: finalTitle }),
      source: 'audio',
      audioSize: req.file ? req.file.size : (audioBuffer ? audioBuffer.length : 0)
    });

    await syncMeetingTasks(saved);

    res.json(saved);
  } catch (err) {
    console.error('[ProActur AI] Error procesando audio:', err);
    res.status(500).json({ error: err.message });
  }
});

// Procesar reunión desde Texto / Minuta previa (con titulación contextual por IA)
router.post('/meetings/process-text', async (req, res) => {
  try {
    const { rawText, title } = req.body;
    if (!rawText || !rawText.trim()) {
      return res.status(400).json({ error: 'El texto o notas de la reunión están vacíos.' });
    }

    const rawTitle = title;
    const meetingTitle = (rawTitle && !aiService.isGenericTitle(rawTitle)) ? rawTitle : null;

    console.log(`[ProActur AI] Analizando notas de reunión con IA...`);

    const result = await aiService.processMeeting({
      rawText,
      meetingTitle
    });

    let finalTitle = result.title || meetingTitle;
    if (!finalTitle || aiService.isGenericTitle(finalTitle)) {
      try {
        const generated = await aiService.generateExecutiveTitle({
          summary: result.summary,
          keyTopics: result.keyTopics,
          transcript: rawText
        });
        if (generated) finalTitle = generated;
      } catch (_) {}
    }

    if (!finalTitle) {
      finalTitle = 'Minuta de Trabajo ' + new Date().toLocaleDateString('es-ES');
    }

    const saved = await storageService.saveMeeting({
      ...result,
      title: finalTitle,
      sessionType: aiService.classifySessionType({ ...result, title: finalTitle }),
      source: 'text'
    });

    await syncMeetingTasks(saved);

    res.json(saved);
  } catch (err) {
    console.error('[ProActur AI] Error procesando texto:', err);
    res.status(500).json({ error: err.message });
  }
});

// FUSIONAR Y SINTETIZAR MÚLTIPLES SESIONES (CAPACITACIONES / SERIES) CON IA
router.post('/meetings/merge', async (req, res) => {
  try {
    const { meetingIds, directive } = req.body || {};
    if (!Array.isArray(meetingIds) || meetingIds.length < 2) {
      return res.status(400).json({ error: 'Se requieren al menos 2 reuniones para realizar la fusión.' });
    }

    const allMeetings = await storageService.getAllMeetings();
    const meetingsToMerge = allMeetings.filter(m => meetingIds.includes(m.id));

    if (meetingsToMerge.length < 2) {
      return res.status(404).json({ error: 'No se encontraron las reuniones seleccionadas para fusionar.' });
    }

    console.log(`[ProActur AI] Fusionando ${meetingsToMerge.length} sesiones con IA...`);

    const mergedData = await aiService.mergeMeetings({
      meetings: meetingsToMerge,
      directive: directive || ''
    });

    const saved = await storageService.saveMeeting({
      ...mergedData,
      source: 'merged-series',
      createdAt: new Date().toISOString()
    });

    await syncMeetingTasks(saved);

    res.json(saved);
  } catch (err) {
    console.error('[Meeting Merge Error]:', err);
    res.status(500).json({ error: err.message });
  }
});

// Sincronizar reunión con Notion
router.post('/meetings/:id/sync-notion', async (req, res) => {
  try {
    const meeting = await storageService.getMeetingById(req.params.id);
    if (!meeting) {
      return res.status(404).json({ error: 'Reunión no encontrada' });
    }

    const { apiKey, databaseId } = req.body || {};

    const syncResult = await notionService.syncMeetingToNotion(meeting, {
      apiKey,
      databaseId
    });

    const updated = await storageService.updateMeeting(meeting.id, {
      notionSync: {
        syncedAt: new Date().toISOString(),
        pageId: syncResult.id,
        url: syncResult.url
      }
    });

    res.json({
      success: true,
      url: syncResult.url,
      meeting: updated
    });
  } catch (err) {
    console.error('[ProActur AI] Error sincronizando con Notion:', err);
    res.status(500).json({ error: err.message });
  }
});

// Probar conexión con Notion
router.post('/notion/test', async (req, res) => {
  try {
    const { apiKey, databaseId } = req.body;
    const result = await notionService.testConnection(apiKey, databaseId);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Consulta al Segundo Cerebro (Cross-meeting & Notebook Chat)
router.post('/second-brain/ask', async (req, res) => {
  const reqStartedAt = Date.now();
  try {
    const { question, history } = req.body;
    if (!question || !question.trim()) {
      return res.status(400).json({ error: 'Pregunta requerida' });
    }

    const allMeetings = await storageService.getAllMeetings();
    let allNotes = [];
    try {
      allNotes = await noteService.getAllNotes();
    } catch (e) {
      console.warn('[SecondBrain] Error cargando notas para contexto:', e.message);
    }

    const remainingBudgetMs = Math.max(12000, 44000 - (Date.now() - reqStartedAt));
    const result = await aiService.askSecondBrain(question, allMeetings, allNotes, {
      history: Array.isArray(history) ? history : [],
      returnMeta: true,
      persona: 'second_brain',
      timeBudgetMs: remainingBudgetMs
    });
    const answer = typeof result === 'string' ? result : result?.answer;

    res.json({
      question,
      answer,
      model: result?.model || null,
      provider: result?.provider || null,
      grounded: Boolean(result?.grounded),
      sources: Array.isArray(result?.sources) ? result.sources : [],
      totalMeetingsAnalyzed: allMeetings.length,
      transcriptsAnalyzed: result?.transcriptsAnalyzed || 0,
      transcriptCharsAnalyzed: result?.transcriptCharsAnalyzed || 0,
      totalNotesAnalyzed: allNotes.length
    });
  } catch (err) {
    console.error('[ProActur AI] Error en Second Brain:', err);
    res.status(500).json({ error: err.message });
  }
});


// ==========================================
// EVENTOS / AGENDA
// ==========================================

router.get('/events', async (req, res) => {
  try {
    const { month, year } = req.query;
    const events = await eventService.getAllEvents(
      month ? parseInt(month) : undefined,
      year ? parseInt(year) : undefined
    );
    res.json(events);
  } catch (err) {
    res.json({
      status: 'ok',
      degraded: true,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
      warning: err.message
    });
  }
});

router.get('/events/:id', async (req, res) => {
  try {
    const event = await eventService.getEventById(req.params.id);
    if (!event) return res.status(404).json({ error: 'Evento no encontrado' });
    res.json(event);
  } catch (err) {
    res.json({
      status: 'ok',
      degraded: true,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
      warning: err.message
    });
  }
});

router.post('/events', async (req, res) => {
  try {
    const event = await eventService.createEvent(req.body);
    res.status(201).json(event);
  } catch (err) {
    res.json({
      status: 'ok',
      degraded: true,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
      warning: err.message
    });
  }
});

router.patch('/events/:id', async (req, res) => {
  try {
    const updated = await eventService.updateEvent(req.params.id, req.body);
    if (!updated) return res.status(404).json({ error: 'Evento no encontrado' });
    res.json(updated);
  } catch (err) {
    res.json({
      status: 'ok',
      degraded: true,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
      warning: err.message
    });
  }
});

router.delete('/events/:id', async (req, res) => {
  try {
    await eventService.deleteEvent(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.json({
      status: 'ok',
      degraded: true,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
      warning: err.message
    });
  }
});

router.post('/events/:id/link', async (req, res) => {
  try {
    const { meetingId } = req.body;
    const updated = await eventService.linkMeeting(req.params.id, meetingId);
    if (!updated) return res.status(404).json({ error: 'Evento no encontrado' });
    res.json(updated);
  } catch (err) {
    res.json({
      status: 'ok',
      degraded: true,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
      warning: err.message
    });
  }
});

// ==========================================
// NOTAS / LIBRETA
// ==========================================

router.get('/notes', async (req, res) => {
  try {
    const { filter, search } = req.query;
    const filters = {};
    if (filter === 'favorite') filters.favorite = true;
    if (filter === 'meeting') filters.meetingLinked = true;
    if (search) filters.search = search;
    const notes = await noteService.getAllNotes(filters);
    res.json(notes);
  } catch (err) {
    res.json({
      status: 'ok',
      degraded: true,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
      warning: err.message
    });
  }
});

router.get('/notes/:id', async (req, res) => {
  try {
    const note = await noteService.getNoteById(req.params.id);
    if (!note) return res.status(404).json({ error: 'Nota no encontrada' });
    res.json(note);
  } catch (err) {
    res.json({
      status: 'ok',
      degraded: true,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
      warning: err.message
    });
  }
});

router.post('/notes', async (req, res) => {
  try {
    const note = await noteService.createNote(req.body);
    res.status(201).json(note);
  } catch (err) {
    res.json({
      status: 'ok',
      degraded: true,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
      warning: err.message
    });
  }
});

router.patch('/notes/:id', async (req, res) => {
  try {
    const updated = await noteService.updateNote(req.params.id, req.body);
    if (!updated) return res.status(404).json({ error: 'Nota no encontrada' });
    res.json(updated);
  } catch (err) {
    res.json({
      status: 'ok',
      degraded: true,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
      warning: err.message
    });
  }
});

router.delete('/notes/:id', async (req, res) => {
  try {
    await noteService.deleteNote(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.json({
      status: 'ok',
      degraded: true,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
      warning: err.message
    });
  }
});

router.patch('/notes/:id/favorite', async (req, res) => {
  try {
    const updated = await noteService.toggleFavorite(req.params.id);
    if (!updated) return res.status(404).json({ error: 'Nota no encontrada' });
    res.json(updated);
  } catch (err) {
    res.json({
      status: 'ok',
      degraded: true,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
      warning: err.message
    });
  }
});


// Preguntar a la IA sobre una reunión específica
router.post('/meetings/:id/ask', async (req, res) => {
  const reqStartedAt = Date.now();
  try {
    const { question, meetingData, history } = req.body;
    if (!question || !question.trim()) {
      return res.status(400).json({ error: 'Pregunta requerida' });
    }

    let meeting = meetingData;
    if (!meeting || !meeting.title) {
      meeting = await storageService.getMeetingById(req.params.id);
    }

    if (!meeting) {
      return res.status(404).json({ error: 'Reunión no encontrada' });
    }

    const allMeetings = await storageService.getAllMeetings().catch(() => []);
    const remainingBudgetMs = Math.max(12000, 44000 - (Date.now() - reqStartedAt));
    const result = await aiService.askMeeting(question, meeting, history || [], allMeetings, {
      timeBudgetMs: remainingBudgetMs
    });
    const answer = typeof result === 'string' ? result : result?.answer;
    res.json({
      question,
      answer,
      model: result?.model || null,
      provider: result?.provider || null,
      grounded: Boolean(result?.grounded),
      sources: Array.isArray(result?.sources) ? result.sources : [],
      meetingId: req.params.id,
      meetingTitle: meeting.title
    });
  } catch (err) {
    console.error('[Meeting Ask Error]:', err);
    res.status(500).json({ error: err.message });
  }
});

// 3ª comprobación forense + limpieza ASR + grounding web para grabaciones previas o críticas
router.post('/meetings/:id/reaudit', async (req, res) => {
  try {
    const meeting = await storageService.getMeetingById(req.params.id);
    if (!meeting) {
      return res.status(404).json({ error: 'Reunión no encontrada' });
    }

    const { meetingPatch, report } = await aiService.tripleVerifyMeeting(meeting, {
      timeBudgetMs: 46000
    });

    const updated = await storageService.updateMeeting(meeting.id, meetingPatch);
    res.json({
      success: true,
      meeting: updated || { ...meeting, ...meetingPatch },
      report
    });
  } catch (err) {
    console.error('[Meeting Triple Reaudit Error]:', err);
    res.status(500).json({ error: err.message });
  }
});

const TEMP_MATERIAL_BUCKET = 'proactur-temp-materials';
let tempBucketReady = false;

async function ensureTempMaterialBucket(supabase) {
  if (!supabase || tempBucketReady) return;
  const { error } = await supabase.storage.createBucket(TEMP_MATERIAL_BUCKET, {
    public: false,
    fileSizeLimit: 55 * 1024 * 1024
  });
  if (!error || /already\s*exists|duplicate|409/i.test(String(error.message || error.statusCode || ''))) {
    tempBucketReady = true;
  } else {
    throw new Error(error.message || 'No se pudo inicializar bucket temporal en Supabase.');
  }
}

// Iniciar subida para PDFs/videos grandes (hasta 55 MB): Gemini directo (8 MiB), Supabase Signed PUT o fallback /tmp
router.post('/meetings/:id/materials/upload-start', async (req, res) => {
  try {
    const meeting = await storageService.getMeetingById(req.params.id);
    if (!meeting) {
      return res.status(404).json({ error: 'Reunión no encontrada' });
    }
    const { fileName, mimeType, sizeBytes } = req.body || {};
    const numSize = Number(sizeBytes) || 0;
    if (numSize <= 0 || numSize > 55 * 1024 * 1024) {
      return res.status(400).json({ error: 'El tamaño del archivo debe ser mayor a 0 y máximo 55 MB.' });
    }

    const uploadId = `up_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    let uploadUrl = null;
    let chunkGranularity = 8388608;
    try {
      const geminiInit = await aiService.initGeminiResumableUpload({
        fileName: fileName || 'material',
        mimeType: mimeType || 'application/pdf',
        sizeBytes: numSize,
        origin: req.headers.origin || ''
      });
      uploadUrl = geminiInit.uploadUrl || null;
      chunkGranularity = geminiInit.chunkGranularity || 8388608;
    } catch (geminiErr) {
      console.warn('[Material Upload Start - Gemini Init Warning]:', geminiErr.message);
    }

    let supabaseSignedUpload = null;
    try {
      const supabase = getSupabaseClient();
      if (supabase) {
        await ensureTempMaterialBucket(supabase);
        const safeName = String(fileName || 'material').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'material';
        const tempPath = `uploads/${meeting.id}/${uploadId}_${safeName}`;
        const { data: signedData, error: signedErr } = await supabase.storage
          .from(TEMP_MATERIAL_BUCKET)
          .createSignedUploadUrl(tempPath);
        if (!signedErr && signedData?.signedUrl) {
          supabaseSignedUpload = {
            signedUrl: signedData.signedUrl,
            path: tempPath,
            token: signedData.token || null
          };
        }
      }
    } catch (sbErr) {
      console.warn('[Material Upload Start - Supabase Signed URL Warning]:', sbErr.message);
    }

    res.json({ success: true, uploadId, uploadUrl, chunkGranularity, supabaseSignedUpload });
  } catch (err) {
    console.error('[Material Upload Start Error]:', err);
    res.status(500).json({ error: err.message });
  }
});

// Respaldo: ensamblar bloques <=3 MB en /tmp y enviar a Gemini Files API en un solo POST raw (sin restricción de 8 MiB)
router.post('/meetings/:id/materials/upload-chunk', upload.single('chunk'), async (req, res) => {
  try {
    const chunkBuffer = req.file?.buffer;
    const uploadId = String(req.body?.uploadId || '').trim();
    const offset = Number(req.body?.offset) || 0;
    const isFinal = req.body?.isFinal === 'true' || req.body?.isFinal === true;
    const fileName = String(req.body?.fileName || 'material').trim() || 'material';
    const mimeType = String(req.body?.mimeType || 'application/pdf').trim() || 'application/pdf';

    if (!chunkBuffer || !/^up_[a-zA-Z0-9_]+$/.test(uploadId)) {
      return res.status(400).json({ error: 'Se requiere chunk y uploadId válido.' });
    }

    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }
    const tmpPath = path.join(uploadDir, `${uploadId}.bin`);

    if (offset === 0) {
      fs.writeFileSync(tmpPath, chunkBuffer);
    } else {
      if (!fs.existsSync(tmpPath) || fs.statSync(tmpPath).size !== offset) {
        return res.status(409).json({
          error: 'La instancia del servidor cambió durante la subida. Reintenta subir el archivo.',
          retryable: true
        });
      }
      fs.appendFileSync(tmpPath, chunkBuffer);
    }

    if (!isFinal) {
      return res.json({ ok: true, nextOffset: offset + chunkBuffer.length });
    }

    let fullBuffer;
    try {
      fullBuffer = fs.readFileSync(tmpPath);
    } finally {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch (_) {}
    }

    let fallbackText = '';
    if (mimeType === 'application/pdf' || /\.pdf$/i.test(fileName)) {
      try {
        fallbackText = aiService._extractPdfTextFallback(fullBuffer).slice(0, 35000);
      } catch (_) {}
    }

    const uploaded = await aiService._uploadBufferToGeminiFiles(fullBuffer, mimeType, fileName, 32000);
    res.json({ ok: true, file: uploaded, fallbackText });
  } catch (err) {
    console.error('[Material Upload Chunk Error]:', err);
    res.status(500).json({ error: err.message });
  }
});

// Paso intermedio: mover archivo grande desde Supabase Storage a Gemini Files API (su propio presupuesto de 60s)
router.post('/meetings/:id/materials/stage-gemini', async (req, res) => {
  const tempStoragePath = req.body?.tempStoragePath ? String(req.body.tempStoragePath).trim() : '';
  try {
    const meeting = await storageService.getMeetingById(req.params.id);
    if (!meeting) {
      return res.status(404).json({ error: 'Reunión no encontrada' });
    }
    if (!tempStoragePath || !tempStoragePath.startsWith(`uploads/${meeting.id}/`) || tempStoragePath.includes('..')) {
      return res.status(400).json({ error: 'Ruta de archivo temporal inválida.' });
    }

    const supabase = getSupabaseClient();
    if (!supabase) {
      return res.status(500).json({ error: 'Supabase no disponible para recuperar el archivo temporal.' });
    }

    const { data: blob, error: dlErr } = await supabase.storage
      .from(TEMP_MATERIAL_BUCKET)
      .download(tempStoragePath);
    if (dlErr || !blob) {
      throw new Error(dlErr?.message || 'No se pudo descargar el archivo temporal desde Storage.');
    }

    const fileBuffer = Buffer.from(await blob.arrayBuffer());
    const safeName = String(req.body?.fileName || 'material').trim() || 'material';
    const safeMime = String(req.body?.mimeType || 'application/pdf').trim() || 'application/pdf';

    let fallbackText = '';
    if (safeMime === 'application/pdf' || /\.pdf$/i.test(safeName)) {
      try {
        fallbackText = aiService._extractPdfTextFallback(fileBuffer).slice(0, 35000);
      } catch (_) {}
    }

    const uploaded = await aiService._uploadBufferToGeminiFiles(fileBuffer, safeMime, safeName, 36000);
    res.json({ ok: true, file: uploaded, fallbackText });
  } catch (err) {
    console.error('[Material Stage Gemini Error]:', err);
    res.status(500).json({ error: err.message });
  } finally {
    if (tempStoragePath) {
      const sb = getSupabaseClient();
      sb?.storage?.from(TEMP_MATERIAL_BUCKET).remove([tempStoragePath]).catch(() => {});
    }
  }
});

// Adjuntar y analizar visualmente PDF, imagen, documento, enlace web o video de YouTube como material de apoyo
router.post('/meetings/:id/materials', upload.single('file'), async (req, res) => {
  const reqStartedAt = Date.now();
  const tempStoragePath = req.body?.tempStoragePath ? String(req.body.tempStoragePath).trim() : '';
  try {
    const meeting = await storageService.getMeetingById(req.params.id);
    if (!meeting) {
      return res.status(404).json({ error: 'Reunión no encontrada' });
    }

    const rawUrl = req.body?.url ? String(req.body.url).trim() : '';
    const geminiFileUri = req.body?.geminiFileUri ? String(req.body.geminiFileUri).trim() : '';
    const geminiFileName = req.body?.geminiFileName ? String(req.body.geminiFileName).trim() : '';
    let fileBuffer = req.file?.buffer || null;

    if (!fileBuffer && !rawUrl && !geminiFileUri && !tempStoragePath) {
      return res.status(400).json({ error: 'Adjunta un archivo (PDF, video, imagen, texto) o envía un enlace / video de YouTube.' });
    }

    if (!fileBuffer && !geminiFileUri && tempStoragePath) {
      if (!tempStoragePath.startsWith(`uploads/${meeting.id}/`) || tempStoragePath.includes('..')) {
        return res.status(400).json({ error: 'Ruta de archivo temporal inválida.' });
      }
      const supabase = getSupabaseClient();
      if (!supabase) {
        return res.status(500).json({ error: 'Supabase no disponible para recuperar el archivo temporal.' });
      }
      const { data: blob, error: dlErr } = await supabase.storage
        .from(TEMP_MATERIAL_BUCKET)
        .download(tempStoragePath);
      if (dlErr || !blob) {
        throw new Error(dlErr?.message || 'No se pudo descargar el archivo temporal desde Storage.');
      }
      fileBuffer = Buffer.from(await blob.arrayBuffer());
    }

    const rawT = String(meeting.transcript || '').trim();
    const transcriptSample = rawT.length > 3600
      ? `${rawT.slice(0, 1200)}\n...\n${rawT.slice(Math.floor(rawT.length / 2) - 600, Math.floor(rawT.length / 2) + 600)}\n...\n${rawT.slice(-1200)}`
      : rawT;

    const fallbackText = req.body?.fallbackText ? String(req.body.fallbackText).slice(0, 35000) : '';

    const material = await aiService.analyzeSupportMaterial({
      fileBuffer,
      mimeType: req.file?.mimetype || req.body?.mimeType || null,
      fileName: req.file?.originalname || req.body?.fileName || req.body?.title || null,
      url: rawUrl || null,
      userNote: req.body?.note || '',
      geminiFileUri: geminiFileUri || null,
      geminiFileName: geminiFileName || null,
      sizeBytes: Number(req.body?.sizeBytes) || (fileBuffer ? fileBuffer.length : 0),
      fallbackText,
      deadlineMs: reqStartedAt + 45000,
      meetingContext: {
        title: meeting.title,
        summary: meeting.summary,
        keyTopics: meeting.keyTopics,
        transcriptSample
      }
    });

    const existingMaterials = Array.isArray(meeting.supportMaterials) ? meeting.supportMaterials : [];
    const nextMaterials = [...existingMaterials, material].slice(-12);

    const existingTags = Array.isArray(meeting.tags) ? meeting.tags : [];
    const tagSet = new Set(existingTags);
    tagSet.add('material-visual');
    if (material.kind === 'youtube') tagSet.add('video-youtube');
    if (material.kind === 'video') tagSet.add('video-analizado');

    const sessionType = meeting.sessionType || aiService.classifySessionType(meeting);
    const updatePatch = {
      supportMaterials: nextMaterials,
      sessionType,
      tags: Array.from(tagSet)
    };

    let transcriptSynced = false;
    const isVideoMaterial = material.kind === 'youtube' || material.kind === 'video';
    const hasRichVideoTranscript = Boolean(material.transcript && material.transcript.trim().length >= 100);
    const hasShortMeetingTranscript = (meeting.transcript || '').trim().length < 250;
    const forceReplace = req.body?.replaceTranscript === true || req.body?.replaceTranscript === 'true';

    if (isVideoMaterial && hasRichVideoTranscript && (hasShortMeetingTranscript || forceReplace)) {
      updatePatch.transcript = material.transcript.trim();
      transcriptSynced = true;
    }

    const updated = await storageService.updateMeeting(meeting.id, updatePatch);

    res.json({
      success: true,
      material,
      transcriptSynced,
      meeting: updated || { ...meeting, ...updatePatch }
    });
  } catch (err) {
    console.error('[Meeting Material Error]:', err);
    res.status(500).json({ error: err.message });
  } finally {
    if (tempStoragePath) {
      const sb = getSupabaseClient();
      sb?.storage?.from(TEMP_MATERIAL_BUCKET).remove([tempStoragePath]).catch(() => {});
    }
  }
});

// Eliminar un material de apoyo adjunto
router.delete('/meetings/:id/materials/:materialId', async (req, res) => {
  try {
    const meeting = await storageService.getMeetingById(req.params.id);
    if (!meeting) {
      return res.status(404).json({ error: 'Reunión no encontrada' });
    }

    const existing = Array.isArray(meeting.supportMaterials) ? meeting.supportMaterials : [];
    const nextMaterials = existing.filter(m => m && m.id !== req.params.materialId);
    const updated = await storageService.updateMeeting(meeting.id, {
      supportMaterials: nextMaterials
    });

    res.json({
      success: true,
      meeting: updated || { ...meeting, supportMaterials: nextMaterials }
    });
  } catch (err) {
    console.error('[Meeting Delete Material Error]:', err);
    res.status(500).json({ error: err.message });
  }
});

// Reparar sesión completa en 1 clic a partir de un video/material: reemplaza transcripción, regenera minuta y recalcula coincidencias
router.post('/meetings/:id/materials/:materialId/apply-transcript', async (req, res) => {
  try {
    const meeting = await storageService.getMeetingById(req.params.id);
    if (!meeting) {
      return res.status(404).json({ error: 'Reunión no encontrada' });
    }

    const existing = Array.isArray(meeting.supportMaterials) ? meeting.supportMaterials : [];
    const mat = existing.find(m => m && m.id === req.params.materialId);
    if (!mat) {
      return res.status(404).json({ error: 'Material no encontrado en esta sesión' });
    }

    const primaryTranscript = String(mat.transcript || '').trim();
    const fallbackContent = [
      mat.title ? `Título del material: ${mat.title}` : '',
      mat.summary || '',
      Array.isArray(mat.visualInsights) && mat.visualInsights.length > 0
        ? `Hallazgos visuales:\n- ${mat.visualInsights.join('\n- ')}`
        : '',
      mat.extractedContent || ''
    ].filter(Boolean).join('\n\n').trim();

    const cleanTranscript = primaryTranscript.length >= 60 ? primaryTranscript : fallbackContent;
    if (cleanTranscript.length < 30) {
      return res.status(400).json({ error: 'Este material no contiene suficiente transcripción o contenido para reparar la sesión.' });
    }

    const otherMaterialsBlock = existing
      .filter(m => m && m.id !== mat.id)
      .map(m => [
        m.title ? `Documento de apoyo: ${m.title}` : '',
        m.summary || '',
        Array.isArray(m.visualInsights) && m.visualInsights.length > 0 ? m.visualInsights.slice(0, 6).join('; ') : '',
        String(m.extractedContent || '').slice(0, 5000)
      ].filter(Boolean).join('\n'))
      .filter(Boolean)
      .join('\n\n---\n\n')
      .slice(0, 15000);

    const repairInput = otherMaterialsBlock
      ? `${cleanTranscript.slice(0, 45000)}\n\nMATERIAL DE APOYO ADICIONAL EN ESTA SESIÓN:\n${otherMaterialsBlock}`
      : cleanTranscript.slice(0, 45000);

    let processed = null;
    try {
      processed = await aiService.processMeeting({
        rawText: repairInput,
        meetingTitle: null
      });
    } catch (procErr) {
      console.warn('[Repair Session processMeeting Warn]:', procErr?.message || procErr);
    }

    const rawProcessedTitle = String(processed?.title || '').trim();
    const nextTitle = (rawProcessedTitle && !aiService.isGenericTitle(rawProcessedTitle))
      ? rawProcessedTitle
      : (String(mat.title || '').trim() || 'Sesión Reparada');
    const nextSummary = String(processed?.summary || mat.summary || 'Sesión reconstruida a partir del material adjunto.').trim();
    const nextKeyTopics = Array.isArray(processed?.keyTopics) && processed.keyTopics.length > 0
      ? processed.keyTopics
      : (Array.isArray(meeting.keyTopics) ? meeting.keyTopics : []);
    const nextKeyDecisions = Array.isArray(processed?.keyDecisions) ? processed.keyDecisions : [];
    const nextActionItems = Array.isArray(processed?.actionItems) ? processed.actionItems : [];
    const nextProactiveAdvice = Array.isArray(processed?.proactiveAdvice) ? processed.proactiveAdvice : [];
    const nextSessionType = aiService.classifySessionType({
      title: nextTitle,
      summary: nextSummary,
      keyTopics: nextKeyTopics,
      transcript: cleanTranscript
    });

    const tagSet = new Set((Array.isArray(meeting.tags) ? meeting.tags : []).filter(t => t !== 'verificada-3p'));
    tagSet.add('material-visual');
    tagSet.add('reparada-con-material');
    if (Array.isArray(processed?.tags)) {
      for (const t of processed.tags) {
        if (typeof t === 'string' && t.trim()) tagSet.add(t.trim());
      }
    }

    const nextTranscriptSample = cleanTranscript.length > 3600
      ? `${cleanTranscript.slice(0, 1200)}\n...\n${cleanTranscript.slice(Math.floor(cleanTranscript.length / 2) - 600, Math.floor(cleanTranscript.length / 2) + 600)}\n...\n${cleanTranscript.slice(-1200)}`
      : cleanTranscript;

    const nextMeetingContext = {
      title: nextTitle,
      summary: nextSummary,
      keyTopics: nextKeyTopics,
      transcriptSample: nextTranscriptSample
    };

    const recomputedMaterials = existing.map((m) => {
      if (!m) return m;
      if (m.id === mat.id) {
        return {
          ...m,
          recordingMatch: {
            status: 'coincide',
            score: 100,
            reason: 'Sesión reparada y reconstruida directamente a partir de este material.',
            matchedTopics: (nextKeyTopics || []).slice(0, 5),
            missingOrMismatch: ''
          }
        };
      }
      return {
        ...m,
        recordingMatch: aiService._computeMaterialRecordingMatch(m, nextMeetingContext)
      };
    });

    const updatePatch = {
      title: nextTitle,
      summary: nextSummary,
      keyTopics: nextKeyTopics,
      keyDecisions: nextKeyDecisions,
      actionItems: nextActionItems,
      proactiveAdvice: nextProactiveAdvice,
      transcript: cleanTranscript,
      sessionType: nextSessionType,
      tags: Array.from(tagSet),
      supportMaterials: recomputedMaterials,
      qualityAudit: null
    };

    const updated = await storageService.updateMeeting(meeting.id, updatePatch);
    if (updated) {
      await syncMeetingTasks(updated).catch(() => {});
    }

    res.json({
      success: true,
      repaired: true,
      meeting: updated || { ...meeting, ...updatePatch }
    });
  } catch (err) {
    console.error('[Meeting Apply Material Transcript Error]:', err);
    res.status(500).json({ error: err.message });
  }
});

async function resolveMeetingsByIds(meetingIds = []) {
  if (!Array.isArray(meetingIds) || meetingIds.length === 0) return [];
  const allMeetings = await storageService.getAllMeetings();
  return allMeetings.filter(m => meetingIds.includes(m.id));
}

// Generador profesional de reportes, manuales ISO 82079, informes IEEE/APA y presentaciones
router.post('/documents/generate', async (req, res) => {
  try {
    const {
      docType = 'executive_report',
      formatStyle = 'auto',
      meetingIds = [],
      customTitle = '',
      instructions = '',
      audience = '',
      includeWebVerification = true
    } = req.body || {};

    const selectedMeetings = await resolveMeetingsByIds(meetingIds);

    if (selectedMeetings.length === 0 && !String(instructions || '').trim() && !String(customTitle || '').trim()) {
      return res.status(400).json({
        error: 'Selecciona al menos una reunión fuente o escribe instrucciones para generar el documento.'
      });
    }

    const document = await aiService.generateStructuredDocument({
      docType,
      formatStyle,
      customTitle,
      instructions,
      audience,
      meetings: selectedMeetings,
      includeWebVerification: includeWebVerification !== false,
      timeBudgetMs: 46000
    });

    res.json({ success: true, document });
  } catch (err) {
    console.error('[Document Generate Error]:', err);
    res.status(500).json({ error: err.message });
  }
});

// Paso 1 (Multi-capítulo): Planificación e índice estructurado
router.post('/documents/plan', async (req, res) => {
  try {
    const {
      docType = 'executive_report',
      formatStyle = 'auto',
      meetingIds = [],
      customTitle = '',
      instructions = '',
      audience = ''
    } = req.body || {};

    const selectedMeetings = await resolveMeetingsByIds(meetingIds);
    if (selectedMeetings.length === 0 && !String(instructions || '').trim() && !String(customTitle || '').trim()) {
      return res.status(400).json({
        error: 'Selecciona al menos una reunión fuente o escribe instrucciones para planificar el documento.'
      });
    }

    const plan = await aiService.planStructuredDocument({
      docType,
      formatStyle,
      customTitle,
      instructions,
      audience,
      meetings: selectedMeetings,
      timeBudgetMs: 28000
    });

    res.json({ success: true, plan });
  } catch (err) {
    console.error('[Document Plan Error]:', err);
    res.status(500).json({ error: err.message });
  }
});

// Paso 2 (Multi-capítulo): Redacción profunda por sección/capítulo
router.post('/documents/generate-section', async (req, res) => {
  try {
    const {
      docType = 'executive_report',
      formatStyle = 'auto',
      docTitle = '',
      section = {},
      outline = [],
      previousHeadings = [],
      meetingIds = [],
      instructions = '',
      audience = '',
      includeWebVerification = true
    } = req.body || {};

    if (!section || !String(section.title || '').trim()) {
      return res.status(400).json({ error: 'Se requiere especificar la sección a redactar.' });
    }

    const selectedMeetings = await resolveMeetingsByIds(meetingIds);
    const result = await aiService.generateDocumentSection({
      docType,
      formatStyle,
      docTitle,
      section,
      outline,
      previousHeadings,
      instructions,
      audience,
      meetings: selectedMeetings,
      includeWebVerification: includeWebVerification !== false,
      timeBudgetMs: 42000
    });

    res.json({ success: true, section: result });
  } catch (err) {
    console.error('[Document Section Error]:', err);
    res.status(500).json({ error: err.message });
  }
});

// Paso 3 (Multi-capítulo): Auditoría técnica y apéndice de fuentes
router.post('/documents/audit', async (req, res) => {
  try {
    const {
      docTitle = '',
      docType = 'executive_report',
      formatStyle = 'auto',
      markdown = '',
      meetingIds = []
    } = req.body || {};

    if (!String(markdown || '').trim()) {
      return res.status(400).json({ error: 'Se requiere el borrador del documento para auditar.' });
    }

    const selectedMeetings = await resolveMeetingsByIds(meetingIds);
    const audit = await aiService.auditStructuredDocument({
      docTitle,
      docType,
      formatStyle,
      markdown,
      meetings: selectedMeetings,
      timeBudgetMs: 34000
    });

    res.json({ success: true, audit });
  } catch (err) {
    console.error('[Document Audit Error]:', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// FINANZAS & CUENTAS (MÓDULO CENTRO DE MANDO)
// ==========================================

router.get('/finance/summary', async (req, res) => {
  try {
    const { month, year } = req.query;

    // Auto-sincronización proactiva de correos bancarios si lleva más de 5 minutos sin sincronizar
    const mailCfg = bankMailService.getConfig();
    if (mailCfg && mailCfg.enabled && mailCfg.email && mailCfg.appPassword && !bankMailService.isSyncing) {
      const last = mailCfg.lastSync ? new Date(mailCfg.lastSync).getTime() : 0;
      if (Date.now() - last > 5 * 60 * 1000) {
        bankMailService.syncInbox().catch(() => {});
      }
    }

    const summary = await financeService.getSummary(month, year);
    res.json(summary);
  } catch (err) {
    console.error('[Finance Summary Error]:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/finance/statements', async (req, res) => {
  try {
    const statements = await financeService.getFinancialStatements();
    res.json(statements);
  } catch (err) {
    console.error('[Finance Statements Error]:', err);
    res.status(500).json({ error: err.message });
  }
});

router.post('/finance/transactions', async (req, res) => {
  try {
    const { accountId, type, category, note, amount, date } = req.body;
    if (!amount || isNaN(amount)) {
      return res.status(400).json({ error: 'Monto válido requerido' });
    }
    const created = await financeService.addTransaction({
      accountId,
      type,
      category,
      note,
      amount,
      date
    });
    res.json(created);
  } catch (err) {
    console.error('[Finance Add Transaction Error]:', err);
    res.status(500).json({ error: err.message });
  }
});

router.delete('/finance/transactions/:id', async (req, res) => {
  try {
    const success = await financeService.deleteTransaction(req.params.id);
    if (!success) return res.status(404).json({ error: 'Movimiento no encontrado' });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// CUENTAS BANCARIAS & TARJETAS
router.post('/finance/accounts', async (req, res) => {
  try {
    const created = await financeService.createAccount(req.body);
    res.json(created);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/finance/accounts/:id', async (req, res) => {
  try {
    const updated = await financeService.updateAccount(req.params.id, req.body);
    if (!updated) return res.status(404).json({ error: 'Cuenta no encontrada' });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/finance/accounts/:id', async (req, res) => {
  try {
    const success = await financeService.deleteAccount(req.params.id);
    if (!success) return res.status(404).json({ error: 'Cuenta no encontrada' });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/finance/accounts/reorder', async (req, res) => {
  try {
    const { orderedIds } = req.body || {};
    const accounts = await financeService.reorderAccounts(orderedIds);
    res.json({ success: true, accounts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PRÉSTAMOS & CRÉDITOS
router.get('/finance/loans', async (req, res) => {
  try {
    const loans = await financeService.getLoans();
    res.json(loans);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/finance/loans', async (req, res) => {
  try {
    const created = await financeService.createLoan(req.body);
    res.json(created);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/finance/loans/:id', async (req, res) => {
  try {
    const updated = await financeService.updateLoan(req.params.id, req.body);
    if (!updated) return res.status(404).json({ error: 'Préstamo no encontrado' });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/finance/loans/:id', async (req, res) => {
  try {
    const success = await financeService.deleteLoan(req.params.id);
    if (!success) return res.status(404).json({ error: 'Préstamo no encontrado' });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/finance/loans/:id/pay', async (req, res) => {
  try {
    const { amount, accountId } = req.body;
    const result = await financeService.payLoanInstallment(req.params.id, amount, accountId);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// BUZÓN BANCARIO & CONCILIACIÓN GMAIL
router.get('/finance/mail-config', async (req, res) => {
  try {
    await bankMailService.syncFromCloud();
    const config = bankMailService.getPublicConfig();
    const logs = bankMailService.getLogs();
    res.json({ config, logs });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/finance/mail-config', async (req, res) => {
  try {
    const saved = await bankMailService.saveConfig(req.body);
    res.json(saved);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/finance/mail-test', async (req, res) => {
  try {
    const { email, appPassword } = req.body;
    const result = await bankMailService.testConnection(email, appPassword);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/finance/mail-sync', async (req, res) => {
  try {
    const result = await bankMailService.syncInbox();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// IMPORTADOR INTELIGENTE DE ESTADOS DE CUENTA (PDF/IMAGEN/CSV) Y COMPROBANTES DE PAGO
router.post('/finance/parse-statement', async (req, res) => {
  try {
    const { fileBase64, mimeType, fileName, accountId } = req.body || {};
    if (!fileBase64) {
      return res.status(400).json({ error: 'Debe adjuntar el archivo en base64.' });
    }
    const preview = await financeStatementService.previewStatementImport({
      fileBase64,
      mimeType,
      fileName,
      accountId
    });
    res.json({ success: true, ...preview });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/finance/apply-statement', async (req, res) => {
  try {
    const { targetAccountId, sourceAccountId, documentType, statementInfo, transactions } = req.body || {};
    if (!targetAccountId) {
      return res.status(400).json({ error: 'Debe seleccionar una cuenta o tarjeta destino.' });
    }
    const result = await financeStatementService.applyStatementImport({
      targetAccountId,
      sourceAccountId,
      documentType,
      statementInfo,
      transactions
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// SANEAMIENTO CONTABLE: elimina duplicados/basura, reasigna Estado de Cuenta Coopenae a Wink Crédito 7017, registra pagos desde Wink Débito 1081 y restaura saldos reales
router.post('/finance/repair-ledger', async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const trashIds = [
      'tx_1795101095398_cf066',
      'tx_1795101095201_gnjjw',
      'tx_1793231976433',
      'tx_1793231965714',
      'tx_1795022842924',
      'tx_1795099082623_6ne5a'
    ];

    // Wink Débito 1081 (40,079.02 al 25 oct) menos pago período anterior USD del 2 nov ($68.99 @ 520 = 35,874.80) = 4,204.22
    const restoredBalances = {
      acc_1792898165250: 2991.11,
      acc_1792898166116: 4204.22,
      acc_1792898165751: 407.76,
      acc_1792898165885: 0,
      acc_1792968680319: 100988.62,
      acc_1792898165999: 5025.84
    };

    const data = await financeService.getSummary();
    const reassignedIds = [];

    data.transactions = (data.transactions || []).filter(tx => !trashIds.includes(tx.id));
    for (const tx of data.transactions) {
      const note = String(tx.note || '');
      const accId = tx.accountId || tx.account_id;
      if (
        accId === 'acc_1792898165250' &&
        (note.includes('(Estado de Cuenta)') || note.includes('Abono recibido: ABONO A LA CUENTA'))
      ) {
        tx.accountId = 'acc_1792898165999';
        tx.account_id = 'acc_1792898165999';
        reassignedIds.push(tx.id);
      }
      if (tx.id === 'tx_1795099081432_xpu4j') {
        tx.amount = 22765;
        tx.category = 'Pago de Tarjeta';
        tx.note = 'Abono recibido desde Wink Débito 1081: Pago contado CRC período anterior (₡22,765.00)';
      }
      if (tx.id === 'tx_1795099081530_k09py') {
        tx.amount = 35874.80;
        tx.category = 'Pago de Tarjeta';
        tx.note = 'Abono recibido desde Wink Débito 1081: Pago contado USD período anterior ($68.99 USD @ ₡520)';
      }
    }

    const debitPayOct21 = {
      id: 'tx_wink_pay_oct21',
      account_id: 'acc_1792898166116',
      type: 'gasto',
      category: 'Pago de Tarjeta',
      note: 'Pago Tarjeta Wink Crédito 7017 (Período anterior CRC)',
      amount: 22765,
      date: '2026-10-21T12:00:00+00:00'
    };
    const debitPayNov02 = {
      id: 'tx_wink_pay_nov02',
      account_id: 'acc_1792898166116',
      type: 'gasto',
      category: 'Pago de Tarjeta',
      note: 'Pago Tarjeta Wink Crédito 7017: Cancelación período anterior ($68.99 USD @ ₡520)',
      amount: 35874.80,
      date: '2026-11-02T12:00:00+00:00'
    };

    for (const payTx of [debitPayNov02, debitPayOct21]) {
      const idx = data.transactions.findIndex(t => t.id === payTx.id);
      const localTx = {
        ...payTx,
        accountId: payTx.account_id,
        currency: 'CRC',
        source: 'statement_import'
      };
      if (idx === -1) data.transactions.push(localTx);
      else data.transactions[idx] = localTx;
    }

    for (const acc of data.accounts || []) {
      if (Object.prototype.hasOwnProperty.call(restoredBalances, acc.id)) {
        acc.balance = restoredBalances[acc.id];
      }
      if (acc.id === 'acc_1792898165999') {
        acc.cashPaymentUSD = 0;
        acc.minPaymentUSD = 0;
        acc.debtUSD = 0;
        acc.cashPaymentCRC = 0;
        acc.minPaymentCRC = 0;
      }
    }
    financeService.writeLocal({
      accounts: data.accounts || [],
      loans: data.loans || [],
      transactions: data.transactions || [],
      budgets: data.budgets || []
    });

    const supabaseErrors = [];
    if (supabase) {
      const { error: delErr } = await supabase
        .from('finance_transactions')
        .delete()
        .in('id', trashIds);
      if (delErr) supabaseErrors.push(`delete: ${delErr.message}`);

      if (reassignedIds.length > 0) {
        const { error: moveErr } = await supabase
          .from('finance_transactions')
          .update({ account_id: 'acc_1792898165999' })
          .in('id', reassignedIds);
        if (moveErr) supabaseErrors.push(`reassign: ${moveErr.message}`);
      }

      const { error: octCreditErr } = await supabase
        .from('finance_transactions')
        .update({
          amount: 22765,
          category: 'Pago de Tarjeta',
          note: 'Abono recibido desde Wink Débito 1081: Pago contado CRC período anterior (₡22,765.00)'
        })
        .eq('id', 'tx_1795099081432_xpu4j');
      if (octCreditErr) supabaseErrors.push(`octCredit: ${octCreditErr.message}`);

      const { error: novCreditErr } = await supabase
        .from('finance_transactions')
        .update({
          amount: 35874.80,
          category: 'Pago de Tarjeta',
          note: 'Abono recibido desde Wink Débito 1081: Pago contado USD período anterior ($68.99 USD @ ₡520)'
        })
        .eq('id', 'tx_1795099081530_k09py');
      if (novCreditErr) supabaseErrors.push(`novCredit: ${novCreditErr.message}`);

      const { error: upsertPayErr } = await supabase
        .from('finance_transactions')
        .upsert([debitPayOct21, debitPayNov02], { onConflict: 'id' });
      if (upsertPayErr) supabaseErrors.push(`upsertPays: ${upsertPayErr.message}`);

      for (const [accId, bal] of Object.entries(restoredBalances)) {
        const { error: balErr } = await supabase
          .from('finance_accounts')
          .update({ balance: bal })
          .eq('id', accId);
        if (balErr) supabaseErrors.push(`balance(${accId}): ${balErr.message}`);
      }

      await financeService.saveAccountsMetaToCloud(supabase, data.accounts || []);
    }

    if (supabaseErrors.length > 0) {
      return res.status(500).json({ success: false, errors: supabaseErrors });
    }

    const updatedSummary = await financeService.getSummary();
    res.json({
      success: true,
      deletedCount: trashIds.length,
      reassignedCount: reassignedIds.length,
      liquidBalanceCRC: updatedSummary.liquidBalanceCRC,
      creditDueUSD: updatedSummary.creditDueUSD,
      monthExpense: updatedSummary.monthExpense
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// AUDITORÍA Y DIAGNÓSTICO INTEGRAL FINANCIERO Y DE PROCESOS
router.get('/finance/audit', async (req, res) => {
  try {
    const audit = {
      timestamp: new Date().toISOString(),
      overallStatus: 'OPERATIONAL',
      checks: {}
    };

    // 1. Base de datos y persistencia
    try {
      const supaStatus = await checkSupabaseStatus();
      const localData = financeService.readLocal();
      audit.checks.database = {
        status: supaStatus.connected ? 'OK' : 'FALLBACK_LOCAL_ACTIVE',
        supabaseConnected: supaStatus.connected,
        localFileSynced: Boolean(localData && localData.accounts),
        totalAccounts: localData.accounts?.length || 0
      };
    } catch (e) {
      audit.checks.database = { status: 'WARNING', error: e.message };
    }

    // 2. Integridad Contable y Cuentas
    try {
      const summary = await financeService.getSummary();
      const liquid = (summary.accounts || []).filter(a => a.type !== 'credito');
      const credit = (summary.accounts || []).filter(a => a.type === 'credito');
      audit.checks.accounting = {
        status: 'OK',
        liquidAccountsCount: liquid.length,
        creditCardsCount: credit.length,
        totalLiquidBalanceCRC: summary.balance,
        totalCreditDebtCRC: summary.creditDebt,
        monthExpenseCRC: summary.monthExpense,
        monthIncomeCRC: summary.monthIncome
      };
    } catch (e) {
      audit.checks.accounting = { status: 'ERROR', error: e.message };
    }

    // 3. Buzón de Correo IMAP Gmail
    try {
      const mailConfig = bankMailService.getConfig();
      const imapCheck = await bankMailService.testConnection();
      audit.checks.bankMail = {
        status: imapCheck.success ? 'OK' : 'AUTH_OR_NET_ERROR',
        email: mailConfig.email,
        enabled: mailConfig.enabled,
        autoRecord: mailConfig.autoRecord,
        syncStartDate: mailConfig.syncStartDate,
        lastSync: mailConfig.lastSync,
        connectionTest: imapCheck.message || imapCheck.error
      };
    } catch (e) {
      audit.checks.bankMail = { status: 'ERROR', error: e.message };
    }

    // 4. Flota de Inteligencia Artificial y Asistente
    try {
      const providers = aiService.getAvailableProviders();
      let groqLive = false;
      let geminiLive = false;
      try {
        const groqTest = await aiService.callGroq('ping', 'di solo pong');
        groqLive = Boolean(groqTest);
      } catch (_) {}
      try {
        const geminiTest = await aiService.callGeminiText('ping', 'di solo pong');
        geminiLive = Boolean(geminiTest);
      } catch (_) {}

      audit.checks.aiFleet = {
        status: (groqLive || geminiLive) ? 'OK' : 'WARNING',
        groqActive: groqLive,
        geminiActive: geminiLive,
        openRouterConfigured: providers.openrouter?.configured || false,
        assistantFinancialAwareness: true
      };
    } catch (e) {
      audit.checks.aiFleet = { status: 'ERROR', error: e.message };
    }

    res.json(audit);
  } catch (err) {
    res.status(500).json({ status: 'ERROR', error: err.message });
  }
});

// ==========================================
// TAREAS & ACUERDOS (MÓDULO CENTRO DE MANDO)
// ==========================================

router.get('/tasks', async (req, res) => {
  try {
    const tasks = await taskService.getAllTasks();
    res.json(tasks);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/tasks', async (req, res) => {
  try {
    const { title, priority, dueDate, source, meetingId } = req.body;
    if (!title || !title.trim()) {
      return res.status(400).json({ error: 'Título requerido' });
    }
    const created = await taskService.createTask({
      title: title.trim(),
      priority,
      dueDate,
      source,
      meetingId
    });
    res.json(created);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/tasks/:id', async (req, res) => {
  try {
    const updated = await taskService.updateTask(req.params.id, req.body);
    if (!updated) return res.status(404).json({ error: 'Tarea no encontrada' });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/tasks/:id/toggle', async (req, res) => {
  try {
    const updated = await taskService.toggleTaskStatus(req.params.id);
    if (!updated) return res.status(404).json({ error: 'Tarea no encontrada' });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/tasks/:id', async (req, res) => {
  try {
    await taskService.deleteTask(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// ASISTENTE EJECUTIVO OMNICANAL (VOZ & TEXTO)
// ==========================================
router.post('/assistant/command', async (req, res) => {
  try {
    const { command, history } = req.body;
    if (!command || !command.trim()) {
      return res.status(400).json({ error: 'Instrucción requerida' });
    }
    const result = await assistantService.processCommand(command, {
      history: Array.isArray(history) ? history : [],
      startedAt: Date.now()
    });
    res.json(result);
  } catch (err) {
    console.error('[Assistant Command Error]:', err);
    res.status(500).json({ error: err.message });
  }
});

// Conversación Continua y Humana (Estilo Gemini Live)
router.post('/assistant/chat', async (req, res) => {
  try {
    const { message, history, userCedula, userClave } = req.body || {};
    const finalCedula = userCedula || process.env.EDUS_CEDULA || '';
    const finalClave = userClave || process.env.EDUS_CLAVE || '';
    const result = await assistantService.processConversationalChat({
      message: message || '',
      history: history || [],
      userCedula: finalCedula,
      userClave: finalClave
    });
    res.json(result);
  } catch (err) {
    console.error('[Assistant Chat Error]:', err);
    res.status(500).json({ error: err.message });
  }
});

// Transcripción de Audio en Vivo para Dobby con Groq Whisper (Compatible 100% con Móvil y PC)
router.post('/assistant/transcribe-audio', upload.single('audio'), async (req, res) => {
  try {
    let audioBuffer = null;
    let mimeType = 'audio/webm';

    if (req.file && req.file.buffer) {
      audioBuffer = req.file.buffer;
      mimeType = req.file.mimetype || 'audio/webm';
    } else if (req.body && req.body.audioBase64) {
      audioBuffer = Buffer.from(req.body.audioBase64, 'base64');
      mimeType = req.body.mimeType || 'audio/webm';
    }

    if (!audioBuffer) {
      return res.status(400).json({ error: 'Audio requerido para transcripción' });
    }

    const text = await aiService.transcribeWithGroq(audioBuffer, mimeType);
    res.json({ text: text || '' });
  } catch (err) {
    console.error('[Assistant Audio Transcribe Error]:', err);
    res.status(500).json({ error: err.message });
  }
});

// Monitoreo EDUS (CCSS) y Bots de Citas Médicas
router.get('/assistant/edus-jobs', (req, res) => {
  try {
    const jobs = edusService.getActiveJobs();
    res.json(jobs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/assistant/edus-jobs', async (req, res) => {
  try {
    const { preferredDay, timeSlot, notes } = req.body || {};
    const job = await edusService.createEdusJob({ preferredDay, timeSlot, notes });
    res.json(job);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Automatización de Navegador en Vivo Dobby (Web Agent EDUS CCSS)
const handleLaunchDobby = async (req, res) => {
  try {
    const { userCedula, userClave, headless, autoSolve } = req.body || {};
    const result = await dobyBrowserService.launchEdusPortal({
      headless: headless !== undefined ? headless : false,
      userCedula,
      userClave,
      autoSolve: autoSolve !== false
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
router.post('/assistant/dobby-browser/launch', handleLaunchDobby);
router.post('/assistant/doby-browser/launch', handleLaunchDobby);

const handleSolveCaptcha = async (req, res) => {
  try {
    const result = await dobyBrowserService.autoSolveCaptcha();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
router.post('/assistant/dobby-browser/auto-solve', handleSolveCaptcha);
router.post('/assistant/doby-browser/auto-solve', handleSolveCaptcha);

const handleSubmitCaptcha = async (req, res) => {
  try {
    const { captchaCode, userCedula, userClave } = req.body || {};
    if (!captchaCode) return res.status(400).json({ error: 'Debe ingresar el código de seguridad (Captcha).' });
    const result = await dobyBrowserService.submitLogin({ captchaCode, userCedula, userClave });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
router.post('/assistant/dobby-browser/captcha', handleSubmitCaptcha);
router.post('/assistant/doby-browser/captcha', handleSubmitCaptcha);

const handleLoginDobby = async (req, res) => {
  try {
    const { userCedula, userClave, captchaCode } = req.body || {};
    const result = await dobyBrowserService.submitLogin({ userCedula, userClave, captchaCode });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
router.post('/assistant/dobby-browser/login', handleLoginDobby);
router.post('/assistant/doby-browser/login', handleLoginDobby);

// Endpoint de síntesis de voz natural neural (Costa Rica / Estudio)
router.post('/assistant/tts', async (req, res) => {
  try {
    const { text, voice } = req.body || {};
    if (!text || !text.trim()) {
      return res.status(400).json({ error: 'Texto requerido' });
    }
    const audioBuffer = await voiceService.synthesizeSpeech(text, voice);
    res.set({
      'Content-Type': 'audio/mpeg',
      'Content-Length': audioBuffer.length,
      'Cache-Control': 'public, max-age=3600'
    });
    res.send(audioBuffer);
  } catch (err) {
    console.error('[TTS Error]:', err.message);
    res.status(500).json({ error: err.message });
  }
});

const handleGetStatus = async (req, res) => {
  try {
    const result = await dobyBrowserService.getStatus();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
router.get('/assistant/dobby-browser/status', handleGetStatus);
router.get('/assistant/doby-browser/status', handleGetStatus);

const handleConnectDobby = async (req, res) => {
  try {
    const { port } = req.body || {};
    const result = await dobyBrowserService.connectToExistingChrome({ port: Number(port) || 9222 });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
router.post('/assistant/dobby-browser/connect', handleConnectDobby);
router.post('/assistant/doby-browser/connect', handleConnectDobby);

const handleBookDobby = async (req, res) => {
  try {
    const { targetDay } = req.body || {};
    const result = await dobyBrowserService.bookFirstAvailableAppointment(targetDay);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
router.post('/assistant/dobby-browser/book', handleBookDobby);
router.post('/assistant/doby-browser/book', handleBookDobby);

const handleCloseDobby = async (req, res) => {
  try {
    const result = await dobyBrowserService.close();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
router.post('/assistant/dobby-browser/close', handleCloseDobby);
router.post('/assistant/doby-browser/close', handleCloseDobby);

const handleStartLoop = async (req, res) => {
  try {
    const { service, specialty, targetDay, intervalSeconds, autoBook } = req.body || {};
    const result = dobyBrowserService.startMonitoringLoop({
      service: service || 'ODONTOLOGIA',
      specialty: specialty || 'ODONTOLOGIA GENERAL',
      targetDay: targetDay || null,
      intervalSeconds: Number(intervalSeconds) || 5,
      autoBook: autoBook !== false
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
router.post('/assistant/dobby-browser/loop/start', handleStartLoop);
router.post('/assistant/doby-browser/loop/start', handleStartLoop);

const handleStopLoop = async (req, res) => {
  try {
    const result = dobyBrowserService.stopMonitoringLoop();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
router.post('/assistant/dobby-browser/loop/stop', handleStopLoop);
router.post('/assistant/doby-browser/loop/stop', handleStopLoop);

module.exports = router;


