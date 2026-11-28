// Shared isomorphic parser & renderer for Agent Notes (CLI + Browser Board).
// Pure ES module: zero Node-only imports and zero TypeScript-only syntax.

export const ACTIVE_LIFECYCLES = ['proposed', 'implemented', 'rejected'];
export const ALL_LIFECYCLES = ['implemented', 'proposed', 'rejected', 'archived'];
export const AGENT_NOTE_CLASSES = ['feature', 'bug-fix', 'simplification', 'architecture', 'process', 'testing'];

export const STATUS_GRAMMAR = {
  proposed: /^Status: proposed$|^状态[:：] ?(?:proposed|已提议)$/,
  implemented: /^Status: implemented$|^状态[:：] ?(?:implemented|已实现)$/,
  rejected: /^Status: rejected — .+$|^状态[:：] ?(?:rejected|已否决) — .+$/,
};

export const PROBLEM_HEADINGS = ['## Problem', '## 问题'];

export const REQUIRED_HEADINGS = {
  proposed: [
    ['## Proposal', '## 提议', '## 方案', '## 提案'],
    ['## Acceptance criteria', '## 验收标准', '## 验收条件', '## 接受标准'],
    ['## Risks', '## 风险'],
  ],
  implemented: [
    ['## Decision', '## 决定', '## 决策'],
    ['## Consequences', '## 后果', '## 影响', '## 结果', '## 结果与代价', '## 影响与验证', '## 后果与边界'],
  ],
  rejected: [
    ['## Proposal', '## 提议', '## 方案', '## 提案'],
  ],
};

export const BANNED_IMPLEMENTED_HEADINGS = new Set([
  '## proposal', '## plan', '## migration plan', '## acceptance criteria',
  '## 提议', '## 方案', '## 提案',
  '## 计划', '## 规划', '## 迁移计划',
  '## 验收标准', '## 验收条件', '## 接受标准',
]);

const DECISION_BUCKET_HEADINGS = [
  ...REQUIRED_HEADINGS.implemented[0],
  ...REQUIRED_HEADINGS.proposed[0],
];
const CONSEQUENCES_BUCKET_HEADINGS = [
  ...REQUIRED_HEADINGS.implemented[1],
  ...REQUIRED_HEADINGS.proposed[2],
];

export function isValidCalendarDate(yyyy, mm, dd) {
  const y = Number(yyyy);
  const m = Number(mm);
  const d = Number(dd);
  if (!Number.isInteger(y) || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isValidNoteFilename(base) {
  if (!base || base.endsWith('.zh.md')) return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})-([^\s/\\]+)\.md$/.exec(base);
  if (!m) return false;
  return isValidCalendarDate(m[1], m[2], m[3]);
}

