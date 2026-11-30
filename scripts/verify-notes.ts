/**
 * Unified Agent Note gate runner: runs tree, format, and archived seal checks
 * in a single process with shared tree walk and optional `--json` output.
 *
 * Run: node <skill-dir>/scripts/verify-notes.ts [--json]
 */
import { parseArgs } from 'node:util';
import { getDisplayNoteRoot, resolveAgentNoteRoot, walkAgentNoteTree } from './agent-note-tree.ts';
import { runArchivedCheck, runFormatCheck, runTreeCheck } from './verify-core.ts';

function main(): number {
  let parsedArgs;
  try {
    parsedArgs = parseArgs({
      args: process.argv.slice(2),
      options: {
        json: { type: 'boolean', default: false },
      },
      allowPositionals: false,
      strict: true,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`verify-notes: ${msg}`);
    return 1;
  }

  const isJson = Boolean(parsedArgs.values.json);
  const root = resolveAgentNoteRoot();
  const displayRoot = getDisplayNoteRoot(process.cwd(), root);
  const prewalked = walkAgentNoteTree(root);

  const tree = runTreeCheck({ root, prewalked });
  const format = runFormatCheck({ root, prewalked, includeTreeErrors: false });
  const archived = runArchivedCheck({ root, write: false });

  const ok = tree.ok && format.ok && archived.ok;
  const warnings = [...tree.warnings, ...format.warnings, ...archived.warnings];
  const errors = [...tree.errors, ...format.errors, ...archived.errors];

  if (isJson) {
    console.log(
      JSON.stringify(
        {
          ok,
          root: displayRoot,
          noteCount: tree.noteCount,
          checks: {
            tree: {
              ok: tree.ok,
              errors: tree.errors,
              warnings: tree.warnings,
            },
            format: {
              ok: format.ok,
              errors: format.errors,
              warnings: format.warnings,
            },
            archived: {
              ok: archived.ok,
              archivedCount: archived.archivedCount,
              sealCount: archived.sealCount,
              errors: archived.errors,
              warnings: archived.warnings,
            },
          },
          warnings,
          errors,
        },
        null,
        2,
      ),
    );
    return ok ? 0 : 1;
  }

  for (const w of warnings) {
    console.warn(`warning: ${w}`);
  }

  if (!ok) {
    for (const e of errors) {
      console.error(e);
    }
    return 1;
  }

  console.log(
    `ok: ${tree.noteCount} active note(s) verified (tree + format), ${archived.archivedCount} archived note(s) and ${archived.sealCount} seal(s) verified`,
  );
  return 0;
}

process.exitCode = main();
