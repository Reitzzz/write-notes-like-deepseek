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
import { CODE_EXT, extractCodeAnchors } from './note-refs.ts';

const codeRoot = resolve(process.env.AGENT_NOTE_CODE_ROOT || process.cwd());
const noteRelPrefix = getDisplayNoteRoot(codeRoot, agentNoteRoot);

const SKIP_DIR = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', 'coverage', '.next',
  '.cache', 'vendor', 'target', '.venv', 'venv', '__pycache__',
]);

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
    if (dot === -1 || !CODE_EXT.has(entry.name.slice(dot).toLowerCase())) continue;
    const rel = relative(codeRoot, full).replace(/\\/g, '/');
    const content = readFileSync(full, 'utf8');
    const { anchors, missingPathRefs } = extractCodeAnchors(content, rel, noteRelPrefix);

    for (const ref of missingPathRefs) {
      notePathRefs.push(ref);
    }
    for (const hit of anchors) {
      const list = anchorHits.get(hit.noteKey) ?? [];
      list.push(hit.location);
      anchorHits.set(hit.noteKey, list);
      if (!existsSync(join(agentNoteRoot, hit.noteKey))) {
        dangling.push(`${hit.location} — ${noteRelPrefix}/${hit.noteKey} does not exist`);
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