/** Strip trailing parenthetical: `## Decision（说明）` -> `## Decision`. */
export function headingBase(h) {
  return String(h || '').replace(/[（(].*$/, '').trimEnd();
}

export function matchesHeading(h, candidates) {
  const lower = headingBase(h).toLowerCase();
  return candidates.some((c) => c.toLowerCase() === lower);
}

export function isAlternativesHeading(h) {
  const base = headingBase(h);
  return /^## (?:Alternatives considered|.{0,8}?(?:替代方案|备选(?:方案)?|其他做法))$/i.test(base);
}

/** Replace characters inside matched single-line backtick code spans with spaces of equal length. */
export function blankInlineCode(line) {
  let out = '';
  let i = 0;
  const len = line.length;
  while (i < len) {
    if (line[i] !== '`') {
      out += line[i];
      i++;
      continue;
    }
    let tickStart = i;
    while (i < len && line[i] === '`') i++;
    const tickLen = i - tickStart;
    let searchPos = i;
    let foundClose = -1;
    while (searchPos < len) {
      const nextTick = line.indexOf('`', searchPos);
      if (nextTick === -1) break;
      let endTick = nextTick;
      while (endTick < len && line[endTick] === '`') endTick++;
      if (endTick - nextTick === tickLen) {
        foundClose = nextTick;
        i = endTick;
        break;
      }
      searchPos = endTick;
    }
    if (foundClose !== -1) {
      out += ' '.repeat(i - tickStart);
    } else {
      out += '`'.repeat(tickLen);
    }
  }
  return out;
}

/**
 * Normalize BOM/CRLF for read-only structural analysis, masking fenced code blocks
 * (` ``` ` and `~~~` of variable length) and HTML comments (immune to inline backtick `` `<!--` ``).
 */
export function maskSource(raw) {
  const normalized = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const rawLines = normalized.split('\n');
  const visibleLines = new Array(rawLines.length).fill('');
  const linkLines = new Array(rawLines.length).fill('');
  const fenced = new Array(rawLines.length).fill(false);
  const commented = new Array(rawLines.length).fill(false);

  let fenceChar = '';
  let fenceLen = 0;
  let inComment = false;

  for (let i = 0; i < rawLines.length; i++) {
    const l = rawLines[i];
    if (fenceLen > 0) {
      fenced[i] = true;
      const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(l)) {
        fenceChar = '';
        fenceLen = 0;
      }
      continue;
    }

    if (!inComment) {
      const openFence = /^\s{0,3}(`{3,}[^`]*|~{3,}.*)$/.exec(l);
      if (openFence) {
        const marker = /^(`+|~+)/.exec(openFence[1])[1];
        fenceChar = marker[0];
        fenceLen = marker.length;
        fenced[i] = true;
        continue;
      }
    }

    const codeBlanked = blankInlineCode(l);
    let pos = 0;
    let vis = '';
    let touchedComment = inComment;

    while (pos < l.length) {
      if (inComment) {
        const closeIdx = codeBlanked.indexOf('-->', pos);
        if (closeIdx === -1) {
          pos = l.length;
          break;
        }
        inComment = false;
        pos = closeIdx + 3;
      } else {
        const openIdx = codeBlanked.indexOf('<!--', pos);
        if (openIdx === -1) {
          vis += l.slice(pos);
          pos = l.length;
          break;
        }
        vis += l.slice(pos, openIdx);
        touchedComment = true;
        const closeIdx = codeBlanked.indexOf('-->', openIdx + 4);
        if (closeIdx !== -1) {
          pos = closeIdx + 3;
        } else {
          inComment = true;
          pos = l.length;
          break;
        }
      }
    }

    visibleLines[i] = vis;
    linkLines[i] = blankInlineCode(vis);
    if (touchedComment && vis.trim() === '') {
      commented[i] = true;
    }
  }

  return { lines: rawLines, visibleLines, linkLines, fenced, commented };
}

export function isProseLine(src, i) {
  if (src.fenced[i] || src.commented[i]) return false;
  return !/^\s*>/.test(src.visibleLines[i]);
}

export function extractNoteSections(raw) {
  const src = maskSource(raw);
  const buckets = {
    problem: [],
    decision: [],
    alternatives: [],
    consequences: [],
  };
  let active = null;

  for (let i = 0; i < src.lines.length; i++) {
    if (src.commented[i]) continue;
    if (!src.fenced[i]) {
      const vis = src.visibleLines[i];
      if (vis.startsWith('## ')) {
        if (matchesHeading(vis, PROBLEM_HEADINGS)) active = 'problem';
        else if (matchesHeading(vis, DECISION_BUCKET_HEADINGS)) active = 'decision';
        else if (isAlternativesHeading(vis)) active = 'alternatives';
        else if (matchesHeading(vis, CONSEQUENCES_BUCKET_HEADINGS)) active = 'consequences';
        else active = null;
        continue;
      }
    }
    if (active) {
      buckets[active].push(src.fenced[i] ? src.lines[i] : src.visibleLines[i]);
    }
  }

  return {
    problem: buckets.problem.join('\n').trim(),
    decision: buckets.decision.join('\n').trim(),
    alternatives: buckets.alternatives.join('\n').trim(),
    consequences: buckets.consequences.join('\n').trim(),
  };
}

export function resolveNoteLink(fromRelPath, rawHref, slugToId, allIds) {
  if (!rawHref) return '';
  let targetHref = String(rawHref).trim();
  if (targetHref.startsWith('<') && targetHref.endsWith('>')) {
    targetHref = targetHref.slice(1, -1).trim();
  }
  if (!targetHref || targetHref.includes('://') || targetHref.startsWith('#') || targetHref.startsWith('mailto:')) {
    return '';
  }
  targetHref = targetHref.split('#')[0].trim();
  if (!targetHref || !targetHref.endsWith('.md')) return '';

  const fromParts = String(fromRelPath || '').split('/');
  fromParts.pop();
  const segs = [...fromParts, ...targetHref.replace(/\\/g, '/').split('/')];
  const resolved = [];
  for (const s of segs) {
    if (!s || s === '.') continue;
    if (s === '..') resolved.pop();
    else resolved.push(s);
  }
  const cleanTarget = resolved.join('/');

  if (allIds && allIds.has(cleanTarget)) {
    return cleanTarget;
  }
  if (slugToId && slugToId.has(cleanTarget)) {
    return slugToId.get(cleanTarget);
  }
  const targetSlug = targetHref.replace(/\\/g, '/').split('/').pop().replace(/\.md$/, '');
  if (slugToId && slugToId.has(targetSlug)) {
    return slugToId.get(targetSlug);
  }
  return '';
}

export function buildSlugIndex(relPaths) {
  const slugCounts = new Map();
  const slugToId = new Map();
  const allIds = new Set();
  for (const rel of relPaths) {
    allIds.add(rel);
    slugToId.set(rel, rel);
    const slug = rel.split('/').pop().replace(/\.md$/, '');
    slugCounts.set(slug, (slugCounts.get(slug) || 0) + 1);
    slugToId.set(slug, rel);
  }
  for (const [slug, count] of slugCounts.entries()) {
    if (count > 1) slugToId.delete(slug);
  }
  return { slugToId, allIds };
}

export function parseNoteRecord(raw, relPath, slugToId = new Map(), allIds = null) {
  const src = maskSource(raw);
  const slug = relPath.split('/').pop().replace(/\.md$/, '');
  const parts = relPath.split('/');
  const lifecycle = parts[0];
  const cls = parts[1] || 'architecture';

  let title = slug;
  const status = lifecycle;
  let date = '';

  const dMatch = /^(\d{4}-\d{2}-\d{2})/.exec(slug);
  if (dMatch) date = dMatch[1];

  for (let i = 0; i < src.lines.length; i++) {
    if (src.fenced[i] || src.commented[i]) continue;
    const h1Match = /^# Agent Note[^:：]*[:：]\s*(.+)$/.exec(src.visibleLines[i]);
    if (h1Match) {
      title = h1Match[1].trim();
      break;
    }
  }

  const sections = extractNoteSections(raw);
  const links = [];
  const linkRe = /\[((?:\\.|[^\]])*)\]\(([^)]+)\)/g;

  for (let i = 0; i < src.linkLines.length; i++) {
    if (src.fenced[i] || src.commented[i]) continue;
    const line = src.linkLines[i];
    let m;
    linkRe.lastIndex = 0;
    while ((m = linkRe.exec(line)) !== null) {
      const resolved = resolveNoteLink(relPath, m[2], slugToId, allIds);
      if (resolved && resolved !== relPath) {
        links.push(resolved);
      }
    }
  }

  return {
    id: relPath,
    slug,
    lifecycle,
    cls,
    date,
    title,
    status,
    problem: sections.problem,
    decision: sections.decision,
    alternatives: sections.alternatives,
    consequences: sections.consequences,
    outLinks: [...new Set(links)],
    rawBody: raw,
  };
}

export function extractRejectedReason(rawBody, fallbackProblem = '') {
  const src = maskSource(rawBody || '');
  const line3 = src.lines[2] || '';
  const m = /^(?:Status:\s*rejected|状态[:：]\s*(?:rejected|已否决))\s*[—–-]\s*(.+)$/i.exec(line3.trim());
  if (m && m[1].trim()) return m[1].trim();
  return fallbackProblem || '审慎否决，防止重犯。';
}

export function splitAlternativeItems(altContent) {
  if (!altContent) return [];
  const src = maskSource(altContent);
  const cleanLines = [];
  for (let i = 0; i < src.lines.length; i++) {
    if (src.commented[i]) continue;
    cleanLines.push(src.fenced[i] ? src.lines[i] : src.visibleLines[i]);
  }
  const text = cleanLines.join('\n').trim();
  if (!text || /^(?:无|无。|暂无|none|n\/a)$/i.test(text)) return [];

  const blocks = text.split(/\n(?=###? |\s*[-*] )/);
  const items = [];

  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;

    if (/^###?\s+/.test(trimmed)) {
      const nl = trimmed.indexOf('\n');
      const rawHead = (nl === -1 ? trimmed : trimmed.slice(0, nl)).replace(/^###?\s+/, '').trim();
      const rawBody = nl === -1 ? '' : trimmed.slice(nl + 1).trim();
      const heading = stripInlineFormatting(rawHead);
      const reason = stripInlineFormatting(rawBody || rawHead);
      if (heading.length > 1 && reason.length > 2) {
        items.push({ heading, reason });
      }
      continue;
    }

    const bulletStripped = trimmed.replace(/^\s*[-*]\s+/, '').trim();
    const boldSep = /^\*\*([^*]+)\*\*\s*(?:[—–:：]|-\s+)\s*([\s\S]+)$/.exec(bulletStripped);
    if (boldSep) {
      items.push({
        heading: stripInlineFormatting(boldSep[1]),
        reason: stripInlineFormatting(boldSep[2]),
      });
      continue;
    }

    const plain = stripInlineFormatting(bulletStripped);
    if (plain.length <= 5) continue;
    const sepMatch = /^([^—–:：\n]{2,40}?)\s*(?:[—–:：]|-\s+)\s*([\s\S]+)$/.exec(plain);
    if (sepMatch) {
      items.push({ heading: sepMatch[1].trim(), reason: sepMatch[2].trim() });
    } else {
      items.push({ heading: plain.slice(0, 45), reason: plain });
    }
  }
  return items;
}

function stripInlineFormatting(s) {
  return String(s || '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*\*/g, '')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderNoteMarkdown(text) {
  if (!text) return '';
  const normalized = String(text).replace(/\r\n?/g, '\n');

  const codeBlocks = [];
  let s = normalized.replace(/^\s{0,3}(`{3,}|~{3,})[^\n]*\n([\s\S]*?)^\s{0,3}\1\s*$/gm, (_m, _fence, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`);
    return `\n\n\u0000CODEBLOCK_${idx}\u0000\n\n`;
  });

  const inlineCodes = [];
  s = s.replace(/(`+)([^\n]*?)\1/g, (_m, _ticks, code) => {
    const idx = inlineCodes.length;
    inlineCodes.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000INLINECODE_${idx}\u0000`;
  });

  s = escapeHtml(s);

  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, linkText, escapedHref) => {
    const rawHref = escapedHref
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .trim();

    if (/^(?:javascript|data|vbscript):/i.test(rawHref)) {
      return linkText;
    }
    const safeHref = escapeHtml(rawHref);
    if (/^(?:https?:\/\/|mailto:)/i.test(rawHref)) {
      return `<a href="${safeHref}" target="_blank" rel="noopener noreferrer" style="color:var(--brand-blue);text-decoration:underline;">${linkText}</a>`;
    }
    return `<a href="#note" class="md-deep-link" data-deep-link="${safeHref}" style="color:var(--brand-cyan);text-decoration:underline;">${linkText}</a>`;
  });

  s = s.replace(/^###\s+(.*)$/gm, '<b>$1</b>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  s = s.replace(/^- (.*)$/gm, '• $1');

  const html = s
    .split(/\n{2,}/)
    .map((p) => {
      const trimmed = p.trim();
      if (!trimmed) return '';
      if (/^\u0000CODEBLOCK_\d+\u0000$/.test(trimmed)) return trimmed;
      return `<p style="margin-bottom:10px;">${trimmed.replace(/\n/g, '<br>')}</p>`;
    })
    .filter(Boolean)
    .join('');

  return html
    .replace(/\u0000INLINECODE_(\d+)\u0000/g, (_m, idx) => inlineCodes[Number(idx)] || '')
    .replace(/\u0000CODEBLOCK_(\d+)\u0000/g, (_m, idx) => codeBlocks[Number(idx)] || '');
}
