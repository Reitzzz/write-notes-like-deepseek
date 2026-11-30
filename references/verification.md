# 按需阅读：校验脚本、看板与 CI 运维参考

> 所有脚本基于本机 Node 24 原生运行（零外部 npm 依赖），共享 `scripts/note-core.mjs` 单源解析内核。从**宿主项目根目录**调用，默认操作当前工作区下的 `docs/decisions/`。

## 1. 核心校验与归档脚本

将 `<skill-dir>` 替换为本 Skill 实际安装目录：

```sh
# 1. 目录树与内部相对链接校验（若 docs/decisions 不存在则报错退出 1）
node "<skill-dir>/scripts/verify-agent-note-tree.ts"

# 2. 头块、中英章节骨架、禁用提案标题与备选节校验
node "<skill-dir>/scripts/verify-agent-note-format.ts"

# 3. 归档区头部布局、manifest.json SHA-256 封印与 Git 基线只增不改校验
node "<skill-dir>/scripts/verify-archived-agent-notes.ts"

# 4. 补封印（仅用于导入尚未生成 manifest.json 的历史归档笔记）
node "<skill-dir>/scripts/verify-archived-agent-notes.ts" --write

# 5. 新建笔记脚手架（遵循 SKILL.md §0：拒混扁平 ADR，无 docs/ 须显式传 --init）
node "<skill-dir>/scripts/new-agent-note.ts" --lifecycle <proposed|implemented|rejected> --class <class> --slug <slug> --title "<标题>" [--reason "<原因>"] [--date YYYY-MM-DD] [--init]

# 6. 提案流转（无损保留日期/BOM/换行与正文，仅改状态行并提醒入站、自身出站断链/重指向与顶层文档引用）
node "<skill-dir>/scripts/transition-agent-note.ts" docs/decisions/proposed/<class>/<filename>.md \
  --to <implemented|rejected> [--reason "<一句否决原因>"]

# 7. 无损归档（前置校验 manifest 与既有封印，原样保留原文件 CRLF/LF、BOM 与正文）
node "<skill-dir>/scripts/archive-agent-note.ts" docs/decisions/implemented/<class>/<file>.md \
  [--superseded-by docs/decisions/implemented/<class>/<new-note>.md]

# 8. 源码反向锚点软体检（退出码恒 0，不进 CI）
node "<skill-dir>/scripts/check-note-anchors.ts"

# 9. implemented 正向漂移线索体检（发现线索退出 0；目录缺失或已有 package.json 损坏时退出 1，不进 CI）
node "<skill-dir>/scripts/check-note-drift.ts"

# 10. Git diff 受影响决策提醒（发现命中退出 0；参数错误或快照根缺失退出 1，支持 --base / --staged / --files / --json）
node "<skill-dir>/scripts/check-affected-notes.ts" [--base <ref> | --staged | --files <p1,p2>] [--json]
```

宿主项目可在 `package.json` 中配置快捷入口：

```json
{
  "scripts": {
    "verify-notes": "node <skill-dir>/scripts/verify-agent-note-tree.ts && node <skill-dir>/scripts/verify-agent-note-format.ts && node <skill-dir>/scripts/verify-archived-agent-notes.ts"
  }
}
```

## 2. 环境变量与免疫规则

- `AGENT_NOTE_ROOT`：覆盖默认的 `docs/decisions` 路径（相对宿主 cwd 或绝对路径）。所有校验、归档、看板打包与锚点扫描脚本均识别该变量。
- `AGENT_NOTE_ARCHIVE_BASE_REF`：`verify-archived-agent-notes.ts` 对比 `archived/manifest.json` 的 Git 基线引用（本地默认 `HEAD`）。若显式传入不可解析的 commit/ref（如浅克隆未拉取 base commit 或拼写错误），脚本会直接报错退出 `1`；新分支首次推送的全零 SHA（`0000...`）与非 Git 目录会自动打印提示并仅执行磁盘哈希自校验。
- `AGENT_NOTE_CODE_ROOT`：指定仓库代码根目录（默认宿主 cwd），供 `check-note-anchors.ts`、`check-note-drift.ts`、`check-affected-notes.ts`、`transition-agent-note.ts` 与 `archive-agent-note.ts`（扫描顶层 `AGENTS.md` / `CLAUDE.md` / `README.md` / `CONTRIBUTING.md` 引用提醒）使用。`check-note-anchors.ts` 仅识别 `Agent Note:` 或同行/相邻注释行指向决策路径的 `Note:` 锚点，普通英文 `// Note:` 注释不会误报；`check-note-drift.ts` 仅扫描 `implemented/` 笔记中指向仓库的越树相对链接、行内反引号路径与 `package.json` 脚本命令，发现线索仍返回 `0`，但 `AGENT_NOTE_ROOT` / `AGENT_NOTE_CODE_ROOT` 不存在或已有 `package.json` 无法解析时会报清原因并返回 `1`（仓库无 `package.json` 时自动跳过脚本检查）；`check-affected-notes.ts` 通过双向匹配（源码前后快照锚点 + `implemented/` 笔记正向链接/路径/二级目录引用）定位受改动影响的活跃决策，`--staged` 与 `--base` 严格从对应 Git 快照读取代码、笔记与目录结构。
- **语法免疫**：围栏代码块（```` ``` ````、`~~~` 及四反引号嵌套）、行内反引号代码（如 `` `<!--` ``、`` `[示例](a.md)` ``）与 HTML 注释内的标题或链接均不触发误判。

## 3. 工程决策看板（`build-board.ts`）

看板前端与 CLI 共用同一份 `scripts/note-core.mjs` 解析与渲染源码，零外网字体请求，纯离线可用。`build-board.ts` 采用严格参数白名单校验，任何拼写错误的未知选项（如误拼 `--metadata-only`）均立即报错退出 `1`，防止未脱敏正文意外外泄：

```sh
# 日常开发轻量模式：生成 board.html，在 Chrome/Edge 中点击「连接本地目录」选择项目根目录或 docs/decisions 即可热同步
node "<skill-dir>/scripts/build-board.ts" --init [board.html] ["看板名称"] [--force]

# 单文件打包模式：将全部笔记内嵌进单个离线 HTML
node "<skill-dir>/scripts/build-board.ts" --bundle [docs/decisions] [demo.html] ["看板名称"] [--metadata-only] [--force]
```

支持的选项：
- `--init`：生成不内嵌笔记数据的轻量看板（默认输出 `./board.html`）。
- `--bundle`：扫描笔记目录并生成内嵌数据的单文件看板（默认读取 `docs/decisions`，默认输出 `./demo.html`；未传 `--init` 时默认进入打包模式）。
- `--metadata-only`：仅限打包模式，剥离所有笔记正文论证，仅保留标题、分类、日期与引用拓扑用于脱敏展示。
- `--force` / `-f`：允许覆盖已存在且非看板生成的同名 HTML 文件。

## 4. GitHub Actions CI 接入

团队仓库可将 `templates/verify-notes.yml` 复制到 `.github/workflows/verify-notes.yml`（需保留 `fetch-depth: 0` 以便 `AGENT_NOTE_ARCHIVE_BASE_REF` 解析变更前基线 commit），并将脚本路径调整为仓库内的实际位置。
