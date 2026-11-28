/**
 * Verify frozen archived Agent Notes: exact directory/head layout, manifest.json seals,
 * and append-only extension vs a verified git baseline (skipped gracefully without git).
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { agentNoteRoot, isInsideDir, walkArchivedNoteTree } from './agent-note-tree.ts';
import { STATUS_GRAMMAR, isValidCalendarDate } from './note-core.mjs';

interface Manifest {
  version: 1;
  files: Record<string, string>;
}

function main(): number {
  let parsedArgs;
  try {
    parsedArgs = parseArgs({
      args: process.argv.slice(2),
      options: {
        write: { type: 'boolean', default: false },
      },
      allowPositionals: false,
      strict: true,
    });
  } catch (err: any) {
    console.error(`archived: ${err.message}`);
    return 1;
  }

  const isWrite = Boolean(parsedArgs.values.write);
  const warnings: string[] = [];
  const { rootExists, archivedExists, files, errors: treeErrors } = walkArchivedNoteTree();

  if (!rootExists) {
    console.error(`archived: decision directory not found at ${agentNoteRoot} (create docs/decisions/ or set AGENT_NOTE_ROOT)`);
    return 1;
  }

  const errors: string[] = [...treeErrors];
  const fail = (msg: string) => {
    errors.push(msg);
  };

  const archivedDir = join(agentNoteRoot, 'archived');
  const TITLE_RE = /^# Agent Note[:：] ?\S/;
  const ARCHIVED_RE = /^Archived: (\d{4})-(\d{2})-(\d{2})$/;

  for (const rel of files) {
    const lines = readFileSync(join(archivedDir, rel), 'utf8')
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .split('\n');
    if (!TITLE_RE.test(lines[0] ?? '')) fail(`archived/${rel} — line 1 must be \`# Agent Note: <title>\``);
    if (lines[1] !== '') fail(`archived/${rel} — line 2 must be blank`);
    if (!STATUS_GRAMMAR.implemented.test(lines[2] ?? '')) {
      fail(`archived/${rel} — line 3 must match implemented status (${String(STATUS_GRAMMAR.implemented)})`);
    }
    const archMatch = ARCHIVED_RE.exec(lines[3] ?? '');
    if (!archMatch || !isValidCalendarDate(archMatch[1], archMatch[2], archMatch[3])) {
      fail(`archived/${rel} — line 4 must be valid \`Archived: YYYY-MM-DD\` immediately below Status`);
    }
    if (lines[4] !== '') fail(`archived/${rel} — line 5 must be blank after Archived`);
  }

  const manifestPath = join(archivedDir, 'manifest.json');

  function parseManifestStrict(rawJson: string, label: string): Manifest | null {
    let obj: any;
    try {
      obj = JSON.parse(rawJson);
    } catch {
      fail(`${label} is not valid JSON`);
      return null;
    }
    if (
      !obj ||
      typeof obj !== 'object' ||
      Array.isArray(obj) ||
      obj.version !== 1 ||
      !obj.files ||
      typeof obj.files !== 'object' ||
      Array.isArray(obj.files)
    ) {
      fail(`${label} must have shape { "version": 1, "files": { ... } }`);
      return null;
    }
    for (const [k, v] of Object.entries(obj.files)) {
      if (typeof v !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(v)) {
        fail(`${label} entry "${k}" has invalid sha256 seal format`);
        return null;
      }
    }
    return obj as Manifest;
  }

  let manifest: Manifest = { version: 1, files: {} };
  if (existsSync(manifestPath)) {
    const parsed = parseManifestStrict(readFileSync(manifestPath, 'utf8'), 'archived/manifest.json');
    if (parsed) manifest = parsed;
  } else if (files.length > 0 && !isWrite) {
    fail('archived/manifest.json missing — run with --write to seal existing archived notes');
  }

  const sealOf = (relFromRoot: string) =>
    `sha256:${createHash('sha256').update(readFileSync(join(agentNoteRoot, relFromRoot))).digest('hex')}`;

  for (const [key, expectedSeal] of Object.entries(manifest.files)) {
    const fullTarget = resolve(agentNoteRoot, key);
    if (!key.startsWith('archived/') || !isInsideDir(archivedDir, fullTarget) || !existsSync(fullTarget)) {
      fail(`${key} — sealed entry has no valid file on disk`);
      continue;
    }
    const actualSeal = sealOf(key);
    if (expectedSeal !== actualSeal) {
      fail(`${key} — seal mismatch: archived note was modified after sealing (frozen notes must never change)`);
    }
  }

  for (const rel of files) {
    const key = `archived/${rel}`;
    if (!(key in manifest.files)) {
      if (isWrite) {
        manifest.files[key] = sealOf(key);
      } else {
        fail(`${key} — missing seal in manifest.json (run with --write)`);
      }
    }
  }

  const repoRoot = (() => {
    try {
      return execFileSync('git', ['rev-parse', '--show-toplevel'], {
        cwd: agentNoteRoot,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      }).trim();
    } catch {
      return null;
    }
  })();

  if (repoRoot && (archivedExists || existsSync(manifestPath))) {
    const explicitRef = process.env.AGENT_NOTE_ARCHIVE_BASE_REF?.trim();
    const baseRef = explicitRef || 'HEAD';

    if (/^0+$/.test(baseRef)) {
      warnings.push(`baseline ref is all-zero SHA (${baseRef}) — append-only check skipped for initial branch push`);
    } else {
      let resolvedCommit: string | null = null;
      try {
        resolvedCommit = execFileSync('git', ['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`], {
          cwd: repoRoot,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
        }).trim();
      } catch {
        resolvedCommit = null;
      }

      if (!resolvedCommit) {
        let hasAnyCommit = true;
        if (!explicitRef) {
          try {
            const any = execFileSync('git', ['rev-list', '-n', '1', '--all'], {
              cwd: repoRoot,
              encoding: 'utf8',
              stdio: ['pipe', 'pipe', 'pipe'],
            }).trim();
            hasAnyCommit = any.length > 0;
          } catch {
            hasAnyCommit = false;
          }
        }
        if (!explicitRef && !hasAnyCommit) {
          warnings.push('git repository has no commits yet — append-only check skipped');
        } else {
          fail(`git baseline ref "${baseRef}" could not be resolved to a commit (check AGENT_NOTE_ARCHIVE_BASE_REF or shallow clone fetch-depth)`);
        }
      } else {
        const manifestRel = relative(repoRoot, manifestPath).split('\\').join('/');
        if (!manifestRel.startsWith('..')) {
          let existsAtBase = false;
          try {
            const lsOut = execFileSync('git', ['ls-tree', '--name-only', resolvedCommit, '--', manifestRel], {
              cwd: repoRoot,
              encoding: 'utf8',
              stdio: ['pipe', 'pipe', 'pipe'],
            }).trim();
            existsAtBase = lsOut.length > 0;
          } catch (err: any) {
            fail(`failed to inspect ${manifestRel} at ${baseRef}: ${err.message}`);
          }

          if (existsAtBase) {
            let baselineRaw: string | null = null;
            try {
              baselineRaw = execFileSync('git', ['show', `${resolvedCommit}:${manifestRel}`], {
                cwd: repoRoot,
                encoding: 'utf8',
                stdio: ['pipe', 'pipe', 'pipe'],
              });
            } catch (err: any) {
              fail(`failed to read ${manifestRel} at ${baseRef}: ${err.message}`);
            }
            if (baselineRaw !== null) {
              const baseline = parseManifestStrict(baselineRaw, `archived/manifest.json at ${baseRef}`);
              if (baseline) {
                for (const [key, seal] of Object.entries(baseline.files)) {
                  if (manifest.files[key] !== seal) {
                    fail(`${key} — seal added/changed/removed relative to ${baseRef}; archived seals are append-only`);
                  }
                }
              }
            }
          }
        }
      }
    }
  } else if (!repoRoot) {
    warnings.push('not a git repository — append-only check skipped (seal hashes still verified against disk)');
  }

  if (errors.length) {
    for (const e of errors) console.error(`archived: ${e}`);
    return 1;
  }

  if (isWrite && (files.length > 0 || existsSync(manifestPath))) {
    const sorted = Object.fromEntries(Object.entries(manifest.files).sort(([a], [b]) => a.localeCompare(b)));
    writeFileSync(manifestPath, JSON.stringify({ version: 1, files: sorted }, null, 2) + '\n', 'utf8');
  }

  for (const w of warnings) console.warn(`warning: ${w}`);
  console.log(`ok: ${files.length} archived note(s) verified, ${Object.keys(manifest.files).length} seal(s) in manifest`);
  return 0;
}

process.exitCode = main();
