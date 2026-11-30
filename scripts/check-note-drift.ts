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
import { agentNoteRoot, getDisplayNoteRoot, walkAgentNoteTree } from './agent-note-tree.ts';
import { maskSource } from './note-core.mjs';
import {
  extractBacktickPathCandidates,
  extractInlineCodeSpans,
  extractNoteMarkdownLinks,
} from './note-refs.ts';

const MAX_REPORT_ITEMS = 30;
const PKG_RUN_REGEX = /\b((?:npm|pnpm|yarn|bun)\s+run)\s+([a-zA-Z0-9:._-]+)(?![a-zA-Z0-9:._-])/g;

function isExistingDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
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
    const raw = readFileSync(noteFullPath, 'utf8');
    const src = maskSource(raw);

    // 1. Out-of-tree relative Markdown links (strictly relative to noteDir, URL-decoded)
    for (const link of extractNoteMarkdownLinks(raw, noteFullPath, agentNoteRoot, codeRoot, src)) {
      if (link.insideNoteRoot || !link.insideCodeRoot) continue;
      if (!existsSync(link.resolvedPath)) {
        brokenRepoLinks.push(`${note.rel}:${link.lineNo} — ${link.rawTarget}`);
      }
    }

    // 2. Inline backtick repo path mentions
    for (const item of extractBacktickPathCandidates(raw, noteDir, codeRoot, topLevelDirs, src)) {
      if (!item.candidatePaths.some((p) => existsSync(p))) {
        missingPathMentions.push(`${note.rel}:${item.lineNo} — ${item.token}`);
      }
    }

    // 3. Package script commands
    if (pkgScripts !== null) {
      for (let i = 0; i < src.visibleLines.length; i++) {
        if (src.fenced[i] || src.commented[i]) continue;
        const lineNo = i + 1;
        const seenScriptsOnLine = new Set<string>();
        for (const span of extractInlineCodeSpans(src.visibleLines[i] ?? '')) {
          PKG_RUN_REGEX.lastIndex = 0;
          let cmdMatch: RegExpExecArray | null;
          while ((cmdMatch = PKG_RUN_REGEX.exec(span)) !== null) {
            const cmdPrefix = cmdMatch[1]!;
            const scriptName = cmdMatch[2]!.replace(/\.+$/, '');
            if (!scriptName || scriptName.startsWith('.')) continue;
            const normalizedCmd = `${cmdPrefix} ${scriptName}`;
            if (!pkgScripts.has(scriptName) && !seenScriptsOnLine.has(normalizedCmd)) {
              seenScriptsOnLine.add(normalizedCmd);
              const noteSuffix = hasWorkspaces
                ? ' (not in root package.json; check workspace packages)'
                : '';
              unknownPkgScripts.push(`${note.rel}:${lineNo} — ${normalizedCmd}${noteSuffix}`);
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
