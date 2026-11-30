---
name: write-notes-like-deepseek
description: Use when implementing a non-trivial change (behavior, architecture, cross-file contracts, process/tooling, testing strategy, or on-disk/wire/config formats), superseding an existing technical decision, or writing a postmortem. Records the why, real trade-offs, and verification in docs/decisions/ with script-enforced gates; skips purely mechanical edits, local refactors, and read-only Q&A.
---

# Write Notes Like DeepSeek

> 方法提炼自 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的工程实践。宿主项目的 `AGENTS.md` / `CLAUDE.md` 与用户的直接指令优先级**高于本 Skill**。

## 红线：先判写不写，再谈怎么写

1. **只读咨询不落盘**：用户以疑问句提问、比较技术方案或要求只读评审时，仅回答问题，**不探测建目录，也不创建或修改任何笔记文件**。
2. **机械或局部改动免写（直接改代码）**：
   - 排版格式化、错别字、无歧义局部重命名、纯样式微调（不改行为）
   - 不改行为的依赖小补丁、版本打标（RC / Release tag）
   - 常规 CRUD、单模块内看 diff 即懂的局部逻辑修补或常规内部重构（无跨文件契约/包边界变化，也未净删暴露面）
3. **非平凡实施必写**：进入实施或用户明确要求立项/复盘，且改动涉及**可观察行为**、**模块/包架构**、**跨文件契约**、**工具链与流程**、**测试策略**、**落盘/网络/配置格式**，或包含后人仅凭代码与单测无法还原的取舍与退出条件时，必须同步更新或新建 Note。

## 0. 目录探测与落盘位置

按以下顺序确定决策目录，禁止默认创建隐藏的 `.agents/` 目录：

1. **读宿主规范**：先读工作区根目录的 `AGENTS.md` / `CLAUDE.md` / `CONTRIBUTING.md`。
   - 若明确指定了采用本 Skill 四态结构的目录 → 沿用该路径，运行脚本时设置环境变量 `AGENT_NOTE_ROOT=<该路径>`。
   - 若指定或仓库已存在传统扁平 ADR（如 `docs/adr/0001-xxx.md`，无四态子目录） → **沿用宿主既有格式与命名，不混建四态文件夹，也不运行本 Skill 的校验脚本**。
2. **迁移旧版目录（若存在）**：若仓库仍留有旧版 `.agents/notes/` 笔记树，将其迁至 `docs/decisions/`（一级目录无 `docs/` 时先按第 3 条询问），并同步修正 `AGENTS.md`、脚本、源码锚点与文档中的相对链接。
3. **检查工作区一级 `docs/`**：未指定其他目录时：
   - **一级目录已存在 `docs/`**（或 `docs/decisions/` 已存在且无异构扁平冲突） → 直接按需创建并使用 `docs/decisions/{proposed,implemented,rejected,archived}/<class>/`，用到哪个子目录建哪个，不预建空目录。
   - **一级目录不存在 `docs/`** → **暂停笔记落盘，单次询问用户是否一并创建 `docs/decisions/`**（独立的代码修改与测试验证正常推进，不空等）。

## 1. 路径即状态与分类

每篇 Note 的路径格式固定为：`{lifecycle}/{class}/yyyy-mm-dd-topic.md`（不建 `INDEX.md`，文件名日期为首次提出日，禁止含空格）。

**Lifecycle（一层目录）：**

- `proposed` — 实施前提案（背景、拟议方案、真实备选、验收条件与风险）
- `implemented` — 已落地现行事实，与代码同批提交保持同步
- `rejected` — 审慎否决且仍有防重犯价值的提案（无防坑价值直接物理删除）
- `archived` — 现行约束已失效或已由新篇完整接管、仅留作历史考据的冻结快照（永久只读）

**Class（二层封闭集，共 6 类）：**

- `feature` — 用户或下游可观察的新能力与非显然产品行为选择
- `bug-fix` — 缺陷修复，或事故复盘补齐的防线缺口
- `simplification` — **只删不增**：净删除代码、依赖、配置项、废弃行为或 API 暴露面
- `architecture` — 源码包拓扑、模块边界、所有权划分（行为不变但重划包/模块边界的重构归此类；常规局部内部重构免写 Note）
- `process` — 围绕代码的门禁、构建、发布与协作工作流
- `testing` — 测试基建、分层与验证策略

> 细判据见 `references/classification.md`。

## 2. 文件格式（门禁脚本逐项核对）

正文统一使用简体中文撰写（代码标识符、命令与专有名词除外）。前三行与第 4 行空行固定：

```markdown
# Agent Note: <标题>

Status: <状态>

## Problem
```

状态必须与所在 lifecycle 文件夹一致（`proposed` / `implemented` / `rejected — <一句话原因>`）。Body 骨架：

- `proposed`：`## Problem` → `## Proposal` → …自由节… → `## Alternatives considered` → `## Acceptance criteria` → `## Risks`
- `implemented`：`## Problem` → `## Decision`（现在时） → …自由节… → `## Alternatives considered` → `## Consequences`
- `rejected`：冻结的 proposal 形态，否决结论写在 `Status:` 行

**硬性写作契约：**

