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

function slugifyHeading(text = '') {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-') || 'seccion';
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function inlineMd(text = '') {
  let out = escapeHtml(text);
  const codeSpans = [];
  out = out.replace(/`([^`]+)`/g, (_, code) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code>${code}</code>`);
    return `@@CODESPAN_${idx}@@`;
  });

  const links = [];
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
    const idx = links.length;
    const isExternal = /^https?:\/\//i.test(href);
    const attrs = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';
    links.push(`<a href="${href}"${attrs}>${label}</a>`);
    return `@@LINK_${idx}@@`;
  });

  out = out.replace(/\$([^$\n]+)\$/g, (_, expr) => {
    const clean = expr
      .replace(/\\text\{([^}]*)\}/g, '$1')
      .replace(/\\ge/g, '≥')
      .replace(/\\le/g, '≤')
      .replace(/\\\s+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return `<span class="math-inline">${clean}</span>`;
  });

  out = out.replace(/\*\*((?:(?!\*\*).)+?)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  out = out.replace(/(^|\s)(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  out = out.replace(/@@LINK_(\d+)@@/g, (_, idx) => links[Number(idx)]);
  out = out.replace(/@@CODESPAN_(\d+)@@/g, (_, idx) => codeSpans[Number(idx)]);
  return out;
}

function markdownToEditorialHtml(md = '', { interactive = false } = {}) {
  const lines = String(md || '').split(/\r?\n/);
  const html = [];
  const tocItems = [];
  let i = 0;
  let codeCounter = 0;
  const fence = '```';

  const isTableLine = (l) => l.trim().startsWith('|') && l.trim().indexOf('|', 1) !== -1;
  const isSepRow = (cells) => cells.length > 0 && cells.every(c => /^:?-{2,}:?$/.test(c.trim()));
  const parseRow = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.startsWith(fence)) {
      const lang = trimmed.slice(3).trim() || 'text';
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
      const codeId = `proactur-code-${++codeCounter}`;
      if (interactive) {
        html.push(
          `<div class="code-wrap">` +
          `<div class="code-bar"><span class="code-lang">${escapeHtml(lang.toUpperCase())}</span>` +
          `<button type="button" class="copy-btn" onclick="copyCode('${codeId}', this)">Copiar</button></div>` +
          `<pre><code id="${codeId}">${escapeHtml(codeLines.join('\n'))}</code></pre>` +
          `</div>`
        );
      } else {
        html.push('<pre><code>' + escapeHtml(codeLines.join('\n')) + '</code></pre>');
      }
      continue;
    }

    if (trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length > 4) {
      const inner = trimmed.slice(2, -2).trim();
      let rendered = escapeHtml(inner)
        .replace(/\\text\{([^}]*)\}/g, '$1')
        .replace(/\\ge/g, '≥')
        .replace(/\\le/g, '≤');
      const fracMatch = inner.match(/^(?:([^=]+)=\s*)?\\frac\{([^}]+)\}\{([^}]+)\}$/);
      if (fracMatch) {
        const lhs = fracMatch[1] ? `<span class="math-var">${escapeHtml(fracMatch[1].trim())}</span> = ` : '';
        rendered = `${lhs}<span class="frac"><span class="frac-num">${escapeHtml(fracMatch[2])}</span><span class="frac-den">${escapeHtml(fracMatch[3])}</span></span>`;
      }
      html.push(`<div class="math-block">${rendered}</div>`);
      i++;
      continue;
    }

    if (!trimmed) { i++; continue; }

    if (/^---+$/.test(trimmed)) { html.push('<hr/>'); i++; continue; }

    const h = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (h) {
      const lvl = h[1].length;
      const rawTitle = h[2].trim();
      const id = slugifyHeading(rawTitle);
      if (lvl === 2 && !/^(Convenciones|Tabla de Contenidos)/i.test(rawTitle)) {
        tocItems.push({ id, title: rawTitle });
      }
      html.push(`<h${lvl} id="${id}">${inlineMd(rawTitle)}</h${lvl}>`);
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
      const alignments = hasHeader
        ? rows[1].map(c => {
            const t = c.trim();
            if (t.startsWith(':') && t.endsWith(':')) return 'center';
            if (t.endsWith(':')) return 'right';
            return 'left';
          })
        : [];
      const body = (hasHeader ? rows.slice(2) : rows).filter(r => !isSepRow(r));
      let t = '<div class="table-wrap"><table>';
      if (head) t += '<thead><tr>' + head.map((c, idx) => `<th style="text-align:${alignments[idx] || 'left'}">${inlineMd(c)}</th>`).join('') + '</tr></thead>';
      t += '<tbody>' + body.map(r => '<tr>' + r.map((c, idx) => `<td style="text-align:${alignments[idx] || 'left'}">${inlineMd(c)}</td>`).join('') + '</tr>').join('') + '</tbody></table></div>';
      html.push(t);
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      const q = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        q.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      const joined = q.join('\n');
      let cls = 'callout callout-warn';
      if (/^\*\*ADVERTENCIA:/i.test(joined)) cls = 'callout callout-danger';
      else if (/^\*\*PRECAUCI[OÓ]N:/i.test(joined)) cls = 'callout callout-warn';
      else if (/^\*\*NOTA:/i.test(joined)) cls = 'callout callout-note';
      else if (/^\*\*Norma de documentaci[oó]n:/i.test(joined)) cls = 'callout callout-meta';
      html.push(`<blockquote class="${cls}">${q.map(l => inlineMd(l.replace(/\s{2,}$/, ''))).join('<br/>')}</blockquote>`);
      continue;
    }

    if (/^\s*[-*•]\s+/.test(line)) {
      const items = [];
      let isChecklist = false;
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        const rawItem = lines[i].replace(/^\s*[-*•]\s+/, '');
        const checkMatch = rawItem.match(/^\[( |x|X)\]\s+(.*)$/);
        if (checkMatch) {
          isChecklist = true;
          const checked = checkMatch[1].toLowerCase() === 'x' ? 'checked' : '';
          items.push(`<li class="check-item"><label><input type="checkbox" ${checked}/> <span>${inlineMd(checkMatch[2])}</span></label></li>`);
        } else {
          items.push('<li>' + inlineMd(rawItem) + '</li>');
        }
        i++;
      }
      html.push(`<ul class="${isChecklist ? 'checklist' : ''}">` + items.join('') + '</ul>');
      continue;
    }

    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        let itemText = inlineMd(lines[i].replace(/^\s*\d+[.)]\s+/, '').replace(/\s{2,}$/, ''));
        while (
          i + 1 < lines.length &&
          /^\s{2,}\S/.test(lines[i + 1]) &&
          !/^\s*\d+[.)]\s+/.test(lines[i + 1]) &&
          !/^\s*[-*•]\s+/.test(lines[i + 1])
        ) {
          i++;
          itemText += '<br/>' + inlineMd(lines[i].trim());
        }
        items.push('<li>' + itemText + '</li>');
        i++;
      }
      html.push('<ol>' + items.join('') + '</ol>');
      continue;
    }

    html.push('<p>' + inlineMd(trimmed) + '</p>');
    i++;
  }

  return { html: html.join('\n'), tocItems };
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
  '.callout { border-left: 4px solid #f59e0b; background: #fffbeb; margin: 10px 0; padding: 8px 12px; color: #78350f; }',
  '.callout-danger { border-left-color: #dc2626; background: #fef2f2; color: #7f1d1d; }',
  '.callout-warn { border-left-color: #d97706; background: #fffbeb; color: #78350f; }',
  '.callout-note { border-left-color: #2563eb; background: #eff6ff; color: #1e3a8a; }',
  '.callout-meta { border-left-color: #4f46e5; background: #eef2ff; color: #1e1b4b; }',
  '.checklist { list-style: none; margin-left: 4px; padding-left: 4px; }',
  '.math-block { margin: 10px 0; padding: 10px 14px; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 6px; text-align: center; font-weight: 600; }',
  'ul, ol { margin: 6px 0 6px 22px; }',
  'hr { border: none; border-top: 1px solid #e2e8f0; margin: 16px 0; }',
  '.doc-sources { margin-top: 26px; font-size: 8.5pt; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 8px; }'
].join('\n');

