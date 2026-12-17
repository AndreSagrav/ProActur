import React, { useState, useEffect } from 'react';
import {
  X, FileText, Sparkles, Loader2, Copy, Check, BookOpen, Globe, ExternalLink,
  CheckSquare, Square, AlertTriangle, ChevronDown, ChevronUp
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
      throw new Error('El servidor agotó el tiempo límite (60s) generando el documento. Intenta seleccionando menos sesiones.');
    }
    throw new Error(`Respuesta inválida del servidor (HTTP ${res.status}): ${text.slice(0, 140)}`);
  }
}

const DOC_TYPES = [
  { id: 'executive_report', emoji: '📊', label: 'Reporte Ejecutivo', desc: 'Hallazgos, decisiones, riesgos y plan de acción' },
  { id: 'technical_manual', emoji: '📘', label: 'Manual Técnico / SOP', desc: 'Procedimientos paso a paso, comandos y troubleshooting' },
  { id: 'study_guide', emoji: '🎓', label: 'Guía de Certificación', desc: 'Temas, umbrales, glosario y preguntas tipo examen' },
  { id: 'diagnostic_report', emoji: '🛠️', label: 'Informe de Diagnóstico', desc: 'Evidencia, causa raíz y acciones correctivas' },
  { id: 'formal_minutes', emoji: '📋', label: 'Minuta Formal / Acta', desc: 'Orden del día, acuerdos y matriz de compromisos' },
  { id: 'presentation_deck', emoji: '🖥️', label: 'Presentación', desc: 'Diapositivas con puntos clave y notas del orador' },
  { id: 'custom', emoji: '✨', label: 'Personalizado', desc: 'Tú defines el alcance en las instrucciones' }
];

const FORMAT_STYLES = [
  { id: 'auto', label: 'Automático', hint: 'El más adecuado según el tipo de documento' },
  { id: 'ieee', label: 'IEEE', hint: 'Informes técnicos y de ingeniería (secciones I, II, III, referencias [1])' },
  { id: 'apa7', label: 'APA 7ª Ed.', hint: 'Informes académicos, guías de estudio y trabajos formales' },
  { id: 'iso82079', label: 'ISO/IEC/IEEE 82079-1', hint: 'Norma internacional para manuales e instrucciones de uso (SOP)' },
  { id: 'presentation', label: 'Presentación (Slides)', hint: 'Diapositivas escaneables con notas del orador' },
  { id: 'corporate', label: 'Ejecutivo Corporativo', hint: 'Documento gerencial moderno orientado a decisiones' }
];

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function inlineMd(text = '') {
  let out = escapeHtml(text);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>');
  return out;
}

function markdownToEditorialHtml(md = '') {
  const lines = String(md || '').split(/\r?\n/);
  const html = [];
  let i = 0;
  const fence = '```';

  const isTableLine = (l) => l.trim().startsWith('|') && l.trim().indexOf('|', 1) !== -1;
  const isSepRow = (cells) => cells.length > 0 && cells.every(c => /^:?-{2,}:?$/.test(c.trim()));
  const parseRow = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.startsWith(fence)) {
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
      html.push('<pre><code>' + escapeHtml(codeLines.join('\n')) + '</code></pre>');
      continue;
    }

    if (!trimmed) { i++; continue; }

    if (/^---+$/.test(trimmed)) { html.push('<hr/>'); i++; continue; }

    const h = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (h) {
      const lvl = h[1].length;
      html.push('<h' + lvl + '>' + inlineMd(h[2]) + '</h' + lvl + '>');
      i++;
      continue;
    }

    if (isTableLine(trimmed)) {
      const rows = [];
      while (i < lines.length && (isTableLine(lines[i]) || (!lines[i].trim() && i + 1 < lines.length && isTableLine(lines[i + 1])))) {
        if (lines[i].trim()) rows.push(parseRow(lines[i]));
        i++;
      }
      const hasHeader = rows.length >= 2 && isSepRow(rows[1]);
      const head = hasHeader ? rows[0] : null;
      const body = (hasHeader ? rows.slice(2) : rows).filter(r => !isSepRow(r));
      let t = '<table>';
      if (head) t += '<thead><tr>' + head.map(c => '<th>' + inlineMd(c) + '</th>').join('') + '</tr></thead>';
      t += '<tbody>' + body.map(r => '<tr>' + r.map(c => '<td>' + inlineMd(c) + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
      html.push(t);
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      const q = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        q.push(inlineMd(lines[i].replace(/^\s*>\s?/, '')));
        i++;
      }
      html.push('<blockquote>' + q.join('<br/>') + '</blockquote>');
      continue;
    }

    if (/^\s*[-*•]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push('<li>' + inlineMd(lines[i].replace(/^\s*[-*•]\s+/, '')) + '</li>');
        i++;
      }
      html.push('<ul>' + items.join('') + '</ul>');
      continue;
    }

    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push('<li>' + inlineMd(lines[i].replace(/^\s*\d+[.)]\s+/, '')) + '</li>');
        i++;
      }
      html.push('<ol>' + items.join('') + '</ol>');
      continue;
    }

    html.push('<p>' + inlineMd(trimmed) + '</p>');
    i++;
  }

  return html.join('\n');
}

