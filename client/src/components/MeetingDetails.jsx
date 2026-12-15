import React, { useState, useEffect, useRef } from 'react';
import {
  CheckSquare, Square, ExternalLink, Share2, CheckCircle2,
  AlertTriangle, ChevronDown, ChevronUp, Calendar, User, Clock,
  Lightbulb, Target, FileText, Loader2, Trash2, BookOpen, CalendarPlus,
  Copy, Check, Volume2, Brain, Send, Sparkles, MessageSquare, CornerDownLeft, GitMerge, Search, Globe, ShieldCheck, X, Upload, Play
} from 'lucide-react';
import MarkdownText from './MarkdownText';

const API = import.meta.env.VITE_API_URL || '';

async function parseJsonSafe(res) {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch (_) {
    if (res.status === 504 || /FUNCTION_INVOCATION_TIMEOUT|timeout/i.test(text)) {
      throw new Error('El servidor agotó el tiempo límite (60s) procesando este archivo/video. Intenta de nuevo.');
    }
    throw new Error(`Respuesta inválida del servidor (HTTP ${res.status}): ${text.slice(0, 140)}`);
  }
}

function normalizeDisplayTokens(text) {
  const stopWords = new Set([
    'de', 'la', 'el', 'los', 'las', 'en', 'para', 'por', 'con', 'una', 'uno',
    'del', 'al', 'que', 'como', 'sobre', 'entre', 'se', 'su', 'sus', 'antes'
  ]);
  return new Set(
    String(text || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\w\s]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length > 2 && !stopWords.has(w))
  );
}

function isNearDuplicateTokens(a, b) {
  if (!a.size || !b.size) return false;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter += 1;
  const union = a.size + b.size - inter;
  if (union > 0 && (inter / union) >= 0.55) return true;
  return Math.min(a.size, b.size) >= 3 && (inter / Math.min(a.size, b.size)) >= 0.8;
}

function dedupeDisplayStrings(items = []) {
  const out = [];
  const tokenSets = [];
  for (const raw of Array.isArray(items) ? items : []) {
    if (typeof raw !== 'string') continue;
    const text = raw.trim();
    if (!text) continue;
    const tokens = normalizeDisplayTokens(text);
    if (tokenSets.some(prev => isNearDuplicateTokens(tokens, prev))) continue;
    tokenSets.push(tokens);
    out.push(text);
  }
  return out;
}

function dedupeActionItems(items = []) {
  const out = [];
  const tokenSets = [];
  for (const raw of Array.isArray(items) ? items : []) {
    if (!raw) continue;
    const text = String(typeof raw === 'string' ? raw : (raw.task || raw.text || '')).trim();
    if (!text) continue;
    const tokens = normalizeDisplayTokens(text);
    if (tokenSets.some(prev => isNearDuplicateTokens(tokens, prev))) continue;
    tokenSets.push(tokens);
    out.push(typeof raw === 'string' ? { task: text, completed: false } : { ...raw, task: text });
  }
  return out;
}

const SESSION_CATEGORIES = [
  { id: 'capacitacion', emoji: '🎓', label: 'Capacitación', badgeClass: 'bg-cyan-500/15 border-cyan-500/30 text-cyan-200', isLearning: true },
  { id: 'certificacion', emoji: '🏅', label: 'Certificación', badgeClass: 'bg-amber-500/15 border-amber-500/30 text-amber-200', isLearning: true },
  { id: 'curso', emoji: '📚', label: 'Curso / Seminario', badgeClass: 'bg-violet-500/15 border-violet-500/30 text-violet-200', isLearning: true },
  { id: 'taller', emoji: '🛠️', label: 'Taller Técnico', badgeClass: 'bg-emerald-500/15 border-emerald-500/30 text-emerald-200', isLearning: true },
  { id: 'reunion', emoji: '💼', label: 'Reunión', badgeClass: 'bg-slate-800/80 border-slate-700/70 text-slate-300', isLearning: false }
];

function detectSessionCategory(meeting = {}) {
  if (meeting?.sessionType) {
    const found = SESSION_CATEGORIES.find(c => c.id === meeting.sessionType);
    if (found) return found;
  }
  const text = [
    meeting?.title || '',
    meeting?.summary || '',
    Array.isArray(meeting?.keyTopics) ? meeting.keyTopics.join(' ') : '',
    Array.isArray(meeting?.tags) ? meeting.tags.join(' ') : '',
    String(meeting?.transcript || '').slice(0, 3500)
  ].join(' ');

  if (/\b(?:certificaci[oó]n|certification|examen|exam|bcia|hcna|hcia|ccna|simulacro|cuestionario\s+de\s+aprobaci[oó]n)\b/i.test(text)) {
    return SESSION_CATEGORIES[1];
  }
  if (meeting?.source === 'merged-series' || /\b(?:capacitaci[oó]n|training|troubleshooting|diccionario|instructor|diapositiva|slides?|ppt|m[oó]dulo|jornada|webinar|q&a|chat\s*box)\b/i.test(text)) {
    return SESSION_CATEGORIES[0];
  }
  if (/\b(?:curso|seminario|clase|lecci[oó]n|cap[ií]tulo|chapter|temario|course|seminar)\b/i.test(text)) {
    return SESSION_CATEGORIES[2];
  }
  if (/\b(?:taller|laboratorio|workshop|pr[aá]ctica\s+guiada)\b/i.test(text)) {
    return SESSION_CATEGORIES[3];
  }
  return SESSION_CATEGORIES[4];
}

