---
status: accepted
date: 2026-12-08
decision-makers: Dimo maintainers
---

# 交付物审阅台（Review Studio）设计决策

## Context

`I7` 卡片式跨项目收件箱经实机验收暴露结构性缺陷：卡片内联形态不面向「逐处审阅 → 批注 → 打回决策」的结果交付闭环；占多数的 legacy 虚拟会话（无登记交付物）无处审阅；统计计数与筛选标签重复。AI Firm OS 需要一种常驻、面向逐处审阅的审阅形态：覆盖文本 diff、图片与 legacy 会话三类交付载体，批注可持久化、可分轮、可被打回的 `Bot` 精确消费，且打回反馈在传输与存储上保持单一出处。审阅为单老板形态，用户场景沿用 `U2` / `U3` / `U4` / `U6` / `U10`；迭代位置为 `I8`（见 [`docs/refactors/04-iteration-plan.md`](../refactors/04-iteration-plan.md)）。

## Decision

1. **审阅形态：左栏审阅队列 + 审阅台 Free Tab**：
   - `Workspace` 活动栏打开左侧栏面板「审阅队列」（待我审阅 / 已打回 · 等待重交 / 待归档三分组，活动栏图标挂数字角标）；点行在主区打开「审阅台 / Review Studio」Free Tab；`Offices` 画布 / 甘特中点击交付物经浮窗挂载同一审阅台内容组件。
   - 布局、分组口径、legacy 投影条目与注册点清单见 [`docs/refactors/06-review-studio.md`](../refactors/06-review-studio.md) §6。
2. **审阅数据独立持久化**：
   - 批注、每轮审阅决策账本与同轮文件快照分别持久化于 `review_annotations`、`review_submissions`、`review_file_snapshots` 三张审阅表。提交账本同时保存打回时选定的原始投递目标。
   - 打回目标含 `desk`（`Desk` 群聊全员）/ `bot`（指定 `Bot`）/ `conversation`（legacy 直投原会话）三类；字段、组合 CHECK 与轮次规则见 06 §9。
3. **图片标注运行时自研**：
   - 自研轻量 SVG 叠加层（矩形 / 椭圆 / 手绘 / 箭头 + 编号标记），零新依赖；数据模型采用 W3C Web Annotation 选择器语义（`FragmentSelector xywh=pixel:` + 形状点集），**不引入 Annotorious / marker.js 运行时**。
   - 选型与否决理由见 06 §5 调研表，坐标基准与导出契约见 06 §7。
4. **基线三级解析与应用侧内容寻址快照**：
   - diff 基线按 `last_review` → `branch_base`（与 Diffs 面板同一定义，复用 `crates/git` 的 `get_diffs`）→ `empty` 顺序解析。
   - 「上次审阅」基线用应用侧内容寻址快照（`review_snapshots/<sha256>` 按 sha256 去重），**不以 `git hash-object` blob 充当**——未引用对象会被 `git gc` 清理，超期后基线静默退化；快照读取失败必须显式报错并在界面标注。见 06 §8。
5. **反馈载荷后端单一出处**：
   - 打回的结构化反馈 Markdown 只由后端拼装（批注锚点、坐标与附图路径一次成型），前端不拼装第二份，避免两处漂移且后端可复现同一份载荷。
   - `desk` / `bot` 目标经 `Desk` `GroupSpace` 投递；无 `desk_stage_id` 的 legacy 目标作为一条 user 角色输入直投原会话。提交和恢复都使用账本记录的投递目标及 `operation_id = submission.id`。见 06 §10、§11。
6. **单接缝命令面**：
   - 全部读写经 `ops_desk.review.*` 与 `ops_desk.review_annotation.*` 两组 Host 命令注册进唯一 `HostCommandRegistry` 接缝（[ADR-0078](0078-host-command-registry-single-seam.md)），同步 `shared/hostCommands.ts`。
   - 后端逻辑收口在 `crates/conversations/src/operations_desk/review/`；读命令走 `ReadPool(4)`，写命令走 `WritePool(1)` + `CommitVisibilityFence`（[ADR-0091](0091-sqlite-single-authority-conversation-projection.md)）。命令契约与三阶段提交行为见 06 §10。

## Consequences

- 本决策对应迭代 `I8`：左栏审阅队列 + 审阅台取代 `I7` 卡片式跨项目收件箱，`Offices` 交付物浮窗改挂同一审阅台内容组件；验收封板安排见 [`04-iteration-plan.md`](../refactors/04-iteration-plan.md)。
- [`docs/refactors/06-review-studio.md`](../refactors/06-review-studio.md) 是本决策的实施契约：产品形态、数据模型、Host 命令、验收命令与回滚策略的完整细节以该文件为唯一权威，本文不复述。
- 形成本决策的多模型议事过程稿不属于仓库文档；本文件与 06 实施契约共同构成唯一权威记录。
