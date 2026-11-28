/**
 * Shared structural source of truth for the Agent Note tree.
 * Resolves `docs/decisions` from cwd by default (override via `AGENT_NOTE_ROOT`).
 */
import { readdirSync, existsSync } from 'node:fs';
import { relative, resolve, isAbsolute } from 'node:path';
import { ACTIVE_LIFECYCLES, AGENT_NOTE_CLASSES, isValidNoteFilename } from './note-core.mjs';

export { ACTIVE_LIFECYCLES, AGENT_NOTE_CLASSES, isValidNoteFilename };

/** Recurse `dir` and return posix-relative file paths prefixed with `prefix` (excluding dotfiles). */
function listFiles(dir: string, prefix: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listFiles(resolve(dir, entry.name), rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

export function resolveAgentNoteRoot(cwd: string = process.cwd()): string {
  if (process.env.AGENT_NOTE_ROOT) {
    return resolve(cwd, process.env.AGENT_NOTE_ROOT);
  }
  return resolve(cwd, 'docs/decisions');
}

export const agentNoteRoot = resolveAgentNoteRoot();

export function getDisplayNoteRoot(cwd: string = process.cwd(), root: string = agentNoteRoot): string {
  const rel = relative(cwd, root).replace(/\\/g, '/');
  if (!rel) return '.';
  if (rel.startsWith('..') || isAbsolute(rel)) return root.replace(/\\/g, '/');
  return rel;
}

export const agentNoteDisplayRoot = getDisplayNoteRoot();

const AGENT_NOTE_ARCHIVE = 'archived';
const ROOT_ALLOWLIST = new Set(['AGENTS.md', 'CLAUDE.md']);

export interface AgentNote {
  lifecycle: string;
  rel: string;
  date: string;
}

export function isInsideDir(parentDir: string, targetPath: string): boolean {
  const rel = relative(parentDir, targetPath);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

export function sameFilePath(a: string, b: string): boolean {
  return relative(a, b) === '';
}

export function walkAgentNoteTree(root: string = agentNoteRoot): {
  rootExists: boolean;
  notes: AgentNote[];
  errors: string[];
} {
  const notes: AgentNote[] = [];
  const errors: string[] = [];
  if (!existsSync(root)) return { rootExists: false, notes, errors };

  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    if (entry.name === 'INDEX.md') {
      errors.push('structure: INDEX.md — centralized Agent Note indexes are forbidden; browse the lifecycle/class tree or search the repository');
      continue;
    }
    if (entry.isFile()) {
      if (!ROOT_ALLOWLIST.has(entry.name)) {
        errors.push(`structure: ${entry.name} — unexpected file at decision root (expected {lifecycle}/{class}/yyyy-mm-dd-topic.md)`);
      }
      continue;
    }
    if (entry.isDirectory() && entry.name !== AGENT_NOTE_ARCHIVE && !(ACTIVE_LIFECYCLES as readonly string[]).includes(entry.name)) {
      errors.push(`structure: ${entry.name}/ — unknown lifecycle folder (allowed: ${ACTIVE_LIFECYCLES.join(', ')}, plus ${AGENT_NOTE_ARCHIVE}/)`);
    }
  }

  for (const lifecycle of ACTIVE_LIFECYCLES) {
    const lifecycleDir = resolve(root, lifecycle);
    if (!existsSync(lifecycleDir)) continue;

    for (const entry of readdirSync(lifecycleDir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isDirectory() && !(AGENT_NOTE_CLASSES as readonly string[]).includes(entry.name)) {
        errors.push(`structure: ${lifecycle}/${entry.name}/ — unknown class folder "${entry.name}" (allowed: ${AGENT_NOTE_CLASSES.join(', ')})`);
      }
    }

    for (const match of listFiles(lifecycleDir, lifecycle).sort()) {
      const segs = match.split('/');
      if (segs.length === 2 && ROOT_ALLOWLIST.has(segs[1] ?? '')) continue;
      const cls = segs[1];
      const base = segs[2];
      if (segs.length !== 3 || cls === undefined || base === undefined) {
        errors.push(`structure: ${match} — expected {lifecycle}/{class}/yyyy-mm-dd-topic.md (got depth ${segs.length})`);
        continue;
      }
      if (!(AGENT_NOTE_CLASSES as readonly string[]).includes(cls)) {
        continue; // already reported at class folder level
      }
      if (!isValidNoteFilename(base)) {
        errors.push(`structure: ${match} — filename must be valid calendar date yyyy-mm-dd-topic.md without spaces or .zh.md suffix`);
        continue;
      }
      notes.push({ lifecycle, rel: match, date: base.slice(0, 10) });
    }
  }

  return { rootExists: true, notes, errors };
}

export function walkArchivedNoteTree(root: string = agentNoteRoot): {
  rootExists: boolean;
  archivedExists: boolean;
  files: string[];
  errors: string[];
} {
  const errors: string[] = [];
  const files: string[] = [];
  if (!existsSync(root)) {
    return { rootExists: false, archivedExists: false, files, errors };
  }
  const archivedDir = resolve(root, AGENT_NOTE_ARCHIVE);
  if (!existsSync(archivedDir)) {
    return { rootExists: true, archivedExists: false, files, errors };
  }

  for (const entry of readdirSync(archivedDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isDirectory() && !(AGENT_NOTE_CLASSES as readonly string[]).includes(entry.name)) {
      errors.push(`structure: archived/${entry.name}/ — unknown class folder "${entry.name}" (allowed: ${AGENT_NOTE_CLASSES.join(', ')})`);
    }
  }

  for (const rel of listFiles(archivedDir, '').sort()) {
    if (rel === 'manifest.json' || ROOT_ALLOWLIST.has(rel)) continue;
    const segs = rel.split('/');
    const cls = segs[0];
    const base = segs[1];
    if (segs.length !== 2 || cls === undefined || base === undefined) {
      errors.push(`structure: archived/${rel} — expected archived/{class}/yyyy-mm-dd-topic.md`);
      continue;
    }
    if (!(AGENT_NOTE_CLASSES as readonly string[]).includes(cls)) {
      continue; // already reported at directory level
    }
    if (!isValidNoteFilename(base)) {
      errors.push(`structure: archived/${rel} — filename must be valid calendar date yyyy-mm-dd-topic.md without spaces or .zh.md suffix`);
      continue;
    }
    files.push(rel);
  }

  return { rootExists: true, archivedExists: true, files, errors };
}