const EDITORIAL_HTML_CSS = `
  :root { --bg: #f8fafc; --surface: #ffffff; --ink: #0f172a; --muted: #475569; --border: #e2e8f0; --accent: #4f46e5; --code-bg: #0f172a; --code-ink: #e2e8f0; }
  * { box-sizing: border-box; }
  html { scroll-behavior: smooth; }
  body { margin: 0; font-family: "Segoe UI", Inter, -apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif; color: var(--ink); background: var(--bg); line-height: 1.65; font-size: 15px; }
  .layout { display: grid; grid-template-columns: 280px minmax(0, 1fr); min-height: 100vh; }
  .sidebar { position: sticky; top: 0; height: 100vh; overflow-y: auto; background: #0f172a; color: #cbd5e1; padding: 22px 18px; border-right: 1px solid #1e293b; }
  .brand { font-size: 11px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; color: #818cf8; margin-bottom: 4px; }
  .sidebar-title { font-size: 15px; font-weight: 700; color: #f8fafc; margin: 0 0 14px; line-height: 1.35; }
  .print-btn { width: 100%; padding: 10px 14px; border: 0; border-radius: 8px; background: #4f46e5; color: #ffffff; font-weight: 700; font-size: 13px; cursor: pointer; margin-bottom: 18px; }
  .print-btn:hover { background: #4338ca; }
  .toc-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: #64748b; font-weight: 700; margin-bottom: 8px; }
  .toc-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 4px; }
  .toc-list a { display: block; padding: 6px 8px; border-radius: 6px; color: #cbd5e1; text-decoration: none; font-size: 12.5px; line-height: 1.35; }
  .toc-list a:hover { background: #1e293b; color: #ffffff; }
  .main { padding: 34px 44px 72px; max-width: 1020px; width: 100%; margin: 0 auto; background: var(--surface); box-shadow: 0 1px 3px rgba(15, 23, 42, 0.06); }
  .hero-banner { background: linear-gradient(135deg, #1e1b4b 0%, #312e81 55%, #4338ca 100%); color: #ffffff; padding: 22px 26px; border-radius: 12px; margin-bottom: 24px; }
  .hero-banner .badge { display: inline-block; font-size: 11px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; background: rgba(255,255,255,0.16); padding: 4px 10px; border-radius: 999px; margin-bottom: 8px; }
  .hero-banner p { margin: 6px 0 0; color: #e0e7ff; font-size: 13px; }
  h1 { font-size: 27px; line-height: 1.2; margin: 0 0 8px; color: #0f172a; font-weight: 800; }
  h2 { font-size: 19.5px; margin: 32px 0 12px; padding-bottom: 6px; border-bottom: 2px solid var(--border); color: #1e1b4b; scroll-margin-top: 16px; }
  h3 { font-size: 16px; margin: 20px 0 8px; color: #1e293b; }
  h4 { font-size: 14.5px; margin: 14px 0 6px; color: #334155; }
  p { margin: 8px 0 12px; }
  a { color: var(--accent); text-decoration: underline; text-underline-offset: 2px; }
  hr { border: 0; border-top: 1px solid var(--border); margin: 24px 0; }
  code { font-family: "Cascadia Code", Consolas, "Courier New", monospace; background: #f1f5f9; color: #0f172a; padding: 2px 6px; border-radius: 5px; font-size: 0.88em; border: 1px solid #e2e8f0; }
  .code-wrap { margin: 12px 0 16px; border-radius: 10px; overflow: hidden; border: 1px solid #1e293b; background: var(--code-bg); page-break-inside: avoid; }
  .code-bar { display: flex; justify-content: space-between; align-items: center; padding: 6px 12px; background: #1e293b; color: #94a3b8; font-size: 11px; font-weight: 700; letter-spacing: 0.05em; }
  .copy-btn { background: #334155; color: #f8fafc; border: 0; border-radius: 5px; padding: 3px 9px; font-size: 11px; font-weight: 600; cursor: pointer; }
  .copy-btn:hover { background: #4f46e5; }
  pre { margin: 0; padding: 14px 16px; overflow-x: auto; background: var(--code-bg); color: var(--code-ink); font-size: 13px; line-height: 1.5; }
  pre code { background: transparent; color: inherit; padding: 0; border: 0; font-size: inherit; }
  .table-wrap { overflow-x: auto; margin: 12px 0 18px; border: 1px solid var(--border); border-radius: 8px; page-break-inside: avoid; }
  table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
  th { background: #f1f5f9; color: #0f172a; font-weight: 700; padding: 9px 12px; border-bottom: 2px solid #cbd5e1; }
  td { padding: 8px 12px; border-bottom: 1px solid var(--border); vertical-align: top; }
  tbody tr:nth-child(even) { background: #f8fafc; }
  .callout { margin: 14px 0; padding: 12px 16px; border-radius: 8px; border-left: 5px solid #64748b; background: #f8fafc; font-size: 14px; page-break-inside: avoid; }
  .callout-danger { border-left-color: #dc2626; background: #fef2f2; color: #7f1d1d; }
  .callout-warn { border-left-color: #d97706; background: #fffbeb; color: #78350f; }
  .callout-note { border-left-color: #2563eb; background: #eff6ff; color: #1e3a8a; }
  .callout-meta { border-left-color: #4f46e5; background: #eef2ff; color: #1e1b4b; }
  ul, ol { margin: 8px 0 14px; padding-left: 24px; }
  li { margin: 5px 0; }
  .checklist { list-style: none; padding-left: 6px; }
  .check-item label { display: flex; align-items: flex-start; gap: 8px; cursor: pointer; }
  .check-item input { margin-top: 4px; width: 15px; height: 15px; accent-color: var(--accent); }
  .math-block { display: flex; justify-content: center; align-items: center; gap: 8px; margin: 14px 0; padding: 14px 18px; background: #f8fafc; border: 1px solid var(--border); border-radius: 8px; font-family: "Cambria Math", Georgia, serif; font-size: 17px; font-weight: 600; }
  .math-inline { font-family: "Cambria Math", Georgia, serif; font-weight: 600; background: #f8fafc; padding: 1px 5px; border-radius: 4px; }
  .frac { display: inline-flex; flex-direction: column; align-items: center; vertical-align: middle; margin: 0 4px; }
  .frac-num { border-bottom: 1.5px solid var(--ink); padding: 0 6px 2px; }
  .frac-den { padding: 2px 6px 0; }
  .doc-sources { margin-top: 28px; font-size: 12.5px; color: #64748b; border-top: 1px solid var(--border); padding-top: 12px; }
  @media (max-width: 920px) { .layout { grid-template-columns: 1fr; } .sidebar { position: static; height: auto; } .main { padding: 22px 18px 48px; } }
  @media print { * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; } .sidebar, .copy-btn { display: none !important; } .layout { display: block; } .main { max-width: 100%; padding: 0; box-shadow: none; } h2, h3, h4 { page-break-after: avoid; } .code-wrap, .callout, .table-wrap { page-break-inside: avoid; } a { color: #1e1b4b; text-decoration: none; } }
`;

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
  const { html } = markdownToEditorialHtml(markdown, { interactive: false });

  return '<div class="doc-header">' +
    '<div class="brand">ProActur AI · ' + escapeHtml(doc?.docTypeLabel || 'Documento') + ' · ' + escapeHtml(doc?.formatStyleLabel || '') + '</div>' +
    '<div class="meta">Fecha: ' + escapeHtml(dateStr) + ' | Sesiones fuente: ' + sessions + '</div>' +
    '</div>' +
    html +
    sourcesHtml;
}

