import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  SHARED_CORE_END,
  SHARED_CORE_START,
  getBrowserNoteCoreBlock,
} from './build-board.ts';
import {
  buildSlugIndex,
  extractNoteSections,
  isValidNoteFilename,
  maskSource,
  parseNoteRecord,
  renderNoteMarkdown,
  resolveNoteLink,
  splitAlternativeItems,
} from './note-core.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = resolve(__dirname, '..');

function runScript(scriptName: string, args: string[], cwd: string, extraEnv: Record<string, string | undefined> = {}) {
  const env: Record<string, string> = { ...process.env } as Record<string, string>;
  delete env.AGENT_NOTE_ROOT;
  delete env.AGENT_NOTE_ARCHIVE_BASE_REF;
  delete env.AGENT_NOTE_CODE_ROOT;
  for (const [k, v] of Object.entries(extraEnv)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  const scriptPath = join(__dirname, scriptName);
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 15_000,
  });
  if (res.error) throw res.error;
  return {
    code: res.status ?? -1,
    stdout: res.stdout,
    stderr: res.stderr,
  };
}

function withTempDir(fn: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'wnld-suite-'));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('board HTML template embeds exact shared note-core source and zero external fonts', () => {
  const html = readFileSync(join(repoRoot, 'assets/agent-notes-board.html'), 'utf8').replace(/\r\n?/g, '\n');
  const start = html.indexOf(SHARED_CORE_START);
  const end = html.indexOf(SHARED_CORE_END);
  assert.ok(start !== -1 && end > start, 'shared core markers must exist in agent-notes-board.html');
  const embedded = html.slice(start, end + SHARED_CORE_END.length);
  assert.equal(embedded, getBrowserNoteCoreBlock());
  assert.ok(!html.includes('fonts.googleapis.com') && !html.includes('fonts.gstatic.com'));
  assert.match(html, /--brand-cyan:\s*#[0-9a-fA-F]{6}/);
  assert.ok(!html.includes('.agents/notes'));
});

test('shared parser handles multiline sections, Chinese aliases, parenthetical headings, and nested fences', () => {
  const raw = [
    '# Agent Note：多行与中文别名解析',
    '',
    '状态：已实现',
    '',
    '<!--',
    '  维护注释内的 ## Proposal 不应被提取',
    '-->',
    '',
    '## 问题',
    '',
    '第一段第一行。',
    '第一段第二行。',
    '',
    '第二段完整保留。',
    '',
    '## 决策（核心边界）',
    '',
    '采用单写者连接池，行内提及 `<!--` 标记不破坏解析。',
    '',
    '````markdown',
    '```ts',
    '## Proposal',
    'const x = 1;',
    '```',
    '````',
    '',
    '## 备选方案',
    '',
    '- **双写缓存** — 读延迟低，但崩溃恢复时存在双源不一致风险。',
    '- **外部 Redis**：部署复杂度高。',
    '',
    '## 后果与边界',
    '',
    '- **收益**：状态单一可推导。',
    '- **代价**：写入吞吐受限于单连接。',
    '',
  ].join('\n');

  const sections = extractNoteSections(raw);
  assert.equal(sections.problem, '第一段第一行。\n第一段第二行。\n\n第二段完整保留。');
  assert.match(sections.decision, /采用单写者连接池/);
  assert.match(sections.decision, /## Proposal/); // fenced sample preserved inside section body
  assert.equal(sections.consequences, '- **收益**：状态单一可推导。\n- **代价**：写入吞吐受限于单连接。');

  const items = splitAlternativeItems(sections.alternatives);
  assert.equal(items.length, 2);
  assert.equal(items[0].heading, '双写缓存');
  assert.equal(items[0].reason, '读延迟低，但崩溃恢复时存在双源不一致风险。');
  assert.equal(items[1].heading, '外部 Redis');
  assert.equal(items[1].reason, '部署复杂度高。');

  assert.deepEqual(splitAlternativeItems('无'), []);
});

test('renderNoteMarkdown isolates code blocks, preserves real external links, and resolves deep links', () => {
  const md = [
    '参见 [外部规范](https://example.com/spec?a=1&b=2) 与 [内部决策](../architecture/2026-06-13-auth.md) 及 [阻断](javascript:alert(1))。',
    '',
    '```ts',
    'const ptr = **notBold**;',
    '- notABullet [notALink](./foo.md)',
    '```',
  ].join('\n');

  const html = renderNoteMarkdown(md);
  assert.match(html, /<a href="https:\/\/example\.com\/spec\?a=1&amp;b=2" target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /class="md-deep-link" data-deep-link="\.\.\/architecture\/2026-06-13-auth\.md"/);
  assert.ok(!html.includes('javascript:alert'));
  assert.match(html, /<pre><code>const ptr = \*\*notBold\*\*;\n- notABullet \[notALink\]\(\.\/foo\.md\)<\/code><\/pre>/);

  const paths = [
    'implemented/architecture/2026-06-13-auth.md',
    'implemented/feature/2026-06-13-auth-ui.md',
  ];
  const { slugToId, allIds } = buildSlugIndex(paths);
  assert.equal(
    resolveNoteLink('implemented/feature/2026-07-01-caller.md', '../architecture/2026-06-13-auth.md', slugToId, allIds),
    'implemented/architecture/2026-06-13-auth.md'
  );
  assert.equal(
    resolveNoteLink('implemented/feature/2026-07-01-caller.md', './2026-06-13-auth.md', slugToId, allIds),
    'implemented/architecture/2026-06-13-auth.md'
  );
});

test('filename validator enforces real calendar dates, no spaces, and rejects .zh.md', () => {
  assert.equal(isValidNoteFilename('2026-11-28-valid-slug.md'), true);
  assert.equal(isValidNoteFilename('2024-02-29-leap-year.md'), true);
  assert.equal(isValidNoteFilename('2026-02-29-non-leap.md'), false);
  assert.equal(isValidNoteFilename('2026-99-99-bad-month.md'), false);
  assert.equal(isValidNoteFilename('2026-11-28-has space.md'), false);
  assert.equal(isValidNoteFilename('2026-11-28-bilingual.zh.md'), false);
});

test('missing docs/decisions and flat root ADRs fail verification instead of false pass', () => {
  withTempDir((dir) => {
    const missingTree = runScript('verify-agent-note-tree.ts', [], dir);
    assert.equal(missingTree.code, 1);
    assert.match(missingTree.stderr, /decision directory not found/);

    const missingFmt = runScript('verify-agent-note-format.ts', [], dir);
    assert.equal(missingFmt.code, 1);

    const missingArch = runScript('verify-archived-agent-notes.ts', [], dir);
    assert.equal(missingArch.code, 1);

    // Flat legacy ADR placed directly in docs/decisions/ must fail structure check
    mkdirSync(join(dir, 'docs/decisions'), { recursive: true });
    writeFileSync(join(dir, 'docs/decisions/0001-legacy-adr.md'), '# 1. Legacy ADR\n');
    const flatCheck = runScript('verify-agent-note-tree.ts', [], dir);
    assert.equal(flatCheck.code, 1);
    assert.match(flatCheck.stderr, /unexpected file at decision root/);
  });
});

test('format and link verifiers catch inline `<!--` leak, mask code links, and accept Title Case headings', () => {
  withTempDir((dir) => {
    const archDir = join(dir, 'docs/decisions/implemented/architecture');
    mkdirSync(archDir, { recursive: true });

    const leakyNote = join(archDir, '2026-11-28-inline-comment-token.md');
    writeFileSync(
      leakyNote,
      [
        '# Agent Note: Inline comment token test',
        '',
        'Status: implemented',
        '',
        '## Problem <!-- inline comment on heading allowed -->',
        'Explain `<!--` token handling.',
        '',
        '## Decision',
        'Strip inline code spans before scanning `<!--` markers.',
        'Ignore `[example](./missing-in-inline-code.md)` and fenced links:',
        '```markdown',
        '[fenced](./missing-in-fence.md)',
        '```',
        '',
        '## Proposal',
        'Should be caught as banned heading!',
        '',
        '## Alternatives Considered',
        '无',
        '',
        '## Consequences',
        '- 收益：消除漏检。',
        '',
      ].join('\n')
    );

    const fmtFail = runScript('verify-agent-note-format.ts', [], dir);
    assert.equal(fmtFail.code, 1);
    assert.match(fmtFail.stderr, /banned in implemented: ## Proposal/);

    // Remove banned ## Proposal; Title Case ## Alternatives Considered and masked links must pass
    const fixed = readFileSync(leakyNote, 'utf8').replace('\n## Proposal\nShould be caught as banned heading!\n', '\n');
    writeFileSync(leakyNote, fixed);

    assert.equal(runScript('verify-agent-note-format.ts', [], dir).code, 0);
    assert.equal(runScript('verify-agent-note-tree.ts', [], dir).code, 0);

    // Real broken internal link outside code blocks must fail
    writeFileSync(leakyNote, fixed + '\n参见 [死链](./2026-01-01-missing.md)。\n');
    const linkFail = runScript('verify-agent-note-tree.ts', [], dir);
    assert.equal(linkFail.code, 1);
    assert.match(linkFail.stderr, /target file does not exist/);
  });
});

test('archive-agent-note preserves CRLF/BOM/body verbatim and leaves files untouched on preflight failures', () => {
  withTempDir((dir) => {
    const implDir = join(dir, 'docs/decisions/implemented/feature');
    mkdirSync(implDir, { recursive: true });

    const note1 = join(implDir, '2026-11-20-crlf-first.md');
    const crlfBody =
      '\uFEFF# Agent Note: 支持 [RFC-9000] 协议\r\n' +
      '\r\n' +
      '状态：已实现\r\n' +
      '\r\n' +
      '## 问题\r\n\r\n原始 CRLF 第一行。\r\n原始 CRLF 第二行。\r\n\r\n' +
      '## 决策\r\n\r\n保留全部原始字节与换行。\r\n\r\n' +
      '## 备选方案\r\n\r\n无\r\n\r\n' +
      '## 后果\r\n\r\n- 收益：零重编码噪声。\r\n';
    writeFileSync(note1, crlfBody, 'utf8');

    const successor = join(implDir, '2026-11-28-successor.md');
    writeFileSync(
      successor,
      [
        '# Agent Note: 新一代协议栈',
        '',
        'Status: implemented',
        '',
        '## Problem',
        '接管旧协议。',
        '',
        '## Decision',
        '启用新协议实现。',
        '',
        '## Alternatives considered',
        '无',
        '',
        '## Consequences',
        '- 收益：统一栈。',
        '',
      ].join('\n'),
      'utf8'
    );

    // Position-independent --superseded-by before positional target
    const okArch = runScript(
      'archive-agent-note.ts',
      ['--superseded-by', 'docs/decisions/implemented/feature/2026-11-28-successor.md', 'docs/decisions/implemented/feature/2026-11-20-crlf-first.md'],
      dir
    );
    assert.equal(okArch.code, 0, okArch.stderr);
    assert.equal(existsSync(note1), false);

    const archived1 = join(dir, 'docs/decisions/archived/feature/2026-11-20-crlf-first.md');
    const archivedRaw = readFileSync(archived1, 'utf8');
    assert.ok(archivedRaw.startsWith('\uFEFF# Agent Note: 支持 [RFC-9000] 协议\r\n\r\n状态：已实现\r\nArchived: '));
    assert.ok(!archivedRaw.replace(/\r\n/g, '').includes('\n'), 'all line endings must remain CRLF');
    assert.ok(archivedRaw.endsWith('## 后果\r\n\r\n- 收益：零重编码噪声。\r\n'));

    // Escaped brackets in successor link must pass tree/format/archive verifiers
    assert.equal(runScript('verify-agent-note-tree.ts', [], dir).code, 0);
    assert.equal(runScript('verify-agent-note-format.ts', [], dir).code, 0);
    assert.equal(runScript('verify-archived-agent-notes.ts', [], dir).code, 0);

    // Now prepare a second note and test preflight failures leave ALL files byte-identical
    const note2 = join(implDir, '2026-11-21-second.md');
    const note2Original =
      '# Agent Note: Second note\n\nStatus: implemented\n\n## Problem\nP\n\n## Decision\nD\n\n## Alternatives considered\n无\n\n## Consequences\nC\n';
    writeFileSync(note2, note2Original, 'utf8');

    const manifestPath = join(dir, 'docs/decisions/archived/manifest.json');
    const validManifestBytes = readFileSync(manifestPath, 'utf8');

    // Failure A: corrupted JSON manifest
    const corruptJson = '{ broken json ';
    writeFileSync(manifestPath, corruptJson, 'utf8');
    const failCorrupt = runScript('archive-agent-note.ts', ['docs/decisions/implemented/feature/2026-11-21-second.md'], dir);
    assert.equal(failCorrupt.code, 1);
    assert.equal(readFileSync(note2, 'utf8'), note2Original);
    assert.equal(readFileSync(manifestPath, 'utf8'), corruptJson);

    // Failure B: invalid manifest schema (files is array)
    const badSchema = JSON.stringify({ version: 1, files: [] });
    writeFileSync(manifestPath, badSchema, 'utf8');
    const failSchema = runScript('archive-agent-note.ts', ['docs/decisions/implemented/feature/2026-11-21-second.md'], dir);
    assert.equal(failSchema.code, 1);
    assert.equal(readFileSync(note2, 'utf8'), note2Original);
    assert.equal(readFileSync(manifestPath, 'utf8'), badSchema);

    // Failure C: valid JSON/schema, but existing archived note was tampered on disk
    writeFileSync(manifestPath, validManifestBytes, 'utf8');
    writeFileSync(archived1, archivedRaw + '\r\ntampered\r\n', 'utf8');
    const failTamper = runScript('archive-agent-note.ts', ['docs/decisions/implemented/feature/2026-11-21-second.md'], dir);
    assert.equal(failTamper.code, 1);
    assert.equal(readFileSync(note2, 'utf8'), note2Original);
    assert.equal(readFileSync(manifestPath, 'utf8'), validManifestBytes);
  });
});

test('verify-archived-agent-notes fails on unresolvable git baseline ref instead of silent pass', () => {
  withTempDir((dir) => {
    execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' });

    const implDir = join(dir, 'docs/decisions/implemented/process');
    mkdirSync(implDir, { recursive: true });
    const note = join(implDir, '2026-11-25-gate.md');
    writeFileSync(
      note,
      '# Agent Note: Gate\n\nStatus: implemented\n\n## Problem\nP\n\n## Decision\nD\n\n## Alternatives considered\n无\n\n## Consequences\nC\n'
    );

    assert.equal(runScript('archive-agent-note.ts', ['docs/decisions/implemented/process/2026-11-25-gate.md'], dir).code, 0);
    execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: initial sealed archive'], { cwd: dir, stdio: 'ignore' });

    // Valid HEAD passes
    assert.equal(runScript('verify-archived-agent-notes.ts', [], dir).code, 0);

    // Invalid / missing baseline ref MUST fail (exit 1)
    const badBase = runScript('verify-archived-agent-notes.ts', [], dir, {
      AGENT_NOTE_ARCHIVE_BASE_REF: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
    });
    assert.equal(badBase.code, 1);
    assert.match(badBase.stderr, /could not be resolved to a commit/);

    // All-zero SHA (new branch push on GitHub) warns and passes when disk seals are valid
    const zeroBase = runScript('verify-archived-agent-notes.ts', [], dir, {
      AGENT_NOTE_ARCHIVE_BASE_REF: '0000000000000000000000000000000000000000',
    });
    assert.equal(zeroBase.code, 0);
    assert.match(zeroBase.stderr, /all-zero SHA/);
  });
});

test('build-board rejects unknown flags and escapes project title HTML; check-note-anchors ignores plain English Note comments', () => {
  withTempDir((dir) => {
    const implDir = join(dir, 'docs/decisions/implemented/architecture');
    mkdirSync(implDir, { recursive: true });
    writeFileSync(
      join(implDir, '2026-11-28-core.md'),
      '# Agent Note: Core\n\nStatus: implemented\n\n## Problem\nP\n\n## Decision\nSensitive internal detail\n\n## Alternatives considered\n无\n\n## Consequences\nC\n'
    );

    // Typo in --metadata-only must fail hard and NOT leak unredacted HTML
    const typoOut = join(dir, 'typo.html');
    const typoRun = runScript('build-board.ts', ['--bundle', 'docs/decisions', typoOut, '--metdata-only'], dir);
    assert.equal(typoRun.code, 1);
    assert.equal(existsSync(typoOut), false);

    // Valid --metadata-only redacts body and escapes HTML in title
    const safeOut = join(dir, 'safe.html');
    const okBundle = runScript(
      'build-board.ts',
      ['--bundle', 'docs/decisions', safeOut, '看板 <img src=x onerror=alert(1)> & Co', '--metadata-only'],
      dir
    );
    assert.equal(okBundle.code, 0, okBundle.stderr);
    const bundledHtml = readFileSync(safeOut, 'utf8');
    assert.ok(!bundledHtml.includes('Sensitive internal detail'));
    assert.ok(!bundledHtml.includes('<img src=x'));
    assert.match(bundledHtml, /&lt;img src=x onerror=alert\(1\)&gt; &amp; Co/);

    // Anchor check: plain `// Note:` ignored, multiline JSDoc matched
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(
      join(dir, 'src/index.ts'),
      [
        '// Note: items array is already sorted ascending here',
        '/**',
        ' * Note: 核心边界依据',
        ' * 见 docs/decisions/implemented/architecture/2026-11-28-core.md',
        ' */',
        'export const ok = true;',
      ].join('\n')
    );
    const anchorRun = runScript('check-note-anchors.ts', [], dir);
    assert.equal(anchorRun.code, 0);
    assert.ok(!anchorRun.stdout.includes('[anchors without note path]'));
    assert.match(anchorRun.stdout, /\[implemented notes without any code anchor\] 0 of 1/);
  });
});

test('check-note-drift two-phase mutation catches broken links, missing paths, wrong depth, and unknown scripts while ignoring noise', () => {
  withTempDir((dir) => {
    const implDir = join(dir, 'docs/decisions/implemented/architecture');
    const propDir = join(dir, 'docs/decisions/proposed/feature');
    mkdirSync(implDir, { recursive: true });
    mkdirSync(propDir, { recursive: true });
    mkdirSync(join(dir, 'src'), { recursive: true });
    mkdirSync(join(dir, 'scripts'), { recursive: true });

    writeFileSync(join(dir, 'src/target.ts'), 'export const target = 1;\n');
    writeFileSync(join(dir, 'src/other.ts'), 'export const other = 2;\n');
    writeFileSync(join(dir, 'scripts/build.sh'), '#!/bin/sh\necho ok\n');
    writeFileSync(join(dir, 'mvnw'), '#!/bin/sh\necho mvn\n');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fixture', scripts: { build: 'echo ok' } }));

    writeFileSync(
      join(implDir, '2026-11-20-peer.md'),
      '# Agent Note: Peer\n\nStatus: implemented\n\n## Problem\nP\n\n## Decision\nD\n\n## Alternatives considered\n无\n\n## Consequences\nC\n'
    );

    // Proposed note referencing not-yet-created targets must be ignored
    writeFileSync(
      join(propDir, '2026-11-29-future.md'),
      [
        '# Agent Note: Future',
        '',
        'Status: proposed',
        '',
        '## Problem',
        'Future work [future](../../../../src/future-missing.ts) and `src/future-missing.ts` and `npm run future-cmd`.',
        '',
        '## Proposal',
        'Add later.',
        '',
        '## Alternatives considered',
        '无',
        '',
        '## Acceptance criteria',
        'Pass.',
        '',
        '## Risks',
        'None.',
        '',
      ].join('\n')
    );

    const driftNotePath = join(implDir, '2026-11-28-drift.md');
    const baseLines = [
      '# Agent Note: Drift fixture',                                                        // L1
      '',                                                                                   // L2
      'Status: implemented',                                                                // L3
      '',                                                                                   // L4
      '## Problem',                                                                         // L5
      'Track repo targets without false positives.',                                        // L6
      '',                                                                                   // L7
      '## Decision',                                                                        // L8
      'Entry link [target](../../../../src/target.ts) and peer [peer](./2026-11-20-peer.md).', // L9
      'Files `src/target.ts:12`, `./scripts/build.sh`, `./mvnw`, `./2026-11-20-peer.md`.',  // L10
      'Run `npm run build` to build.',                                                      // L11
      'Noise: `/var/lib/user-data.sh`, `/api/v1/config.json`, `~/cfg/a.json`, `C:\\a\\b.ts`.', // L12
      'More noise: `docs/decisions/<class>/x.md`, `src/*.ts`, `application/json`, `CRLF/LF`, `@scope/pkg`.', // L13
      '<!-- `src/ghost-in-comment.ts` [ghost](../../../../src/ghost-in-comment.ts) -->',    // L14
      '```md',                                                                              // L15
      '`src/ghost-in-fence.ts` [ghost](../../../../src/ghost-in-fence.ts) `npm run ghost`', // L16
      '```',                                                                                // L17
      '',                                                                                   // L18
      '## Alternatives considered',                                                         // L19
      '无',                                                                                 // L20
      '',                                                                                   // L21
      '## Consequences',                                                                    // L22
      'Verified.',                                                                          // L23
    ];
    writeFileSync(driftNotePath, baseLines.join('\n') + '\n');

    // Phase 1: all referenced files and scripts exist at exact expected locations -> zero leads
    const phase1 = runScript('check-note-drift.ts', [], dir);
    assert.equal(phase1.code, 0, phase1.stderr);
    assert.match(phase1.stdout, /\[broken repo links\] none/);
    assert.match(phase1.stdout, /\[missing path mentions\] none/);
    assert.match(phase1.stdout, /\[unknown package scripts\] none/);

    // Phase 2: remove real targets, remove script, and add a wrong-depth link (../../../src/other.ts -> docs/src/other.ts)
    rmSync(join(dir, 'src/target.ts'));
    rmSync(join(dir, 'scripts/build.sh'));
    rmSync(join(dir, 'mvnw'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fixture', scripts: {} }));
    writeFileSync(
      driftNotePath,
      [...baseLines, 'Wrong depth link [other](../../../src/other.ts).'].join('\n') + '\n' // L24
    );

    const phase2 = runScript('check-note-drift.ts', [], dir);
    assert.equal(phase2.code, 0, phase2.stderr);
    assert.match(phase2.stdout, /implemented\/architecture\/2026-11-28-drift\.md:9 — \.\.\/\.\.\/\.\.\/\.\.\/src\/target\.ts/);
    assert.match(phase2.stdout, /implemented\/architecture\/2026-11-28-drift\.md:24 — \.\.\/\.\.\/\.\.\/src\/other\.ts/);
    assert.match(phase2.stdout, /implemented\/architecture\/2026-11-28-drift\.md:10 — src\/target\.ts:12/);
    assert.match(phase2.stdout, /implemented\/architecture\/2026-11-28-drift\.md:10 — \.\/scripts\/build\.sh/);
    assert.match(phase2.stdout, /implemented\/architecture\/2026-11-28-drift\.md:10 — \.\/mvnw/);
    assert.match(phase2.stdout, /implemented\/architecture\/2026-11-28-drift\.md:11 — npm run build/);

    // Noise and existing peer must remain absent
    assert.ok(!phase2.stdout.includes('2026-11-20-peer.md'));
    assert.ok(!phase2.stdout.includes('/var/lib/user-data.sh'));
    assert.ok(!phase2.stdout.includes('/api/v1/config.json'));
    assert.ok(!phase2.stdout.includes('ghost-in-fence'));
    assert.ok(!phase2.stdout.includes('ghost-in-comment'));
    assert.ok(!phase2.stdout.includes('future-missing'));
  });
});

test('check-note-drift exits non-zero on broken config/package.json and handles missing package.json or workspaces', () => {
  withTempDir((dir) => {
    // Missing decision root -> exit 1
    const missingRoot = runScript('check-note-drift.ts', [], dir, {
      AGENT_NOTE_ROOT: join(dir, 'no-such-decisions'),
    });
    assert.equal(missingRoot.code, 1);
    assert.match(missingRoot.stderr, /decision directory not found/);

    const implDir = join(dir, 'docs/decisions/implemented/process');
    mkdirSync(implDir, { recursive: true });
    writeFileSync(
      join(implDir, '2026-11-28-cmd.md'),
      '# Agent Note: Cmd\n\nStatus: implemented\n\n## Problem\nP\n\n## Decision\nRun `pnpm run lint`.\n\n## Alternatives considered\n无\n\n## Consequences\nC\n'
    );

    // Invalid AGENT_NOTE_CODE_ROOT -> exit 1
    const badCodeRoot = runScript('check-note-drift.ts', [], dir, {
      AGENT_NOTE_CODE_ROOT: join(dir, 'no-such-code-root'),
    });
    assert.equal(badCodeRoot.code, 1);
    assert.match(badCodeRoot.stderr, /code root directory not found/);

    // No package.json (e.g., Python/Go repo) -> skip script check and exit 0
    const noPkg = runScript('check-note-drift.ts', [], dir);
    assert.equal(noPkg.code, 0, noPkg.stderr);
    assert.match(noPkg.stdout, /script check skipped/);

    // Malformed package.json -> exit 1
    writeFileSync(join(dir, 'package.json'), '{ bad json');
    const badPkg = runScript('check-note-drift.ts', [], dir);
    assert.equal(badPkg.code, 1);
    assert.match(badPkg.stderr, /failed to parse/);

    // Valid monorepo package.json with workspaces -> exit 0 with workspace hint
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'mono', workspaces: ['packages/*'], scripts: {} }));
    const monoPkg = runScript('check-note-drift.ts', [], dir);
    assert.equal(monoPkg.code, 0, monoPkg.stderr);
    assert.match(monoPkg.stdout, /pnpm run lint \(not in root package\.json; check workspace packages\)/);
  });
});

test('archive-agent-note reports top-level repo doc references under AGENT_NOTE_CODE_ROOT and reminds anchor check', () => {
  withTempDir((dir) => {
    const repoRootDir = join(dir, 'host-repo');
    const noteRootDir = join(dir, 'external-decisions');
    const implDir = join(noteRootDir, 'implemented/feature');
    mkdirSync(repoRootDir, { recursive: true });
    mkdirSync(implDir, { recursive: true });

    const notePath = join(implDir, '2026-11-22-legacy-flow.md');
    writeFileSync(
      notePath,
      '# Agent Note: Legacy flow\n\nStatus: implemented\n\n## Problem\nP\n\n## Decision\nD\n\n## Alternatives considered\n无\n\n## Consequences\nC\n'
    );

    writeFileSync(join(repoRootDir, 'AGENTS.md'), 'See implemented/feature/2026-11-22-legacy-flow.md for details.\n');
    writeFileSync(join(repoRootDir, 'README.md'), 'Background: 2026-11-22-legacy-flow.md\n');
    writeFileSync(join(repoRootDir, 'CONTRIBUTING.md'), 'Unrelated guide.\n');

    const res = runScript('archive-agent-note.ts', [notePath], dir, {
      AGENT_NOTE_ROOT: noteRootDir,
      AGENT_NOTE_CODE_ROOT: repoRootDir,
    });
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /\[Notice\] The following top-level repository docs reference the archived note:/);
    assert.match(res.stdout, /- AGENTS\.md/);
    assert.match(res.stdout, /- README\.md/);
    assert.ok(!res.stdout.includes('CONTRIBUTING.md'));
    assert.match(res.stdout, /check-note-anchors\.ts/);
  });
});

test('check-affected-notes enforces snapshot isolation (--staged off-disk), nested untracked dirs, and two-commit --base (rename/delete/anchor removal/dir)', () => {
  withTempDir((dir) => {
    const git = (args: string[]) =>
      execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd: dir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();

    git(['init']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test User']);

    const implArch = join(dir, 'docs/decisions/implemented/architecture');
    mkdirSync(implArch, { recursive: true });
    mkdirSync(join(dir, 'src/auth'), { recursive: true });

    const noteA = 'implemented/architecture/2026-11-20-note-a.md';
    const noteB = 'implemented/architecture/2026-11-21-note-b.md';
    const noteAuth = 'implemented/architecture/2026-11-22-auth.md';
    const noteRemoved = 'implemented/architecture/2026-11-23-removed-anchor.md';

    writeFileSync(
      join(dir, 'docs/decisions', noteA),
      '# Agent Note: Note A\n\nStatus: implemented\n\n## Problem\nP\n\n## Decision\nD\n\n## Alternatives considered\n无\n\n## Consequences\nC\n'
    );
    writeFileSync(
      join(dir, 'docs/decisions', noteB),
      '# Agent Note: Note B\n\nStatus: implemented\n\n## Problem\nP\n\n## Decision\nD\n\n## Alternatives considered\n无\n\n## Consequences\nC\n'
    );
    writeFileSync(
      join(dir, 'docs/decisions', noteAuth),
      [
        '# Agent Note: Auth boundary',
        '',
        'Status: implemented',
        '',
        '## Problem',
        'Protect auth.',
        '',
        '## Decision',
        'Covers `src/auth/` directory and legacy entry [old](../../../../src/old-name.ts).',
        '',
        '## Alternatives considered',
        '无',
        '',
        '## Consequences',
        'C',
        '',
      ].join('\n')
    );
    writeFileSync(
      join(dir, 'docs/decisions', noteRemoved),
      '# Agent Note: Removed anchor\n\nStatus: implemented\n\n## Problem\nP\n\n## Decision\nD\n\n## Alternatives considered\n无\n\n## Consequences\nC\n'
    );

    writeFileSync(join(dir, 'src/entry.ts'), 'export const v = 0;\n');
    writeFileSync(join(dir, 'src/old-name.ts'), 'export const old = 1;\n');
    writeFileSync(join(dir, 'src/auth/session.ts'), 'export const sess = 1;\n');
    writeFileSync(
      join(dir, 'src/to-delete.ts'),
      `// Note: 约束 — 见 docs/decisions/${noteRemoved}\nexport const doomed = true;\n`
    );
    writeFileSync(
      join(dir, 'src/strip-anchor.ts'),
      `// Note: 唯一锚点 — 见 docs/decisions/${noteRemoved}\nexport const keep = true;\n`
    );
    writeFileSync(join(dir, 'src/unrelated.ts'), 'export const u = 1;\n');

    git(['add', '.']);
    git(['commit', '-m', 'chore: base commit']);
    const baseCommit = git(['rev-parse', 'HEAD']);

    // 1. Default working-tree mode must find anchors inside brand-new nested untracked directory
    mkdirSync(join(dir, 'config/new'), { recursive: true });
    writeFileSync(
      join(dir, 'config/new/settings.ts'),
      `// Note: 新目录配置 — 见 docs/decisions/${noteA}\nexport const cfg = 1;\n`
    );
    const untrackedRun = runScript('check-affected-notes.ts', ['--json'], dir);
    assert.equal(untrackedRun.code, 0, untrackedRun.stderr);
    const untrackedJson = JSON.parse(untrackedRun.stdout);
    assert.ok(untrackedJson.changedFiles.includes('config/new/settings.ts'));
    assert.ok(untrackedJson.affectedNotes.some((n: any) => n.note === noteA));
    rmSync(join(dir, 'config'), { recursive: true, force: true });

    // 2. --staged snapshot isolation: stage anchor A, change worktree to anchor B, remove docs/decisions/ from disk
    writeFileSync(
      join(dir, 'src/entry.ts'),
      `// Note: 暂存指向 A — 见 docs/decisions/${noteA}\nexport const v = 1;\n`
    );
    git(['add', 'src/entry.ts']);
    writeFileSync(
      join(dir, 'src/entry.ts'),
      `// Note: 工作区改为 B — 见 docs/decisions/${noteB}\nexport const v = 2;\n`
    );
    rmSync(join(dir, 'docs/decisions'), { recursive: true, force: true });

    const stagedRun = runScript('check-affected-notes.ts', ['--staged', '--json'], dir);
    assert.equal(stagedRun.code, 0, stagedRun.stderr);
    const stagedJson = JSON.parse(stagedRun.stdout);
    assert.deepEqual(
      stagedJson.affectedNotes.map((n: any) => n.note),
      [noteA],
      'staged mode must read index snapshot (A), ignore worktree (B), and succeed without disk docs/decisions/'
    );

    // Restore worktree before creating 2nd commit
    git(['checkout', '--', 'docs/decisions', 'src/entry.ts']);

    // 3. Real 2nd commit for --base: rename old-name -> new-name, edit auth/session.ts, delete to-delete.ts, strip anchor, edit unrelated
    git(['mv', 'src/old-name.ts', 'src/new-name.ts']);
    writeFileSync(join(dir, 'src/auth/session.ts'), 'export const sess = 2;\n');
    git(['rm', 'src/to-delete.ts']);
    writeFileSync(join(dir, 'src/strip-anchor.ts'), 'export const keep = false;\n');
    writeFileSync(join(dir, 'src/unrelated.ts'), 'export const u = 2;\n');
    git(['add', '-A']);
    git(['commit', '-m', 'feat: second commit']);

    // Remove docs/decisions/ from working tree to prove --base reads HEAD tree, not disk
    rmSync(join(dir, 'docs/decisions'), { recursive: true, force: true });

    const baseRun = runScript('check-affected-notes.ts', ['--base', baseCommit, '--json'], dir);
    assert.equal(baseRun.code, 0, baseRun.stderr);
    const baseJson = JSON.parse(baseRun.stdout);
    const byNote = new Map<string, any>(baseJson.affectedNotes.map((n: any) => [n.note, n]));

    assert.ok(byNote.has(noteAuth), 'auth note must be hit by renamed old-name.ts and src/auth/session.ts');
    const authFiles = byNote.get(noteAuth).triggers.map((t: any) => t.file);
    assert.ok(authFiles.includes('src/old-name.ts'));
    assert.ok(authFiles.includes('src/auth/session.ts'));

    assert.ok(byNote.has(noteRemoved), 'removed-anchor note must be hit by deleted file and stripped anchor');
    const remTriggers = byNote.get(noteRemoved).triggers;
    assert.ok(remTriggers.some((t: any) => t.file === 'src/to-delete.ts' && t.reason === 'removed code anchor'));
    assert.ok(remTriggers.some((t: any) => t.file === 'src/strip-anchor.ts' && t.reason === 'removed code anchor'));

    // Unrelated file must not appear in any trigger
    for (const rec of baseJson.affectedNotes) {
      for (const t of rec.triggers) {
        assert.notEqual(t.file, 'src/unrelated.ts');
      }
    }

    // Invalid --base ref must exit 1
    const badBase = runScript('check-affected-notes.ts', ['--base', 'deadbeefdeadbeef'], dir);
    assert.equal(badBase.code, 1);
    assert.match(badBase.stderr, /could not be resolved/);
  });
});

test('shared URL-decoded path matching works across check-note-drift and check-affected-notes, and error contracts exit 1', () => {
  withTempDir((dir) => {
    const implDir = join(dir, 'docs/decisions/implemented/feature');
    const pkgSrcDir = join(dir, 'packages/app/src');
    mkdirSync(implDir, { recursive: true });
    mkdirSync(pkgSrcDir, { recursive: true });

    writeFileSync(join(pkgSrcDir, 'my file.ts'), 'export const space = 1;\n');
    writeFileSync(join(pkgSrcDir, '中文模块.ts'), 'export const zh = 1;\n');
    writeFileSync(join(pkgSrcDir, 'other.ts'), 'export const other = 1;\n');

    const noteRel = 'implemented/feature/2026-11-28-encoded.md';
    writeFileSync(
      join(dir, 'docs/decisions', noteRel),
      [
        '# Agent Note: Encoded paths',
        '',
        'Status: implemented',
        '',
        '## Problem',
        'Handle encoded paths.',
        '',
        '## Decision',
        'Links [space](../../../../packages/app/src/my%20file.ts) and [zh](../../../../packages/app/src/%E4%B8%AD%E6%96%87%E6%A8%A1%E5%9D%97.ts).',
        '',
        '## Alternatives considered',
        '无',
        '',
        '## Consequences',
        'C',
        '',
      ].join('\n')
    );

    // check-note-drift must accept both URL-encoded links with zero broken link warnings
    const driftOk = runScript('check-note-drift.ts', [], dir);
    assert.equal(driftOk.code, 0, driftOk.stderr);
    assert.match(driftOk.stdout, /\[broken repo links\] none/);

    // check-affected-notes with custom AGENT_NOTE_CODE_ROOT subdir matches both encoded targets
    const affectedSubdir = runScript('check-affected-notes.ts', ['--files', 'src/my file.ts,src/中文模块.ts', '--json'], dir, {
      AGENT_NOTE_ROOT: join(dir, 'docs/decisions'),
      AGENT_NOTE_CODE_ROOT: join(dir, 'packages/app'),
    });
    assert.equal(affectedSubdir.code, 0, affectedSubdir.stderr);
    const subJson = JSON.parse(affectedSubdir.stdout);
    assert.equal(subJson.affectedNotes.length, 1);
    assert.equal(subJson.affectedNotes[0].note, noteRel);
    assert.deepEqual(
      subJson.affectedNotes[0].triggers.map((t: any) => t.file),
      ['src/my file.ts', 'src/中文模块.ts']
    );

    // Zero hits in --json mode still returns valid JSON
    const zeroHit = runScript('check-affected-notes.ts', ['--files', 'src/other.ts', '--json'], dir, {
      AGENT_NOTE_ROOT: join(dir, 'docs/decisions'),
      AGENT_NOTE_CODE_ROOT: join(dir, 'packages/app'),
    });
    assert.equal(zeroHit.code, 0, zeroHit.stderr);
    const zeroJson = JSON.parse(zeroHit.stdout);
    assert.deepEqual(zeroJson.affectedNotes, []);

    // Failure contracts: non-git repo without --files -> exit 1; mutually exclusive flags -> exit 1
    const nonGit = runScript('check-affected-notes.ts', [], dir);
    assert.equal(nonGit.code, 1);
    assert.match(nonGit.stderr, /not inside a git repository/);

    const mutex = runScript('check-affected-notes.ts', ['--base', 'HEAD', '--staged'], dir);
    assert.equal(mutex.code, 1);
    assert.match(mutex.stderr, /mutually exclusive/);
  });
});

test('new-agent-note respects SKILL.md §0 legacy ADR and docs/ guards, preserves $ literals, and generates valid notes', () => {
  // Case A: legacy docs/adr/0001-legacy.md must block creating docs/decisions/
  withTempDir((dir) => {
    mkdirSync(join(dir, 'docs/adr'), { recursive: true });
    writeFileSync(join(dir, 'docs/adr/0001-legacy.md'), '# 1. Legacy ADR\n');

    const legacyBlock = runScript(
      'new-agent-note.ts',
      ['--lifecycle', 'proposed', '--class', 'architecture', '--slug', 'new-way', '--title', 'New way'],
      dir
    );
    assert.equal(legacyBlock.code, 1);
    assert.match(legacyBlock.stderr, /legacy flat ADR/);
    assert.equal(existsSync(join(dir, 'docs/decisions')), false);
  });

  // Case B: missing docs/ requires --init; flat root ADR inside docs/decisions/ blocked; valid creation & validation
  withTempDir((dir) => {
    const noDocs = runScript(
      'new-agent-note.ts',
      ['--lifecycle', 'proposed', '--class', 'feature', '--slug', 'first', '--title', 'First'],
      dir
    );
    assert.equal(noDocs.code, 1);
    assert.match(noDocs.stderr, /--init/);
    assert.equal(existsSync(join(dir, 'docs/decisions')), false);

    // With --init succeeds and preserves $1 / $& literally
    const initOk = runScript(
      'new-agent-note.ts',
      [
        '--lifecycle', 'proposed',
        '--class', 'feature',
        '--slug', 'price-rule',
        '--title', '保留 $1 与 $& 字符',
        '--date', '2026-11-30',
        '--init',
      ],
      dir
    );
    assert.equal(initOk.code, 0, initOk.stderr);
    const createdProposed = join(dir, 'docs/decisions/proposed/feature/2026-11-30-price-rule.md');
    assert.ok(readFileSync(createdProposed, 'utf8').startsWith('# Agent Note: 保留 $1 与 $& 字符'));

    // Duplicate target refuses to overwrite
    const dupFail = runScript(
      'new-agent-note.ts',
      ['--lifecycle', 'proposed', '--class', 'feature', '--slug', 'price-rule', '--title', 'Dup', '--date', '2026-11-30'],
      dir
    );
    assert.equal(dupFail.code, 1);

    // Create implemented & rejected notes and verify all pass tree + format gates
    const implOk = runScript(
      'new-agent-note.ts',
      ['--lifecycle', 'implemented', '--class', 'architecture', '--slug', 'core-boundary', '--title', '核心边界', '--date', '2026-11-30'],
      dir
    );
    assert.equal(implOk.code, 0, implOk.stderr);

    const rejOk = runScript(
      'new-agent-note.ts',
      ['--lifecycle', 'rejected', '--class', 'simplification', '--slug', 'drop-cache', '--title', '去掉缓存', '--reason', '延迟退化 $& 倍', '--date', '2026-11-30'],
      dir
    );
    assert.equal(rejOk.code, 0, rejOk.stderr);
    assert.match(readFileSync(join(dir, 'docs/decisions/rejected/simplification/2026-11-30-drop-cache.md'), 'utf8'), /Status: rejected — 延迟退化 \$& 倍/);

    assert.equal(runScript('verify-agent-note-tree.ts', [], dir).code, 0);
    assert.equal(runScript('verify-agent-note-format.ts', [], dir).code, 0);

    // Bad inputs: invalid slug, newline title, missing/unexpected --reason, flat md in root
    assert.equal(runScript('new-agent-note.ts', ['--lifecycle', 'proposed', '--class', 'feature', '--slug', '../evil', '--title', 'X'], dir).code, 1);
    assert.equal(runScript('new-agent-note.ts', ['--lifecycle', 'proposed', '--class', 'feature', '--slug', 'bad.md', '--title', 'X'], dir).code, 1);
    assert.equal(runScript('new-agent-note.ts', ['--lifecycle', 'proposed', '--class', 'feature', '--slug', 'nl', '--title', 'line1\nline2'], dir).code, 1);
    assert.equal(runScript('new-agent-note.ts', ['--lifecycle', 'rejected', '--class', 'feature', '--slug', 'no-reason', '--title', 'X'], dir).code, 1);
    assert.equal(runScript('new-agent-note.ts', ['--lifecycle', 'proposed', '--class', 'feature', '--slug', 'extra-reason', '--title', 'X', '--reason', 'nope'], dir).code, 1);

    writeFileSync(join(dir, 'docs/decisions/0001-flat.md'), '# Flat\n');
    assert.equal(runScript('new-agent-note.ts', ['--lifecycle', 'proposed', '--class', 'feature', '--slug', 'blocked', '--title', 'X'], dir).code, 1);
  });
});

test('transition-agent-note preserves CRLF/BOM/Chinese status, reports inbound + broken + retargeted outbound links, and enforces preflight', () => {
  withTempDir((dir) => {
    const propDir = join(dir, 'docs/decisions/proposed/feature');
    const rejDir = join(dir, 'docs/decisions/rejected/feature');
    mkdirSync(propDir, { recursive: true });
    mkdirSync(rejDir, { recursive: true });

    const alphaPath = join(propDir, '2026-11-20-alpha.md');
    const peerPath = join(propDir, '2026-11-21-peer.md');
    const sameNameProp = join(propDir, '2026-11-22-same-name.md');
    const sameNameRej = join(rejDir, '2026-11-22-same-name.md');

    const alphaRaw =
      '\uFEFF# Agent Note: Alpha 提案\r\n' +
      '\r\n' +
      '状态：已提议\r\n' +
      '\r\n' +
      '## Problem\r\n\r\nP\r\n\r\n' +
      '## Proposal\r\n\r\n参考 [peer](./2026-11-21-peer.md) 与 [same](./2026-11-22-same-name.md)。\r\n\r\n' +
      '## Alternatives considered\r\n\r\n无\r\n\r\n' +
      '## Acceptance criteria\r\n\r\nPass\r\n\r\n' +
      '## Risks\r\n\r\nLow\r\n';
    writeFileSync(alphaPath, alphaRaw, 'utf8');

    writeFileSync(
      peerPath,
      '# Agent Note: Peer\n\nStatus: proposed\n\n## Problem\nP\n\n## Proposal\n依赖 [alpha](./2026-11-20-alpha.md)。\n\n## Alternatives considered\n无\n\n## Acceptance criteria\nPass\n\n## Risks\nLow\n'
    );
    writeFileSync(
      sameNameProp,
      '# Agent Note: Proposed same-name\n\nStatus: proposed\n\n## Problem\nP\n\n## Proposal\nD\n\n## Alternatives considered\n无\n\n## Acceptance criteria\nPass\n\n## Risks\nLow\n'
    );
    writeFileSync(
      sameNameRej,
      '# Agent Note: Rejected same-name\n\nStatus: rejected — 旧方案否决\n\n## Problem\nP\n\n## Proposal\nD\n\n## Alternatives considered\n无\n'
    );
    writeFileSync(join(dir, 'README.md'), 'Draft: docs/decisions/proposed/feature/2026-11-20-alpha.md\n');

    // Preflight rejection: --to implemented with --reason must fail with zero disk mutation
    const badReason = runScript('transition-agent-note.ts', [alphaPath, '--to', 'implemented', '--reason', 'invalid'], dir);
    assert.equal(badReason.code, 1);
    assert.equal(readFileSync(alphaPath, 'utf8'), alphaRaw);

    // Transition alpha: proposed -> rejected
    const toRej = runScript('transition-agent-note.ts', [alphaPath, '--to', 'rejected', '--reason', '复杂度过高'], dir);
    assert.equal(toRej.code, 0, toRej.stderr);
    assert.equal(existsSync(alphaPath), false);

    const movedAlpha = join(rejDir, '2026-11-20-alpha.md');
    const movedRaw = readFileSync(movedAlpha, 'utf8');
    assert.ok(movedRaw.startsWith('\uFEFF# Agent Note: Alpha 提案\r\n\r\nStatus: rejected — 复杂度过高\r\n\r\n## Problem\r\n'));
    assert.ok(!movedRaw.replace(/\r\n/g, '').includes('\n'), 'CRLF must be preserved verbatim');

    // Output must list inbound link, broken outbound link, retargeted outbound link, and top-level README.md
    assert.match(toRej.stdout, /proposed\/feature\/2026-11-21-peer\.md/);
    assert.match(toRej.stdout, /\.\/2026-11-21-peer\.md \[broken\]/);
    assert.match(toRej.stdout, /\.\/2026-11-22-same-name\.md \[retargeted: proposed\/feature\/2026-11-22-same-name\.md -> rejected\/feature\/2026-11-22-same-name\.md\]/);
    assert.match(toRej.stdout, /- README\.md/);

    // Before fixing links: format check passes (0), tree check fails (1) due to broken relative links
    assert.equal(runScript('verify-agent-note-format.ts', [], dir).code, 0);
    assert.equal(runScript('verify-agent-note-tree.ts', [], dir).code, 1);

    // Fix reported inbound & outbound links -> all checks pass
    writeFileSync(
      peerPath,
      readFileSync(peerPath, 'utf8').replace('./2026-11-20-alpha.md', '../../rejected/feature/2026-11-20-alpha.md')
    );
    writeFileSync(
      movedAlpha,
      movedRaw
        .replace('./2026-11-21-peer.md', '../../proposed/feature/2026-11-21-peer.md')
        .replace('./2026-11-22-same-name.md', '../../proposed/feature/2026-11-22-same-name.md')
    );
    assert.equal(runScript('verify-agent-note-tree.ts', [], dir).code, 0);
    assert.equal(runScript('verify-agent-note-format.ts', [], dir).code, 0);

    // Destination collision check on sameNameProp -> rejected (already exists) leaves source untouched
    const collide = runScript('transition-agent-note.ts', [sameNameProp, '--to', 'rejected', '--reason', 'dup'], dir);
    assert.equal(collide.code, 1);
    assert.equal(existsSync(sameNameProp), true);

    // Transition sameNameProp -> implemented succeeds and prints rewrite guidance
    const toImpl = runScript('transition-agent-note.ts', [sameNameProp, '--to', 'implemented'], dir);
    assert.equal(toImpl.code, 0, toImpl.stderr);
    assert.equal(existsSync(join(dir, 'docs/decisions/implemented/feature/2026-11-22-same-name.md')), true);
    assert.match(toImpl.stdout, /## Decision/);
  });
});

test('standalone verify-agent-note-* CLI scripts fail (exit 1) identically from real path and directory junction/symlink', () => {
  withTempDir((dir) => {
    const implDir = join(dir, 'docs/decisions/implemented/architecture');
    const archDir = join(dir, 'docs/decisions/archived/architecture');
    mkdirSync(implDir, { recursive: true });
    mkdirSync(archDir, { recursive: true });

    // Deliberately broken active note (broken internal link + missing ## Alternatives considered)
    writeFileSync(
      join(implDir, '2026-11-28-broken.md'),
      '# Agent Note: Broken\n\nStatus: implemented\n\n## Problem\n[dead](./2026-01-01-nope.md)\n\n## Decision\nD\n\n## Consequences\nC\n'
    );
    // Unsealed archived note (missing manifest.json)
    writeFileSync(
      join(archDir, '2026-11-20-unsealed.md'),
      '# Agent Note: Unsealed\n\nStatus: implemented\nArchived: 2026-11-25\n\n## Problem\nP\n\n## Decision\nD\n\n## Alternatives considered\n无\n\n## Consequences\nC\n'
    );

    const junctionScriptsDir = join(dir, 'linked-scripts');
    symlinkSync(__dirname, junctionScriptsDir, process.platform === 'win32' ? 'junction' : 'dir');

    const runAbs = (absScriptPath: string) => {
      const env: Record<string, string> = { ...process.env } as Record<string, string>;
      delete env.AGENT_NOTE_ROOT;
      delete env.AGENT_NOTE_ARCHIVE_BASE_REF;
      delete env.AGENT_NOTE_CODE_ROOT;
      const res = spawnSync(process.execPath, [absScriptPath], {
        cwd: dir,
        env,
        encoding: 'utf8',
        timeout: 15_000,
      });
      if (res.error) throw res.error;
      return res.status ?? -1;
    };

    for (const script of [
      'verify-agent-note-tree.ts',
      'verify-agent-note-format.ts',
      'verify-archived-agent-notes.ts',
    ]) {
      assert.equal(runAbs(join(__dirname, script)), 1, `${script} must exit 1 from real path`);
      assert.equal(runAbs(join(junctionScriptsDir, script)), 1, `${script} must exit 1 from junction/symlink path`);
    }
  });
});

test('verify-notes unified runner outputs parseable JSON on pass & fail, isolates check errors, and preserves standalone --write', () => {
  withTempDir((dir) => {
    // Missing decision root -> exit 1 with valid JSON stdout
    const missingJsonRes = runScript('verify-notes.ts', ['--json'], dir);
    assert.equal(missingJsonRes.code, 1);
    const missingParsed = JSON.parse(missingJsonRes.stdout);
    assert.equal(missingParsed.ok, false);
    assert.equal(missingParsed.checks.tree.ok, false);

    // Prepare mixed failures: structure error (INDEX.md) + format error (missing Alternatives) + unsealed archive
    const implDir = join(dir, 'docs/decisions/implemented/feature');
    const archDir = join(dir, 'docs/decisions/archived/feature');
    mkdirSync(implDir, { recursive: true });
    mkdirSync(archDir, { recursive: true });

    writeFileSync(join(dir, 'docs/decisions/INDEX.md'), '# Forbidden index\n');
    const badNote = join(implDir, '2026-11-28-missing-alt.md');
    writeFileSync(
      badNote,
      '# Agent Note: Missing alt\n\nStatus: implemented\n\n## Problem\nP\n\n## Decision\nD\n\n## Consequences\nC\n'
    );
    writeFileSync(
      join(archDir, '2026-11-20-old.md'),
      '# Agent Note: Old\n\nStatus: implemented\nArchived: 2026-11-25\n\n## Problem\nP\n\n## Decision\nD\n\n## Alternatives considered\n无\n\n## Consequences\nC\n'
    );

    const failJsonRes = runScript('verify-notes.ts', ['--json'], dir);
    assert.equal(failJsonRes.code, 1);
    const failParsed = JSON.parse(failJsonRes.stdout);
    assert.equal(failParsed.ok, false);
    assert.equal(failParsed.checks.tree.ok, false);
    assert.equal(failParsed.checks.format.ok, false);
    assert.equal(failParsed.checks.archived.ok, false);

    // Ensure structure errors stay strictly in checks.tree.errors and do NOT leak into checks.format.errors
    assert.ok(failParsed.checks.tree.errors.some((e: string) => e.startsWith('structure:')));
    assert.ok(!failParsed.checks.format.errors.some((e: string) => e.startsWith('structure:')));
    assert.ok(failParsed.checks.format.errors.some((e: string) => e.startsWith('format:')));
    assert.ok(failParsed.checks.archived.errors.some((e: string) => e.startsWith('archived:')));

    // Fix structure + format, seal archive via standalone --write, then verify-notes --json passes
    rmSync(join(dir, 'docs/decisions/INDEX.md'));
    writeFileSync(
      badNote,
      '# Agent Note: Fixed\n\nStatus: implemented\n\n## Problem\nP\n\n## Decision\nD\n\n## Alternatives considered\n无\n\n## Consequences\nC\n'
    );
    const writeRes = runScript('verify-archived-agent-notes.ts', ['--write'], dir);
    assert.equal(writeRes.code, 0, writeRes.stderr);

    const passJsonRes = runScript('verify-notes.ts', ['--json'], dir);
    assert.equal(passJsonRes.code, 0, passJsonRes.stderr);
    const passParsed = JSON.parse(passJsonRes.stdout);
    assert.equal(passParsed.ok, true);
    assert.equal(passParsed.noteCount, 1);
    assert.equal(passParsed.checks.archived.archivedCount, 1);
    assert.equal(passParsed.checks.archived.sealCount, 1);
    assert.deepEqual(passParsed.errors, []);
  });
});

test('check-note-drift handles dotted scripts and multiple commands in one backtick span without hanging or misparsing ellipsis', () => {
  withTempDir((dir) => {
    const implDir = join(dir, 'docs/decisions/implemented/process');
    mkdirSync(implDir, { recursive: true });

    writeFileSync(
      join(implDir, '2026-11-28-dotted.md'),
      [
        '# Agent Note: Dotted scripts',
        '',
        'Status: implemented',
        '',
        '## Problem',
        'Verify multi-command and dotted package scripts.',
        '',
        '## Decision',
        'Run `npm run build.prod && npm run lint` and `npm run build.` (placeholder `npm run ...` ignored).',
        '',
        '## Alternatives considered',
        '无',
        '',
        '## Consequences',
        'C',
        '',
      ].join('\n')
    );

    // Phase 1: all referenced real scripts exist -> zero unknown scripts
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'dotted', scripts: { 'build.prod': 'echo p', lint: 'echo l', build: 'echo b' } })
    );
    const okRun = runScript('check-note-drift.ts', [], dir);
    assert.equal(okRun.code, 0, okRun.stderr);
    assert.match(okRun.stdout, /\[unknown package scripts\] none/);

    // Phase 2: remove build.prod and lint, keep build -> both reported once, build and ... not reported
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'dotted', scripts: { build: 'echo b' } })
    );
    const missingRun = runScript('check-note-drift.ts', [], dir);
    assert.equal(missingRun.code, 0, missingRun.stderr);
    const buildProdHits = missingRun.stdout.match(/npm run build\.prod/g) ?? [];
    const lintHits = missingRun.stdout.match(/npm run lint/g) ?? [];
    assert.equal(buildProdHits.length, 1);
    assert.equal(lintHits.length, 1);
    assert.ok(!/— npm run build(?:\s|$)/.test(missingRun.stdout));
    assert.ok(!missingRun.stdout.includes('npm run ...'));
  });
});