const PRINT_CSS = [
  '@page { margin: 18mm; }',
  'body { font-family: "Segoe UI", Inter, system-ui, Arial, sans-serif; color: #0f172a; line-height: 1.55; font-size: 11pt; max-width: 820px; margin: 0 auto; padding: 16px; }',
  '.doc-header { border: 1px solid #cbd5e1; border-left: 6px solid #4f46e5; border-radius: 8px; padding: 12px 16px; margin-bottom: 22px; background: #f8fafc; }',
  '.doc-header .brand { font-size: 9pt; font-weight: 700; color: #4f46e5; letter-spacing: 0.08em; text-transform: uppercase; }',
  '.doc-header .meta { font-size: 9pt; color: #475569; margin-top: 4px; }',
  'h1 { font-size: 20pt; margin: 6px 0 14px; color: #0f172a; }',
  'h2 { font-size: 14pt; margin: 22px 0 8px; color: #1e293b; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; }',
  'h3 { font-size: 12pt; margin: 16px 0 6px; color: #334155; }',
  'h4 { font-size: 11pt; margin: 12px 0 4px; color: #334155; }',
  'p { margin: 6px 0; }',
  'table { width: 100%; border-collapse: collapse; margin: 10px 0 14px; font-size: 9.5pt; }',
  'th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; vertical-align: top; }',
  'th { background: #eef2ff; color: #1e1b4b; }',
  'pre { background: #0f172a; color: #e2e8f0; padding: 10px 12px; border-radius: 6px; font-size: 9pt; white-space: pre-wrap; }',
  'code { font-family: Consolas, "Courier New", monospace; background: #f1f5f9; padding: 1px 4px; border-radius: 3px; font-size: 9pt; }',
  'pre code { background: transparent; padding: 0; color: inherit; }',
  'blockquote { border-left: 4px solid #f59e0b; background: #fffbeb; margin: 10px 0; padding: 8px 12px; color: #78350f; }',
  'ul, ol { margin: 6px 0 6px 22px; }',
  'hr { border: none; border-top: 1px solid #e2e8f0; margin: 16px 0; }',
  '.doc-sources { margin-top: 26px; font-size: 8.5pt; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 8px; }'
].join('\n');

function slugify(str = 'documento') {
  return String(str)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 70) || 'documento';
}

function buildFullHtml(doc, title, markdown) {
  const dateStr = new Date(doc?.generatedAt || Date.now()).toLocaleDateString('es-CR', { year: 'numeric', month: 'long', day: 'numeric' });
  const sessions = Array.isArray(doc?.sourceMeetings) && doc.sourceMeetings.length > 0
    ? doc.sourceMeetings.map(s => escapeHtml(s.title)).join(' · ')
    : 'Sin sesiones vinculadas';
  const sourcesHtml = Array.isArray(doc?.sources) && doc.sources.length > 0
    ? '<div class="doc-sources"><strong>Fuentes de verificación web:</strong><br/>' +
      doc.sources.map((s, idx) => '[' + (idx + 1) + '] ' + escapeHtml(s.title || s.uri || '') + ' — ' + escapeHtml(s.uri || s.url || '')).join('<br/>') +
      '</div>'
    : '';

  return '<div class="doc-header">' +
    '<div class="brand">ProActur AI · ' + escapeHtml(doc?.docTypeLabel || 'Documento') + ' · ' + escapeHtml(doc?.formatStyleLabel || '') + '</div>' +
    '<div class="meta">Fecha: ' + escapeHtml(dateStr) + ' | Sesiones fuente: ' + sessions + '</div>' +
    '</div>' +
    markdownToEditorialHtml(markdown) +
    sourcesHtml;
}

