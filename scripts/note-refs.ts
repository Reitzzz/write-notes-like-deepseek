/**
 * Shared Node-side reference extractors for Agent Note CLI tools.
 * Pure helpers only (zero CLI argument parsing or stdout/stderr side effects).
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { isInsideDir, sameFilePath, walkAgentNoteTree } from './agent-note-tree.ts';
import { maskSource } from './note-core.mjs';

export const CODE_EXT = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.go', '.rs', '.java', '.kt', '.c', '.cc', '.cpp', '.h', '.hpp',
  '.cs', '.rb', '.swift', '.vue', '.svelte', '.php',
]);

export const KNOWN_FILE_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.go', '.rs', '.java', '.kt', '.c', '.cc', '.cpp', '.h', '.hpp',
  '.cs', '.rb', '.swift', '.php', '.vue', '.svelte',
  '.json', '.jsonc', '.yml', '.yaml', '.toml', '.ini', '.env',
  '.sh', '.bash', '.zsh', '.ps1', '.sql', '.md', '.mdx',
  '.html', '.css', '.scss', '.xml', '.proto', '.graphql', '.lock', '.txt',
]);

const MIME_PREFIXES = new Set([
  'application', 'text', 'image', 'audio', 'video', 'font', 'multipart', 'message',
]);

const PLACEHOLDER_PREFIXES = new Set([
  'path', 'foo', 'bar', 'baz', 'example', 'your-project', 'my-app', 'project',
]);

const COMMENT_LINE_RE = /^\s*(?:\/\/|#|\/\*+|\*+|<!--)/;
const EXPLICIT_ANCHOR_RE = /(?:\/\/|#|\/\*+|\*+|<!--)\s*Agent Note[:：]/i;
const GENERIC_NOTE_RE = /(?:\/\/|#|\/\*+|\*+|<!--)\s*Note[:：]/;
const LINK_REGEX = /\[((?:\\.|[^\]])*)\]\(([^)]+)\)/g;

export function isCodeFile(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/');
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot !== -1 && CODE_EXT.has(base.slice(dot).toLowerCase());
}

export function normalizePathKey(p: string): string {
  const abs = resolve(p);
  return process.platform === 'win32' ? abs.toLowerCase() : abs;
}

export function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export interface CodeAnchorHit {
  lineNo: number;
  noteKey: string;
  location: string;
}

export function extractCodeAnchors(
  content: string,
  relPath: string,
  noteRelPrefix: string,
): { anchors: CodeAnchorHit[]; missingPathRefs: string[] } {
  const escapedPrefix = noteRelPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pathRe = new RegExp(`${escapedPrefix}/([^\\s'"\`)>]+?\\.md)`);
  const lines = String(content || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n');

  const anchors: CodeAnchorHit[] = [];
  const missingPathRefs: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const isGenericNote = GENERIC_NOTE_RE.test(l);
    const isExplicitAgentNote = EXPLICIT_ANCHOR_RE.test(l);
    if (!isGenericNote && !isExplicitAgentNote) continue;

    let m = pathRe.exec(l);
    // Support multiline JSDoc / block comments where path sits on the immediately following comment line
    if (!m && i + 1 < lines.length && COMMENT_LINE_RE.test(lines[i + 1]!)) {
      m = pathRe.exec(lines[i + 1]!);
    }

    if (!m) {
      // Only flag explicit `Agent Note:` or `Note:` lines that clearly attempted a decision reference
      if (isExplicitAgentNote || /(?:见|参见|see)\s+\S*(?:decisions|notes)/i.test(l)) {
        missingPathRefs.push(`${relPath}:${i + 1} — Note anchor without a ${noteRelPrefix}/...md path`);
      }
      continue;
    }

    const noteRel = m[1]!.split('#')[0]!.replace(/^\.\//, '');
    const noteKey = noteRel.replace(/\\/g, '/');
    anchors.push({
      lineNo: i + 1,
      noteKey,
      location: `${relPath}:${i + 1}`,
    });
  }

  return { anchors, missingPathRefs };
}

export function extractInlineCodeSpans(line: string): string[] {
  const spans: string[] = [];
  let i = 0;
  const len = line.length;
  while (i < len) {
    if (line[i] !== '`') {
      i++;
      continue;
    }
    const tickStart = i;
    while (i < len && line[i] === '`') i++;
    const tickLen = i - tickStart;
    const contentStart = i;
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
      spans.push(line.slice(contentStart, foundClose));
    }
  }
  return spans;
}

function getKnownExtension(segment: string): string {
  const dotIdx = segment.lastIndexOf('.');
  if (dotIdx <= 0) return '';
  const ext = segment.slice(dotIdx).toLowerCase();
  return KNOWN_FILE_EXTS.has(ext) ? ext : '';
}

function computeIsDirCandidate(resolvedPath: string, codeRoot: string, hadTrailingSlash: boolean, lastSeg: string): boolean {
  if (!isInsideDir(codeRoot, resolvedPath)) return false;
  const relSegs = relative(codeRoot, resolvedPath).replace(/\\/g, '/').split('/').filter(Boolean);
  if (relSegs.length < 2) return false;
  return hadTrailingSlash || getKnownExtension(lastSeg) === '';
}

export interface NoteMarkdownLink {
  lineNo: number;
  rawTarget: string;
  fileTarget: string;
  resolvedPath: string;
  insideNoteRoot: boolean;
  insideCodeRoot: boolean;
  isDirCandidate: boolean;
}

export function extractNoteMarkdownLinks(
  rawContent: string,
  noteFullPath: string,
  agentNoteRoot: string,
  codeRoot: string,
  preMasked?: ReturnType<typeof maskSource>,
): NoteMarkdownLink[] {
  const src = preMasked ?? maskSource(rawContent);
  const noteDir = dirname(noteFullPath);
  const links: NoteMarkdownLink[] = [];

  for (let i = 0; i < src.linkLines.length; i++) {
    if (src.fenced[i] || src.commented[i]) continue;
    const linkLine = src.linkLines[i] ?? '';
    LINK_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = LINK_REGEX.exec(linkLine)) !== null) {
      let rawTarget = match[2]?.trim();
      if (!rawTarget) continue;

      if (rawTarget.startsWith('<') && rawTarget.endsWith('>')) {
        rawTarget = rawTarget.slice(1, -1).trim();
      } else {
        rawTarget = rawTarget.replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, '').trim();
      }

      if (
        rawTarget.startsWith('http://') ||
        rawTarget.startsWith('https://') ||
        rawTarget.startsWith('#') ||
        rawTarget.startsWith('mailto:') ||
        rawTarget.startsWith('javascript:') ||
        rawTarget.startsWith('data:') ||
        rawTarget.includes('…')
      ) {
        continue;
      }

      const rawFileTarget = rawTarget.split('#')[0]?.split('?')[0]?.trim();
      if (!rawFileTarget || rawFileTarget.startsWith('/')) continue;

      const fileTarget = safeDecodeURIComponent(rawFileTarget);
      const hadTrailingSlash = fileTarget.endsWith('/');
      const trimmedTarget = fileTarget.replace(/\/+$/, '');
      const segs = trimmedTarget.split('/').filter(Boolean);
      const lastSeg = segs[segs.length - 1] ?? '';
      const resolvedPath = resolve(noteDir, fileTarget);

      links.push({
        lineNo: i + 1,
        rawTarget,
        fileTarget,
        resolvedPath,
        insideNoteRoot: isInsideDir(agentNoteRoot, resolvedPath) || sameFilePath(agentNoteRoot, resolvedPath),
        insideCodeRoot: isInsideDir(codeRoot, resolvedPath) || sameFilePath(codeRoot, resolvedPath),
        isDirCandidate: computeIsDirCandidate(resolvedPath, codeRoot, hadTrailingSlash, lastSeg),
      });
    }
  }

  return links;
}

export interface BacktickPathCandidate {
  lineNo: number;
  token: string;
  cleaned: string;
  candidatePaths: string[];
  isDirCandidate: boolean;
}

export function extractBacktickPathCandidates(
  rawContent: string,
  noteDir: string,
  codeRoot: string,
  topLevelDirs: Set<string>,
  preMasked?: ReturnType<typeof maskSource>,
): BacktickPathCandidate[] {
  const src = preMasked ?? maskSource(rawContent);
  const results: BacktickPathCandidate[] = [];

  for (let i = 0; i < src.visibleLines.length; i++) {
    if (src.fenced[i] || src.commented[i]) continue;
    const spans = extractInlineCodeSpans(src.visibleLines[i] ?? '');
    const seenOnLine = new Set<string>();

    for (const rawSpan of spans) {
      const token = rawSpan.trim();
      if (!token || !token.includes('/')) continue;
      if (/\s/.test(token)) continue;
      if (token.includes('://')) continue;
      if (token.startsWith('/') || token.startsWith('~/') || /^[A-Za-z]:[/\\]/.test(token)) continue;
      if (token.startsWith('-') || token.startsWith('@')) continue;
      if (token.includes('\\')) continue;
      if (/[*?<>[\]{}$`'"()|;,!~]/.test(token) || token.includes('...') || token.includes('…')) continue;

      let cleaned = token.split('#')[0] ?? '';
      cleaned = cleaned.replace(/:\d+(?:-\d+)?(?::\d+)?$/, '');
      if (!cleaned || cleaned.includes(':')) continue;

      const hadTrailingSlash = cleaned.endsWith('/');
      cleaned = cleaned.replace(/\/+$/, '');
      if (!cleaned || !cleaned.includes('/')) continue;

      const isDotSlash = cleaned.startsWith('./');
      const isParentSlash = cleaned.startsWith('../');
      const segs = cleaned.split('/').filter(Boolean);
      if (segs.length < 2) continue;

      const lastSeg = segs[segs.length - 1]!;
      if (!isDotSlash && !isParentSlash) {
        const firstSeg = segs[0]!;
        if (!topLevelDirs.has(firstSeg)) {
          const lowerFirst = firstSeg.toLowerCase();
          if (MIME_PREFIXES.has(lowerFirst) || PLACEHOLDER_PREFIXES.has(lowerFirst)) continue;
          if (!getKnownExtension(lastSeg)) continue;
        }
      }

      const decoded = safeDecodeURIComponent(cleaned);
      const variants = decoded !== cleaned ? [cleaned, decoded] : [cleaned];
      const candidatePaths: string[] = [];
      const seenKeys = new Set<string>();

      const pushCandidate = (p: string, requireInsideCodeRoot: boolean) => {
        if (requireInsideCodeRoot && !isInsideDir(codeRoot, p) && !sameFilePath(codeRoot, p)) return;
        const k = normalizePathKey(p);
        if (!seenKeys.has(k)) {
          seenKeys.add(k);
          candidatePaths.push(p);
        }
      };

      for (const variant of variants) {
        if (isDotSlash) {
          pushCandidate(resolve(noteDir, variant), false);
          pushCandidate(resolve(codeRoot, variant), false);
        } else if (isParentSlash) {
          pushCandidate(resolve(noteDir, variant), true);
        } else {
          pushCandidate(resolve(codeRoot, variant), true);
        }
      }

      if (candidatePaths.length === 0 || seenOnLine.has(token)) continue;
      seenOnLine.add(token);

      const isDirCandidate = candidatePaths.some((p) =>
        computeIsDirCandidate(p, codeRoot, hadTrailingSlash, lastSeg),
      );

      results.push({
        lineNo: i + 1,
        token,
        cleaned,
        candidatePaths,
        isDirCandidate,
      });
    }
  }

  return results;
}

export const TOP_LEVEL_REPO_DOCS = ['AGENTS.md', 'CLAUDE.md', 'README.md', 'CONTRIBUTING.md'] as const;

export function findInboundActiveNoteLinks(
  oldTargetPath: string,
  agentNoteRoot: string,
  excludeNotePath?: string,
): string[] {
  const { notes } = walkAgentNoteTree(agentNoteRoot);
  const inboundFound: string[] = [];

  for (const note of notes) {
    const noteFullPath = resolve(agentNoteRoot, note.rel);
    if (excludeNotePath && sameFilePath(noteFullPath, excludeNotePath)) continue;
    const raw = readFileSync(noteFullPath, 'utf8');
    const links = extractNoteMarkdownLinks(raw, noteFullPath, agentNoteRoot, agentNoteRoot);
    if (links.some((link) => sameFilePath(link.resolvedPath, oldTargetPath))) {
      inboundFound.push(note.rel);
    }
  }

  return inboundFound;
}

export interface AffectedOutboundLink {
  lineNo: number;
  rawTarget: string;
  kind: 'broken' | 'retargeted';
  oldTarget: string;
  newTarget: string;
}

export function findAffectedOutboundLinks(
  rawContent: string,
  oldNotePath: string,
  newNotePath: string,
  agentNoteRoot: string,
  codeRoot: string,
): AffectedOutboundLink[] {
  const links = extractNoteMarkdownLinks(rawContent, oldNotePath, agentNoteRoot, codeRoot);
  const newNoteDir = dirname(newNotePath);
  const affected: AffectedOutboundLink[] = [];

  const displayTarget = (absPath: string): string => {
    if (isInsideDir(agentNoteRoot, absPath)) {
      return relative(agentNoteRoot, absPath).replace(/\\/g, '/');
    }
    if (isInsideDir(codeRoot, absPath)) {
      return relative(codeRoot, absPath).replace(/\\/g, '/');
    }
    return absPath.replace(/\\/g, '/');
  };

  for (const link of links) {
    if (!link.insideNoteRoot && !link.insideCodeRoot) continue;
    if (sameFilePath(link.resolvedPath, oldNotePath)) continue;

    const oldResolved = link.resolvedPath;
    const newResolved = resolve(newNoteDir, link.fileTarget);

    if (!existsSync(newResolved)) {
      affected.push({
        lineNo: link.lineNo,
        rawTarget: link.rawTarget,
        kind: 'broken',
        oldTarget: displayTarget(oldResolved),
        newTarget: displayTarget(newResolved),
      });
    } else if (!sameFilePath(oldResolved, newResolved)) {
      affected.push({
        lineNo: link.lineNo,
        rawTarget: link.rawTarget,
        kind: 'retargeted',
        oldTarget: displayTarget(oldResolved),
        newTarget: displayTarget(newResolved),
      });
    }
  }

  return affected;
}

export function findTopLevelDocReferences(
  relToRoot: string,
  filename: string,
  codeRoot: string,
  excludePath?: string,
): string[] {
  const hits: string[] = [];
  for (const docName of TOP_LEVEL_REPO_DOCS) {
    const docPath = join(codeRoot, docName);
    if (!existsSync(docPath)) continue;
    try {
      if (!statSync(docPath).isFile()) continue;
    } catch {
      continue;
    }
    if (excludePath && sameFilePath(docPath, excludePath)) continue;
    const content = readFileSync(docPath, 'utf8');
    if (content.includes(relToRoot) || content.includes(filename)) {
      hits.push(docName);
    }
  }
  return hits;
}
