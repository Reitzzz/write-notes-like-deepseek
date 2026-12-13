---
name: write-notes-like-deepseek
description: Use when planning, implementing, or superseding durable engineering decisions that need recorded rationale, trade-offs, or boundaries — behavior, architecture or module boundaries, cross-file contracts, process/tooling, testing strategy, on-disk/wire/config formats, or rejecting a proposal worth not repeating; when updating existing decision notes made inaccurate by changes; or when explicitly asked to write decision/postmortem notes. Routine CRUD, self-evident fixes/refactors, mechanical edits, and ordinary test additions do not create new notes; read-only Q&A writes nothing.
---

# Write Notes Like DeepSeek

> 方法提炼自 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的工程实践。宿主项目的 `AGENTS.md` / `CLAUDE.md` 与用户的直接指令优先级**高于本 Skill**。

## 红线：先判是否需要笔记，再选同步或新建

Note 记录需要后续维护者遵守的技术决定和约束，不是代码变更流水账。加载本 Skill 不等于必须落盘；按以下顺序判定：

1. **只读咨询不落盘**：用户以疑问句提问、比较技术方案或要求只读评审时，仅回答问题，**不探测建目录，也不创建或修改任何笔记文件**。
2. **实施先同步已有 Note**：若本次改动使相关活跃 Note 中的路径、符号、默认值等事实失真，且核心决定与理由未变，原地修正受影响事实，不新建、不追加流水账。**常规改动免新建不免除此类同步**；核心决定或理由翻转时按第 3 条与 §3 处理。
3. **有持续决策记录价值才新建**：「非平凡」指本次拟议、实施或取代需要持续遵守的技术决定或约束，且需要额外保留后人仅凭代码、测试和现有文档不能可靠还原的理由、取舍、兼容/迁移安排、接受的代价、适用边界或重访条件。例如改变兼容承诺、权限或数据一致性保障、模块职责、构建/验证策略，或审慎否决了日后易重踩的方案，且存在上述记录需求时，才新建 Note（拟议阶段新建 `proposed/`）；同一决定已有 Note 时优先原地维护，核心决定或理由翻转才另开一篇。
4. **其余常规改动免新建（直接改代码）**：常规 CRUD、自明的局部修复或内部重构、排版/错别字/无歧义重命名/纯样式微调、无新增决策的小补丁与版本打标、普通回归测试，默认不新建 Note。**是否改变行为、涉及多少文件、增删代码或测试，本身均不足以触发新建**。没有已有 Note 需要同步时，不探测或创建笔记目录。

用户明确要求生成决策笔记、立项文档或复盘文档时，按其请求范围执行，仍遵守宿主规范与写入授权。

## 0. 目录探测与落盘位置

仅在已判定需要新建或同步笔记后，按以下顺序确定决策目录，禁止默认创建隐藏的 `.agents/` 目录：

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
- `architecture` — 源码包拓扑、模块边界、所有权划分（行为不变但重划包/模块边界的重构归此类）
- `process` — 围绕代码的门禁、构建、发布与协作工作流
- `testing` — 测试基建、分层与验证策略

> 仅在通过新建判定后选择 class；分类不触发新建。细判据见 `references/classification.md`。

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

已确定需要新建或同步 Note 时，先自行检索历史约束，环境与代码能查明的事实绝不抛给用户：

1. **源码反向锚点（若有）**：顺着核心入口的 `// Note: ... 见 docs/decisions/...` 阅读。
2. **目录切片与全文检索**：按分类浏览 `docs/decisions/implemented/` 与 `rejected/`，或用 ripgrep 排除 `archived/` 检索：
   ```sh
   rg --glob '!**/archived/**' "<机制名或关键词>" docs/decisions/
   ```
3. **就地同步 vs 新建翻转（核心法则）**：
   - **核心理由未变，仅路径/类名/默认参数演进** → **原地修改现有 Note 事实**，保持反映当前代码状态，不新开文件，也不在文末追加更新日志。
   - **核心决定或理由翻转** → **严禁把旧 `## Decision` 改写成反面**；新开一篇并在写前按模块名/关键词当场审计活跃笔记，逐篇归类处理（无关 / 部分重叠互链 / 完全接管后归档或删除 / 过时提案转 `rejected` 或删除）。
4. **已有 `proposed` → `implemented` 同批改写**：仅流转已有提案，不因普通开发完成新建 Note；移入 `implemented/<class>/`（文件名日期不变）→ `Status: implemented` → `## Proposal` 改为现在时 `## Decision` → `Acceptance criteria` / `Risks` 折入 `## Consequences`（或 `## Verification`） → 删除计划段落，与代码同批落盘。
5. **取代与归档边界（按约束是否仍在生效判定）**：
   - 凡所有权边界、否定性保证、安全底线、重新引入条件或高危避坑结论**仍在约束当前与未来改动**，必须留在活跃区（保留原篇互链，或在完全接管时一字不漏迁入新篇活跃正文），**严禁把仍在生效的约束塞进日常检索跳过的 `archived/`**。
   - 归档或物理删除前须逐条核清旧约束去向，并排查源码锚点、入站链接、宿主文档与代码调用面，不可凭单次 grep 下结论；仅当旧决定的现行约束已全部失效或已由新篇完整接管、但保留快照对历史考据有价值时，运行 `archive-agent-note.ts` 封印归档（互链写在新笔记）；既无现行约束也无考据价值时，修完入站链接后直接物理删除。详见 `references/when-to-write.md` 与 `references/archiving.md`。

**澄清纪律**：仅当存在实质影响需求、对外契约或高成本取舍的未决问题时，才编号列出并附推荐项一次问清；**目标与方案已明确时直接实施代码，并按前述判据同步必要笔记，不搞「落笔前复述求确认」的二次停顿**。

## 4. 落盘前自检与强制门禁校验

1. **内部语义自检**：落盘前对照 `references/quality-gate.md` 与 `references/prose-checklist.md` 自查动机独立性、真实备选、代价上限与去会话泄露；发现缺口**当场在文件内修好再落盘**，不向用户打印仪式化自检审批模板。
2. **机械校验（每次新建、修改或归档后必跑）**：
   根据已加载的 `SKILL.md` 所在目录 `<skill-dir>`，在**宿主项目根目录**执行（宿主已配 `npm run verify-notes` 时可直接调用；原三项独立脚本 `verify-agent-note-tree.ts` / `verify-agent-note-format.ts` / `verify-archived-agent-notes.ts` 保持兼容）：
   ```sh
   node "<skill-dir>/scripts/verify-notes.ts" [--json]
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