export default function DocumentGeneratorModal({ isOpen, onClose, meetings = [], initialMeetingIds = [], onNoteSaved = null }) {
  const [docType, setDocType] = useState('executive_report');
  const [formatStyle, setFormatStyle] = useState('auto');
  const [selectedIds, setSelectedIds] = useState([]);
  const [showSources, setShowSources] = useState(true);
  const [customTitle, setCustomTitle] = useState('');
  const [audience, setAudience] = useState('');
  const [instructions, setInstructions] = useState('');
  const [includeWeb, setIncludeWeb] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState(null);
  const [doc, setDoc] = useState(null);
  const [docTitle, setDocTitle] = useState('');
  const [editableMarkdown, setEditableMarkdown] = useState('');
  const [editMode, setEditMode] = useState(false);
  const [copied, setCopied] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [savedToNotebook, setSavedToNotebook] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setSelectedIds(Array.isArray(initialMeetingIds) ? [...initialMeetingIds] : []);
      setError(null);
      setSavedToNotebook(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  if (!isOpen) return null;

  const sortedMeetings = [...(meetings || [])].sort(
    (a, b) => new Date(b?.createdAt || 0) - new Date(a?.createdAt || 0)
  );

  const toggleMeeting = (id) => {
    setSelectedIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  };

  const handleGenerate = async () => {
    if (generating) return;
    if (selectedIds.length === 0 && !instructions.trim() && !customTitle.trim()) {
      setError('Selecciona al menos una sesión fuente o escribe instrucciones para el documento.');
      return;
    }
    setGenerating(true);
    setError(null);
    setSavedToNotebook(false);
    try {
      const res = await fetch(`${API}/api/documents/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          docType,
          formatStyle,
          meetingIds: selectedIds,
          customTitle: customTitle.trim(),
          audience: audience.trim(),
          instructions: instructions.trim(),
          includeWebVerification: includeWeb
        })
      });
      const data = await parseJsonSafe(res);
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      const d = data.document || {};
      setDoc(d);
      setDocTitle(d.title || customTitle || 'Documento');
      setEditableMarkdown(d.markdown || '');
      setEditMode(false);
    } catch (err) {
      setError(err.message || 'No se pudo generar el documento.');
    } finally {
      setGenerating(false);
    }
  };

  const downloadBlob = (content, mime, filename) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const exportPrintPdf = () => {
    if (!doc) return;
    const win = window.open('', '_blank', 'width=960,height=800');
    if (!win) {
      alert('El navegador bloqueó la ventana emergente. Permite ventanas emergentes para imprimir o guardar como PDF.');
      return;
    }
    const body = buildFullHtml(doc, docTitle, editableMarkdown);
    win.document.open();
    win.document.write(
      '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"/><title>' + escapeHtml(docTitle) +
      '</title><style>' + PRINT_CSS + '</style></head><body>' + body + '</body></html>'
    );
    win.document.close();
    win.focus();
    setTimeout(() => {
      try { win.print(); } catch (_) {}
    }, 450);
  };

  const exportWordDoc = () => {
    if (!doc) return;
    const body = buildFullHtml(doc, docTitle, editableMarkdown);
    const html =
      '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">' +
      '<head><meta charset="utf-8"/><title>' + escapeHtml(docTitle) + '</title><style>' + PRINT_CSS + '</style></head><body>' +
      body + '</body></html>';
    downloadBlob('\ufeff' + html, 'application/msword;charset=utf-8', slugify(docTitle) + '.doc');
  };

  const exportMarkdownFile = () => {
    if (!doc) return;
    downloadBlob(editableMarkdown, 'text/markdown;charset=utf-8', slugify(docTitle) + '.md');
  };

  const handleCopy = () => {
    navigator.clipboard.writeText(editableMarkdown);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleSaveToNotebook = async () => {
    if (!doc || savingNote) return;
    setSavingNote(true);
    try {
      const res = await fetch(`${API}/api/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: docTitle,
          contentText: editableMarkdown,
          mode: 'keyboard',
          tags: ['documento-ia', doc.docType || 'documento', doc.formatStyle || 'auto'],
          meetingId: selectedIds.length === 1 ? selectedIds[0] : null
        })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setSavedToNotebook(true);
      onNoteSaved?.();
    } catch (err) {
      setError('No se pudo guardar en el Cuaderno: ' + (err.message || 'error desconocido'));
    } finally {
      setSavingNote(false);
    }
  };

  const activeFormatHint = FORMAT_STYLES.find(f => f.id === formatStyle)?.hint || '';

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-2 sm:p-4 bg-black/75 backdrop-blur-sm">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-5xl max-h-[94vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Encabezado */}
        <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-bold text-slate-100">Generador de Reportes, Manuales y Documentos</h3>
              <p className="text-[11px] text-slate-400">IEEE · APA 7 · ISO/IEC/IEEE 82079-1 · Presentaciones · Ejecutivo</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-200 hover:bg-slate-800"
            title="Cerrar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {/* Configuración */}
          <div className="space-y-4">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">1. Tipo de documento</div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                {DOC_TYPES.map(t => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setDocType(t.id)}
                    className={`text-left p-2.5 rounded-xl border transition-all ${
                      docType === t.id
                        ? 'bg-indigo-600/20 border-indigo-500/60 shadow-sm'
                        : 'bg-slate-950/50 border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    <div className="text-xs font-bold text-slate-100">{t.emoji} {t.label}</div>
                    <div className="text-[10px] text-slate-400 mt-0.5 leading-snug">{t.desc}</div>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">2. Norma / estilo de formato</div>
              <div className="flex flex-wrap gap-1.5">
                {FORMAT_STYLES.map(f => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setFormatStyle(f.id)}
                    title={f.hint}
                    className={`px-3 py-1.5 rounded-lg text-[11px] font-bold border transition-all ${
                      formatStyle === f.id
                        ? 'bg-amber-500/20 text-amber-200 border-amber-500/50'
                        : 'bg-slate-950/50 text-slate-300 border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              {activeFormatHint && <p className="text-[11px] text-slate-500 mt-1.5">{activeFormatHint}</p>}
            </div>

            <div className="bg-slate-950/40 border border-slate-800 rounded-xl">
              <button
                type="button"
                onClick={() => setShowSources(v => !v)}
                className="w-full flex items-center justify-between px-3 py-2.5 text-xs font-bold text-slate-200"
              >
                <span>3. Sesiones fuente ({selectedIds.length} seleccionadas)</span>
                {showSources ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>
              {showSources && (
                <div className="px-3 pb-3 space-y-2">
                  <div className="flex gap-3 text-[11px]">
                    <button type="button" className="text-indigo-300 hover:text-indigo-200 font-semibold" onClick={() => setSelectedIds(sortedMeetings.map(m => m.id))}>
                      Seleccionar todas
                    </button>
                    <button type="button" className="text-slate-400 hover:text-slate-200 font-semibold" onClick={() => setSelectedIds([])}>
                      Ninguna (desde cero)
                    </button>
                  </div>
                  <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                    {sortedMeetings.length === 0 && (
                      <p className="text-[11px] text-slate-500 italic">No hay reuniones registradas.</p>
                    )}
                    {sortedMeetings.map(m => {
                      const checked = selectedIds.includes(m.id);
                      const matCount = Array.isArray(m.supportMaterials) ? m.supportMaterials.length : 0;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => toggleMeeting(m.id)}
                          className={`w-full flex items-center gap-2 text-left px-2.5 py-1.5 rounded-lg border text-xs transition-all ${
                            checked ? 'bg-indigo-600/15 border-indigo-500/40 text-slate-100' : 'bg-slate-900/60 border-slate-800 text-slate-300 hover:border-slate-700'
                          }`}
                        >
                          {checked ? <CheckSquare className="w-4 h-4 text-indigo-300 shrink-0" /> : <Square className="w-4 h-4 text-slate-500 shrink-0" />}
                          <span className="flex-1 truncate">{m.title || 'Reunión sin título'}</span>
                          {matCount > 0 && <span className="text-[10px] text-amber-300 font-bold shrink-0">📎 {matCount}</span>}
                          <span className="text-[10px] text-slate-500 shrink-0">
                            {new Date(m.createdAt || Date.now()).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              <input
                type="text"
                value={customTitle}
                onChange={(e) => setCustomTitle(e.target.value)}
                placeholder="Título (opcional)"
                className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
              />
              <input
                type="text"
                value={audience}
                onChange={(e) => setAudience(e.target.value)}
                placeholder="Audiencia (opcional: Gerencia, Técnicos de campo...)"
                className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
              />
            </div>
            <textarea
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              rows={3}
              placeholder="Instrucciones adicionales (opcional). Ej: Enfocarse en troubleshooting de ONUs de terceros y presupuesto óptico."
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-500 resize-y"
            />

            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeWeb}
                  onChange={(e) => setIncludeWeb(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-700 bg-slate-900"
                />
                <Globe className="w-3.5 h-3.5 text-indigo-300" />
                Verificar y enriquecer con búsqueda web
              </label>
              <button
                type="button"
                onClick={handleGenerate}
                disabled={generating}
                className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 disabled:opacity-60 text-white shadow-md transition-all active:scale-95"
              >
                {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                <span>{generating ? 'Redactando documento profesional...' : (doc ? 'Regenerar Documento' : 'Generar Documento con IA')}</span>
              </button>
            </div>

            {error && (
              <div className="bg-red-950/30 border border-red-500/30 rounded-xl p-2.5 flex items-center gap-2 text-xs text-red-200">
                <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
                <span>{error}</span>
              </div>
            )}
          </div>

          {/* Resultado */}
          {doc && (
            <div className="border border-slate-800 rounded-2xl overflow-hidden">
              <div className="bg-slate-950/70 px-3 sm:px-4 py-3 border-b border-slate-800 space-y-2.5">
                <input
                  type="text"
                  value={docTitle}
                  onChange={(e) => setDocTitle(e.target.value)}
                  className="w-full bg-transparent text-sm sm:text-base font-bold text-slate-100 focus:outline-none border-b border-transparent focus:border-indigo-500 pb-0.5"
                />
                <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                  <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-200 border border-indigo-500/30 font-bold">{doc.docTypeLabel}</span>
                  <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-200 border border-amber-500/30 font-bold">{doc.formatStyleLabel}</span>
                  {doc.model && (
                    <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700 font-mono">
                      {doc.provider ? `${doc.provider}: ` : ''}{doc.model}
                    </span>
                  )}
                  {doc.grounded && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-bold">
                      <Globe className="w-3 h-3" /> Verificado en Web
                    </span>
                  )}
                  {doc.coverageStats && (
                    <span className="px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-200 border border-sky-500/30 font-semibold">
                      {doc.coverageStats.meetingsCount || 0} sesiones · {doc.coverageStats.materialsCount || 0} archivos/enlaces ({Math.round(((doc.coverageStats.totalTranscriptChars || 0) + (doc.coverageStats.totalMaterialsChars || 0)) / 1000)}k chars)
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" onClick={exportPrintPdf} className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-rose-600/20 hover:bg-rose-600/30 text-rose-200 border border-rose-500/30">
                    🖨️ PDF / Imprimir
                  </button>
                  <button type="button" onClick={exportWordDoc} className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-blue-600/20 hover:bg-blue-600/30 text-blue-200 border border-blue-500/30">
                    📘 Word (.doc)
                  </button>
                  <button type="button" onClick={exportMarkdownFile} className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700">
                    ⬇️ .md
                  </button>
                  <button type="button" onClick={handleCopy} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-[11px] font-bold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700">
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    {copied ? 'Copiado' : 'Copiar'}
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveToNotebook}
                    disabled={savingNote || savedToNotebook}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-[11px] font-bold bg-emerald-600/20 hover:bg-emerald-600/30 disabled:opacity-70 text-emerald-200 border border-emerald-500/30"
                  >
                    {savingNote ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <BookOpen className="w-3.5 h-3.5" />}
                    {savedToNotebook ? 'Guardado en Cuaderno' : 'Guardar en Cuaderno'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditMode(v => !v)}
                    className="ml-auto px-3 py-1.5 rounded-lg text-[11px] font-bold bg-violet-600/20 hover:bg-violet-600/30 text-violet-200 border border-violet-500/30"
                  >
                    {editMode ? '👁️ Vista Previa' : '✏️ Editar Markdown'}
                  </button>
                </div>
              </div>

              <div className="p-4 sm:p-5 bg-slate-900">
                {editMode ? (
                  <textarea
                    value={editableMarkdown}
                    onChange={(e) => setEditableMarkdown(e.target.value)}
                    className="w-full min-h-[55vh] bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs font-mono text-slate-200 focus:outline-none focus:border-indigo-500"
                  />
                ) : (
                  <div className="text-sm text-slate-200">
                    <MarkdownText text={editableMarkdown} />
                  </div>
                )}

                {Array.isArray(doc.sources) && doc.sources.length > 0 && (
                  <div className="mt-4 pt-3 border-t border-slate-800 flex flex-wrap items-center gap-2">
                    <span className="text-[11px] text-slate-400 font-semibold">Fuentes web:</span>
                    {doc.sources.map((s, idx) => (
                      <a
                        key={idx}
                        href={s.uri || s.url || '#'}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] text-cyan-300 hover:text-cyan-200 underline decoration-cyan-500/40"
                      >
                        <span>{s.title || s.uri || `Fuente ${idx + 1}`}</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
