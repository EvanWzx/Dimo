# AI Firm OS 重构规划目录（`docs/refactors/`）

> **文档状态（目标态声明）**：本目录记录 Dimo 面向「一人 AI 公司操作系统（AI Firm OS）」演进的需求分析、领域设计与系统架构契约。除显式标明「已生效 / 直接复用」的 Dimo 既有能力外，其余新增实体、数据表、命令与界面均属**目标态设计**（当前生效实现以 [`CONTEXT.md`](../../CONTEXT.md)、[`docs/architecture.md`](../architecture.md) 与 `crates/` / `frontend/` 源码为准）。

---

## 1. 阅读顺序（AI 与开发者进入本重构主题前强制遵循）

1. **产品愿景与三大工作面心智模型**：[`00-vision.md`](00-vision.md) — **最高产品北极星**，定义 `Workspace`（面向人 / Free Tabs）、`Offices`（面向公司管理 / 无限画布 + 甘特图 + 浮动窗）、`Kanban`（成本与风险审计）与全局悬浮 `Master` 的边界与协同方式。
2. **核心术语与硬命名锁**：[`02-domain-design.md`](02-domain-design.md) — **动码、写接口、建表、写文案前必读**，遵循「能复用 `CONTEXT.md` 既有词一律复用，仅 8 个必要新词」铁律。
3. **产品需求与范围边界**：[`01-requirements.md`](01-requirements.md) — 明确保留面 vs 改造面、`U1..U9` 用户场景与 7 大功能缺口。
4. **系统架构与演进路线**：[`03-architecture.md`](03-architecture.md) — 四层架构全景图、三大工作面与 `I5`–`I6` 核心接口契约、SQLite 最小切口、上下文装配管道与分阶段落地计划。
5. **逐轮最小迭代与验收门禁**：[`04-iteration-plan.md`](04-iteration-plan.md) — `I0`–`I10` 一轮一 Commit 拆解、防返工预留契约、自动化测试、实机截图门禁与人工验收标准。
6. **当前 I5→I6 交界事实**：[`05-i5-i6-handoff.md`](05-i5-i6-handoff.md) — 已提交边界、未封板原因、未提交 WIP 风险与下一步顺序；开始 I6 前必读。
7. **Dimo 基线不变量**：[`AGENTS.md`](../../AGENTS.md)、[`CONTEXT.md`](../../CONTEXT.md)、[`docs/architecture.md`](../architecture.md)。

---

## 2. 本轮重构的核心定位（三大工作面 + 全局悬浮 `Master`）

| 界面 / 子系统 | 本轮策略 | 理由与边界 |
| :--- | :--- | :--- |
| **`Workspace`（工作区 · 面向人）** | **收口为纯粹 Free Tabs（`I5`）+ 跨项目审批收件箱（`I7`）** | 移除顶栏竞争性无限画布切换按钮；集中处理跨项目待审批与待归档单子（支持一键跳 `Offices` 看项目上下文），并以 Free Tabs 承载 `Agent / Bot / Skill / MCP / AssetPackage` 设定与代码/终端。 |
| **`Offices`（办公室 · 面向公司管理）** | **无限画布 + 可收起多实例甘特图 + 浮动窗口系统（`I5`–`I8`）** | 复用 `@xyflow/react` 承载项目级 Desk DAG + Loop 拓扑与在线编辑，下半区承载多业务实例行级甘特图；点击 Desk / 交付物 / 设定均在沙盘内弹出可缩小/可收起浮窗（直接复用 `GroupSpace` 与 `I2/I3` 设定组件）。 |
| **`Kanban`（看板 · 面向成本与风险审计）** | **保持纯净并在 `I9` 升级为成本与风险审计台** | 不再混塞任务泳道；围绕 `UsageLedger` 与 `EngineProfile` 提供跨项目成本钻取、额度切备与 `Agent` 权限越界风险审计。 |
| **全局悬浮 `Master`（总管家）** | **跨三工作面常驻悬浮机器人图标（`I6`）** | 沿用既有自定义 Logo / `MemberBotAvatar` 能力，支持任意位置拖拽，点击展开聊天窗、再点收回；可自动注入当前项目/Desk/交付物上下文，并支持后台只读溯源查证与结构化建项。 |
| **`Project` 与 `Bot` 隔离 + 资产底座** | **已于 `I1`–`I4` 落地封板，后续纯增量叠加** | `write_access = read_only` 硬锁、5 层上下文装配、L2 `AssetPackage` 与 `ExportSanitizer`、`work_items` 三表及独立 `Offices` 入口均已完成封板，`I5`–`I10` 只做增量叠加不返工。 |

---

## 3. 文档清单

| 文件 | 职责 |
| :--- | :--- |
| [`00-vision.md`](00-vision.md) | 最高产品愿景：`Workspace` / `Offices` / `Kanban` 三大工作面边界、全局悬浮 `Master`、无限画布+甘特图全息沙盘、浮动窗与隔离任务队列蓝图 |
| [`01-requirements.md`](01-requirements.md) | 问题诊断、四层产品模型、用户场景 `U1..U9`、功能缺口清单与 Non-Goals |
| [`02-domain-design.md`](02-domain-design.md) | 复用优先的权威术语表（15 项复用 + 8 项新增）、严禁别名清单、锁定枚举与自检清单 |
| [`03-architecture.md`](03-architecture.md) | 端到端架构全景图（`U1..U9`）、三大工作面与 `I5`–`I6` 详细契约、数据模型演进、上下文装配与脱敏管道、分阶段落地计划 |
| [`04-iteration-plan.md`](04-iteration-plan.md) | `I0`–`I10` 最小迭代拆分（1 Iteration = 1 Commit）、依赖图、防返工契约、自动化测试、实机截图门禁与人工验收标准 |
| [`05-i5-i6-handoff.md`](05-i5-i6-handoff.md) | 当前 I5→I6 交界事实、未提交 WIP 警示、封板前剩余门禁与 I6 勘察约束 |
