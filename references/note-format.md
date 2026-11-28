# 按需阅读：Note 文件格式规范

> SKILL §2 的展开。新建或改写 Note 时对照。

## 头块（前 4 行固定，脚本严格校验）

```markdown
# Agent Note: <标题>

Status: <状态>

```

- `proposed/` → `Status: proposed`（兼容 `状态：已提议`）
- `implemented/` → `Status: implemented`（兼容 `状态：已实现`）
- `rejected/` → `Status: rejected — <一句话原因>`（兼容 `状态：已否决 — <原因>`）
- `archived/` → 由归档脚本在 `Status:` 紧下方第 4 行插入 `Archived: YYYY-MM-DD`，第 5 行留空

标题兼容半角/全角冒号（`# Agent Note: ` 或 `# Agent Note：`），新写统一推荐英文 `Status:` 与半角冒号。文件名必须为真实日历日期 `yyyy-mm-dd-topic.md`（首次提出日），不含空白字符与 `.zh.md` 后缀。

## Body 骨架与中英标题别名

首节必须为 `## Problem`（或 `## 问题`），动机须脱离具体实现方案独立成立。脚本对英文二级标题大小写不敏感，并自动剥离括号补充说明（如 `## Decision（核心契约）` 视为 `## Decision`）：

**`proposed/`**
- `## Problem` / `## 问题`
- `## Proposal` / `## 提案` / `## 方案` / `## 提议`（可用将来时）
- *（可选自由节：拓扑、协议、Schema 等）*
- `## Alternatives considered` / `## 备选方案` / `## 已考虑的替代方案`
- `## Acceptance criteria` / `## 验收标准` / `## 验收条件`
- `## Risks` / `## 风险`

**`implemented/`**
- `## Problem` / `## 问题`
- `## Decision` / `## 决策` / `## 决定`（一律现在时描述已落地事实）
- *（可选自由节）*
- `## Alternatives considered` / `## 备选方案` / `## 已考虑的替代方案`
- `## Consequences` / `## 后果` / `## 影响` / `## 结果与代价` / `## 影响与验证` / `## 后果与边界`
- *（可选 `## Verification` / `## Testing`）*
- **禁用标题**：`## Proposal`、`## Plan`、`## Migration plan`、`## Acceptance criteria` 及其中文别名。

**`rejected/`**
- 保留提案冻结时的 `## Problem`、`## Proposal`、`## Alternatives considered` 等节，否决原因写在 `Status:` 行，不把正文反向改写。

## `## Alternatives considered` 规范

每篇必含该节标题，**不设备选数量下限**：
- 真实权衡过几个就写几个（可用 `- **<方案名>** — <最强理由与否决依据>` 或 `### <方案名>` 子节）；
- 「不做 / 维持现状」仅当当时确实作为严肃选项权衡过时才列入；
- 确实无其他真实备选时，保留 `## Alternatives considered` 标题，正文写「无」，绝不为凑数量编造稻草人方案。

## 跨笔记引用与代码掩码

- 跨 Note 引用一律使用相对 Markdown 链接 `[主题](../../implemented/architecture/2026-08-27-xxx.md)`，校验器自动核查目标文件存在性。
- 围栏代码块（```` ``` ```` / `~~~`）、行内反引号代码与 HTML 注释内的示例标题和示例链接均对校验器免疫。
