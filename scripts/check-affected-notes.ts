/**
 * Advisory impact check: map changed files (git diff / staged / working tree / explicit list)
 * to active Agent Notes via:
 *   1. reverse code anchors (`// Note:` / `// Agent Note:`) in both after & before snapshots
 *   2. forward links & inline backtick path/directory mentions in `implemented/` notes
 *
 * Snapshot consistency:
 *   - `--files` / default working-tree mode read disk (and HEAD for before-snapshot anchors)
 *   - `--staged` reads Git index for staged code, notes, decision root presence, and topLevelDirs
 *   - `--base <ref>` reads HEAD tree (and merge-base for before-snapshot anchors)
 *
 * Exit code:
 *   0 — scan completed (0 or N affected notes)
 *   1 — invalid arguments, missing/unresolvable git ref, non-git repo (without --files),
 *       or missing code/decision root in the active snapshot
 *
 * Run: node <skill-dir>/scripts/check-affected-notes.ts [--base <ref> | --staged | --files <p1,p2>] [--json]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  ACTIVE_LIFECYCLES,
  AGENT_NOTE_CLASSES,
  getDisplayNoteRoot,
  isInsideDir,
  isValidNoteFilename,
  resolveAgentNoteRoot,
  sameFilePath,
  walkAgentNoteTree,
} from './agent-note-tree.ts';
import { maskSource } from './note-core.mjs';
import {
  extractBacktickPathCandidates,
  extractCodeAnchors,
  extractNoteMarkdownLinks,
  isCodeFile,
  normalizePathKey,
} from './note-refs.ts';

type Mode = 'working-tree' | 'staged' | 'base' | 'files';
type TriggerReason =
  | 'code anchor'
  | 'removed code anchor'
  | 'note link'
  | 'note dir link'
  | 'note path mention'
  | 'note dir mention';

interface ChangedFileEntry {
  oldAbs: string | null;
  newAbs: string | null;
  oldGitRel: string | null;
  newGitRel: string | null;
}

interface SnapshotNote {
  lifecycle: string;
  rel: string;
  fullPath: string;
  content: string | null;
}

interface TriggerHit {
  file: string;
  reason: TriggerReason;
  detail?: string;
}

interface AffectedNoteRecord {
  note: string;
  lifecycle: string;
  triggers: TriggerHit[];
}

const ACTIVE_LIFECYCLE_SET = new Set<string>(ACTIVE_LIFECYCLES);
const CLASS_SET = new Set<string>(AGENT_NOTE_CLASSES);

function isExistingDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isExistingFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function toPosixRel(from: string, to: string): string {
  return relative(from, to).replace(/\\/g, '/');
}

function canonicalizePath(targetPath: string): string {
  const abs = resolve(targetPath);
  const tail: string[] = [];
  let cur = abs;
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) return abs;
    tail.unshift(basename(cur));
    cur = parent;
  }
  try {
    const real = realpathSync(cur);
    return tail.length ? join(real, ...tail) : real;
  } catch {
    return abs;
  }
}

function runGit(args: string[], cwd: string): { ok: boolean; stdout: string; stderr: string } {
  const res = spawnSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.error) {
    return { ok: false, stdout: '', stderr: res.error.message };
  }
  return {
    ok: res.status === 0,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

function gitShow(gitTopLevel: string, revSpec: string): string | null {
  const res = runGit(['show', revSpec], gitTopLevel);
  return res.ok ? res.stdout : null;
}

function resolveGitTopLevel(startDirs: string[]): string | null {
  for (const dir of startDirs) {
    if (!isExistingDir(dir)) continue;
    const res = runGit(['rev-parse', '--show-toplevel'], dir);
    if (res.ok && res.stdout.trim()) {
      return canonicalizePath(res.stdout.trim());
    }
  }
  return null;
}

function collectDiskTopLevelDirs(codeRoot: string): Set<string> {
  const dirs = new Set<string>();
  for (const entry of readdirSync(codeRoot, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== '.git' && entry.name !== 'node_modules') {
      dirs.add(entry.name);
    }
  }
  return dirs;
}

function collectIndexTopLevelDirs(gitTopLevel: string, codeRoot: string): {
  hasEntries: boolean;
  dirs: Set<string>;
} {
  const codeRel = sameFilePath(gitTopLevel, codeRoot) ? '' : toPosixRel(gitTopLevel, codeRoot);
  const args = codeRel ? ['ls-files', '-z', '--', codeRel] : ['ls-files', '-z'];
  const res = runGit(args, gitTopLevel);
  const dirs = new Set<string>();
  if (!res.ok) return { hasEntries: false, dirs };

  const files = res.stdout.split('\0').filter(Boolean);
  const prefix = codeRel ? `${codeRel}/` : '';
  for (const gitRel of files) {
    const localRel = prefix && gitRel.startsWith(prefix) ? gitRel.slice(prefix.length) : gitRel;
    const slashIdx = localRel.indexOf('/');
    if (slashIdx > 0) {
      const seg = localRel.slice(0, slashIdx);
      if (seg !== '.git' && seg !== 'node_modules') dirs.add(seg);
    }
  }
  return { hasEntries: files.length > 0, dirs };
}

function collectTreeTopLevelDirs(gitTopLevel: string, commit: string, codeRoot: string): {
  treeExists: boolean;
  dirs: Set<string>;
} {
  const codeRel = sameFilePath(gitTopLevel, codeRoot) ? '' : toPosixRel(gitTopLevel, codeRoot);
  const treeSpec = codeRel ? `${commit}:${codeRel}` : `${commit}^{tree}`;
  const verify = runGit(['cat-file', '-t', treeSpec], gitTopLevel);
  const dirs = new Set<string>();
  if (!verify.ok || verify.stdout.trim() !== 'tree') return { treeExists: false, dirs };

  const res = runGit(['ls-tree', '-d', '--name-only', '-z', treeSpec], gitTopLevel);
  if (res.ok) {
    for (const name of res.stdout.split('\0').filter(Boolean)) {
      if (name !== '.git' && name !== 'node_modules') dirs.add(name);
    }
  }
  return { treeExists: true, dirs };
}

function parseActiveNoteRel(relFromNoteRoot: string): { lifecycle: string; rel: string } | null {
  const segs = relFromNoteRoot.split('/');
  if (segs.length !== 3) return null;
  const [lifecycle, cls, base] = segs;
  if (!lifecycle || !cls || !base) return null;
  if (!ACTIVE_LIFECYCLE_SET.has(lifecycle) || !CLASS_SET.has(cls)) return null;
  if (!isValidNoteFilename(base)) return null;
  return { lifecycle, rel: relFromNoteRoot };
}

function loadDiskNotes(noteRoot: string): { exists: boolean; notes: SnapshotNote[] } {
  const walked = walkAgentNoteTree(noteRoot);
  if (!walked.rootExists) return { exists: false, notes: [] };
  const notes: SnapshotNote[] = walked.notes.map((n) => {
    const fullPath = resolve(noteRoot, n.rel);
    return {
      lifecycle: n.lifecycle,
      rel: n.rel,
      fullPath,
      content: n.lifecycle === 'implemented' ? readFileSync(fullPath, 'utf8') : null,
    };
  });
  return { exists: true, notes };
}

function loadIndexNotes(gitTopLevel: string, noteRoot: string): { exists: boolean; notes: SnapshotNote[] } {
  const noteRel = sameFilePath(gitTopLevel, noteRoot) ? '' : toPosixRel(gitTopLevel, noteRoot);
  const args = noteRel ? ['ls-files', '-z', '--', noteRel] : ['ls-files', '-z'];
  const res = runGit(args, gitTopLevel);
  if (!res.ok) return { exists: false, notes: [] };

  const files = res.stdout.split('\0').filter(Boolean);
  if (files.length === 0) {
    return { exists: isExistingDir(noteRoot), notes: [] };
  }

  const prefix = noteRel ? `${noteRel}/` : '';
  const notes: SnapshotNote[] = [];
  for (const gitRel of files) {
    const relFromRoot = prefix ? (gitRel.startsWith(prefix) ? gitRel.slice(prefix.length) : '') : gitRel;
    if (!relFromRoot) continue;
    const parsed = parseActiveNoteRel(relFromRoot);
    if (!parsed) continue;
    notes.push({
      lifecycle: parsed.lifecycle,
      rel: parsed.rel,
      fullPath: resolve(noteRoot, parsed.rel),
      content: parsed.lifecycle === 'implemented' ? gitShow(gitTopLevel, `:${gitRel}`) : null,
    });
  }
  return { exists: true, notes };
}

function loadTreeNotes(gitTopLevel: string, commit: string, noteRoot: string): { exists: boolean; notes: SnapshotNote[] } {
  const noteRel = sameFilePath(gitTopLevel, noteRoot) ? '' : toPosixRel(gitTopLevel, noteRoot);
  const treeSpec = noteRel ? `${commit}:${noteRel}` : `${commit}^{tree}`;
  const verify = runGit(['cat-file', '-t', treeSpec], gitTopLevel);
  if (!verify.ok || verify.stdout.trim() !== 'tree') return { exists: false, notes: [] };

  const res = runGit(['ls-tree', '-r', '--name-only', '-z', treeSpec], gitTopLevel);
  if (!res.ok) return { exists: true, notes: [] };

  const notes: SnapshotNote[] = [];
  for (const relFromRoot of res.stdout.split('\0').filter(Boolean)) {
    const parsed = parseActiveNoteRel(relFromRoot);
    if (!parsed) continue;
    const gitRel = noteRel ? `${noteRel}/${parsed.rel}` : parsed.rel;
    notes.push({
      lifecycle: parsed.lifecycle,
      rel: parsed.rel,
      fullPath: resolve(noteRoot, parsed.rel),
      content: parsed.lifecycle === 'implemented' ? gitShow(gitTopLevel, `${commit}:${gitRel}`) : null,
    });
  }
  return { exists: true, notes };
}

function parseNameStatusZ(stdout: string, gitTopLevel: string): ChangedFileEntry[] {
  const tokens = stdout.split('\0');
  const out: ChangedFileEntry[] = [];
  let idx = 0;
  while (idx < tokens.length) {
    const statusToken = tokens[idx++];
    if (!statusToken) break;
    const code = statusToken[0];
    if (code === 'R' || code === 'C') {
      const oldGitRel = tokens[idx++] ?? null;
      const newGitRel = tokens[idx++] ?? null;
      if (oldGitRel || newGitRel) {
        out.push({
          oldAbs: oldGitRel ? resolve(gitTopLevel, oldGitRel) : null,
          newAbs: newGitRel ? resolve(gitTopLevel, newGitRel) : null,
          oldGitRel,
          newGitRel,
        });
      }
    } else {
      const gitRel = tokens[idx++] ?? null;
      if (!gitRel) break;
      out.push({
        oldAbs: code === 'A' ? null : resolve(gitTopLevel, gitRel),
        newAbs: code === 'D' ? null : resolve(gitTopLevel, gitRel),
        oldGitRel: code === 'A' ? null : gitRel,
        newGitRel: code === 'D' ? null : gitRel,
      });
    }
  }
  return out;
}

function parseStatusPorcelainZ(stdout: string, gitTopLevel: string, hasHead: boolean): ChangedFileEntry[] {
  const tokens = stdout.split('\0');
  const out: ChangedFileEntry[] = [];
  let idx = 0;
  while (idx < tokens.length) {
    const entry = tokens[idx++];
    if (!entry || entry.length < 4) break;
    const xy = entry.slice(0, 2);
    const path1 = entry.slice(3);
    const isRenameOrCopy = xy[0] === 'R' || xy[0] === 'C' || xy[1] === 'R' || xy[1] === 'C';

    if (isRenameOrCopy) {
      // In `git status --porcelain -z`, path1 is the NEW path and the next NUL token is the OLD path.
      const oldGitRel = tokens[idx++] ?? null;
      const newGitRel = path1;
      const newAbs = resolve(gitTopLevel, newGitRel);
      out.push({
        oldAbs: oldGitRel ? resolve(gitTopLevel, oldGitRel) : null,
        newAbs: existsSync(newAbs) ? newAbs : null,
        oldGitRel,
        newGitRel: existsSync(newAbs) ? newGitRel : null,
      });
    } else if (xy === '??') {
      const newAbs = resolve(gitTopLevel, path1);
      out.push({
        oldAbs: null,
        newAbs,
        oldGitRel: null,
        newGitRel: path1,
      });
    } else {
      const abs = resolve(gitTopLevel, path1);
      const existsNow = existsSync(abs);
      const isAdded = xy[0] === 'A';
      out.push({
        oldAbs: hasHead && !isAdded ? abs : null,
        newAbs: existsNow ? abs : null,
        oldGitRel: hasHead && !isAdded ? path1 : null,
        newGitRel: existsNow ? path1 : null,
      });
    }
  }
  return out;
}

function main(): number {
  let parsedArgs;
  try {
    parsedArgs = parseArgs({
      args: process.argv.slice(2),
      options: {
        base: { type: 'string' },
        staged: { type: 'boolean', default: false },
        files: { type: 'string' },
        json: { type: 'boolean', default: false },
      },
      allowPositionals: false,
      strict: true,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`affected: ${msg}`);
    return 1;
  }

  const baseArg = parsedArgs.values.base;
  const isStaged = Boolean(parsedArgs.values.staged);
  const filesArg = parsedArgs.values.files;
  const isJson = Boolean(parsedArgs.values.json);

  const sourceFlags = Number(baseArg !== undefined) + Number(isStaged) + Number(filesArg !== undefined);
  if (sourceFlags > 1) {
    console.error('affected: --base, --staged, and --files are mutually exclusive');
    return 1;
  }
  if (baseArg !== undefined && !baseArg.trim()) {
    console.error('affected: --base requires a non-empty git ref');
    return 1;
  }
  if (filesArg !== undefined && !filesArg.trim()) {
    console.error('affected: --files requires a non-empty comma-separated list');
    return 1;
  }

  const mode: Mode =
    filesArg !== undefined ? 'files'
      : baseArg !== undefined ? 'base'
        : isStaged ? 'staged'
          : 'working-tree';

  const codeRoot = canonicalizePath(process.env.AGENT_NOTE_CODE_ROOT || process.cwd());
  const noteRoot = canonicalizePath(resolveAgentNoteRoot());

  let gitTopLevel: string | null = null;
  let mergeBaseCommit: string | null = null;
  let hasHead = false;
  let topLevelDirs = new Set<string>();
  let snapshotNotes: SnapshotNote[] = [];
  let rawEntries: ChangedFileEntry[] = [];

  if (mode === 'files') {
    if (!isExistingDir(codeRoot)) {
      console.error(`affected: code root directory not found at ${codeRoot} (check AGENT_NOTE_CODE_ROOT)`);
      return 1;
    }
    const loaded = loadDiskNotes(noteRoot);
    if (!loaded.exists) {
      console.error(`affected: decision directory not found at ${noteRoot} (create docs/decisions/ or set AGENT_NOTE_ROOT)`);
      return 1;
    }
    snapshotNotes = loaded.notes;
    topLevelDirs = collectDiskTopLevelDirs(codeRoot);
    const explicitPaths = filesArg!.split(',').map((s) => s.trim()).filter(Boolean);
    if (explicitPaths.length === 0) {
      console.error('affected: --files requires at least one file path');
      return 1;
    }
    rawEntries = explicitPaths.map((p) => {
      const abs = resolve(codeRoot, p);
      return { oldAbs: null, newAbs: abs, oldGitRel: null, newGitRel: null };
    });
  } else {
    gitTopLevel = resolveGitTopLevel([codeRoot, process.cwd()]);
    if (!gitTopLevel) {
      console.error('affected: not inside a git repository (use --files for non-git usage)');
      return 1;
    }
    hasHead = runGit(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], gitTopLevel).ok;
    const codeInRepo = isInsideDir(gitTopLevel, codeRoot) || sameFilePath(gitTopLevel, codeRoot);
    const notesInRepo = isInsideDir(gitTopLevel, noteRoot) || sameFilePath(gitTopLevel, noteRoot);

    if (mode === 'working-tree') {
      if (!isExistingDir(codeRoot)) {
        console.error(`affected: code root directory not found at ${codeRoot} (check AGENT_NOTE_CODE_ROOT)`);
        return 1;
      }
      const loaded = loadDiskNotes(noteRoot);
      if (!loaded.exists) {
        console.error(`affected: decision directory not found at ${noteRoot} (create docs/decisions/ or set AGENT_NOTE_ROOT)`);
        return 1;
      }
      snapshotNotes = loaded.notes;
      topLevelDirs = collectDiskTopLevelDirs(codeRoot);
      const statusRes = runGit(['status', '--porcelain', '-z', '--untracked-files=all'], gitTopLevel);
      if (!statusRes.ok) {
        console.error(`affected: git status failed: ${statusRes.stderr.trim()}`);
        return 1;
      }
      rawEntries = parseStatusPorcelainZ(statusRes.stdout, gitTopLevel, hasHead);
    } else if (mode === 'staged') {
      if (codeInRepo) {
        const idxDirs = collectIndexTopLevelDirs(gitTopLevel, codeRoot);
        if (!idxDirs.hasEntries && !isExistingDir(codeRoot)) {
          console.error(`affected: code root directory not found in git index or disk at ${codeRoot} (check AGENT_NOTE_CODE_ROOT)`);
          return 1;
        }
        topLevelDirs = idxDirs.dirs;
      } else {
        if (!isExistingDir(codeRoot)) {
          console.error(`affected: code root directory not found at ${codeRoot} (check AGENT_NOTE_CODE_ROOT)`);
          return 1;
        }
        topLevelDirs = collectDiskTopLevelDirs(codeRoot);
      }

      const loaded = notesInRepo ? loadIndexNotes(gitTopLevel, noteRoot) : loadDiskNotes(noteRoot);
      if (!loaded.exists) {
        console.error(`affected: decision directory not found in ${notesInRepo ? 'git index' : 'disk'} at ${noteRoot} (set AGENT_NOTE_ROOT)`);
        return 1;
      }
      snapshotNotes = loaded.notes;

      const diffRes = runGit(['diff', '--cached', '--name-status', '-z'], gitTopLevel);
      if (!diffRes.ok) {
        console.error(`affected: git diff --cached failed: ${diffRes.stderr.trim()}`);
        return 1;
      }
      rawEntries = parseNameStatusZ(diffRes.stdout, gitTopLevel);
    } else {
      // mode === 'base'
      const baseRef = baseArg!.trim();
      const baseVerify = runGit(['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`], gitTopLevel);
      if (!baseVerify.ok) {
        console.error(`affected: git base ref "${baseRef}" could not be resolved to a commit`);
        return 1;
      }
      if (!hasHead) {
        console.error('affected: git HEAD does not point to a valid commit');
        return 1;
      }
      const mbRes = runGit(['merge-base', baseVerify.stdout.trim(), 'HEAD'], gitTopLevel);
      if (!mbRes.ok || !mbRes.stdout.trim()) {
        console.error(`affected: could not compute merge-base between "${baseRef}" and HEAD`);
        return 1;
      }
      mergeBaseCommit = mbRes.stdout.trim();

      if (codeInRepo) {
        const headDirs = collectTreeTopLevelDirs(gitTopLevel, 'HEAD', codeRoot);
        if (!headDirs.treeExists) {
          console.error(`affected: code root directory not found in HEAD tree at ${codeRoot} (check AGENT_NOTE_CODE_ROOT)`);
          return 1;
        }
        topLevelDirs = headDirs.dirs;
      } else {
        if (!isExistingDir(codeRoot)) {
          console.error(`affected: code root directory not found at ${codeRoot} (check AGENT_NOTE_CODE_ROOT)`);
          return 1;
        }
        topLevelDirs = collectDiskTopLevelDirs(codeRoot);
      }

      const loaded = notesInRepo ? loadTreeNotes(gitTopLevel, 'HEAD', noteRoot) : loadDiskNotes(noteRoot);
      if (!loaded.exists) {
        console.error(`affected: decision directory not found in ${notesInRepo ? 'HEAD tree' : 'disk'} at ${noteRoot} (set AGENT_NOTE_ROOT)`);
        return 1;
      }
      snapshotNotes = loaded.notes;

      const diffRes = runGit(['diff', '--name-status', '-z', mergeBaseCommit, 'HEAD'], gitTopLevel);
      if (!diffRes.ok) {
        console.error(`affected: git diff failed: ${diffRes.stderr.trim()}`);
        return 1;
      }
      rawEntries = parseNameStatusZ(diffRes.stdout, gitTopLevel);
    }
  }

  // Filter changed entries to codeRoot and exclude files inside agentNoteRoot
  const isTrackedTarget = (p: string | null): p is string => {
    if (!p) return false;
    if (!isInsideDir(codeRoot, p)) return false;
    if (isInsideDir(noteRoot, p) || sameFilePath(noteRoot, p)) return false;
    return true;
  };

  const filteredEntries: ChangedFileEntry[] = [];
  const changedByKey = new Map<string, { abs: string; rel: string }>();
  const changedFilesSet = new Set<string>();

  for (const entry of rawEntries) {
    const oldAbs = isTrackedTarget(entry.oldAbs) ? entry.oldAbs : null;
    const newAbs = isTrackedTarget(entry.newAbs) ? entry.newAbs : null;
    if (!oldAbs && !newAbs) continue;

    filteredEntries.push({
      oldAbs,
      newAbs,
      oldGitRel: oldAbs ? entry.oldGitRel : null,
      newGitRel: newAbs ? entry.newGitRel : null,
    });

    for (const abs of [oldAbs, newAbs]) {
      if (!abs) continue;
      const rel = toPosixRel(codeRoot, abs);
      changedByKey.set(normalizePathKey(abs), { abs, rel });
      changedFilesSet.add(rel);
    }
  }

  const cmpLex = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const changedFiles = [...changedFilesSet].sort(cmpLex);
  const noteRelPrefix = getDisplayNoteRoot(codeRoot, noteRoot);
  const anchorPrefixes = [noteRelPrefix];
  if (gitTopLevel) {
    const gitNotePrefix = getDisplayNoteRoot(gitTopLevel, noteRoot);
    if (gitNotePrefix && !anchorPrefixes.includes(gitNotePrefix)) {
      anchorPrefixes.push(gitNotePrefix);
    }
  }

  // Build active note lookup for canonical anchor resolution
  const noteByRel = new Map<string, SnapshotNote>();
  const slugCounts = new Map<string, number>();
  const slugToNote = new Map<string, SnapshotNote>();
  for (const n of snapshotNotes) {
    noteByRel.set(n.rel, n);
    const slug = n.rel.split('/').pop()!;
    slugCounts.set(slug, (slugCounts.get(slug) ?? 0) + 1);
    slugToNote.set(slug, n);
  }

  const resolveAnchorTarget = (noteKey: string): { note: string; lifecycle: string } => {
    const direct = noteByRel.get(noteKey);
    if (direct) return { note: direct.rel, lifecycle: direct.lifecycle };
    const slug = noteKey.split('/').pop()!;
    if ((slugCounts.get(slug) ?? 0) === 1 && slugToNote.has(slug)) {
      const hit = slugToNote.get(slug)!;
      return { note: hit.rel, lifecycle: hit.lifecycle };
    }
    const firstSeg = noteKey.split('/')[0] ?? '';
    return {
      note: noteKey,
      lifecycle: ACTIVE_LIFECYCLE_SET.has(firstSeg) || firstSeg === 'archived' ? firstSeg : 'unknown',
    };
  };

  const affectedMap = new Map<string, { lifecycle: string; triggers: Map<string, TriggerHit> }>();
  const recordHit = (noteRel: string, lifecycle: string, file: string, reason: TriggerReason, detail?: string) => {
    let rec = affectedMap.get(noteRel);
    if (!rec) {
      rec = { lifecycle, triggers: new Map() };
      affectedMap.set(noteRel, rec);
    }
    const key = `${file}\0${reason}`;
    if (!rec.triggers.has(key)) {
      rec.triggers.set(key, detail ? { file, reason, detail } : { file, reason });
    }
  };

  // 1. Reverse code anchors (after + before snapshots)
  const readAfterCode = (entry: ChangedFileEntry): string | null => {
    if (!entry.newAbs || !isCodeFile(entry.newAbs)) return null;
    if (mode === 'files' || mode === 'working-tree') {
      return isExistingFile(entry.newAbs) ? readFileSync(entry.newAbs, 'utf8') : null;
    }
    if (!gitTopLevel || !entry.newGitRel) return null;
    if (mode === 'staged') return gitShow(gitTopLevel, `:${entry.newGitRel}`);
    return gitShow(gitTopLevel, `HEAD:${entry.newGitRel}`);
  };

  const readBeforeCode = (entry: ChangedFileEntry): string | null => {
    if (!entry.oldAbs || !isCodeFile(entry.oldAbs) || !gitTopLevel || !entry.oldGitRel) return null;
    if (mode === 'base' && mergeBaseCommit) {
      return gitShow(gitTopLevel, `${mergeBaseCommit}:${entry.oldGitRel}`);
    }
    if ((mode === 'staged' || mode === 'working-tree') && hasHead) {
      return gitShow(gitTopLevel, `HEAD:${entry.oldGitRel}`);
    }
    return null;
  };

  for (const entry of filteredEntries) {
    const afterNoteKeys = new Set<string>();
    const afterContent = readAfterCode(entry);
    if (afterContent !== null && entry.newAbs) {
      const rel = toPosixRel(codeRoot, entry.newAbs);
      for (const prefix of anchorPrefixes) {
        const { anchors } = extractCodeAnchors(afterContent, rel, prefix);
        for (const hit of anchors) {
          const target = resolveAnchorTarget(hit.noteKey);
          afterNoteKeys.add(target.note);
          recordHit(target.note, target.lifecycle, rel, 'code anchor', `${rel}:${hit.lineNo}`);
        }
      }
    }

    const beforeContent = readBeforeCode(entry);
    if (beforeContent !== null && entry.oldAbs) {
      const rel = toPosixRel(codeRoot, entry.oldAbs);
      for (const prefix of anchorPrefixes) {
        const { anchors } = extractCodeAnchors(beforeContent, rel, prefix);
        for (const hit of anchors) {
          const target = resolveAnchorTarget(hit.noteKey);
          if (!afterNoteKeys.has(target.note)) {
            recordHit(target.note, target.lifecycle, rel, 'removed code anchor', `${rel}:${hit.lineNo}`);
          }
        }
      }
    }
  }

  // 2. Forward references from `implemented/` notes in the active snapshot
  const changedList = [...changedByKey.values()];
  for (const note of snapshotNotes) {
    if (note.lifecycle !== 'implemented' || note.content === null) continue;
    const src = maskSource(note.content);
    const noteDir = dirname(note.fullPath);

    for (const link of extractNoteMarkdownLinks(note.content, note.fullPath, noteRoot, codeRoot, src)) {
      if (link.insideNoteRoot || !link.insideCodeRoot) continue;
      const exact = changedByKey.get(normalizePathKey(link.resolvedPath));
      if (exact) {
        recordHit(note.rel, note.lifecycle, exact.rel, 'note link', `${note.rel}:${link.lineNo}`);
      } else if (link.isDirCandidate) {
        for (const ch of changedList) {
          if (isInsideDir(link.resolvedPath, ch.abs)) {
            recordHit(note.rel, note.lifecycle, ch.rel, 'note dir link', `${note.rel}:${link.lineNo}`);
          }
        }
      }
    }

    for (const item of extractBacktickPathCandidates(note.content, noteDir, codeRoot, topLevelDirs, src)) {
      let exactMatched = false;
      for (const cand of item.candidatePaths) {
        const exact = changedByKey.get(normalizePathKey(cand));
        if (exact) {
          recordHit(note.rel, note.lifecycle, exact.rel, 'note path mention', `${note.rel}:${item.lineNo}`);
          exactMatched = true;
        }
      }
      if (!exactMatched && item.isDirCandidate) {
        for (const cand of item.candidatePaths) {
          if (!isInsideDir(codeRoot, cand)) continue;
          for (const ch of changedList) {
            if (isInsideDir(cand, ch.abs)) {
              recordHit(note.rel, note.lifecycle, ch.rel, 'note dir mention', `${note.rel}:${item.lineNo}`);
            }
          }
        }
      }
    }
  }

  const affectedNotes: AffectedNoteRecord[] = [...affectedMap.entries()]
    .sort(([a], [b]) => cmpLex(a, b))
    .map(([note, info]) => ({
      note,
      lifecycle: info.lifecycle,
      triggers: [...info.triggers.values()].sort((a, b) =>
        cmpLex(a.file, b.file) || cmpLex(a.reason, b.reason),
      ),
    }));

  if (isJson) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          mode,
          codeRoot,
          decisionRoot: noteRelPrefix,
          changedFiles,
          affectedNotes,
        },
        null,
        2,
      ),
    );
    return 0;
  }

  console.log(`mode: ${mode} | code root: ${codeRoot} | decision root: ${noteRelPrefix}`);
  console.log(`changed files scanned: ${changedFiles.length}`);
  if (affectedNotes.length === 0) {
    console.log('\n[affected notes] none');
    return 0;
  }

  console.log(`\n[affected notes] ${affectedNotes.length}`);
  for (const rec of affectedNotes) {
    console.log(`  - ${rec.note} (${rec.lifecycle})`);
    for (const t of rec.triggers) {
      const loc = t.detail ? ` [${t.detail}]` : '';
      console.log(`      <- ${t.file} (${t.reason})${loc}`);
    }
  }
  console.log('\nReview these active decisions to confirm constraints remain satisfied, or update/supersede them in the same change.');
  return 0;
}

process.exitCode = main();
