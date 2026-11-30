/**
 * Scaffold a new Agent Note in {proposed,implemented,rejected}/{class}/yyyy-mm-dd-slug.md.
 * Respects SKILL.md §0 directory rules (refuses to mix with legacy flat ADRs and requires
 * existing `docs/` unless `--init` is explicitly passed).
 *
 * Run:
 *   node <skill-dir>/scripts/new-agent-note.ts \
 *     --lifecycle <proposed|implemented|rejected> \
 *     --class <class> --slug <kebab-slug> --title "<title>" \
 *     [--reason "<reason>"] [--date YYYY-MM-DD] [--init]
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  ACTIVE_LIFECYCLES,
  AGENT_NOTE_CLASSES,
  getDisplayNoteRoot,
  isInsideDir,
  isValidNoteFilename,
  resolveAgentNoteRoot,
} from './agent-note-tree.ts';
import { ALL_LIFECYCLES, isValidCalendarDate } from './note-core.mjs';

const ROOT_DOC_ALLOWLIST = new Set(['AGENTS.md', 'CLAUDE.md']);
const FOUR_STATE_DIRS = new Set<string>(ALL_LIFECYCLES);

function isExistingDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function hasFlatMarkdownFiles(dir: string): boolean {
  if (!isExistingDir(dir)) return false;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.toLowerCase().endsWith('.md') && !ROOT_DOC_ALLOWLIST.has(entry.name)) {
      return true;
    }
  }
  return false;
}

function isLegacyFlatAdrDir(dir: string): boolean {
  if (!isExistingDir(dir)) return false;
  let hasFourStateSubdir = false;
  let hasFlatMd = false;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && FOUR_STATE_DIRS.has(entry.name)) {
      hasFourStateSubdir = true;
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md') && !ROOT_DOC_ALLOWLIST.has(entry.name)) {
      hasFlatMd = true;
    }
  }
  return hasFlatMd && !hasFourStateSubdir;
}

function formatLocalToday(): string {
  const now = new Date();
  const pad2 = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

function main(): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      options: {
        lifecycle: { type: 'string' },
        class: { type: 'string' },
        slug: { type: 'string' },
        title: { type: 'string' },
        reason: { type: 'string' },
        date: { type: 'string' },
        init: { type: 'boolean', default: false },
      },
      allowPositionals: false,
      strict: true,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${msg}`);
    return 1;
  }

  const lifecycle = parsed.values.lifecycle?.trim() ?? '';
  const cls = parsed.values.class?.trim() ?? '';
  const slug = parsed.values.slug?.trim() ?? '';
  const title = parsed.values.title?.trim() ?? '';
  const reasonArg = parsed.values.reason;
  const dateArg = parsed.values.date?.trim();
  const isInit = Boolean(parsed.values.init);

  if (!(ACTIVE_LIFECYCLES as readonly string[]).includes(lifecycle)) {
    console.error(`Error: --lifecycle must be one of ${ACTIVE_LIFECYCLES.join(', ')} (got: ${JSON.stringify(lifecycle)})`);
    return 1;
  }

  if (!(AGENT_NOTE_CLASSES as readonly string[]).includes(cls)) {
    console.error(`Error: --class must be one of ${AGENT_NOTE_CLASSES.join(', ')} (got: ${JSON.stringify(cls)})`);
    return 1;
  }

  if (!slug || /\s/.test(slug) || /[/\\]/.test(slug) || slug.includes('..') || /\.md$/i.test(slug) || /\.zh$/i.test(slug) || /[\r\n]/.test(slug)) {
    console.error(`Error: invalid --slug ${JSON.stringify(slug)} (must be single-segment kebab/token without spaces, path separators, "..", or .md/.zh suffix)`);
    return 1;
  }

  if (!title || /[\r\n]/.test(title)) {
    console.error('Error: --title is required and must be a single-line non-empty string');
    return 1;
  }

  let reason = '';
  if (lifecycle === 'rejected') {
    reason = reasonArg?.trim() ?? '';
    if (!reason || /[\r\n]/.test(reason)) {
      console.error('Error: --reason is required for --lifecycle rejected and must be single-line non-empty');
      return 1;
    }
  } else if (reasonArg !== undefined) {
    console.error(`Error: --reason is only allowed when --lifecycle rejected (got --lifecycle ${lifecycle})`);
    return 1;
  }

  const date = dateArg || formatLocalToday();
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!dateMatch || !isValidCalendarDate(dateMatch[1], dateMatch[2], dateMatch[3])) {
    console.error(`Error: --date must be a valid calendar date YYYY-MM-DD (got: ${JSON.stringify(date)})`);
    return 1;
  }

  const filename = `${date}-${slug}.md`;
  if (!isValidNoteFilename(filename)) {
    console.error(`Error: resulting filename "${filename}" is not a valid Agent Note filename`);
    return 1;
  }

  const explicitRoot = Boolean(process.env.AGENT_NOTE_ROOT?.trim());
  const noteRoot = resolveAgentNoteRoot();

  // Respect SKILL.md §0: never mix four-state layout with legacy flat ADRs
  if (existsSync(noteRoot)) {
    if (!isExistingDir(noteRoot)) {
      console.error(`Error: decision root exists but is not a directory: ${noteRoot}`);
      return 1;
    }
    if (hasFlatMarkdownFiles(noteRoot)) {
      console.error(`Error: flat markdown file(s) detected directly under ${noteRoot}; refusing to mix four-state layout with flat ADR directory`);
      return 1;
    }
  } else {
    if (!explicitRoot) {
      const docsDir = dirname(noteRoot);
      for (const legacyName of ['adr', 'adrs']) {
        const legacyDir = join(docsDir, legacyName);
        if (isLegacyFlatAdrDir(legacyDir)) {
          console.error(
            `Error: legacy flat ADR directory detected at ${getDisplayNoteRoot(process.cwd(), legacyDir)}/; follow host ADR convention per SKILL.md §0 instead of creating ${getDisplayNoteRoot(process.cwd(), noteRoot)}/`
          );
          return 1;
        }
      }
    }

    if (!isInit && !isExistingDir(dirname(noteRoot))) {
      console.error(
        `Error: parent directory "${getDisplayNoteRoot(process.cwd(), dirname(noteRoot))}" does not exist; per SKILL.md §0 ask the user before creating ${getDisplayNoteRoot(process.cwd(), noteRoot)}/ or pass --init`
      );
      return 1;
    }
  }

  const targetDir = join(noteRoot, lifecycle, cls);
  const targetPath = join(targetDir, filename);
  if (!isInsideDir(noteRoot, targetPath)) {
    console.error(`Error: resolved target path escapes decision root: ${targetPath}`);
    return 1;
  }

  if (existsSync(targetPath)) {
    console.error(`Error: note already exists at ${targetPath} (refusing to overwrite)`);
    return 1;
  }

  const skillDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const templatePath = join(skillDir, 'templates', `${lifecycle}.md`);
  if (!existsSync(templatePath)) {
    console.error(`Error: template not found at ${templatePath}`);
    return 1;
  }

  let content = readFileSync(templatePath, 'utf8').replace('<标题>', () => title);
  if (lifecycle === 'rejected') {
    content = content.replace('<一句话原因>', () => reason);
  }

  mkdirSync(targetDir, { recursive: true });
  writeFileSync(targetPath, content, 'utf8');

  const displayRoot = getDisplayNoteRoot(process.cwd(), noteRoot);
  console.log(`Created: ${displayRoot}/${lifecycle}/${cls}/${filename}`);
  return 0;
}

process.exitCode = main();
