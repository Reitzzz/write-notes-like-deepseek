/**
 * Enforce Agent Note headers, lifecycle-specific sections, and alternatives.
 * Thin unconditional CLI entrypoint backed by `scripts/verify-core.ts`.
 * Run: node <skill-dir>/scripts/verify-agent-note-format.ts
 */
import { runFormatCheck } from './verify-core.ts';

function main(): number {
  const res = runFormatCheck({ includeTreeErrors: true });
  if (!res.ok) {
    for (const e of res.errors) console.error(e);
    return 1;
  }
  console.log(`ok: ${res.noteCount} note(s) verified`);
  return 0;
}

process.exitCode = main();
