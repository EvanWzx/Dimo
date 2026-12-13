# AI Firm OS 重构规划目录（`docs/refactors/`）

> **文档状态（目标态声明）**：本目录记录 Dimo 面向「一人 AI 公司操作系统（AI Firm OS）」演进的需求分析、领域设计与系统架构契约。除显式标明「已生效 / 直接复用」的 Dimo 既有能力外，其余新增实体、数据表、命令与界面均属**目标态设计**（当前生效实现以 [`CONTEXT.md`](../../CONTEXT.md)、[`docs/architecture.md`](../architecture.md) 与 `crates/` / `frontend/` 源码为准）。

---

## 1. 阅读顺序与文档导航（AI 与开发者进入本重构主题前强制遵循）

| 顺序 | 文件 | 职责 |
| :--- | :--- | :--- |
| 1 | [`00-vision.md`](00-vision.md) | **最高产品北极星**：`Workspace`（面向人 / Free Tabs）、`Offices`（面向公司管理 / 无限画布 + 甘特图 + 浮动窗）、`Kanban`（成本与风险审计）与全局悬浮 `Master` 的边界与协同方式 |
| 2 | [`02-domain-design.md`](02-domain-design.md) | **动码、写接口、建表、写文案前必读**：复用优先的权威术语表（既有复用术语 + 新增术语登记）、严禁别名清单、锁定枚举与自检清单 |
| 3 | [`01-requirements.md`](01-requirements.md) | 问题诊断、四层产品模型、保留面 vs 改造面、用户场景 `U1..U10`、7 大功能缺口与 Non-Goals |
| 4 | [`03-architecture.md`](03-architecture.md) | 端到端架构全景图（`U1..U10`）、三大工作面与 `I5`–`I6` 详细契约、3 处最小内核切口、5 层上下文装配与脱敏管道、SQLite 演进与分阶段落地计划 |
| 5 | [`04-iteration-plan.md`](04-iteration-plan.md) | `I0`–`I11` 一轮一 Commit 拆解、依赖图、防返工契约、自动化测试、实机截图门禁与人工验收标准 |
| 6 | [`06-review-studio.md`](06-review-studio.md) | `I8` 交付物审阅台设计契约：左栏审阅队列、逐处 diff / 图片圈选批注、右键问 `Master`、打回 `Desk` / `Bot`（完善 / 重做）的产品形态与数据契约；开始 `I8` 前必读 |
| 7 | Dimo 基线不变量 | [`AGENTS.md`](../../AGENTS.md)、[`CONTEXT.md`](../../CONTEXT.md)、[`docs/architecture.md`](../architecture.md) |

---

## 2. 本轮重构的核心定位（三大工作面 + 全局悬浮 `Master`）

| 界面 / 子系统 | 本轮策略 | 理由与边界 |
| :--- | :--- | :--- |
| **`Workspace`（工作区 · 面向人）** | **收口为纯粹 Free Tabs（`I5`）+ 左栏审阅队列与审阅台 Free Tab（`I7` 聚合 / 跳转，`I8` 审阅形态）** | 移除顶栏竞争性无限画布切换按钮；集中处理跨项目待审批与待归档单子（支持一键跳 `Offices` 看项目上下文），并以 Free Tabs 承载 `Agent / Bot / Skill / MCP / AssetPackage` 设定与代码/终端。 |
| **`Offices`（办公室 · 面向公司管理）** | **无限画布 + 可收起多实例甘特图 + 浮动窗口系统（`I5`–`I9`）** | 复用 `@xyflow/react` 承载项目级 Desk DAG + Loop 拓扑与在线编辑，下半区承载多业务实例行级甘特图；点击 Desk / 交付物 / 设定均在沙盘内弹出可缩小/可收起浮窗（直接复用 `GroupSpace` 与 `I2/I3` 设定组件）。 |
| **`Kanban`（看板 · 面向成本与风险审计）** | **保持纯净并在 `I10` 升级为成本与风险审计台** | 不再混塞任务泳道；围绕 `UsageLedger` 与 `EngineProfile` 提供跨项目成本钻取、额度切备与 `Agent` 权限越界风险审计。 |
| **全局悬浮 `Master`（总管家）** | **跨三工作面常驻悬浮机器人图标（`I6`）** | 沿用既有自定义 Logo / `MemberBotAvatar` 能力，支持任意位置拖拽，点击展开聊天窗、再点收回；可自动注入当前项目/Desk/交付物上下文，并支持后台只读溯源查证与结构化建项。 |
| **`Project` 与 `Bot` 隔离 + 资产底座** | **已于 `I1`–`I4` 落地封板，后续纯增量叠加** | `write_access = read_only` 硬锁、5 层上下文装配、L2 `AssetPackage` 与 `ExportSanitizer`、`work_items` 三表及独立 `Offices` 入口均已完成封板，`I5`–`I11` 只做增量叠加不返工。 |

---

> **迭代现状**：`I0`–`I8` 已本地封板，其中 `I7` 与 `I8` 合并验收。`I9`–`I11` 为目标态。逐轮状态以 [`04-iteration-plan.md`](04-iteration-plan.md) 为唯一权威源。
