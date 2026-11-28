/**
 * Soft report: physical reverse anchors (`// Note: ... 见 docs/decisions/...`).
 *   A. anchors in source code pointing at notes that do not exist (dangling)
 *   B. implemented notes with zero inbound code anchors (suspected missing anchor)
 * Exit code is always 0 — this is an advisory report, not a gate.
 * Env: AGENT_NOTE_CODE_ROOT (default: cwd) — source root to scan.
 * Run: node <skill-dir>/scripts/check-note-anchors.ts
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { agentNoteRoot, getDisplayNoteRoot, sameFilePath, walkAgentNoteTree } from './agent-note-tree.ts';

const codeRoot = resolve(process.env.AGENT_NOTE_CODE_ROOT || process.cwd());
const noteRelPrefix = getDisplayNoteRoot(codeRoot, agentNoteRoot);
const escapedPrefix = noteRelPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const CODE_EXT = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.go', '.rs', '.java', '.kt', '.c', '.cc', '.cpp', '.h', '.hpp',
  '.cs', '.rb', '.swift', '.vue', '.svelte', '.php',
]);
const SKIP_DIR = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', 'coverage', '.next',
  '.cache', 'vendor', 'target', '.venv', 'venv', '__pycache__',
]);

const COMMENT_LINE_RE = /^\s*(?:\/\/|#|\/\*+|\*+|<!--)/;
const EXPLICIT_ANCHOR_RE = /(?:\/\/|#|\/\*+|\*+|<!--)\s*Agent Note[:：]/i;
const GENERIC_NOTE_RE = /(?:\/\/|#|\/\*+|\*+|<!--)\s*Note[:：]/;
const PATH_RE = new RegExp(`${escapedPrefix}/([^\\s'"\`)>]+?\\.md)`);

const anchorHits = new Map<string, string[]>();
const dangling: string[] = [];
const notePathRefs: string[] = [];

function walk(dir: string, depth: number) {
  if (depth > 12) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (sameFilePath(full, agentNoteRoot)) continue;
    if (entry.isDirectory()) {
      if (!SKIP_DIR.has(entry.name)) walk(full, depth + 1);
      continue;
    }
    const dot = entry.name.lastIndexOf('.');
    if (dot === -1 || !CODE_EXT.has(entry.name.slice(dot))) continue;
    const rel = relative(codeRoot, full).replace(/\\/g, '/');
    const lines = readFileSync(full, 'utf8')
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .split('\n');

    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const isGenericNote = GENERIC_NOTE_RE.test(l);
      const isExplicitAgentNote = EXPLICIT_ANCHOR_RE.test(l);
      if (!isGenericNote && !isExplicitAgentNote) continue;

      let m = PATH_RE.exec(l);
      // Support multiline JSDoc / block comments where path sits on the immediately following comment line
      if (!m && i + 1 < lines.length && COMMENT_LINE_RE.test(lines[i + 1])) {
        m = PATH_RE.exec(lines[i + 1]);
      }

      if (!m) {
        // Only flag explicit `Agent Note:` or `Note:` lines that clearly attempted a decision reference
        if (isExplicitAgentNote || /(?:见|参见|see)\s+\S*(?:decisions|notes)/i.test(l)) {
          notePathRefs.push(`${rel}:${i + 1} — Note anchor without a ${noteRelPrefix}/...md path`);
        }
        continue;
      }

      const noteRel = m[1].split('#')[0].replace(/^\.\//, '');
      const key = noteRel.replace(/\\/g, '/');
      const list = anchorHits.get(key) ?? [];
      list.push(`${rel}:${i + 1}`);
      anchorHits.set(key, list);
      if (!existsSync(join(agentNoteRoot, key))) {
        dangling.push(`${rel}:${i + 1} — ${noteRelPrefix}/${key} does not exist`);
      }
    }
  }
}

walk(codeRoot, 0);

const { notes } = walkAgentNoteTree();
const implemented = notes.filter((n) => n.lifecycle === 'implemented');
const slugCount = new Map<string, number>();
for (const n of notes) {
  const slug = n.rel.split('/').pop()!;
  slugCount.set(slug, (slugCount.get(slug) ?? 0) + 1);
}
const unanchored: string[] = [];
for (const n of implemented) {
  const slug = n.rel.split('/').pop()!;
  const direct = anchorHits.get(n.rel);
  const bySlug = [...anchorHits.keys()].filter((k) => k === slug || k.endsWith('/' + slug));
  if (!direct && (bySlug.length === 0 || (slugCount.get(slug) ?? 0) > 1)) unanchored.push(n.rel);
}

console.log(`scanned: ${codeRoot} (decision root: ${noteRelPrefix})`);
console.log(`anchors found: ${[...anchorHits.values()].reduce((a, b) => a + b.length, 0)} across ${anchorHits.size} note(s)`);
if (notePathRefs.length) {
  console.log(`\n[anchors without note path] ${notePathRefs.length}`);
  for (const r of notePathRefs.slice(0, 20)) console.log(`  - ${r}`);
}
if (dangling.length) {
  console.log(`\n[dangling anchors] ${dangling.length}`);
  for (const d of dangling.slice(0, 20)) console.log(`  - ${d}`);
} else {
  console.log('\n[dangling anchors] none');
}
console.log(`\n[implemented notes without any code anchor] ${unanchored.length} of ${implemented.length}`);
for (const u of unanchored.slice(0, 20)) console.log(`  - ${u}`);
if (unanchored.length > 20) console.log(`  ... and ${unanchored.length - 20} more`);