export default function MeetingDetails({ meeting, onUpdateMeeting, onReplaceMeeting, onDeleteMeeting, onScheduleFollowUp, onCreateNote, onOpenDocGenerator }) {
  const sessionCategory = detectSessionCategory(meeting);
  const supportMaterials = Array.isArray(meeting.supportMaterials) ? meeting.supportMaterials : [];
  const [syncingNotion, setSyncingNotion] = useState(false);
  const [syncStatus, setSyncStatus] = useState(null);
  const [reauditing, setReauditing] = useState(false);
  const [reauditReport, setReauditReport] = useState(() => meeting?.qualityAudit?.tripleVerified ? meeting.qualityAudit : null);
  const [reauditError, setReauditError] = useState(null);
  const [editingCategory, setEditingCategory] = useState(false);
  const [showMaterialPanel, setShowMaterialPanel] = useState(
    () => Boolean(detectSessionCategory(meeting).isLearning || (Array.isArray(meeting.supportMaterials) && meeting.supportMaterials.length > 0))
  );
  const [uploadingMaterial, setUploadingMaterial] = useState(false);
  const [uploadProgressText, setUploadProgressText] = useState('');
  const [applyingTranscriptId, setApplyingTranscriptId] = useState(null);
  const [materialUrlInput, setMaterialUrlInput] = useState('');
  const [materialError, setMaterialError] = useState(null);
  const [expandedMaterialId, setExpandedMaterialId] = useState(null);
  const fileInputRef = useRef(null);
  const [showTranscript, setShowTranscript] = useState(false);
  const [mobileSection, setMobileSection] = useState('summary'); // 'summary' | 'tasks' | 'transcript' | 'ask'
  const [transcriptQuery, setTranscriptQuery] = useState('');
  const [showAllDecisions, setShowAllDecisions] = useState(false);
  const [showAllAdvice, setShowAllAdvice] = useState(false);
  const [showAllTasks, setShowAllTasks] = useState(false);
  const [copied, setCopied] = useState(false);
  const [actionItems, setActionItems] = useState(() => dedupeActionItems(meeting.actionItems || []));

  // Estados del Chat con IA enfocado exclusivamente en esta reunión
  const [meetingChatMessages, setMeetingChatMessages] = useState([
    {
      role: 'assistant',
      text: `¡Hola! He analizado el registro completo de "${meeting.title || 'esta reunión'}". Puedes hacerme cualquier pregunta específica sobre lo que se discutió, acuerdos vinculantes, fechas o pedirme que redacte un correo de seguimiento.`
    }
  ]);
  const [meetingChatInput, setMeetingChatInput] = useState('');
  const [meetingChatLoading, setMeetingChatLoading] = useState(false);
  const chatEndRef = useRef(null);

  useEffect(() => {
    // Reset chat when meeting changes
    setMeetingChatMessages([
      {
        role: 'assistant',
        text: `¡Hola! He analizado el registro completo de "${meeting.title || 'esta reunión'}". Puedes hacerme cualquier pregunta específica sobre lo que se discutió, acuerdos vinculantes, fechas o pedirme que redacte un correo de seguimiento.`
      }
    ]);
  }, [meeting.id]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [meetingChatMessages, meetingChatLoading]);

  const askMeetingAi = async (textToAsk) => {
    const q = (textToAsk || meetingChatInput).trim();
    if (!q || meetingChatLoading) return;

    setMeetingChatInput('');
    setMeetingChatMessages(prev => [...prev, { role: 'user', text: q }]);
    setMeetingChatLoading(true);

    try {
      const recentHistory = meetingChatMessages
        .filter(m => m && m.text)
        .slice(-6)
        .map(m => ({ role: m.role, text: m.text }));

      const res = await fetch(`${API}/api/meetings/${meeting.id}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: q,
          meetingData: meeting,
          history: recentHistory
        })
      });

      const data = await parseJsonSafe(res);
      if (!res.ok) throw new Error(data.error || 'Error consultando a la IA');

      setMeetingChatMessages(prev => [
        ...prev,
        {
          role: 'assistant',
          text: data.answer || 'No obtuve respuesta sobre ese punto en esta sesión.',
          model: data.model || null,
          provider: data.provider || null,
          grounded: Boolean(data.grounded),
          sources: Array.isArray(data.sources) ? data.sources : []
        }
      ]);
    } catch (err) {
      setMeetingChatMessages(prev => [
        ...prev,
        { role: 'assistant', text: `Error consultando a la IA: ${err.message}` }
      ]);
    } finally {
      setMeetingChatLoading(false);
    }
  };

  const handleTripleVerify = async () => {
    if (!meeting?.id || reauditing) return;
    setReauditing(true);
    setReauditError(null);
    try {
      const res = await fetch(`${API}/api/meetings/${meeting.id}/reaudit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      const data = await parseJsonSafe(res);
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (data.meeting) {
        onReplaceMeeting?.(data.meeting);
        setActionItems(dedupeActionItems(data.meeting.actionItems || []));
      }
      if (data.report) {
        setReauditReport(data.report);
      }
    } catch (err) {
      setReauditError(err.message || 'No se pudo completar la 3ª comprobación.');
    } finally {
      setReauditing(false);
    }
  };

  const handleCategoryChange = (nextType) => {
    setEditingCategory(false);
    if (nextType !== 'reunion') setShowMaterialPanel(true);
    if (onUpdateMeeting && meeting?.id) {
      onUpdateMeeting(meeting.id, { sessionType: nextType });
    }
  };

  const handleMaterialFilesSelected = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0 || !meeting?.id || uploadingMaterial) return;

    setUploadingMaterial(true);
    setMaterialError(null);
    try {
      for (const file of files) {
        if (file.size > 50 * 1024 * 1024) {
          throw new Error(`"${file.name}" supera el máximo de 50 MB permitido para carga directa.`);
        }

        const inferredMime = file.type || (file.name.toLowerCase().endsWith('.pdf')
          ? 'application/pdf'
          : (/\.(mp4|m4v|mov)$/i.test(file.name) ? 'video/mp4' : (/\.webm$/i.test(file.name) ? 'video/webm' : 'application/octet-stream')));

        if (file.size <= 4 * 1024 * 1024) {
          setUploadProgressText('Analizando visualmente...');
          const formData = new FormData();
          formData.append('file', file);
          const res = await fetch(`${API}/api/meetings/${meeting.id}/materials`, {
            method: 'POST',
            body: formData
          });
          const data = await parseJsonSafe(res);
          if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
          if (data.meeting) onReplaceMeeting?.(data.meeting);
          if (data.material?.id) setExpandedMaterialId(data.material.id);
        } else {
          setUploadProgressText('Preparando subida grande...');
          const startRes = await fetch(`${API}/api/meetings/${meeting.id}/materials/upload-start`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              fileName: file.name,
              mimeType: inferredMime,
              sizeBytes: file.size
            })
          });
          const startData = await parseJsonSafe(startRes);
          if (!startRes.ok || !startData.uploadId) {
            throw new Error(startData.error || 'No se pudo iniciar la subida por bloques.');
          }

          let uploadedFile = null;
          let tempStoragePath = '';
          let fallbackText = '';

          // Capa 1: Subida directa navegador -> Gemini en bloques múltiplos exactos de chunkGranularity (8 MiB)
          if (startData.uploadUrl) {
            try {
              const gemChunkSize = Math.max(8388608, Number(startData.chunkGranularity) || 8388608);
              for (let offset = 0; offset < file.size; offset += gemChunkSize) {
                const end = Math.min(file.size, offset + gemChunkSize);
                const isFinal = end >= file.size;
                setUploadProgressText(`Subiendo directo (${Math.round((end / file.size) * 100)}%)...`);
                const gRes = await fetch(startData.uploadUrl, {
                  method: 'POST',
                  headers: {
                    'X-Goog-Upload-Offset': String(offset),
                    'X-Goog-Upload-Command': isFinal ? 'upload, finalize' : 'upload'
                  },
                  body: file.slice(offset, end)
                });
                if (!gRes.ok && gRes.status !== 308) {
                  throw new Error(`Gemini upload HTTP ${gRes.status}`);
                }
                if (isFinal) {
                  const gPayload = await gRes.json().catch(() => ({}));
                  uploadedFile = gPayload?.file || gPayload || null;
                }
              }
            } catch (directErr) {
              console.warn('[Material Direct Gemini Fallback]:', directErr?.message || directErr);
              uploadedFile = null;
            }
          }

          // Capa 2: Subida directa navegador -> Supabase Storage Signed URL (PUT sin límite de 4.5 MB de Vercel)
          if (!uploadedFile?.uri && startData.supabaseSignedUpload?.signedUrl) {
            try {
              setUploadProgressText('Subiendo por canal directo...');
              const sbRes = await fetch(startData.supabaseSignedUpload.signedUrl, {
                method: 'PUT',
                headers: { 'Content-Type': inferredMime || 'application/octet-stream' },
                body: file
              });
              if (!sbRes.ok) {
                throw new Error(`Supabase PUT HTTP ${sbRes.status}`);
              }
              tempStoragePath = startData.supabaseSignedUpload.path;
            } catch (sbErr) {
              console.warn('[Material Supabase PUT Fallback]:', sbErr?.message || sbErr);
              tempStoragePath = '';
            }
          }

          // Paso intermedio separado: mover archivo de Supabase a Gemini (propio timeout de 60s)
          if (!uploadedFile?.uri && tempStoragePath) {
            setUploadProgressText('Preparando archivo en Gemini...');
            const stageRes = await fetch(`${API}/api/meetings/${meeting.id}/materials/stage-gemini`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                tempStoragePath,
                fileName: file.name,
                mimeType: inferredMime
              })
            });
            const stageData = await parseJsonSafe(stageRes);
            if (!stageRes.ok || !stageData.file?.uri) {
              throw new Error(stageData.error || 'No se pudo preparar el archivo en Gemini.');
            }
            uploadedFile = stageData.file;
            fallbackText = stageData.fallbackText || '';
            tempStoragePath = '';
          }

          // Capa 3: Respaldo en bloques de 3 MB ensamblados en /tmp del servidor y subidos en un POST raw
          if (!uploadedFile?.uri && !tempStoragePath) {
            const CHUNK_SIZE = 3 * 1024 * 1024;
            const totalParts = Math.ceil(file.size / CHUNK_SIZE);
            for (let part = 0; part < totalParts; part++) {
              const offset = part * CHUNK_SIZE;
              const end = Math.min(file.size, offset + CHUNK_SIZE);
              const isFinal = end >= file.size;
              setUploadProgressText(`Subiendo ${part + 1}/${totalParts}...`);

              const chunkForm = new FormData();
              chunkForm.append('chunk', file.slice(offset, end), file.name);
              chunkForm.append('uploadId', startData.uploadId);
              chunkForm.append('offset', String(offset));
              chunkForm.append('isFinal', String(isFinal));
              chunkForm.append('fileName', file.name);
              chunkForm.append('mimeType', inferredMime);

              const chunkRes = await fetch(`${API}/api/meetings/${meeting.id}/materials/upload-chunk`, {
                method: 'POST',
                body: chunkForm
              });
              const chunkData = await parseJsonSafe(chunkRes);
              if (!chunkRes.ok) {
                throw new Error(chunkData.error || `Error subiendo bloque ${part + 1}`);
              }
              if (isFinal) {
                uploadedFile = chunkData.file;
                if (chunkData.fallbackText) fallbackText = chunkData.fallbackText;
              }
            }
          }

          if (!uploadedFile?.uri && !tempStoragePath) {
            throw new Error('No se recibió el identificador del archivo tras completar la subida.');
          }

          setUploadProgressText('Gemini leyendo PDF / video...');
          const res = await fetch(`${API}/api/meetings/${meeting.id}/materials`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              geminiFileUri: uploadedFile?.uri || '',
              geminiFileName: uploadedFile?.name || '',
              tempStoragePath,
              fallbackText,
              fileName: file.name,
              mimeType: inferredMime,
              sizeBytes: file.size
            })
          });
          const data = await parseJsonSafe(res);
          if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
          if (data.meeting) onReplaceMeeting?.(data.meeting);
          if (data.material?.id) setExpandedMaterialId(data.material.id);
        }
      }
    } catch (err) {
      setMaterialError(err.message || 'No se pudo procesar el archivo adjunto.');
    } finally {
      setUploadProgressText('');
      setUploadingMaterial(false);
    }
  };

  const handleAddMaterialUrl = async (e) => {
    e.preventDefault();
    const cleanUrl = materialUrlInput.trim();
    if (!cleanUrl || !meeting?.id || uploadingMaterial) return;

    setUploadingMaterial(true);
    setMaterialError(null);
    try {
      const res = await fetch(`${API}/api/meetings/${meeting.id}/materials`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: cleanUrl })
      });
      const data = await parseJsonSafe(res);
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setMaterialUrlInput('');
      if (data.meeting) onReplaceMeeting?.(data.meeting);
      if (data.material?.id) setExpandedMaterialId(data.material.id);
    } catch (err) {
      setMaterialError(err.message || 'No se pudo analizar el enlace o video.');
    } finally {
      setUploadingMaterial(false);
    }
  };

  const handleDeleteMaterial = async (materialId) => {
    if (!meeting?.id || !materialId) return;
    setMaterialError(null);
    try {
      const res = await fetch(`${API}/api/meetings/${meeting.id}/materials/${materialId}`, {
        method: 'DELETE'
      });
      const data = await parseJsonSafe(res);
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (data.meeting) onReplaceMeeting?.(data.meeting);
    } catch (err) {
      setMaterialError(err.message || 'No se pudo eliminar el material.');
    }
  };

  const handleApplyMaterialTranscript = async (materialId) => {
    if (!meeting?.id || !materialId || applyingTranscriptId) return;
    setApplyingTranscriptId(materialId);
    setMaterialError(null);
    try {
      const res = await fetch(`${API}/api/meetings/${meeting.id}/materials/${materialId}/apply-transcript`, {
        method: 'POST'
      });
      const data = await parseJsonSafe(res);
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (data.meeting) onReplaceMeeting?.(data.meeting);
    } catch (err) {
      setMaterialError(err.message || 'No se pudo aplicar la transcripción del video.');
    } finally {
      setApplyingTranscriptId(null);
    }
  };

  useEffect(() => {
    setActionItems(dedupeActionItems(meeting.actionItems || []));
    setSyncStatus(null);
    setReauditError(null);
    setReauditReport(meeting?.qualityAudit?.tripleVerified ? meeting.qualityAudit : null);
    setEditingCategory(false);
    setMaterialError(null);
    setMaterialUrlInput('');
    setExpandedMaterialId(null);
    setShowMaterialPanel(Boolean(detectSessionCategory(meeting).isLearning || (Array.isArray(meeting.supportMaterials) && meeting.supportMaterials.length > 0)));
    setShowAllDecisions(false);
    setShowAllAdvice(false);
    setShowAllTasks(false);
    setMobileSection('summary');
    setTranscriptQuery('');
  }, [meeting.id]);

  const cleanDecisions = dedupeDisplayStrings(meeting.keyDecisions || []);
  const cleanAdvice = dedupeDisplayStrings(meeting.proactiveAdvice || []);
  const COMPACT_LIMIT = 5;

  const handleCopyTranscript = () => {
    if (!meeting.transcript) return;
    navigator.clipboard.writeText(meeting.transcript);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const toggleTask = async (idx) => {
    const updated = [...actionItems];
    updated[idx] = { ...updated[idx], completed: !updated[idx].completed };
    setActionItems(updated);

    if (onUpdateMeeting) {
      onUpdateMeeting(meeting.id, { actionItems: updated });
    }
  };

  const syncToNotion = async () => {
    setSyncingNotion(true);
    setSyncStatus(null);

    try {
      const res = await fetch(`${API}/api/meetings/${meeting.id}/sync-notion`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });

      const data = await res.json();
      if (data.success) {
        setSyncStatus({ success: true, url: data.url });
      } else {
        setSyncStatus({ success: false, error: data.error || 'Error al sincronizar.' });
      }
    } catch (err) {
      setSyncStatus({ success: false, error: err.message });
    } finally {
      setSyncingNotion(false);
    }
  };

  const priorityColor = (p) => {
    const l = (p || '').toLowerCase();
    if (l === 'alta' || l === 'high') return 'bg-red-500/15 text-red-400 border-red-500/30';
    if (l === 'media' || l === 'medium') return 'bg-amber-500/15 text-amber-400 border-amber-500/30';
    return 'bg-slate-700/40 text-slate-400 border-slate-600/30';
  };

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-md space-y-4">
            {/* Cabecera Ejecutiva: Ancho Completo sin Compresión ni Solapamiento */}
      <div className="border-b border-slate-800/80 pb-4 space-y-3">
        {/* Título Principal */}
        <h2 className="text-xl sm:text-2xl font-black text-slate-100 tracking-tight leading-snug">
          {meeting.title || 'Reunión sin título'}
        </h2>

        {/* Metadatos en Badges Elegantes */}
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-slate-800/90 border border-slate-700/60 text-slate-300 font-medium">
            <Calendar className="w-3.5 h-3.5 text-indigo-400" />
            {new Date(meeting.createdAt || Date.now()).toLocaleDateString('es-ES', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
          </span>

          {meeting.source && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-300 font-semibold text-[11px]">
              {meeting.source === 'audio' ? <Volume2 className="w-3 h-3 text-indigo-400" /> : <FileText className="w-3 h-3 text-indigo-400" />}
              {meeting.source === 'audio' ? 'Grabación de Audio' : 'Nota / Minuta'}
            </span>
          )}

          {meeting.transcript && (
            <span className="px-2.5 py-1 rounded-xl bg-slate-800/60 border border-slate-700/40 text-slate-400 text-[11px] font-mono">
              {meeting.transcript.split(/\s+/).filter(Boolean).length} palabras
            </span>
          )}

          {(meeting.isMergedSeries || meeting.source === 'merged-series') && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-300 font-bold text-[11px] shadow-sm">
              <GitMerge className="w-3.5 h-3.5 text-amber-400" />
              Minuta Maestra ({meeting.mergedSessionCount || 'Multi'} Sesiones Fusionadas)
            </span>
          )}

          {(meeting.qualityAudit?.tripleVerified || (Array.isArray(meeting.tags) && meeting.tags.includes('verificada-3p'))) && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-bold text-[11px] shadow-sm">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              ✓ Verificada (3 Pasadas)
            </span>
          )}

          <button
            type="button"
            onClick={() => setEditingCategory(v => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-xl border font-bold text-[11px] shadow-sm transition-all hover:brightness-110 ${sessionCategory.badgeClass}`}
            title="Tipo de sesión detectado por IA (clic para cambiar)"
          >
            <span>{sessionCategory.emoji}</span>
            <span>{sessionCategory.label}</span>
          </button>
        </div>

        {editingCategory && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <span className="text-[11px] text-slate-400 font-semibold mr-1">Clasificar sesión como:</span>
            {SESSION_CATEGORIES.map(cat => (
              <button
                key={cat.id}
                type="button"
                onClick={() => handleCategoryChange(cat.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all ${
                  sessionCategory.id === cat.id
                    ? 'bg-indigo-600 text-white border-indigo-400'
                    : 'bg-slate-800/80 text-slate-300 border-slate-700 hover:bg-slate-700'
                }`}
              >
                {cat.emoji} {cat.label}
              </button>
            ))}
          </div>
        )}

        {/* Barra de Acciones Ejecutivas con Espacio Holgado y Cero Desborde */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {/* Copiar Resumen y Acuerdos */}
          <button
            onClick={() => {
              const text = `# ${meeting.title}\n\n## Resumen\n${meeting.summary}\n\n## Acuerdos Clave\n${cleanDecisions.map(d => '- ' + d).join('\n')}\n\n## Tareas\n${actionItems.map(t => `- [${t.completed ? 'x' : ' '}] ${t.task}${t.assignee ? ' (@' + t.assignee + ')' : ''}`).join('\n')}`;
              navigator.clipboard.writeText(text);
              alert('¡Resumen, acuerdos y tareas copiados al portapapeles!');
            }}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-300 border border-indigo-500/30 transition-all shadow-sm active:scale-95"
            title="Copiar resumen y acuerdos al portapapeles"
          >
            <Share2 className="w-3.5 h-3.5 text-indigo-400" />
            <span>Copiar Acuerdos</span>
          </button>

          {/* Schedule Follow-up */}
          {onScheduleFollowUp && (
            <button
              onClick={() => onScheduleFollowUp(meeting)}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-emerald-600/15 hover:bg-emerald-600/25 text-emerald-300 border border-emerald-500/25 transition-all shadow-sm active:scale-95"
              title="Agendar seguimiento"
            >
              <CalendarPlus className="w-3.5 h-3.5 text-emerald-400" />
              <span>Agendar</span>
            </button>
          )}

          {/* Create Note */}
          {onCreateNote && (
            <button
              onClick={() => onCreateNote(meeting)}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-violet-600/15 hover:bg-violet-600/25 text-violet-300 border border-violet-500/25 transition-all shadow-sm active:scale-95"
              title="Crear nota vinculada"
            >
              <BookOpen className="w-3.5 h-3.5 text-violet-400" />
              <span>Crear Nota</span>
            </button>
          )}

          {/* 3ª Comprobación Forense + Grounding Web */}
          <button
            type="button"
            onClick={handleTripleVerify}
            disabled={reauditing}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-cyan-600/15 hover:bg-cyan-600/25 disabled:opacity-60 text-cyan-200 border border-cyan-500/30 transition-all shadow-sm active:scale-95"
            title="Limpia bucles/errores ASR heredados, re-audita y verifica hechos con búsqueda web"
          >
            {reauditing ? (
              <Loader2 className="w-3.5 h-3.5 text-cyan-400 animate-spin" />
            ) : (
              <ShieldCheck className="w-3.5 h-3.5 text-cyan-400" />
            )}
            <span>
              {reauditing
                ? 'Auditando 3ª Pasada...'
                : meeting.qualityAudit?.tripleVerified
                  ? 'Re-verificar (3ª Pasada)'
                  : 'Verificar (3ª Pasada)'}
            </span>
          </button>

          {/* Botón de Material Visual / PDFs / YouTube */}
          <button
            type="button"
            onClick={() => setShowMaterialPanel(v => !v)}
            className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold border transition-all shadow-sm active:scale-95 ${
              showMaterialPanel || supportMaterials.length > 0
                ? 'bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border-amber-500/30'
                : 'bg-slate-800/80 hover:bg-slate-700/80 text-slate-200 border-slate-700'
            }`}
            title="Adjuntar PDFs de diapositivas, imágenes o videos de YouTube para análisis visual"
          >
            <span>📎</span>
            <span>Material / PDF / YouTube{supportMaterials.length > 0 ? ` (${supportMaterials.length})` : ''}</span>
          </button>

          {/* Generador de Reportes, Manuales ISO 82079, IEEE/APA y Presentaciones */}
          {onOpenDocGenerator && (
            <button
              type="button"
              onClick={() => onOpenDocGenerator(meeting)}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200 border border-indigo-500/35 transition-all shadow-sm active:scale-95"
              title="Generar Reporte, Manual Técnico (ISO 82079), Informe IEEE/APA o Presentación"
            >
              <FileText className="w-3.5 h-3.5 text-indigo-300" />
              <span>Reporte / Manual</span>
            </button>
          )}

          {/* Delete */}
          {onDeleteMeeting && (
            <button
              onClick={() => onDeleteMeeting(meeting.id)}
              className="p-2 rounded-xl text-slate-400 hover:text-red-400 hover:bg-red-500/10 border border-slate-800 hover:border-red-500/30 transition-all ml-auto"
              title="Eliminar reunión"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Error de 3ª Comprobación */}
      {reauditError && (
        <div className="bg-red-950/30 border border-red-500/30 rounded-xl p-3 flex items-center justify-between gap-3 text-xs text-red-200">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
            <span>Error en 3ª comprobación: {reauditError}</span>
          </div>
          <button
            type="button"
            onClick={() => setReauditError(null)}
            className="text-red-300 hover:text-white p-1"
            title="Cerrar alerta"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Reporte Forense de 3ª Comprobación */}
      {reauditReport && (
        <div className="bg-cyan-950/20 border border-cyan-500/30 rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-cyan-400" />
              <span className="text-xs font-bold uppercase tracking-wider text-cyan-300">
                Reporte de 3ª Comprobación
              </span>
              <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                Confianza {reauditReport.confidenceScore ?? '—'}/100
              </span>
              {reauditReport.pass3Model && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-mono bg-slate-800/80 border border-slate-700 text-slate-300">
                  {reauditReport.pass3Provider ? `${reauditReport.pass3Provider}: ` : ''}{reauditReport.pass3Model}
                </span>
              )}
              {reauditReport.grounded && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-500/15 border border-indigo-500/30 text-indigo-300">
                  <Globe className="w-3 h-3" /> Verificado en Web
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setReauditReport(null)}
              className="text-slate-400 hover:text-slate-200 p-1 rounded-lg hover:bg-slate-800/60 transition-colors"
              title="Ocultar reporte"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {typeof reauditReport.transcriptCharsBefore === 'number' && typeof reauditReport.transcriptCharsAfter === 'number' && (
            <div className="text-[11px] text-slate-400">
              Transcripción auditada: {reauditReport.transcriptCharsBefore.toLocaleString()} → {reauditReport.transcriptCharsAfter.toLocaleString()} caracteres
              {reauditReport.transcriptCharsBefore > reauditReport.transcriptCharsAfter
                ? ` (${(reauditReport.transcriptCharsBefore - reauditReport.transcriptCharsAfter).toLocaleString()} caracteres de bucles/ruido removidos)`
                : ''}
            </div>
          )}

          {Array.isArray(reauditReport.asrCorrections) && reauditReport.asrCorrections.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] font-bold text-amber-300 uppercase tracking-wide">
                Correcciones fonéticas ASR ({reauditReport.asrCorrections.length})
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {reauditReport.asrCorrections.map((c, idx) => (
                  <div key={idx} className="text-xs bg-slate-900/70 border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-300">
                    <span className="text-rose-300 line-through">{c.heard}</span>
                    <span className="mx-1.5 text-slate-500">→</span>
                    <span className="text-emerald-300 font-semibold">{c.corrected}</span>
                    {c.reason && <p className="text-[11px] text-slate-400 mt-0.5">{c.reason}</p>}
                  </div>
                ))}
              </div>
            </div>
          )}

          {Array.isArray(reauditReport.verifiedFacts) && reauditReport.verifiedFacts.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] font-bold text-cyan-300 uppercase tracking-wide">
                Hechos y datos verificados ({reauditReport.verifiedFacts.length})
              </div>
              <div className="space-y-1">
                {reauditReport.verifiedFacts.map((f, idx) => (
                  <div key={idx} className="text-xs bg-slate-900/70 border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-300 flex items-start gap-2">
                    <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase shrink-0 mt-0.5 ${
                      f.status === 'confirmado'
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                        : f.status === 'corregido'
                          ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                          : 'bg-slate-700/60 text-slate-300 border border-slate-600/40'
                    }`}>
                      {f.status || 'info'}
                    </span>
                    <div>
                      <span className="text-slate-200 font-medium">{f.claim}</span>
                      {f.detail && <p className="text-[11px] text-slate-400 mt-0.5">{f.detail}</p>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {Array.isArray(reauditReport.noiseWarnings) && reauditReport.noiseWarnings.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] font-bold text-slate-400 uppercase tracking-wide">
                Alertas de ruido residual
              </div>
              <ul className="list-disc list-inside text-xs text-slate-400 space-y-0.5">
                {reauditReport.noiseWarnings.map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          {Array.isArray(reauditReport.sources) && reauditReport.sources.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-cyan-500/20">
              <span className="text-[11px] text-slate-400 font-semibold">Fuentes web:</span>
              {reauditReport.sources.map((src, idx) => (
                <a
                  key={idx}
                  href={src.uri || src.url || '#'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] text-cyan-300 hover:text-cyan-200 underline decoration-cyan-500/40"
                >
                  <span>{src.title || src.uri || `Fuente ${idx + 1}`}</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Panel de Material de Apoyo Visual (PDFs, Diapositivas, Imágenes, YouTube y Enlaces) */}
      {(showMaterialPanel || supportMaterials.length > 0) && (
        <div className="bg-slate-950/60 border border-amber-500/25 rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm">{sessionCategory.emoji}</span>
              <span className="text-xs font-bold uppercase tracking-wider text-amber-300">
                Material Visual y Documentos de Apoyo ({supportMaterials.length})
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowMaterialPanel(false)}
              className="text-slate-400 hover:text-slate-200 p-1 rounded-lg hover:bg-slate-800/60 transition-colors"
              title="Ocultar panel de material"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {sessionCategory.isLearning && supportMaterials.length === 0 && (
            <p className="text-xs text-slate-300 leading-relaxed">
              Sesión identificada como <strong className="text-amber-200">{sessionCategory.label}</strong>: sube el PDF de la presentación, capturas o pega el enlace del video de YouTube para que Gemini vea los diagramas, tablas y comandos visualmente junto con tu grabación.
            </p>
          )}

          {materialError && (
            <div className="bg-red-950/30 border border-red-500/30 rounded-lg p-2.5 flex items-center justify-between gap-2 text-xs text-red-200">
              <span>{materialError}</span>
              <button type="button" onClick={() => setMaterialError(null)} className="text-red-300 hover:text-white p-0.5">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,image/png,image/jpeg,image/webp,video/mp4,video/webm,.txt,.md,.csv"
              multiple
              onChange={handleMaterialFilesSelected}
              className="hidden"
            />
            <button
              type="button"
              disabled={uploadingMaterial}
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-amber-500/20 hover:bg-amber-500/30 disabled:opacity-60 text-amber-200 border border-amber-500/35 transition-all shrink-0"
            >
              {uploadingMaterial ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
              <span>{uploadingMaterial ? (uploadProgressText || 'Analizando visualmente...') : 'Subir PDF / Video / Imagen'}</span>
            </button>

            <form onSubmit={handleAddMaterialUrl} className="flex-1 flex gap-2">
              <input
                type="url"
                value={materialUrlInput}
                onChange={(e) => setMaterialUrlInput(e.target.value)}
                disabled={uploadingMaterial}
                placeholder="Pega enlace de YouTube, video/PDF en Google Drive o web técnica..."
                className="flex-1 bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500"
              />
              <button
                type="submit"
                disabled={uploadingMaterial || !materialUrlInput.trim()}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-indigo-600/25 hover:bg-indigo-600/40 disabled:opacity-50 text-indigo-200 border border-indigo-500/35 transition-all shrink-0"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Analizar Video / Link</span>
              </button>
            </form>
          </div>

          {supportMaterials.length > 0 && (
            <div className="space-y-2 pt-1">
              {supportMaterials.map((mat) => {
                const isExpanded = expandedMaterialId === mat.id;
                const kindEmoji = (mat.kind === 'youtube' || mat.kind === 'video') ? '🎬' : mat.kind === 'image' ? '🖼️' : mat.kind === 'pdf' ? '📄' : '🔗';
                const transcriptWordCount = mat.transcriptWords || (mat.transcript ? String(mat.transcript).trim().split(/\s+/).filter(Boolean).length : 0);
                const match = mat.recordingMatch;
                const matchStatus = match?.status || null;
                const matchScore = Number.isFinite(Number(match?.score)) ? Number(match.score) : null;
                const matchBadgeCfg = matchStatus === 'coincide'
                  ? { label: `✅ Coincide con grabación${matchScore !== null ? ` (${matchScore}%)` : ''}`, cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40', boxCls: 'bg-emerald-950/30 border-emerald-500/30 text-emerald-200' }
                  : matchStatus === 'parcial'
                    ? { label: `⚠️ Coincidencia parcial${matchScore !== null ? ` (${matchScore}%)` : ''}`, cls: 'bg-amber-500/15 text-amber-300 border-amber-500/40', boxCls: 'bg-amber-950/30 border-amber-500/35 text-amber-200' }
                    : matchStatus === 'no_coincide'
                      ? { label: `❌ No coincide con grabación${matchScore !== null ? ` (${matchScore}%)` : ''}`, cls: 'bg-rose-500/15 text-rose-300 border-rose-500/40', boxCls: 'bg-rose-950/35 border-rose-500/40 text-rose-200' }
                      : matchStatus === 'sin_grabacion'
                        ? { label: 'ℹ️ Sin grabación para comparar', cls: 'bg-slate-800 text-slate-300 border-slate-700', boxCls: 'bg-slate-800/60 border-slate-700 text-slate-300' }
                        : null;
                return (
                  <div key={mat.id} className="bg-slate-900/80 border border-slate-800 rounded-xl p-3 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm">{kindEmoji}</span>
                          <span className="text-xs font-bold text-slate-100 break-words">{mat.title}</span>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            mat.visualAnalyzed
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                              : 'bg-slate-800 text-slate-300 border-slate-700'
                          }`}>
                            {mat.visualAnalyzed ? '👁️ Visto visualmente por IA' : '✓ Indexado para IA'}
                          </span>
                          {matchBadgeCfg && (
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${matchBadgeCfg.cls}`}>
                              {matchBadgeCfg.label}
                            </span>
                          )}
                          {transcriptWordCount > 0 && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                              📝 {transcriptWordCount.toLocaleString()} pal.
                            </span>
                          )}
                          {mat.analyzedBy && (
                            <span className="text-[10px] font-mono text-slate-500">{mat.analyzedBy}</span>
                          )}
                        </div>
                        {matchBadgeCfg && (match?.reason || match?.missingOrMismatch || (Array.isArray(match?.matchedTopics) && match.matchedTopics.length > 0)) && (
                          <div className={`mt-1 px-2.5 py-1.5 rounded-lg border text-[11px] leading-snug space-y-1 ${matchBadgeCfg.boxCls}`}>
                            {match?.reason && <p>{match.reason}</p>}
                            {match?.missingOrMismatch && (
                              <p className="opacity-90"><span className="font-semibold">Diferencia detectada:</span> {match.missingOrMismatch}</p>
                            )}
                            {Array.isArray(match?.matchedTopics) && match.matchedTopics.length > 0 && (
                              <p className="opacity-85"><span className="font-semibold">Temas en común:</span> {match.matchedTopics.join(', ')}</p>
                            )}
                          </div>
                        )}
                        {mat.summary && (
                          <p className="text-xs text-slate-300 leading-relaxed">{mat.summary}</p>
                        )}
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {mat.transcript && mat.transcript.length >= 30 && (
                          <button
                            type="button"
                            disabled={applyingTranscriptId === mat.id}
                            onClick={() => handleApplyMaterialTranscript(mat.id)}
                            className="px-2 py-1 rounded-lg text-[10px] font-bold bg-indigo-500/20 hover:bg-indigo-500/35 disabled:opacity-50 text-indigo-200 border border-indigo-500/35 transition-colors"
                            title="Guardar la transcripción de este video como transcripción principal de la sesión"
                          >
                            {applyingTranscriptId === mat.id ? 'Aplicando...' : 'Usar transcripción'}
                          </button>
                        )}
                        {mat.url && (
                          <a
                            href={mat.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="p-1.5 rounded-lg text-cyan-300 hover:bg-slate-800"
                            title="Abrir enlace original"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDeleteMaterial(mat.id)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                          title="Eliminar material"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {(Array.isArray(mat.visualInsights) && mat.visualInsights.length > 0 || mat.extractedContent || mat.transcript) && (
                      <div>
                        <button
                          type="button"
                          onClick={() => setExpandedMaterialId(isExpanded ? null : mat.id)}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-300 hover:text-amber-200"
                        >
                          {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                          <span>
                            {isExpanded
                              ? 'Ocultar detalle técnico extraído'
                              : `Ver hallazgos visuales y detalle (${mat.visualInsights?.length || 0})`}
                          </span>
                        </button>
                        {isExpanded && (
                          <div className="mt-2 pt-2 border-t border-slate-800 space-y-2 text-xs text-slate-300">
                            {Array.isArray(mat.visualInsights) && mat.visualInsights.length > 0 && (
                              <ul className="list-disc list-inside space-y-1 text-slate-200">
                                {mat.visualInsights.map((v, vi) => <li key={vi}>{v}</li>)}
                              </ul>
                            )}
                            {mat.extractedContent && (
                              <pre className="p-2.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-300 whitespace-pre-wrap max-h-56 overflow-y-auto">
                                {mat.extractedContent}
                              </pre>
                            )}
                            {mat.transcript && mat.transcript !== mat.extractedContent && (
                              <div className="space-y-1">
                                <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-300">
                                  Transcripción del video ({transcriptWordCount.toLocaleString()} palabras)
                                </div>
                                <pre className="p-2.5 rounded-lg bg-slate-950 border border-indigo-500/20 text-[11px] font-mono text-slate-300 whitespace-pre-wrap max-h-56 overflow-y-auto">
                                  {mat.transcript}
                                </pre>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Control Segmentado Editorial (Solo Móvil < md): evita sábanas infinitas */}
      <div className="md:hidden grid grid-cols-4 p-1 bg-slate-950/90 border border-white/[0.08] rounded-2xl gap-1">
        {[
          { key: 'summary', label: 'Resumen' },
          { key: 'tasks', label: `Acuerdos (${actionItems.length})` },
          { key: 'transcript', label: 'Texto' },
          { key: 'ask', label: 'IA' }
        ].map(tab => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setMobileSection(tab.key)}
            className={`py-2 px-1.5 rounded-xl text-[11px] font-bold transition-all truncate ${
              mobileSection === tab.key
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Executive Summary */}
      <div className={`${mobileSection === 'summary' ? 'block' : 'hidden md:block'} bg-indigo-950/20 border border-indigo-500/20 rounded-xl p-4`}>
        <div className="flex items-center gap-2 text-indigo-400 text-xs font-bold uppercase tracking-wider mb-2">
          <Lightbulb className="w-4 h-4" /> Resumen Ejecutivo
        </div>
        <p className="text-sm text-slate-200 leading-relaxed whitespace-pre-line max-h-60 overflow-y-auto pr-1">{meeting.summary}</p>
      </div>

      {/* Grid: Decisions & Proactive Advice */}
      <div className={`${mobileSection === 'summary' ? 'grid' : 'hidden md:grid'} grid-cols-1 md:grid-cols-2 gap-4 items-start`}>
        <div className="bg-slate-800/40 border border-slate-800 rounded-xl p-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 text-slate-200 text-xs font-bold uppercase tracking-wider mb-3">
              <span className="flex items-center gap-2">
                <Target className="w-4 h-4 text-amber-400" /> Decisiones Clave
              </span>
              {cleanDecisions.length > 0 && (
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-300 border border-amber-500/20">
                  {cleanDecisions.length}
                </span>
              )}
            </div>
            {cleanDecisions.length > 0 ? (
              <ul className={`space-y-2 ${showAllDecisions ? 'max-h-72 overflow-y-auto pr-1' : ''}`}>
                {(showAllDecisions ? cleanDecisions : cleanDecisions.slice(0, COMPACT_LIMIT)).map((dec, idx) => (
                  <li key={idx} className="flex items-start gap-2 text-xs text-slate-300 leading-relaxed">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400 mt-1.5 shrink-0" />
                    <span>{dec}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-slate-500 italic">No se registraron decisiones formales.</p>
            )}
          </div>
          {cleanDecisions.length > COMPACT_LIMIT && (
            <button
              type="button"
              onClick={() => setShowAllDecisions(v => !v)}
              className="mt-3 pt-2 border-t border-slate-800/80 w-full flex items-center justify-center gap-1.5 text-[11px] font-semibold text-amber-300 hover:text-amber-200 transition-colors"
            >
              {showAllDecisions ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              <span>{showAllDecisions ? 'Mostrar resumen compacto' : `Ver las ${cleanDecisions.length} decisiones`}</span>
            </button>
          )}
        </div>

        <div className="bg-slate-800/40 border border-slate-800 rounded-xl p-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 text-slate-200 text-xs font-bold uppercase tracking-wider mb-3">
              <span className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-indigo-400" /> Consejos Proactivos del Asistente
              </span>
              {cleanAdvice.length > 0 && (
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-300 border border-indigo-500/20">
                  {cleanAdvice.length}
                </span>
              )}
            </div>
            {cleanAdvice.length > 0 ? (
              <ul className={`space-y-2 ${showAllAdvice ? 'max-h-72 overflow-y-auto pr-1' : ''}`}>
                {(showAllAdvice ? cleanAdvice : cleanAdvice.slice(0, COMPACT_LIMIT)).map((adv, idx) => (
                  <li key={idx} className="flex items-start gap-2 text-xs text-indigo-200 leading-relaxed">
                    <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 mt-1.5 shrink-0" />
                    <span>{adv}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-slate-500 italic">Sin alertas ni riesgos identificados.</p>
            )}
          </div>
          {cleanAdvice.length > COMPACT_LIMIT && (
            <button
              type="button"
              onClick={() => setShowAllAdvice(v => !v)}
              className="mt-3 pt-2 border-t border-slate-800/80 w-full flex items-center justify-center gap-1.5 text-[11px] font-semibold text-indigo-300 hover:text-indigo-200 transition-colors"
            >
              {showAllAdvice ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              <span>{showAllAdvice ? 'Mostrar resumen compacto' : `Ver los ${cleanAdvice.length} consejos`}</span>
            </button>
          )}
        </div>
      </div>

      {/* Action Items */}
      <div className={`${mobileSection === 'tasks' ? 'block' : 'hidden md:block'} bg-slate-800/40 border border-slate-800 rounded-xl p-4`}>
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2 text-slate-200 text-xs font-bold uppercase tracking-wider">
            <CheckSquare className="w-4 h-4 text-emerald-400" />
            Tareas y Compromisos ({actionItems.filter(a => a.completed).length}/{actionItems.length})
          </div>
          {actionItems.length > COMPACT_LIMIT && (
            <button
              type="button"
              onClick={() => setShowAllTasks(v => !v)}
              className="flex items-center gap-1 text-[11px] font-semibold text-emerald-300 hover:text-emerald-200 transition-colors"
            >
              {showAllTasks ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              <span>{showAllTasks ? 'Compactar' : `Ver todas (${actionItems.length})`}</span>
            </button>
          )}
        </div>

        {actionItems && actionItems.length > 0 ? (
          <div className={`space-y-2 ${showAllTasks ? 'max-h-80 overflow-y-auto pr-1' : ''}`}>
            {(showAllTasks ? actionItems : actionItems.slice(0, COMPACT_LIMIT)).map((item, idx) => (
              <div
                key={idx}
                onClick={() => toggleTask(idx)}
                className={`flex items-start justify-between p-3 rounded-xl border transition-all cursor-pointer ${
                  item.completed
                    ? 'bg-slate-900/40 border-slate-800/50 opacity-60'
                    : 'bg-slate-800/80 hover:bg-slate-800 border-slate-700/60'
                }`}
              >
                <div className="flex items-start gap-3">
                  <button className="mt-0.5 text-slate-400 hover:text-emerald-400 transition-colors">
                    {item.completed ? <CheckSquare className="w-4 h-4 text-emerald-400" /> : <Square className="w-4 h-4 text-slate-500" />}
                  </button>
                  <div>
                    <p className={`text-sm text-slate-100 ${item.completed ? 'line-through text-slate-400' : ''}`}>
                      {item.task}
                    </p>
                    <div className="flex items-center gap-3 mt-1 text-xs text-slate-400">
                      {item.assignee && (
                        <span className="flex items-center gap-1"><User className="w-3 h-3 text-slate-500" />{item.assignee}</span>
                      )}
                      {item.deadline && (
                        <span className="flex items-center gap-1"><Clock className="w-3 h-3 text-slate-500" />{item.deadline}</span>
                      )}
                    </div>
                  </div>
                </div>

                {item.priority && (
                  <span className={`text-[10px] font-semibold px-2 py-0.5 rounded border uppercase shrink-0 ${priorityColor(item.priority)}`}>
                    {item.priority}
                  </span>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-slate-500 italic">No se detectaron tareas pendientes.</p>
        )}
      </div>

      {/* Seccion Dedicada: Grabacion & Transcripcion Completa */}
      {(meeting.transcript || meeting.audioUrl) && (
        <div className={`${mobileSection === 'transcript' ? 'block' : 'hidden md:block'} border border-slate-800 rounded-2xl overflow-hidden bg-slate-900/60 shadow-md`}>
          <button
            onClick={() => setShowTranscript(!showTranscript)}
            className="hidden md:flex w-full items-center justify-between p-4 bg-slate-800/40 hover:bg-slate-800/70 text-left transition-colors text-xs font-bold text-slate-300"
          >
            <span className="flex items-center gap-2">
              <FileText className="w-4 h-4 text-indigo-400" />
              <span>Registro Completo: Grabación y Transcripción Textual</span>
            </span>
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-mono text-slate-400 font-normal">
                {meeting.transcript ? meeting.transcript.split(/\s+/).filter(Boolean).length + ' palabras' : ''}
              </span>
              {showTranscript ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </div>
          </button>

          {(showTranscript || mobileSection === 'transcript') && (
            <div className="p-4 bg-slate-950/80 md:border-t border-slate-800 space-y-3">
              {meeting.audioUrl && (
                <div className="p-3 bg-slate-900 rounded-xl border border-slate-800 flex items-center gap-3">
                  <Volume2 className="w-4 h-4 text-indigo-400 shrink-0" />
                  <audio controls src={meeting.audioUrl} className="w-full h-8" />
                </div>
              )}

              {meeting.transcript && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                      Transcripción ({meeting.transcript.split(/\s+/).filter(Boolean).length} palabras)
                    </span>
                    <button
                      onClick={handleCopyTranscript}
                      className="flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 transition-colors shrink-0"
                    >
                      {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      {copied ? 'Copiado' : 'Copiar Todo'}
                    </button>
                  </div>
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
                    <input
                      type="text"
                      value={transcriptQuery}
                      onChange={(e) => setTranscriptQuery(e.target.value)}
                      placeholder="Buscar palabra o tema dentro de la transcripción..."
                      className="w-full bg-slate-900 border border-slate-800 rounded-xl pl-8 pr-3 py-2 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div className="p-3.5 bg-slate-900/90 rounded-xl border border-slate-800 text-xs font-mono text-slate-300 leading-relaxed max-h-[52vh] md:max-h-80 overflow-y-auto whitespace-pre-wrap selection:bg-indigo-600">
                    {transcriptQuery.trim()
                      ? meeting.transcript
                          .split(/(?<=[.!?])\s+/)
                          .filter(s => s.toLowerCase().includes(transcriptQuery.trim().toLowerCase()))
                          .join('\n\n') || 'Sin coincidencias para esa búsqueda.'
                      : meeting.transcript}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* SECCIÓN INTERACTIVA: CHAT CON LA IA SOBRE ESTA REUNIÓN ESPECÍFICA  */}
      {/* =================================================================== */}
      <div className={`${mobileSection === 'ask' ? 'block' : 'hidden md:block'} bg-slate-950/90 border border-indigo-500/25 rounded-3xl p-4 sm:p-6 shadow-2xl space-y-4`}>
        {/* Cabecera del Chat */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800/80 pb-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-2xl bg-gradient-to-tr from-indigo-600 via-purple-600 to-pink-600 flex items-center justify-center text-white shadow-lg shadow-indigo-500/25 shrink-0">
              <Brain className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-bold text-slate-100 flex items-center gap-2">
                Consultar con la IA sobre esta Reunión
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 font-bold">
                  Enfocado al 100%
                </span>
              </h3>
              <p className="text-[11px] text-slate-400">
                Pregunta cualquier detalle basado en la transcripción, acuerdos y audio de este registro
              </p>
            </div>
          </div>

          <span className="text-[11px] text-slate-400 font-mono hidden sm:inline">
            Registro #{meeting.id ? String(meeting.id).substring(0, 8) : ''}
          </span>
        </div>

        {/* Chips de Preguntas Rápidas */}
        <div className="space-y-1.5">
          <span className="text-[11px] font-semibold text-slate-400">Consultas rápidas sugeridas:</span>
          <div className="flex flex-nowrap md:flex-wrap gap-2 overflow-x-auto pb-1">
            {[
              '¿Cuáles fueron los compromisos y plazos clave?',
              'Redacta un correo ejecutivo de seguimiento',
              '¿Se mencionaron costos, presupuestos o fechas?',
              'Sintetiza la postura y opiniones de los participantes'
            ].map((chip, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => askMeetingAi(chip)}
                disabled={meetingChatLoading}
                className="text-[11px] px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-indigo-300 border border-indigo-500/20 hover:border-indigo-500/40 transition-all font-medium active:scale-95 disabled:opacity-40 text-left shrink-0 md:shrink"
              >
                ⚡ {chip}
              </button>
            ))}
          </div>
        </div>

        {/* Ventana de Mensajes */}
        <div className="bg-slate-900/80 border border-slate-800/90 rounded-2xl p-4 h-64 overflow-y-auto space-y-3.5 shadow-inner">
          {meetingChatMessages.map((msg, idx) => (
            <div key={idx} className={`flex gap-2.5 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
              {msg.role === 'assistant' && (
                <div className="w-7 h-7 rounded-xl bg-indigo-600/25 text-indigo-400 flex items-center justify-center text-xs font-bold shrink-0 border border-indigo-500/30">
                  <Brain className="w-3.5 h-3.5" />
                </div>
              )}
              <div
                className={`max-w-[85%] sm:max-w-[75%] rounded-2xl px-4 py-3 text-xs sm:text-sm leading-relaxed ${
                  msg.role === 'user'
                    ? 'bg-gradient-to-r from-indigo-600 to-blue-600 text-white shadow-md shadow-indigo-600/20 font-medium whitespace-pre-wrap'
                    : 'bg-slate-950/90 border border-slate-800/90 text-slate-200 font-sans shadow-sm space-y-2'
                }`}
              >
                {msg.role === 'user' ? msg.text : <MarkdownText text={msg.text} />}
                {msg.role === 'assistant' && (msg.model || msg.grounded || (msg.sources && msg.sources.length > 0)) && (
                  <div className="pt-2 mt-2 border-t border-slate-800/80 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                    {msg.model && (
                      <span className="px-2 py-0.5 rounded-full bg-slate-900 border border-slate-700/70 text-slate-300 font-mono">
                        {msg.model}
                      </span>
                    )}
                    {msg.grounded && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-semibold">
                        <Globe className="w-2.5 h-2.5" /> Verificado en Web
                      </span>
                    )}
                    {Array.isArray(msg.sources) && msg.sources.slice(0, 3).map((src, sIdx) => (
                      <a
                        key={sIdx}
                        href={src.uri}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/10 border border-indigo-500/25 text-indigo-300 hover:text-indigo-200 truncate max-w-[180px]"
                        title={src.title}
                      >
                        <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                        <span className="truncate">{src.title}</span>
                      </a>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}

          {meetingChatLoading && (
            <div className="flex items-center gap-2 text-xs text-indigo-300 pl-2">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
              <span>La IA está consultando la transcripción de esta reunión...</span>
            </div>
          )}

          <div ref={chatEndRef} />
        </div>

        {/* Formulario de Entrada */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            askMeetingAi();
          }}
          className="flex items-center gap-2 pt-1"
        >
          <input
            type="text"
            value={meetingChatInput}
            onChange={(e) => setMeetingChatInput(e.target.value)}
            placeholder="Pregúntale a la IA sobre esta reunión: '¿Qué dijo Carlos?', '¿Cuál es el siguiente paso?'..."
            className="flex-1 bg-slate-900/90 border border-slate-700/80 rounded-2xl px-4 py-3 text-xs sm:text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition-all shadow-inner"
          />
          <button
            type="submit"
            disabled={meetingChatLoading || !meetingChatInput.trim()}
            className="flex items-center justify-center gap-1.5 px-5 py-3 rounded-2xl text-xs sm:text-sm font-bold bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white shadow-lg shadow-indigo-500/25 transition-all disabled:opacity-40 active:scale-95 shrink-0"
          >
            <Send className="w-4 h-4" />
            <span className="hidden sm:inline">Preguntar</span>
          </button>
        </form>
      </div>

    </div>
  );
}
