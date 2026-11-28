/**
 * Enforce Agent Note headers, lifecycle-specific sections, and alternatives.
 * Implemented notes may not carry proposal-era H2s; present tense in the
 * body is a prose rule, not a lexical scan.
 * Run: node <skill-dir>/scripts/verify-agent-note-format.ts
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { agentNoteRoot, walkAgentNoteTree } from './agent-note-tree.ts';
import {
  BANNED_IMPLEMENTED_HEADINGS,
  PROBLEM_HEADINGS,
  REQUIRED_HEADINGS,
  STATUS_GRAMMAR,
  headingBase,
  isAlternativesHeading,
  isProseLine,
  maskSource,
  matchesHeading,
} from './note-core.mjs';

function main(): number {
  const { rootExists, notes, errors } = walkAgentNoteTree();

  if (!rootExists) {
    console.error(`format: decision directory not found at ${agentNoteRoot} (create docs/decisions/ or set AGENT_NOTE_ROOT)`);
    return 1;
  }

  for (const note of notes) {
    const fail = (msg: string) => {
      errors.push(`format: ${note.rel} — ${msg}`);
    };
    const src = maskSource(readFileSync(resolve(agentNoteRoot, note.rel), 'utf8'));
    const { lines, visibleLines } = src;

    const prose: string[] = [];
    for (let i = 0; i < visibleLines.length; i++) {
      if (isProseLine(src, i)) prose.push(visibleLines[i]);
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

  if (errors.length) {
    for (const e of errors) console.error(e);
    return 1;
  }

  console.log(`ok: ${notes.length} note(s) verified`);
  return 0;
}

process.exitCode = main();
