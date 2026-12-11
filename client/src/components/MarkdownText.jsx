import React from 'react';

function renderInline(text, keyPrefix = 'in') {
  if (!text) return null;
  const tokenRegex = /(\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*]+)\*\*|`([^`]+)`|\*([^*\n]+)\*|(https?:\/\/[^\s<>)]+))/g;
  const nodes = [];
  let lastIndex = 0;
  let match;
  let partIdx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    if (match[2] && match[3]) {
      nodes.push(
        <a
          key={`${keyPrefix}-lnk-${partIdx++}`}
          href={match[3]}
          target="_blank"
          rel="noopener noreferrer"
          className="text-indigo-300 underline decoration-indigo-400/50 hover:text-indigo-200 break-all"
        >
          {match[2]}
        </a>
      );
    } else if (match[4]) {
      nodes.push(
        <strong key={`${keyPrefix}-b-${partIdx++}`} className="font-bold text-white">
          {renderInline(match[4], `${keyPrefix}-bi-${partIdx}`)}
        </strong>
      );
    } else if (match[5]) {
      nodes.push(
        <code
          key={`${keyPrefix}-c-${partIdx++}`}
          className="px-1.5 py-0.5 rounded bg-slate-800/90 border border-slate-700/70 text-indigo-200 font-mono text-[0.9em]"
        >
          {match[5]}
        </code>
      );
    } else if (match[6]) {
      nodes.push(
        <em key={`${keyPrefix}-em-${partIdx++}`} className="italic text-slate-200">
          {match[6]}
        </em>
      );
    } else if (match[7]) {
      nodes.push(
        <a
          key={`${keyPrefix}-url-${partIdx++}`}
          href={match[7]}
          target="_blank"
          rel="noopener noreferrer"
          className="text-indigo-300 underline decoration-indigo-400/50 hover:text-indigo-200 break-all"
        >
          {match[7]}
        </a>
      );
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

export default function MarkdownText({ text = '', className = '' }) {
  if (!text || typeof text !== 'string') return null;

  const segments = text.split(/(```[\s\S]*?```)/g);

  return (
    <div className={`space-y-2 break-words ${className}`}>
      {segments.map((seg, segIdx) => {
        if (seg.startsWith('```') && seg.endsWith('```')) {
          const code = seg.replace(/^```[a-zA-Z0-9_-]*\n?/, '').replace(/\n?```$/, '');
          return (
            <pre
              key={`code-${segIdx}`}
              className="p-3 rounded-xl bg-slate-950 border border-slate-800 text-[11px] font-mono text-indigo-200 overflow-x-auto whitespace-pre"
            >
              {code}
            </pre>
          );
        }

        const lines = seg.split(/\r?\n/);
        const blocks = [];
        let listBuffer = null;
        let tableBuffer = null;
        let quoteBuffer = null;

        const isTableLine = (text = '') => {
          const t = text.trim();
          return t.startsWith('|') && t.indexOf('|', 1) !== -1;
        };
        const isSeparatorRow = (cells = []) =>
          cells.length > 0 && cells.every(c => /^:?-{2,}:?$/.test(c.trim()));

        const flushList = () => {
          if (!listBuffer) return;
          const Tag = listBuffer.ordered ? 'ol' : 'ul';
          blocks.push(
            <Tag
              key={`list-${segIdx}-${blocks.length}`}
              className={`${listBuffer.ordered ? 'list-decimal' : 'list-disc'} pl-5 space-y-1 text-slate-200`}
            >
              {listBuffer.items.map((item, i) => (
                <li key={i} className="leading-relaxed">
                  {renderInline(item, `li-${segIdx}-${blocks.length}-${i}`)}
                </li>
              ))}
            </Tag>
          );
          listBuffer = null;
        };

        const flushQuote = () => {
          if (!quoteBuffer) return;
          blocks.push(
            <blockquote
              key={`quote-${segIdx}-${blocks.length}`}
              className="border-l-2 border-indigo-400/60 pl-3 py-1.5 my-1.5 text-slate-300 italic bg-slate-900/50 rounded-r-lg space-y-1"
            >
              {quoteBuffer.map((qLine, qi) => (
                <p key={qi} className="leading-relaxed">
                  {renderInline(qLine, `q-${segIdx}-${blocks.length}-${qi}`)}
                </p>
              ))}
            </blockquote>
          );
          quoteBuffer = null;
        };

        const flushTable = () => {
          if (!tableBuffer) return;
          const rawRows = tableBuffer.slice();
          tableBuffer = null;

          const parsedRows = rawRows.map(r => {
            const trimmed = r.trim().replace(/^\|/, '').replace(/\|$/, '');
            return trimmed.split('|').map(c => c.trim());
          });

          if (parsedRows.length < 2) {
            rawRows.forEach((rawR, ri) => {
              blocks.push(
                <p key={`tfallback-${segIdx}-${blocks.length}-${ri}`} className="leading-relaxed">
                  {renderInline(rawR, `tf-${segIdx}-${blocks.length}-${ri}`)}
                </p>
              );
            });
            return;
          }

          const hasHeaderSep = parsedRows.length >= 2 && isSeparatorRow(parsedRows[1]);
          const headers = hasHeaderSep ? parsedRows[0] : null;
          const bodyRows = (hasHeaderSep ? parsedRows.slice(2) : parsedRows).filter(r => !isSeparatorRow(r));

          blocks.push(
            <div
              key={`tbl-${segIdx}-${blocks.length}`}
              className="overflow-x-auto my-2 rounded-xl border border-slate-700/70 bg-slate-950/60"
            >
              <table className="w-full text-left text-xs border-collapse">
                {headers && (
                  <thead className="bg-slate-800/80 text-indigo-200 border-b border-slate-700/80">
                    <tr>
                      {headers.map((cell, ci) => (
                        <th key={ci} className="px-3 py-2 font-bold align-top">
                          {renderInline(cell, `th-${segIdx}-${blocks.length}-${ci}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                )}
                <tbody className="divide-y divide-slate-800/80">
                  {bodyRows.map((row, ri) => (
                    <tr key={ri} className="hover:bg-slate-900/40">
                      {row.map((cell, ci) => (
                        <td key={ci} className="px-3 py-2 text-slate-200 align-top leading-relaxed">
                          {renderInline(cell, `td-${segIdx}-${blocks.length}-${ri}-${ci}`)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        };

        const flushAll = () => {
          flushList();
          flushQuote();
          flushTable();
        };

        lines.forEach((rawLine, lineIdx) => {
          const line = rawLine.trimEnd();
          if (!line.trim()) {
            // Mantener tabla intacta si el modelo dejó líneas en blanco entre filas `| ... |`
            if (tableBuffer) {
              const nextNonEmpty = lines.slice(lineIdx + 1).find(l => l.trim().length > 0);
              if (nextNonEmpty && isTableLine(nextNonEmpty)) {
                return;
              }
            }
            flushAll();
            return;
          }

          if (isTableLine(line)) {
            flushList();
            flushQuote();
            if (!tableBuffer) tableBuffer = [];
            tableBuffer.push(line);
            return;
          }
          flushTable();

          if (/^---+$/.test(line.trim())) {
            flushList();
            flushQuote();
            blocks.push(<hr key={`hr-${segIdx}-${lineIdx}`} className="border-slate-800 my-2" />);
            return;
          }

          const quoteMatch = line.match(/^\s*>\s?(.*)$/);
          if (quoteMatch) {
            flushList();
            if (!quoteBuffer) quoteBuffer = [];
            quoteBuffer.push(quoteMatch[1]);
            return;
          }
          flushQuote();

          const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
          if (headingMatch) {
            flushList();
            const level = headingMatch[1].length;
            const sizeClass = level === 1 ? 'text-sm font-black text-white' : level === 2 ? 'text-[13px] font-bold text-indigo-200' : 'text-xs font-bold text-indigo-300';
            blocks.push(
              <div key={`h-${segIdx}-${lineIdx}`} className={`${sizeClass} pt-1`}>
                {renderInline(headingMatch[2], `h-${segIdx}-${lineIdx}`)}
              </div>
            );
            return;
          }

          const ulMatch = line.match(/^\s*(?:[-*•])\s+(.+)$/);
          if (ulMatch) {
            if (!listBuffer || listBuffer.ordered) {
              flushList();
              listBuffer = { ordered: false, items: [] };
            }
            listBuffer.items.push(ulMatch[1]);
            return;
          }

          const olMatch = line.match(/^\s*\d+[.)]\s+(.+)$/);
          if (olMatch) {
            if (!listBuffer || !listBuffer.ordered) {
              flushList();
              listBuffer = { ordered: true, items: [] };
            }
            listBuffer.items.push(olMatch[1]);
            return;
          }

          flushList();
          blocks.push(
            <p key={`p-${segIdx}-${lineIdx}`} className="leading-relaxed">
              {renderInline(line, `p-${segIdx}-${lineIdx}`)}
            </p>
          );
        });

        flushAll();
        return <React.Fragment key={`seg-${segIdx}`}>{blocks}</React.Fragment>;
      })}
    </div>
  );
}
