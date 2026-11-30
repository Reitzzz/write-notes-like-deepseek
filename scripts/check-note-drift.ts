/**
 * Soft report: forward drift leads from `implemented/` Agent Notes to the repository.
 *   A. broken relative markdown links pointing outside the decision root (inside repo)
 *   B. missing repo file/directory paths mentioned in inline backticks
 *   C. unknown package.json script commands (`npm/pnpm/yarn/bun run <script>`)
 *
 * Exit code:
 *   0 — scan completed (whether 0 or N drift leads were found)
 *   1 — scan could not run (missing decision root, invalid AGENT_NOTE_CODE_ROOT,
 *       or malformed existing package.json)
 *
 * Env:
 *   AGENT_NOTE_ROOT      (default: <cwd>/docs/decisions)
 *   AGENT_NOTE_CODE_ROOT (default: cwd)
 *
 * Run: node <skill-dir>/scripts/check-note-drift.ts
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  agentNoteRoot,
  getDisplayNoteRoot,
  isInsideDir,
  sameFilePath,
  walkAgentNoteTree,
} from './agent-note-tree.ts';
import { maskSource } from './note-core.mjs';

const MAX_REPORT_ITEMS = 30;

const KNOWN_FILE_EXTS = new Set([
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

const LINK_REGEX = /\[((?:\\.|[^\]])*)\]\(([^)]+)\)/g;
const PKG_RUN_REGEX = /\b(?:npm|pnpm|yarn|bun)\s+run\s+([a-zA-Z0-9:_-]+)\b/g;

function isExistingDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function extractInlineCodeSpans(line: string): string[] {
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

function checkBacktickPath(
  rawSpan: string,
  noteDir: string,
  codeRoot: string,
  topLevelDirs: Set<string>,
): string | null {
  const token = rawSpan.trim();
  if (!token || !token.includes('/')) return null;
  if (/\s/.test(token)) return null;
  if (token.includes('://')) return null;
  if (token.startsWith('/') || token.startsWith('~/') || /^[A-Za-z]:[/\\]/.test(token)) return null;
  if (token.startsWith('-') || token.startsWith('@')) return null;
  if (token.includes('\\')) return null;
  if (/[*?<>[\]{}$`'"()|;,!~]/.test(token) || token.includes('...') || token.includes('…')) return null;

  let cleaned = token.split('#')[0] ?? '';
  cleaned = cleaned.replace(/:\d+(?:-\d+)?(?::\d+)?$/, '');
  if (!cleaned || cleaned.includes(':')) return null;

  cleaned = cleaned.replace(/\/+$/, '');
  if (!cleaned || !cleaned.includes('/')) return null;

  const isDotSlash = cleaned.startsWith('./');
  const isParentSlash = cleaned.startsWith('../');
  const segs = cleaned.split('/').filter(Boolean);
  if (segs.length < 2) return null;

  if (!isDotSlash && !isParentSlash) {
    const firstSeg = segs[0]!;
    if (!topLevelDirs.has(firstSeg)) {
      const lowerFirst = firstSeg.toLowerCase();
      if (MIME_PREFIXES.has(lowerFirst) || PLACEHOLDER_PREFIXES.has(lowerFirst)) return null;
      const lastSeg = segs[segs.length - 1]!;
      const dotIdx = lastSeg.lastIndexOf('.');
      const ext = dotIdx > 0 ? lastSeg.slice(dotIdx).toLowerCase() : '';
      if (!KNOWN_FILE_EXTS.has(ext)) return null;
    }
  }

  if (isDotSlash) {
    const fromNote = resolve(noteDir, cleaned);
    const fromRoot = resolve(codeRoot, cleaned);
    if (existsSync(fromNote) || existsSync(fromRoot)) return null;
    return token;
  }

  if (isParentSlash) {
    const fromNote = resolve(noteDir, cleaned);
    if (!isInsideDir(codeRoot, fromNote) && !sameFilePath(codeRoot, fromNote)) return null;
    if (existsSync(fromNote)) return null;
    return token;
  }

  const fromRoot = resolve(codeRoot, cleaned);
  if (!isInsideDir(codeRoot, fromRoot) && !sameFilePath(codeRoot, fromRoot)) return null;
  if (existsSync(fromRoot)) return null;
  return token;
}

function printSection(title: string, items: string[]) {
  if (items.length === 0) {
    console.log(`\n[${title}] none`);
    return;
  }
  console.log(`\n[${title}] ${items.length}`);
  for (const item of items.slice(0, MAX_REPORT_ITEMS)) {
    console.log(`  - ${item}`);
  }
  if (items.length > MAX_REPORT_ITEMS) {
    console.log(`  ... and ${items.length - MAX_REPORT_ITEMS} more`);
  }
}

function main(): number {
  if (!isExistingDir(agentNoteRoot)) {
    console.error(`drift: decision directory not found at ${agentNoteRoot} (create docs/decisions/ or set AGENT_NOTE_ROOT)`);
    return 1;
  }

  const codeRoot = resolve(process.env.AGENT_NOTE_CODE_ROOT || process.cwd());
  if (!isExistingDir(codeRoot)) {
    console.error(`drift: code root directory not found at ${codeRoot} (check AGENT_NOTE_CODE_ROOT)`);
    return 1;
  }

  const pkgPath = join(codeRoot, 'package.json');
  let pkgScripts: Set<string> | null = null;
  let hasWorkspaces = false;

  if (existsSync(pkgPath)) {
    let parsedPkg: unknown;
    try {
      parsedPkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`drift: failed to parse ${pkgPath}: ${msg}`);
      return 1;
    }
    if (!parsedPkg || typeof parsedPkg !== 'object' || Array.isArray(parsedPkg)) {
      console.error(`drift: ${pkgPath} must contain a top-level JSON object`);
      return 1;
    }
    const pkgRecord = parsedPkg as Record<string, unknown>;
    if (
      pkgRecord.scripts !== undefined &&
      (!pkgRecord.scripts || typeof pkgRecord.scripts !== 'object' || Array.isArray(pkgRecord.scripts))
    ) {
      console.error(`drift: ${pkgPath} has an invalid "scripts" field`);
      return 1;
    }
    pkgScripts = new Set(Object.keys((pkgRecord.scripts as Record<string, unknown> | undefined) ?? {}));
    hasWorkspaces = Boolean(pkgRecord.workspaces) || existsSync(join(codeRoot, 'pnpm-workspace.yaml'));
  }

  const topLevelDirs = new Set<string>();
  for (const entry of readdirSync(codeRoot, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== '.git' && entry.name !== 'node_modules') {
      topLevelDirs.add(entry.name);
    }
  }

  const { notes } = walkAgentNoteTree();
  const implemented = notes.filter((n) => n.lifecycle === 'implemented');

  const brokenRepoLinks: string[] = [];
  const missingPathMentions: string[] = [];
  const unknownPkgScripts: string[] = [];

  for (const note of implemented) {
    const noteFullPath = resolve(agentNoteRoot, note.rel);
    const noteDir = dirname(noteFullPath);
    const src = maskSource(readFileSync(noteFullPath, 'utf8'));

    for (let i = 0; i < src.lines.length; i++) {
      if (src.fenced[i] || src.commented[i]) continue;
      const lineNo = i + 1;

      // 1. Out-of-tree relative Markdown links (strictly relative to noteDir)
      const linkLine = src.linkLines[i] ?? '';
      LINK_REGEX.lastIndex = 0;
      let linkMatch: RegExpExecArray | null;
      while ((linkMatch = LINK_REGEX.exec(linkLine)) !== null) {
        let rawTarget = linkMatch[2]?.trim();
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

        const fileTarget = rawTarget.split('#')[0]?.split('?')[0]?.trim();
        if (!fileTarget || fileTarget.startsWith('/')) continue;

        const resolvedTarget = resolve(noteDir, fileTarget);
        if (isInsideDir(agentNoteRoot, resolvedTarget) || sameFilePath(agentNoteRoot, resolvedTarget)) {
          continue; // internal decision-tree links are hard-gated by verify-agent-note-tree.ts
        }
        if (!isInsideDir(codeRoot, resolvedTarget) && !sameFilePath(codeRoot, resolvedTarget)) {
          continue;
        }
        if (!existsSync(resolvedTarget)) {
          brokenRepoLinks.push(`${note.rel}:${lineNo} — ${rawTarget}`);
        }
      }

      // 2 & 3. Inline backtick spans: repo path mentions and package scripts
      const spans = extractInlineCodeSpans(src.visibleLines[i] ?? '');
      const seenPathsOnLine = new Set<string>();
      const seenScriptsOnLine = new Set<string>();

      for (const span of spans) {
        const missingPath = checkBacktickPath(span, noteDir, codeRoot, topLevelDirs);
        if (missingPath && !seenPathsOnLine.has(missingPath)) {
          seenPathsOnLine.add(missingPath);
          missingPathMentions.push(`${note.rel}:${lineNo} — ${missingPath}`);
        }

        if (pkgScripts !== null) {
          PKG_RUN_REGEX.lastIndex = 0;
          let cmdMatch: RegExpExecArray | null;
          while ((cmdMatch = PKG_RUN_REGEX.exec(span)) !== null) {
            const scriptName = cmdMatch[1]!;
            if (!pkgScripts.has(scriptName) && !seenScriptsOnLine.has(cmdMatch[0])) {
              seenScriptsOnLine.add(cmdMatch[0]);
              const noteSuffix = hasWorkspaces
                ? ' (not in root package.json; check workspace packages)'
                : '';
              unknownPkgScripts.push(`${note.rel}:${lineNo} — ${cmdMatch[0]}${noteSuffix}`);
            }
          }
        }
      }
    }
  }

  const noteRelPrefix = getDisplayNoteRoot(codeRoot, agentNoteRoot);
  console.log(`scanned: ${codeRoot} (decision root: ${noteRelPrefix}, implemented notes: ${implemented.length})`);
  if (pkgScripts === null) {
    console.log('package.json: not found (script check skipped)');
  } else {
    console.log(`package.json: ${pkgScripts.size} script(s) loaded${hasWorkspaces ? ' (workspaces detected)' : ''}`);
  }

  printSection('broken repo links', brokenRepoLinks);
  printSection('missing path mentions', missingPathMentions);
  if (pkgScripts === null) {
    console.log('\n[unknown package scripts] skipped (no package.json)');
  } else {
    printSection('unknown package scripts', unknownPkgScripts);
  }

  return 0;
}

process.exitCode = main();
