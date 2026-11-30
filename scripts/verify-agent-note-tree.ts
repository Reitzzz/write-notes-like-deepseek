/**
 * Verify tree: lifecycle/class/filename/INDEX and internal relative markdown links.
 * Thin unconditional CLI entrypoint backed by `scripts/verify-core.ts`.
 * Run: node <skill-dir>/scripts/verify-agent-note-tree.ts
 */
import { runTreeCheck } from './verify-core.ts';

function main(): number {
  const res = runTreeCheck();
  if (!res.ok) {
    for (const e of res.errors) console.error(e);
    return 1;
  }
  console.log(`ok: ${res.noteCount} note(s) tree and relative links verified`);
  return 0;
}

process.exitCode = main();
