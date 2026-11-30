/**
 * Pure verification library shared by `verify-notes.ts` and the 3 standalone
 * `verify-agent-note-*.ts` CLI entrypoints.
 * Zero CLI argument parsing and zero stdout/stderr side effects.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import {
  isInsideDir,
  resolveAgentNoteRoot,
  walkAgentNoteTree,
  walkArchivedNoteTree,
} from './agent-note-tree.ts';
import {
  BANNED_IMPLEMENTED_HEADINGS,
  PROBLEM_HEADINGS,
  REQUIRED_HEADINGS,
  STATUS_GRAMMAR,
  headingBase,
  isAlternativesHeading,
  isProseLine,
  isValidCalendarDate,
  maskSource,
  matchesHeading,
} from './note-core.mjs';

interface Manifest {
  version: 1;
  files: Record<string, string>;
}

export interface TreeCheckResult {
  ok: boolean;
  rootExists: boolean;
  noteCount: number;
  errors: string[];
  warnings: string[];
}

export interface FormatCheckResult {
  ok: boolean;
  rootExists: boolean;
  noteCount: number;
  errors: string[];
  warnings: string[];
}

export interface ArchivedCheckResult {
  ok: boolean;
  rootExists: boolean;
  archivedCount: number;
  sealCount: number;
  errors: string[];
  warnings: string[];
}

export function runTreeCheck(options?: {
  root?: string;
  prewalked?: ReturnType<typeof walkAgentNoteTree>;
}): TreeCheckResult {
  const root = options?.root ?? resolveAgentNoteRoot();
  const walked = options?.prewalked ?? walkAgentNoteTree(root);

  if (!walked.rootExists) {
    return {
      ok: false,
      rootExists: false,
      noteCount: 0,
      errors: [`structure: decision directory not found at ${root} (create docs/decisions/ or set AGENT_NOTE_ROOT)`],
      warnings: [],
    };
  }

  const errors: string[] = [...walked.errors];
  const LINK_REGEX = /\[((?:\\.|[^\]])*)\]\(([^)]+)\)/g;

  for (const note of walked.notes) {
    const noteFullPath = resolve(root, note.rel);
    const src = maskSource(readFileSync(noteFullPath, 'utf8'));

    for (let i = 0; i < src.linkLines.length; i++) {
      if (src.fenced[i] || src.commented[i]) continue;
      const line = src.linkLines[i] ?? '';
      let match: RegExpExecArray | null;
      LINK_REGEX.lastIndex = 0;

      while ((match = LINK_REGEX.exec(line)) !== null) {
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
          rawTarget.includes('…')
        ) {
          continue;
        }

        const fileTarget = rawTarget.split('#')[0]?.trim();
        if (!fileTarget) continue;

        const resolvedTarget = resolve(dirname(noteFullPath), fileTarget);
        if (!isInsideDir(root, resolvedTarget)) {
          continue;
        }

        if (!existsSync(resolvedTarget)) {
          errors.push(`link: ${note.rel} -> "${rawTarget}" target file does not exist`);
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    rootExists: true,
    noteCount: walked.notes.length,
    errors,
    warnings: [],
  };
}

export function runFormatCheck(options?: {
  root?: string;
  prewalked?: ReturnType<typeof walkAgentNoteTree>;
  includeTreeErrors?: boolean;
}): FormatCheckResult {
  const root = options?.root ?? resolveAgentNoteRoot();
  const includeTreeErrors = options?.includeTreeErrors ?? true;
  const walked = options?.prewalked ?? walkAgentNoteTree(root);

  if (!walked.rootExists) {
    return {
      ok: false,
      rootExists: false,
      noteCount: 0,
      errors: [`format: decision directory not found at ${root} (create docs/decisions/ or set AGENT_NOTE_ROOT)`],
      warnings: [],
    };
  }

  const errors: string[] = includeTreeErrors ? [...walked.errors] : [];

  for (const note of walked.notes) {
    const fail = (msg: string) => {
      errors.push(`format: ${note.rel} — ${msg}`);
    };
    const src = maskSource(readFileSync(resolve(root, note.rel), 'utf8'));
    const { lines, visibleLines } = src;

    const prose: string[] = [];
    for (let i = 0; i < visibleLines.length; i++) {
      if (isProseLine(src, i)) prose.push(visibleLines[i]!);
    }

    if (!/^# Agent Note[:：] ?\S/.test(lines[0] ?? '')) fail('line 1 must be `# Agent Note: <title>`');
    if (lines[1] !== '') fail('line 2 must be blank');

    const re = (STATUS_GRAMMAR as Record<string, RegExp>)[note.lifecycle];
    if (re && !re.test(lines[2] ?? '')) fail(`line 3 must match ${note.lifecycle} status grammar (${String(re)})`);
    if (lines[3] !== '') fail('line 4 must be blank');

    const looksLikeStatusLine = (l: string) => {
      const t = l.trim();
      return Object.values(STATUS_GRAMMAR).some((statusRe) => statusRe.test(t));
    };
    const statusCount = prose.filter(looksLikeStatusLine).length;
    if (statusCount !== 1) fail('Status: line must appear exactly once');

    const h2s = prose.filter((l: string) => l.startsWith('## ')).map((l: string) => l.trimEnd());
    if (!matchesHeading(h2s[0] ?? '', PROBLEM_HEADINGS)) {
      fail(`first section must be ## Problem or ## 问题 (got ${JSON.stringify(h2s[0] ?? '<none>')})`);
    }

    const requiredGroups = (REQUIRED_HEADINGS as Record<string, string[][]>)[note.lifecycle] ?? [];
    for (const group of requiredGroups) {
      if (!h2s.some((h: string) => matchesHeading(h, group))) {
        fail(`missing one of ${JSON.stringify(group)}`);
      }
    }

    if (note.lifecycle === 'implemented') {
      for (const h of h2s) {
        const base = headingBase(h);
        if (BANNED_IMPLEMENTED_HEADINGS.has(base.toLowerCase())) {
          fail(`banned in implemented: ${base}`);
        }
      }
    }

    const hasAlternatives = h2s.some((h: string) => isAlternativesHeading(h));
    if (!hasAlternatives) {
      fail('missing ## Alternatives considered / ## 备选方案');
    }
  }

  return {
    ok: errors.length === 0,
    rootExists: true,
    noteCount: walked.notes.length,
    errors,
    warnings: [],
  };
}

export function runArchivedCheck(options?: {
  root?: string;
  write?: boolean;
  baseRef?: string;
}): ArchivedCheckResult {
  const root = options?.root ?? resolveAgentNoteRoot();
  const isWrite = Boolean(options?.write);
  const warnings: string[] = [];
  const { rootExists, archivedExists, files, errors: treeErrors } = walkArchivedNoteTree(root);

  if (!rootExists) {
    return {
      ok: false,
      rootExists: false,
      archivedCount: 0,
      sealCount: 0,
      errors: [`archived: decision directory not found at ${root} (create docs/decisions/ or set AGENT_NOTE_ROOT)`],
      warnings: [],
    };
  }

  const errors: string[] = treeErrors.map((e) => `archived: ${e}`);
  const fail = (msg: string) => {
    errors.push(`archived: ${msg}`);
  };

  const archivedDir = join(root, 'archived');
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
    `sha256:${createHash('sha256').update(readFileSync(join(root, relFromRoot))).digest('hex')}`;

  for (const [key, expectedSeal] of Object.entries(manifest.files)) {
    const fullTarget = resolve(root, key);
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
        cwd: root,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      }).trim();
    } catch {
      return null;
    }
  })();

  if (repoRoot && (archivedExists || existsSync(manifestPath))) {
    const explicitRef = (options?.baseRef ?? process.env.AGENT_NOTE_ARCHIVE_BASE_REF)?.trim();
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

  if (errors.length === 0 && isWrite && (files.length > 0 || existsSync(manifestPath))) {
    const sorted = Object.fromEntries(Object.entries(manifest.files).sort(([a], [b]) => a.localeCompare(b)));
    writeFileSync(manifestPath, JSON.stringify({ version: 1, files: sorted }, null, 2) + '\n', 'utf8');
  }

  return {
    ok: errors.length === 0,
    rootExists: true,
    archivedCount: files.length,
    sealCount: Object.keys(manifest.files).length,
    errors,
    warnings,
  };
}
