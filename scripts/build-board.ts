#!/usr/bin/env node

import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { getDisplayNoteRoot, resolveAgentNoteRoot } from './agent-note-tree.ts';
import {
  ALL_LIFECYCLES,
  AGENT_NOTE_CLASSES,
  buildSlugIndex,
  escapeHtml,
  isValidNoteFilename,
  parseNoteRecord,
} from './note-core.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const templatePath = resolve(__dirname, '../assets/agent-notes-board.html');
const corePath = resolve(__dirname, './note-core.mjs');

export const SHARED_CORE_START = '// BEGIN SHARED NOTE CORE (generated from scripts/note-core.mjs — do not edit by hand)';
export const SHARED_CORE_END = '// END SHARED NOTE CORE';

export function getBrowserNoteCoreBlock(): string {
  const raw = readFileSync(corePath, 'utf8').replace(/\r\n?/g, '\n').trim();
  const stripped = raw.replace(/^export (?=(?:const|function|let|class)\b)/gm, '');
  return `${SHARED_CORE_START}\n${stripped}\n${SHARED_CORE_END}`;
}

export function injectSharedCore(html: string): string {
  const startIdx = html.indexOf(SHARED_CORE_START);
  const endIdx = html.indexOf(SHARED_CORE_END);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    throw new Error('Template is missing SHARED NOTE CORE markers');
  }
  return `${html.slice(0, startIdx)}${getBrowserNoteCoreBlock()}${html.slice(endIdx + SHARED_CORE_END.length)}`;
}

function applyProjectTitle(html: string, projectName: string, noteRootPrefix: string): string {
  const safeTitle = escapeHtml(projectName);
  const safePrefixJson = JSON.stringify(noteRootPrefix || 'docs/decisions').replace(/</g, '\\u003c');
  return html
    .replace('<title>工程决策看板</title>', () => `<title>${safeTitle}</title>`)
    .replace('id="brand-project-title">工程决策看板<', () => `id="brand-project-title">${safeTitle}<`)
    .replace('id="onboarding-project-title">工程决策看板<', () => `id="onboarding-project-title">${safeTitle}<`)
    .replace('window.__NOTE_ROOT_PREFIX__ = "docs/decisions";', () => `window.__NOTE_ROOT_PREFIX__ = ${safePrefixJson};`);
}

