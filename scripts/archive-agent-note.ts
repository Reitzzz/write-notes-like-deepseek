/**
 * CLI tool to archive an implemented Agent Note with frozen manifest sealing.
 * Preserves original BOM, line endings (CRLF/LF), status line, and body bytes;
 * validates all preconditions and existing manifest seals BEFORE any disk mutation.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  ACTIVE_LIFECYCLES,
  AGENT_NOTE_CLASSES,
  agentNoteDisplayRoot,
  agentNoteRoot,
  isInsideDir,
  isValidNoteFilename,
  sameFilePath,
  walkAgentNoteTree,
} from './agent-note-tree.ts';
import { maskSource } from './note-core.mjs';

interface Manifest {
  version: 1;
  files: Record<string, string>;
}

function main(): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      options: {
        'superseded-by': { type: 'string' },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (err: any) {
    console.error(`Error: ${err.message}`);
    return 1;
  }

  const targetArg = parsed.positionals[0];
  const supersededByArg = parsed.values['superseded-by'];

  if (parsed.values['superseded-by'] !== undefined && !supersededByArg?.trim()) {
    console.error('Error: --superseded-by requires a non-empty note path');
    return 1;
  }

  if (!targetArg || parsed.positionals.length !== 1) {
    console.error('Usage: node <skill-dir>/scripts/archive-agent-note.ts <path-to-note> [--superseded-by <new-note-path>]');
    return 1;
  }

  // --- Phase 1: Full Read-Only Preflight (zero disk mutations on failure) ---

  const targetPath = resolve(process.cwd(), targetArg);
  if (!existsSync(targetPath)) {
    console.error(`Error: target note not found at ${targetPath}`);
    return 1;
  }

  if (!isInsideDir(agentNoteRoot, targetPath)) {
    console.error(`Error: target note must reside inside ${agentNoteDisplayRoot}/ (got: ${targetPath})`);
    return 1;
  }

  const relToRoot = relative(agentNoteRoot, targetPath).replace(/\\/g, '/');
  const segs = relToRoot.split('/');

  if (segs[0] !== 'implemented' || segs.length !== 3) {
    console.error(`Error: only notes in ${agentNoteDisplayRoot}/implemented/<class>/ can be archived (got: ${relToRoot})`);
    return 1;
  }

  const [, cls, filename] = segs;
  if (!(AGENT_NOTE_CLASSES as readonly string[]).includes(cls)) {
    console.error(`Error: unknown class "${cls}"`);
    return 1;
  }
  if (!isValidNoteFilename(filename)) {
    console.error(`Error: invalid note filename "${filename}"`);
    return 1;
  }

  let successorPath: string | undefined;
  let successorRel: string | undefined;
  if (supersededByArg) {
    successorPath = resolve(process.cwd(), supersededByArg);
    if (!existsSync(successorPath)) {
      console.error(`Error: --superseded-by target not found at ${successorPath}`);
      return 1;
    }
    if (sameFilePath(successorPath, targetPath)) {
      console.error('Error: --superseded-by target cannot be the same note being archived');
      return 1;
    }
    if (!isInsideDir(agentNoteRoot, successorPath)) {
      console.error(`Error: --superseded-by target must reside inside ${agentNoteDisplayRoot}/`);
      return 1;
    }
    const rel = relative(agentNoteRoot, successorPath).replace(/\\/g, '/');
    successorRel = rel;
    const successorSegs = rel.split('/');
    if (successorSegs.length !== 3 || !(ACTIVE_LIFECYCLES as readonly string[]).includes(successorSegs[0] ?? '')) {
      console.error(`Error: --superseded-by target must be an active note in {lifecycle}/{class}/ (got: ${rel})`);
      return 1;
    }
  }

  const archivedDir = join(agentNoteRoot, 'archived', cls);
  const archivedPath = join(archivedDir, filename);
  if (existsSync(archivedPath)) {
    console.error(`Error: target archived note already exists at ${archivedPath}`);
    console.error('Refusing to overwrite existing archived note. Please inspect and resolve name collision manually.');
    return 1;
  }

  const raw = readFileSync(targetPath, 'utf8');
  const headMatch = /^(\uFEFF?# Agent Note[:：] ?[^\r\n]+)(\r?\n)(\r?\n)((?:Status: implemented|状态[:：] ?(?:implemented|已实现)))(\r?\n)(\r?\n)/.exec(raw);
  if (!headMatch) {
    console.error('Error: note must have valid 4-line implemented header (`# Agent Note: ...`, blank line, `Status: implemented` / `状态：已实现`, blank line)');
    return 1;
  }

  const archivedRootDir = join(agentNoteRoot, 'archived');
  const manifestPath = join(archivedRootDir, 'manifest.json');
  const sealOfBuffer = (buf: Buffer) => `sha256:${createHash('sha256').update(buf).digest('hex')}`;

  let manifest: Manifest = { version: 1, files: {} };
  if (existsSync(manifestPath)) {
    let parsedManifest: any;
    try {
      parsedManifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch {
      console.error('Error: existing archived/manifest.json is invalid JSON; refusing to overwrite seals');
      return 1;
    }
    if (
      !parsedManifest ||
      typeof parsedManifest !== 'object' ||
      Array.isArray(parsedManifest) ||
      parsedManifest.version !== 1 ||
      !parsedManifest.files ||
      typeof parsedManifest.files !== 'object' ||
      Array.isArray(parsedManifest.files)
    ) {
      console.error('Error: existing archived/manifest.json has invalid schema; refusing to overwrite seals');
      return 1;
    }
    for (const [existingKey, existingSeal] of Object.entries(parsedManifest.files)) {
      if (typeof existingSeal !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(existingSeal)) {
        console.error(`Error: existing manifest entry "${existingKey}" has invalid sha256 format`);
        return 1;
      }
      const existingPath = resolve(agentNoteRoot, existingKey);
      if (!existingKey.startsWith('archived/') || !isInsideDir(archivedRootDir, existingPath) || !existsSync(existingPath)) {
        console.error(`Error: existing sealed file "${existingKey}" is missing on disk; fix archive integrity before archiving more notes`);
        return 1;
      }
      const diskSeal = sealOfBuffer(readFileSync(existingPath));
      if (diskSeal !== existingSeal) {
        console.error(`Error: existing sealed file "${existingKey}" fails hash verification; refusing to mutate manifest`);
        return 1;
      }
    }
    manifest = { version: 1, files: { ...parsedManifest.files } };
  }

  const nowLocal = new Date();
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const today = `${nowLocal.getFullYear()}-${pad2(nowLocal.getMonth() + 1)}-${pad2(nowLocal.getDate())}`;

  const eol = headMatch[5];
  const updatedContent =
    `${headMatch[1]}${headMatch[2]}${headMatch[3]}${headMatch[4]}${eol}` +
    `Archived: ${today}${eol}${headMatch[6]}${raw.slice(headMatch[0].length)}`;

  const rawTitleLine = headMatch[1].replace(/^\uFEFF/, '');
  const oldTitle = rawTitleLine.replace(/^# Agent Note[:：] ?/, '').trim() || basename(filename, '.md');

  // --- Phase 2: Commit Archive, Seal, Inbound Report & Optional Successor Link ---

  mkdirSync(archivedDir, { recursive: true });
  writeFileSync(archivedPath, updatedContent, 'utf8');
  unlinkSync(targetPath);
  console.log(`Moved: ${relToRoot} -> archived/${cls}/${filename}`);

  const newArchivedRel = `archived/${cls}/${filename}`;
  const sha256 = sealOfBuffer(readFileSync(archivedPath));
  manifest.files[newArchivedRel] = sha256;

  const sortedFiles = Object.fromEntries(
    Object.entries(manifest.files).sort(([a], [b]) => a.localeCompare(b))
  );
  writeFileSync(manifestPath, JSON.stringify({ version: 1, files: sortedFiles }, null, 2) + '\n', 'utf8');
  console.log(`Sealed in archived/manifest.json with hash ${sha256.slice(0, 16)}...`);

  const { notes } = walkAgentNoteTree();
  const inboundFound: string[] = [];
  const LINK_REGEX = /\[((?:\\.|[^\]])*)\]\(([^)]+)\)/g;

  for (const note of notes) {
    const noteFullPath = resolve(agentNoteRoot, note.rel);
    const src = maskSource(readFileSync(noteFullPath, 'utf8'));
    let hit = false;

    for (let i = 0; i < src.linkLines.length && !hit; i++) {
      if (src.fenced[i] || src.commented[i]) continue;
      let match: RegExpExecArray | null;
      LINK_REGEX.lastIndex = 0;
      while ((match = LINK_REGEX.exec(src.linkLines[i])) !== null) {
        let rawTarget = match[2]?.trim();
        if (!rawTarget) continue;
        if (rawTarget.startsWith('<') && rawTarget.endsWith('>')) {
          rawTarget = rawTarget.slice(1, -1).trim();
        }
        if (
          rawTarget.startsWith('http://') ||
          rawTarget.startsWith('https://') ||
          rawTarget.startsWith('#') ||
          rawTarget.startsWith('mailto:')
        ) {
          continue;
        }
        const fileTarget = rawTarget.split('#')[0]?.trim();
        if (!fileTarget) continue;
        const resolvedTarget = resolve(dirname(noteFullPath), fileTarget);
        if (sameFilePath(resolvedTarget, targetPath)) {
          inboundFound.push(note.rel);
          hit = true;
          break;
        }
      }
    }
  }

  if (inboundFound.length > 0) {
    console.log('\n[Notice] The following active notes link to the archived note:');
    for (const rel of inboundFound) {
      console.log(`  - ${rel}`);
    }
    console.log('Please review and update their relative markdown links if necessary.');
  } else {
    console.log('\nNo active notes link to this archived note.');
  }

  const codeRoot = resolve(process.env.AGENT_NOTE_CODE_ROOT || process.cwd());
  const TOP_LEVEL_DOCS = ['AGENTS.md', 'CLAUDE.md', 'README.md', 'CONTRIBUTING.md'];
  const topDocRefs: string[] = [];
  for (const docName of TOP_LEVEL_DOCS) {
    const docPath = join(codeRoot, docName);
    if (!existsSync(docPath)) continue;
    try {
      if (!statSync(docPath).isFile()) continue;
    } catch {
      continue;
    }
    if (sameFilePath(docPath, archivedPath)) continue;
    const content = readFileSync(docPath, 'utf8');
    if (content.includes(relToRoot) || content.includes(filename)) {
      topDocRefs.push(docName);
    }
  }

  if (topDocRefs.length > 0) {
    console.log('\n[Notice] The following top-level repository docs reference the archived note:');
    for (const docName of topDocRefs) {
      console.log(`  - ${docName}`);
    }
    console.log('Please review and update their references if necessary.');
  }
  console.log('Tip: If your repository uses source code // Note: anchors, run check-note-anchors.ts to check for dangling anchors.');

  if (successorPath && successorRel) {
    const relLink = relative(dirname(successorPath), archivedPath).replace(/\\/g, '/');
    const newRaw = readFileSync(successorPath, 'utf8');
    const newEol = newRaw.includes('\r\n') ? '\r\n' : '\n';
    const safeTitle = oldTitle.replace(/([[\]])/g, '\\$1');
    if (!newRaw.includes(`archived/${cls}/${filename}`) && !newRaw.includes(relLink)) {
      writeFileSync(
        successorPath,
        `${newRaw.replace(/\s*$/, '')}${newEol}${newEol}[历史快照：${safeTitle}](${relLink})${newEol}`,
        'utf8'
      );
      console.log(`Linked from ${successorRel}: [历史快照：${safeTitle}](${relLink})`);
    }
  }

  return 0;
}

process.exitCode = main();
