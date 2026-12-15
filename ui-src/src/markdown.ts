export function escapeHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normalizeLinkTarget(rawHref: string): { kind: 'http' | 'file' | 'none'; href: string } {
  const href = rawHref.trim();
  if (/^https?:\/\//i.test(href)) {
    return { kind: 'http', href };
  }
  if (/^file:\/\//i.test(href)) {
    // 去掉行号锚点以便 toggle-aux-pane fileView 准确打开文件
    const clean = href.replace(/#L?\d+(?:-L?\d+)?$/i, '').replace(/:(\d+)(?::\d+)?$/, '');
    return { kind: 'file', href: clean };
  }
  if (/^\/?[A-Za-z]:[\\/]/.test(href)) {
    const clean = href.replace(/^\//, '').replace(/#L?\d+(?:-L?\d+)?$/i, '').replace(/:(\d+)(?::\d+)?$/, '').replace(/\\/g, '/');
    return { kind: 'file', href: `file:///${encodeURI(clean)}` };
  }
  return { kind: 'none', href };
}

export function renderInlineMd(text: string): string {
  const escaped = escapeHtml(text);
  const codeSpans: string[] = [];
  let work = escaped.replace(/`([^`\n]+)`/g, (_m, code) => {
    const token = `\u0000CODE${codeSpans.length}\u0000`;
    codeSpans.push(`<code class="md-inline-code">${code}</code>`);
    return token;
  });

  // Markdown 链接 [label](href)
  work = work.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, rawHref) => {
    const target = normalizeLinkTarget(rawHref.replace(/&amp;/g, '&'));
    if (target.kind === 'file') {
      return `<a href="#" class="md-link md-file-link" data-open-file="${escapeHtml(target.href)}" title="${escapeHtml(target.href)}">${label}</a>`;
    }
    if (target.kind === 'http') {
      return `<a href="#" class="md-link" data-open-url="${escapeHtml(target.href)}" title="${escapeHtml(target.href)}">${label}</a>`;
    }
    return label;
  });

  work = work.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  work = work.replace(/(^|[^\*])\*([^*\n]+)\*/g, '$1<em>$2</em>');

  return work.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx) => codeSpans[Number(idx)] || '');
}

function isTableRow(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith('|') && trimmed.includes('|', 1);
}

function isTableDivider(line: string): boolean {
  const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
  return cells.length > 0 && cells.every((c) => /^\s*:?-{2,}:?\s*$/.test(c));
}

function parseTableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

export function renderMarkdown(source: string): string {
  const normalized = String(source || '').replace(/\r\n/g, '\n');
  const codeBlocks: string[] = [];
  const withPlaceholders = normalized.replace(/```([^\n]*)\n([\s\S]*?)```/g, (_m, lang, body) => {
    const token = `\u0000BLOCK${codeBlocks.length}\u0000`;
    const langTag = lang.trim() ? `<div class="md-code-lang">${escapeHtml(lang.trim())}</div>` : '';
    codeBlocks.push(`<pre class="md-code">${langTag}<code>${escapeHtml(body.replace(/\n$/, ''))}</code></pre>`);
    return `\n${token}\n`;
  });

  const lines = withPlaceholders.split('\n');
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    const blockMatch = trimmed.match(/^\u0000BLOCK(\d+)\u0000$/);
    if (blockMatch) {
      out.push(codeBlocks[Number(blockMatch[1])] || '');
      i += 1;
      continue;
    }

    if (/^([-*_])\1{2,}$/.test(trimmed)) {
      out.push('<hr class="md-hr" />');
      i += 1;
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      out.push(`<h${level} class="md-h md-h${level}">${renderInlineMd(headingMatch[2])}</h${level}>`);
      i += 1;
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      out.push(`<blockquote class="md-quote">${quoteLines.map(renderInlineMd).join('<br />')}</blockquote>`);
      continue;
    }

    if (isTableRow(trimmed) && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      const headers = parseTableCells(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && isTableRow(lines[i])) {
        rows.push(parseTableCells(lines[i]));
        i += 1;
      }
      const headHtml = `<tr>${headers.map((h) => `<th>${renderInlineMd(h)}</th>`).join('')}</tr>`;
      const bodyHtml = rows
        .map((r) => `<tr>${headers.map((_h, idx) => `<td>${renderInlineMd(r[idx] || '')}</td>`).join('')}</tr>`)
        .join('');
      out.push(`<div class="md-table-wrap"><table class="md-table"><thead>${headHtml}</thead><tbody>${bodyHtml}</tbody></table></div>`);
      continue;
    }

    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInlineMd(lines[i].trim().replace(/^[-*+]\s+/, ''))}</li>`);
        i += 1;
      }
      out.push(`<ul class="md-list">${items.join('')}</ul>`);
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInlineMd(lines[i].trim().replace(/^\d+\.\s+/, ''))}</li>`);
        i += 1;
      }
      out.push(`<ol class="md-list">${items.join('')}</ol>`);
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        /^\u0000BLOCK\d+\u0000$/.test(cur) ||
        /^#{1,4}\s+/.test(cur) ||
        cur.startsWith('>') ||
        /^[-*+]\s+/.test(cur) ||
        /^\d+\.\s+/.test(cur) ||
        /^([-*_])\1{2,}$/.test(cur) ||
        (isTableRow(cur) && i + 1 < lines.length && isTableDivider(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(renderInlineMd(cur));
      i += 1;
    }
    if (paraLines.length > 0) {
      out.push(`<p class="md-p">${paraLines.join('<br />')}</p>`);
    }
  }

  return out.join('');
}