function main(): number {
  if (!existsSync(templatePath)) {
    console.error(`❌ Template not found at: ${templatePath}`);
    return 1;
  }

  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      options: {
        init: { type: 'boolean', default: false },
        bundle: { type: 'boolean', default: false },
        force: { type: 'boolean', short: 'f', default: false },
        'metadata-only': { type: 'boolean', default: false },
        'sync-template': { type: 'boolean', default: false },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (err: any) {
    console.error(`❌ 参数错误: ${err.message}`);
    console.error('用法:');
    console.error('  初始化轻量看板: node <skill-dir>/scripts/build-board.ts --init [board.html] ["看板名称"] [--force]');
    console.error('  打包内嵌数据版: node <skill-dir>/scripts/build-board.ts [--bundle] [docs/decisions] [demo.html] ["看板名称"] [--metadata-only] [--force]');
    return 1;
  }

  if (parsed.values['sync-template']) {
    const rawTemplate = readFileSync(templatePath, 'utf8').replace(/\r\n?/g, '\n');
    const synced = injectSharedCore(rawTemplate);
    writeFileSync(templatePath, synced, 'utf8');
    console.log(`✅ Synced shared note-core into ${templatePath}`);
    return 0;
  }

  const isInitMode = Boolean(parsed.values.init);
  const isBundleFlag = Boolean(parsed.values.bundle);
  const isForce = Boolean(parsed.values.force);
  const isMetadataOnly = Boolean(parsed.values['metadata-only']);
  const positionals = parsed.positionals;

  if (isInitMode && isBundleFlag) {
    console.error('❌ 错误：--init 与 --bundle 不能同时指定。');
    return 1;
  }
  if (isInitMode && isMetadataOnly) {
    console.error('❌ 错误：--metadata-only 仅用于打包模式（--bundle），不可与 --init 同时使用。');
    return 1;
  }

  function isTargetSafe(targetPath: string): boolean {
    if (existsSync(targetPath) && !isForce) {
      try {
        const existing = readFileSync(targetPath, 'utf8');
        const isBoard =
          existing.includes('generator" content="agent-notes-board"') ||
          existing.includes('id="brand-project-title"');
        if (!isBoard) {
          console.error(`❌ 错误：目标文件已存在 (${targetPath}) 且并非看板生成文件！`);
          console.error('💡 为防止意外覆盖已有项目页面（如 index.html），请指定其他输出路径或传入 --force 确认覆盖。');
          return false;
        }
      } catch {}
    }
    return true;
  }

  if (isInitMode) {
    if (positionals.length > 2) {
      console.error(`❌ 参数错误：--init 最多接受 2 个位置参数 [输出.html] ["看板名称"]，实际收到 ${positionals.length} 个。`);
      return 1;
    }
    const targetPath = positionals[0] ? resolve(positionals[0]) : resolve(process.cwd(), 'board.html');
    const projectName = positionals[1] || '工程决策看板';
    const defaultRootPrefix = getDisplayNoteRoot(process.cwd(), resolveAgentNoteRoot());

    if (!isTargetSafe(targetPath)) return 1;

    let template = injectSharedCore(readFileSync(templatePath, 'utf8'));
    template = applyProjectTitle(template, projectName, defaultRootPrefix);

    writeFileSync(targetPath, template, 'utf8');
    console.log(`✅ [日常开发模式] 轻量看板已生成: ${targetPath}`);
    console.log('💡 用浏览器打开后，点击右上角「连接本地目录」选择项目根目录或 docs/decisions，修改笔记切回浏览器即可自动热刷新！');
    return 0;
  }

  if (positionals.length > 3) {
    console.error(`❌ 参数错误：打包模式最多接受 3 个位置参数 [notes目录] [输出.html] ["看板名称"]，实际收到 ${positionals.length} 个。`);
    return 1;
  }

  const notesDir = positionals[0] ? resolve(positionals[0]) : resolveAgentNoteRoot();
  const outputPath = positionals[1] ? resolve(positionals[1]) : resolve(process.cwd(), 'demo.html');
  const projectName = positionals[2] || '工程决策看板';
  const noteRootPrefix = getDisplayNoteRoot(process.cwd(), notesDir);

  if (!isTargetSafe(outputPath)) return 1;

  if (!existsSync(notesDir)) {
    console.error(`❌ Notes directory not found at: ${notesDir}`);
    return 1;
  }

  function walk(dir: string, baseDir: string = dir): any[] {
    const noteFiles = new Map<string, string>();

    function scan(currentDir: string) {
      const items = readdirSync(currentDir, { withFileTypes: true });
      for (const entry of items) {
        if (entry.name.startsWith('.')) continue;
        const fullPath = join(currentDir, entry.name);

        if (entry.isDirectory()) {
          scan(fullPath);
        } else if (entry.isFile() && entry.name.endsWith('.md')) {
          const relPath = relative(baseDir, fullPath).replace(/\\/g, '/');
          const parts = relPath.split('/');
          if (
            parts.length === 3 &&
            ALL_LIFECYCLES.includes(parts[0]) &&
            AGENT_NOTE_CLASSES.includes(parts[1]) &&
            isValidNoteFilename(parts[2])
          ) {
            noteFiles.set(relPath, fullPath);
          }
        }
      }
    }

    scan(dir);

    const { slugToId, allIds } = buildSlugIndex([...noteFiles.keys()]);
    const results: any[] = [];
    for (const [relPath, fullPath] of noteFiles.entries()) {
      try {
        const raw = readFileSync(fullPath, 'utf8');
        results.push(parseNoteRecord(raw, relPath, slugToId, allIds));
      } catch (err) {
        console.warn(`⚠️ Error reading ${relPath}:`, err);
      }
    }
    return results;
  }

  console.log(`🔍 [打包模式] 正在扫描笔记目录: ${notesDir}`);
  const notes = walk(notesDir);
  console.log(`✅ 解析完成，共发现 ${notes.length} 篇有效 Agent Notes。`);

  if (isMetadataOnly) {
    console.log('🔒 [安全脱敏] 启用 --metadata-only 模式，已剥离所有笔记的具体正文和详细论证，仅保留决策元数据与关联拓扑。');
    for (const n of notes) {
      n.problem = '[正文已脱敏]';
      n.decision = '[正文已脱敏]';
      n.alternatives = '';
      n.consequences = '';
      n.rawBody = `# Agent Note: ${n.title}\n\nStatus: ${n.status}\n\n<!-- content redacted for public demo -->`;
    }
  } else {
    console.log('⚠️ [安全提示] 正在生成包含完整正文的数据包。如需对外公开发布且避免泄露内部决策细节，请添加 --metadata-only 参数。');
  }

  let template = injectSharedCore(readFileSync(templatePath, 'utf8'));
  template = applyProjectTitle(template, projectName, noteRootPrefix);

  const jsonSafe = JSON.stringify(notes).replace(/</g, '\\u003c');
  template = template.replace(
    'window.__INLINE_DATA__ = null;',
    () => `window.__INLINE_DATA__ = ${jsonSafe};`
  );

  writeFileSync(outputPath, template, 'utf8');
  console.log(`🎉 [打包完成] 看板已生成: ${outputPath}`);
  console.log(`💡 该文件内置了 ${notes.length} 篇笔记数据，可脱机分发、离线演示或部署至 GitHub Pages。`);
  return 0;
}

if (resolve(process.argv[1] || '') === __filename) {
  process.exitCode = main();
}
