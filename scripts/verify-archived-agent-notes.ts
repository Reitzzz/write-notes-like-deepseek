/**
 * Verify frozen archived Agent Notes: exact directory/head layout, manifest.json seals,
 * and append-only extension vs a verified git baseline (skipped gracefully without git).
 * Thin unconditional CLI entrypoint backed by `scripts/verify-core.ts`.
 */
import { parseArgs } from 'node:util';
import { runArchivedCheck } from './verify-core.ts';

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

  const res = runArchivedCheck({ write: Boolean(parsedArgs.values.write) });
  if (!res.ok) {
    for (const e of res.errors) console.error(e);
    return 1;
  }

  for (const w of res.warnings) console.warn(`warning: ${w}`);
  console.log(`ok: ${res.archivedCount} archived note(s) verified, ${res.sealCount} seal(s) in manifest`);
  return 0;
}

process.exitCode = main();
