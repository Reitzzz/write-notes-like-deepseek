/**
 * Verify tree: lifecycle/class/filename/INDEX and internal relative markdown links.
 * Run: node <skill-dir>/scripts/verify-agent-note-tree.ts
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { agentNoteRoot, isInsideDir, walkAgentNoteTree } from './agent-note-tree.ts';
import { maskSource } from './note-core.mjs';

function main(): number {
  const { rootExists, notes, errors } = walkAgentNoteTree();

  if (!rootExists) {
    console.error(`structure: decision directory not found at ${agentNoteRoot} (create docs/decisions/ or set AGENT_NOTE_ROOT)`);
    return 1;
  }

  // Check relative markdown links inside active notes (fenced code, inline code, and HTML comments masked)
  const LINK_REGEX = /\[((?:\\.|[^\]])*)\]\(([^)]+)\)/g;

  for (const note of notes) {
    const noteFullPath = resolve(agentNoteRoot, note.rel);
    const src = maskSource(readFileSync(noteFullPath, 'utf8'));

    for (let i = 0; i < src.linkLines.length; i++) {
      if (src.fenced[i] || src.commented[i]) continue;
      const line = src.linkLines[i];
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

        if (!isInsideDir(agentNoteRoot, resolvedTarget)) {
          continue;
        }

        if (!existsSync(resolvedTarget)) {
          errors.push(`link: ${note.rel} -> "${rawTarget}" target file does not exist`);
        }
      }
    }
  }

  if (errors.length) {
    for (const e of errors) console.error(e);
    return 1;
  }

  console.log(`ok: ${notes.length} note(s) tree and relative links verified`);
  return 0;
}

process.exitCode = main();