function buildEditorialHtmlDocument(doc, title, markdown) {
  const dateStr = new Date(doc?.generatedAt || Date.now()).toLocaleDateString('es-CR', { year: 'numeric', month: 'long', day: 'numeric' });
  const sessions = Array.isArray(doc?.sourceMeetings) && doc.sourceMeetings.length > 0
    ? doc.sourceMeetings.map(s => escapeHtml(s.title)).join(' · ')
    : 'Documento independiente';
  const cov = doc?.coverageStats
    ? `${doc.coverageStats.meetingsCount || 0} sesión(es) · ${doc.coverageStats.materialsCount || 0} archivos/enlaces`
    : '';
  const { html, tocItems } = markdownToEditorialHtml(markdown, { interactive: true });
  const tocHtml = tocItems.map(item => `<li><a href="#${escapeHtml(item.id)}">${escapeHtml(item.title)}</a></li>`).join('\n');
  const sourcesHtml = Array.isArray(doc?.sources) && doc.sources.length > 0
    ? '<div class="doc-sources"><strong>Fuentes de verificación web:</strong><br/>' +
      doc.sources.map((s, idx) => {
        const uri = escapeHtml(s.uri || s.url || '');
        const label = escapeHtml(s.title || uri);
        return `[${idx + 1}] <a href="${uri}" target="_blank" rel="noopener noreferrer">${label}</a>`;
      }).join('<br/>') +
      '</div>'
    : '';

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title || 'Documento ProActur')}</title>
  <style>${EDITORIAL_HTML_CSS}</style>
