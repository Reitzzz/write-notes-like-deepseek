/**
 * Lossless lifecycle transition for a `proposed/` Agent Note (`proposed -> implemented | rejected`).
 * Preserves original filename/date, BOM, line endings (CRLF/LF), and body prose verbatim;
 * updates only line 3 Status and reports inbound links, affected outbound links (broken or retargeted),
 * and top-level repository document references.
 *
 * Run:
 *   node <skill-dir>/scripts/transition-agent-note.ts <path-to-proposed-note> \
 *     --to <implemented|rejected> [--reason "<one-line reason>"]
 */
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  AGENT_NOTE_CLASSES,
  agentNoteDisplayRoot,
  agentNoteRoot,
  isInsideDir,
  isValidNoteFilename,
} from './agent-note-tree.ts';
import {
  findAffectedOutboundLinks,
  findInboundActiveNoteLinks,
  findTopLevelDocReferences,
} from './note-refs.ts';

function main(): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      options: {
        to: { type: 'string' },
        reason: { type: 'string' },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${msg}`);
    return 1;
  }

  const targetArg = parsed.positionals[0];
  const to = parsed.values.to?.trim() ?? '';
  const reasonArg = parsed.values.reason;

  if (!targetArg || parsed.positionals.length !== 1) {
    console.error('Usage: node <skill-dir>/scripts/transition-agent-note.ts <path-to-proposed-note> --to <implemented|rejected> [--reason "<reason>"]');
    return 1;
  }

  if (to !== 'implemented' && to !== 'rejected') {
    console.error(`Error: --to must be "implemented" or "rejected" (got: ${JSON.stringify(to)})`);
    return 1;
  }

  let reason = '';
  if (to === 'rejected') {
    reason = reasonArg?.trim() ?? '';
    if (!reason || /[\r\n]/.test(reason)) {
      console.error('Error: --reason is required when --to rejected and must be a single-line non-empty string');
      return 1;
    }
  } else if (reasonArg !== undefined) {
    console.error('Error: --reason is only allowed when --to rejected');
    return 1;
  }

  // --- Phase 1: Full Read-Only Preflight (zero disk mutations on failure) ---

  const targetPath = resolve(process.cwd(), targetArg);
  if (!existsSync(targetPath)) {
    console.error(`Error: source note not found at ${targetPath}`);
    return 1;
  }

  if (!isInsideDir(agentNoteRoot, targetPath)) {
    console.error(`Error: source note must reside inside ${agentNoteDisplayRoot}/ (got: ${targetPath})`);
    return 1;
  }

  const relToRoot = relative(agentNoteRoot, targetPath).replace(/\\/g, '/');
  const segs = relToRoot.split('/');
  if (segs[0] !== 'proposed' || segs.length !== 3) {
    console.error(`Error: only notes in ${agentNoteDisplayRoot}/proposed/<class>/ can be transitioned (got: ${relToRoot})`);
    return 1;
  }

  const [, cls, filename] = segs;
  if (!(AGENT_NOTE_CLASSES as readonly string[]).includes(cls!)) {
    console.error(`Error: unknown class "${cls}"`);
    return 1;
  }
  if (!isValidNoteFilename(filename!)) {
    console.error(`Error: invalid note filename "${filename}"`);
    return 1;
  }

  const destDir = join(agentNoteRoot, to, cls!);
  const destPath = join(destDir, filename!);
  if (existsSync(destPath)) {
    console.error(`Error: destination note already exists at ${destPath} (refusing to overwrite)`);
    return 1;
  }

  const raw = readFileSync(targetPath, 'utf8');
  const headMatch = /^(\uFEFF?# Agent Note[:：] ?[^\r\n]+)(\r?\n)(\r?\n)((?:Status: proposed|状态[:：] ?(?:proposed|已提议)))(\r?\n)(\r?\n)/.exec(raw);
  if (!headMatch) {
    console.error('Error: note must have valid 4-line proposed header (`# Agent Note: ...`, blank line, `Status: proposed` / `状态：已提议`, blank line)');
    return 1;
  }

  const newStatusLine = to === 'implemented' ? 'Status: implemented' : `Status: rejected — ${reason}`;
  const updatedContent =
    `${headMatch[1]}${headMatch[2]}${headMatch[3]}${newStatusLine}${headMatch[5]}${headMatch[6]}${raw.slice(headMatch[0].length)}`;

  // --- Phase 2: Commit Move & Post-Transition Reference Reminders ---

  const codeRoot = resolve(process.env.AGENT_NOTE_CODE_ROOT || process.cwd());
  mkdirSync(destDir, { recursive: true });
  writeFileSync(destPath, updatedContent, 'utf8');
  unlinkSync(targetPath);

  console.log(`Moved: ${relToRoot} -> ${to}/${cls}/${filename}`);
  console.log(`Updated status: ${newStatusLine}`);

  const inboundFound = findInboundActiveNoteLinks(targetPath, agentNoteRoot, destPath);
  if (inboundFound.length > 0) {
    console.log('\n[Notice] The following active notes link to the previous path:');
    for (const rel of inboundFound) {
      console.log(`  - ${rel}`);
    }
    console.log('Please review and update their relative markdown links.');
  } else {
    console.log('\nNo active notes link to the previous path.');
  }

  const outboundAffected = findAffectedOutboundLinks(raw, targetPath, destPath, agentNoteRoot, codeRoot);
  if (outboundAffected.length > 0) {
    console.log('\n[Notice] The following outbound links inside the moved note need review:');
    for (const item of outboundAffected) {
      if (item.kind === 'broken') {
        console.log(`  - line ${item.lineNo}: ${item.rawTarget} [broken] (was ${item.oldTarget})`);
      } else {
        console.log(`  - line ${item.lineNo}: ${item.rawTarget} [retargeted: ${item.oldTarget} -> ${item.newTarget}]`);
      }
    }
    console.log('Please update these relative links inside the moved note manually.');
  } else {
    console.log('\nNo outbound links inside the moved note were broken or retargeted.');
  }

  const topDocRefs = findTopLevelDocReferences(relToRoot, filename!, codeRoot, destPath);
  if (topDocRefs.length > 0) {
    console.log('\n[Notice] The following top-level repository docs reference the previous note path:');
    for (const docName of topDocRefs) {
      console.log(`  - ${docName}`);
    }
    console.log('Please review and update their references if necessary.');
  }

  console.log('Tip: If your repository uses source code // Note: anchors, run check-note-anchors.ts to check for dangling anchors.');
  if (to === 'implemented') {
    console.log('Next: Rewrite `## Proposal` to present-tense `## Decision`, fold `## Acceptance criteria` / `## Risks` into `## Consequences`, fix any links above, then run verify-notes.');
  } else {
    console.log('Next: Fix any reported inbound/outbound/doc links above (if any), then run verify-notes.');
  }

  return 0;
}

process.exitCode = main();