- **备选方案真实且不设数量下限**：只记录当时真实权衡过的选项，先写它最强的理由再写否掉的具体驱动条件；只有 1 个就写 1 个，确实无备选时保留 `## Alternatives considered` 标题、正文写「无」，严禁凑数编造稻草人。
- **`implemented` 只写现在时事实**：禁用 `## Proposal` / `## Plan` / `## Migration plan` / `## Acceptance criteria` 等提案期标题，不追加变更流水账。
- **`## Consequences` 兼写收益与代价**：`simplification` 必须写明已知上限与重访触发信号；无对比基线时不用「更快/提升了」等相对量词；引用的路径与配置键须源自实读，实测数据与通过结论须可追溯来源、版本及适用范围。
- 跨 Note 引用使用相对 Markdown 链接 `[标题](../../implemented/architecture/2026-…-….md)`。模板见 `templates/`，格式展开见 `references/note-format.md`。

## 3. 动手前检索与生命周期流转

重构或选型前先自行检索历史约束，环境与代码能查明的事实绝不抛给用户：

1. **源码反向锚点（若有）**：顺着核心入口的 `// Note: ... 见 docs/decisions/...` 阅读。
2. **目录切片与全文检索**：按分类浏览 `docs/decisions/implemented/` 与 `rejected/`，或用 ripgrep 排除 `archived/` 检索：
   ```sh
   rg --glob '!**/archived/**' "<机制名或关键词>" docs/decisions/
   ```
3. **就地同步 vs 新建翻转（核心法则）**：
   - **核心理由未变，仅路径/类名/默认参数演进** → **原地修改现有 Note 事实**，保持反映当前代码状态，不新开文件，也不在文末追加更新日志。
   - **核心决定或理由翻转** → **严禁把旧 `## Decision` 改写成反面**；新开一篇并在写前按模块名/关键词当场审计活跃笔记，逐篇归类处理（无关 / 部分重叠互链 / 完全接管后归档或删除 / 过时提案转 `rejected` 或删除）。
4. **`proposed` → `implemented` 同批改写**：移入 `implemented/<class>/`（文件名日期不变）→ `Status: implemented` → `## Proposal` 改为现在时 `## Decision` → `Acceptance criteria` / `Risks` 折入 `## Consequences`（或 `## Verification`） → 删除计划段落，与代码同批落盘。
5. **取代与归档边界（按约束是否仍在生效判定）**：
   - 凡所有权边界、否定性保证、安全底线、重新引入条件或高危避坑结论**仍在约束当前与未来改动**，必须留在活跃区（保留原篇互链，或在完全接管时一字不漏迁入新篇活跃正文），**严禁把仍在生效的约束塞进日常检索跳过的 `archived/`**。
   - 归档或物理删除前须逐条核清旧约束去向，并排查源码锚点、入站链接、宿主文档与代码调用面，不可凭单次 grep 下结论；仅当旧决定的现行约束已全部失效或已由新篇完整接管、但保留快照对历史考据有价值时，运行 `archive-agent-note.ts` 封印归档（互链写在新笔记）；既无现行约束也无考据价值时，修完入站链接后直接物理删除。详见 `references/when-to-write.md` 与 `references/archiving.md`。

**澄清纪律**：仅当存在实质影响需求、对外契约或高成本取舍的未决问题时，才编号列出并附推荐项一次问清；**目标与方案已明确时直接实施代码与笔记，不搞「落笔前复述求确认」的二次停顿**。

## 4. 落盘前自检与强制门禁校验

1. **内部语义自检**：落盘前对照 `references/quality-gate.md` 与 `references/prose-checklist.md` 自查动机独立性、真实备选、代价上限与去会话泄露；发现缺口**当场在文件内修好再落盘**，不向用户打印仪式化自检审批模板。
2. **机械校验（每次新建、修改或归档后必跑）**：
   根据已加载的 `SKILL.md` 所在目录 `<skill-dir>`，在**宿主项目根目录**执行（宿主已配 `npm run verify-notes` 时可直接调用）：
   ```sh
   node "<skill-dir>/scripts/verify-agent-note-tree.ts"
   node "<skill-dir>/scripts/verify-agent-note-format.ts"
   node "<skill-dir>/scripts/verify-archived-agent-notes.ts"
   ```
   一键归档命令：
   ```sh
   node "<skill-dir>/scripts/archive-agent-note.ts" docs/decisions/implemented/<class>/<file>.md [--superseded-by docs/decisions/implemented/<class>/<new>.md]
   ```
   自定义目录通过 `AGENT_NOTE_ROOT` 传入；笔记脚手架（`new-agent-note.ts`）、提案流转（`transition-agent-note.ts`）、决策看板构建（`build-board.ts`）、源码反向锚点体检（`check-note-anchors.ts`）、正向漂移线索体检（`check-note-drift.ts`）、Git diff 受影响决策提醒（`check-affected-notes.ts`）与 CI 接入说明见 `references/verification.md`。

## References

- `references/note-format.md` — 头块、中英标题别名与正文骨架规范
- `references/classification.md` — 6 类判定边界（含重构/架构/简化区分）
- `references/when-to-write.md` — 就地更新、当场审计、状态流转与取代处理
- `references/archiving.md` — 现行约束保留红线、归档 CLI 与永久冻结契约
- `references/prose-checklist.md` — 行文质量与去推导痕迹自检
- `references/simplification-checklist.md` — 代码简化机会识别清单
- `references/quality-gate.md` — 落盘前内部语义自检清单
- `references/verification.md` — 校验脚本、环境变量、看板打包与 CI 配置参考