</head>
<body>
  <div class="layout">
    <aside class="sidebar">
      <div class="brand">${escapeHtml(doc?.formatStyleLabel || 'ProActur AI')}</div>
      <div class="sidebar-title">${escapeHtml(title || doc?.docTypeLabel || 'Documento')}</div>
      <button type="button" class="print-btn" onclick="window.print()">🖨️ Imprimir / Guardar PDF</button>
      <div class="toc-label">Índice del documento</div>
      <ul class="toc-list">${tocHtml || '<li><a href="#top">Inicio</a></li>'}</ul>
    </aside>
    <main class="main" id="top">
      <div class="hero-banner">
        <span class="badge">ProActur AI · ${escapeHtml(doc?.docTypeLabel || 'Documento')}${cov ? ' · ' + escapeHtml(cov) : ''}</span>
        <div><strong>${escapeHtml(title || 'Documento Técnico')}</strong></div>
        <p>Emitido el ${escapeHtml(dateStr)} · Fuentes: ${sessions}</p>
      </div>
      ${html}
      ${sourcesHtml}
    </main>
  </div>
  <script>
    function copyCode(id, btn) {
      var el = document.getElementById(id);
      if (!el) return;
      navigator.clipboard.writeText(el.innerText).then(function() {
        var orig = btn.textContent;
        btn.textContent = '¡Copiado!';
        setTimeout(function() { btn.textContent = orig; }, 1600);
      });
    }
  </script>
</body>
</html>`;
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
  const [deepMode, setDeepMode] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [progressPct, setProgressPct] = useState(0);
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
    setProgressText(deepMode ? 'Diseñando arquitectura e índice por capítulos...' : 'Redactando documento...');
    setProgressPct(deepMode ? 8 : 35);

    try {
      if (!deepMode) {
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
        setProgressPct(100);
        return;
      }

      // 1) Plan / Índice del documento
      const planRes = await fetch(`${API}/api/documents/plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          docType,
          formatStyle,
          meetingIds: selectedIds,
          customTitle: customTitle.trim(),
          audience: audience.trim(),
          instructions: instructions.trim()
        })
      });
      const planData = await parseJsonSafe(planRes);
      if (!planRes.ok) throw new Error(planData.error || `Error planificando (HTTP ${planRes.status})`);
      const plan = planData.plan || {};
      const sections = Array.isArray(plan.sections) ? plan.sections : [];
      const resolvedTitle = plan.title || customTitle.trim() || 'Documento Técnico';
      const dateHeader = new Date().toLocaleDateString('es-CR', { year: 'numeric', month: 'long', day: 'numeric' });
      const headerBlock = [
        `# ${resolvedTitle}`,
        plan.subtitle ? `## ${plan.subtitle}` : '',
        `> **Norma de documentación:** ${plan.formatStyleLabel || formatStyle} · **Fecha de emisión:** ${dateHeader}`,
        plan.intro ? plan.intro : '',
        '---'
      ].filter(Boolean).join('\n\n');

      let assembledMd = headerBlock;
      const baseDoc = {
        title: resolvedTitle,
        docType: plan.docType || docType,
        docTypeLabel: plan.docTypeLabel || 'Documento',
        formatStyle: plan.formatStyle || formatStyle,
        formatStyleLabel: plan.formatStyleLabel || '',
        coverageStats: plan.coverageStats || null,
        sourceMeetings: plan.sourceMeetings || [],
        model: plan.model || null,
        provider: plan.provider || null,
        grounded: false,
        audited: false,
        sources: [],
        generatedAt: new Date().toISOString()
      };

      setDoc(baseDoc);
      setDocTitle(resolvedTitle);
      setEditableMarkdown(assembledMd);
      setEditMode(false);

      // 2) Redacción secuencial capítulo por capítulo
      const totalSteps = Math.max(1, sections.length + 1);
      const writtenHeadings = [];
      const collectedSources = [];
      const seenUris = new Set();
      let anyGrounded = false;
      let lastModel = plan.model || null;
      let lastProvider = plan.provider || null;
      let okSections = 0;

      for (let i = 0; i < sections.length; i++) {
        const sec = sections[i];
        setProgressText(`Redactando capítulo ${i + 1}/${sections.length}: ${sec.title}`);
        setProgressPct(Math.round(((i + 1) / totalSteps) * 88) + 8);

        let secData = null;
        let lastErr = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const secRes = await fetch(`${API}/api/documents/generate-section`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                docType,
                formatStyle,
                docTitle: resolvedTitle,
                section: sec,
                outline: sections,
                previousHeadings: writtenHeadings,
                meetingIds: selectedIds,
                instructions: instructions.trim(),
                audience: audience.trim(),
                includeWebVerification: includeWeb
              })
            });
            const parsedSec = await parseJsonSafe(secRes);
            if (!secRes.ok) throw new Error(parsedSec.error || `HTTP ${secRes.status}`);
            secData = parsedSec.section;
            break;
          } catch (attemptErr) {
            lastErr = attemptErr;
          }
        }

        if (secData?.markdown) {
          okSections++;
          writtenHeadings.push(sec.title);
          assembledMd = `${assembledMd}\n\n${secData.markdown}`;
          if (secData.model) lastModel = secData.model;
          if (secData.provider) lastProvider = secData.provider;
          if (secData.grounded) anyGrounded = true;
          if (Array.isArray(secData.sources)) {
            for (const src of secData.sources) {
              const uri = src?.uri || src?.url;
              if (!uri || seenUris.has(uri)) continue;
              seenUris.add(uri);
              collectedSources.push(src);
            }
          }
        } else {
          assembledMd = `${assembledMd}\n\n## ${sec.title}\n\n> **NOTA:** No se pudo completar esta sección (${lastErr?.message || 'error temporal'}).`;
        }

        setEditableMarkdown(assembledMd);
        setDoc(prev => ({
          ...(prev || baseDoc),
          model: lastModel,
          provider: lastProvider,
          grounded: anyGrounded,
          sources: collectedSources.slice(0, 8)
        }));
      }

      // 3) Auditoría técnica y tabla de fuentes sin truncar el documento
      if (okSections > 0) {
        setProgressText('Ejecutando auditoría técnica y trazabilidad de fuentes...');
        setProgressPct(95);
        try {
          const auditRes = await fetch(`${API}/api/documents/audit`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              docTitle: resolvedTitle,
              docType,
              formatStyle,
              markdown: assembledMd.slice(0, 110000),
              meetingIds: selectedIds
            })
          });
          const auditData = await parseJsonSafe(auditRes);
          if (auditRes.ok && auditData?.audit?.appendixMarkdown) {
            assembledMd = `${assembledMd}\n\n---\n\n${auditData.audit.appendixMarkdown}`;
            setEditableMarkdown(assembledMd);
            setDoc(prev => ({ ...(prev || baseDoc), audited: true }));
          }
        } catch (_) {
          // Si falla la auditoría, conservamos íntegro el manual ya redactado
        }
      }
      setProgressPct(100);
    } catch (err) {
      setError(err.message || 'No se pudo generar el documento.');
    } finally {
      setGenerating(false);
      setProgressText('');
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
    const win = window.open('', '_blank', 'width=1080,height=840');
    if (!win) {
      alert('El navegador bloqueó la ventana emergente. Permite ventanas emergentes para imprimir o guardar como PDF.');
      return;
    }
    const fullHtml = buildEditorialHtmlDocument(doc, docTitle, editableMarkdown);
    win.document.open();
    win.document.write(fullHtml);
    win.document.close();
    win.focus();
    setTimeout(() => {
      try { win.print(); } catch (_) {}
    }, 500);
  };

  const exportHtmlFile = () => {
    if (!doc) return;
    const fullHtml = buildEditorialHtmlDocument(doc, docTitle, editableMarkdown);
    downloadBlob(fullHtml, 'text/html;charset=utf-8', slugify(docTitle) + '.html');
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
              <div className="flex flex-wrap items-center gap-4">
                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer" title="Divide documentos largos por capítulos sin límite de 60s y ejecuta auditoría final">
                  <input
                    type="checkbox"
                    checked={deepMode}
                    onChange={(e) => setDeepMode(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-700 bg-slate-900"
                  />
                  <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                  Modo Editorial (por capítulos + auditoría)
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeWeb}
                    onChange={(e) => setIncludeWeb(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-700 bg-slate-900"
                  />
                  <Globe className="w-3.5 h-3.5 text-indigo-300" />
                  Verificar con búsqueda web
                </label>
              </div>
              <button
                type="button"
                onClick={handleGenerate}
                disabled={generating}
                className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 disabled:opacity-60 text-white shadow-md transition-all active:scale-95"
              >
                {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                <span>{generating ? (progressText || 'Redactando documento profesional...') : (doc ? 'Regenerar Documento' : 'Generar Documento con IA')}</span>
              </button>
            </div>

            {generating && (
              <div className="bg-slate-950/70 border border-indigo-500/30 rounded-xl p-2.5 space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-indigo-200 font-semibold">
                  <span className="truncate">{progressText || 'Procesando...'}</span>
                  <span>{progressPct}%</span>
                </div>
                <div className="h-1.5 bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-indigo-500 to-violet-400 transition-all duration-300"
                    style={{ width: `${Math.max(5, Math.min(100, progressPct))}%` }}
                  />
                </div>
              </div>
            )}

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
                  {doc.audited && (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-200 border border-emerald-500/30 font-bold">
                      ✓ Auditado
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" onClick={exportPrintPdf} className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-rose-600/20 hover:bg-rose-600/30 text-rose-200 border border-rose-500/30">
                    🖨️ PDF / Imprimir
                  </button>
                  <button type="button" onClick={exportHtmlFile} className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-200 border border-indigo-500/30">
                    🌐 HTML (.html)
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
