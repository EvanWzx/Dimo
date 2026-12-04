# AI Firm OS 重构规划目录（`docs/refactors/`）

> **文档状态（目标态声明）**：本目录记录 Dimo 面向「一人 AI 公司操作系统（AI Firm OS）」演进的需求分析、领域设计与系统架构契约。除显式标明「已生效 / 直接复用」的 Dimo 既有能力外，其余新增实体、数据表、命令与界面均属**目标态设计**（当前生效实现以 [`CONTEXT.md`](../../CONTEXT.md)、[`docs/architecture.md`](../architecture.md) 与 `crates/` / `frontend/` 源码为准）。

---

## 1. 阅读顺序（AI 与开发者进入本重构主题前强制遵循）

1. **核心术语与硬命名锁**：[`02-domain-design.md`](02-domain-design.md) — **动码、写接口、建表、写文案前必读**，遵循「能复用 `CONTEXT.md` 既有词一律复用，仅 8 个必要新词」铁律。
2. **产品需求与范围边界**：[`01-requirements.md`](01-requirements.md) — 明确保留面 vs 改造面、`U1..U7` 用户场景与 7 大功能缺口。
3. **系统架构与演进路线**：[`03-architecture.md`](03-architecture.md) — 四层架构全景图、SQLite 最小切口、上下文装配管道与分阶段落地计划。
4. **逐轮最小迭代与验收门禁**：[`04-iteration-plan.md`](04-iteration-plan.md) — `I0`–`I10` 一轮一 Commit 拆解、防返工预留契约、自动化测试与人工验收标准。
5. **Dimo 基线不变量**：[`AGENTS.md`](../../AGENTS.md)、[`CONTEXT.md`](../../CONTEXT.md)、[`docs/architecture.md`](../architecture.md)。

---

## 2. 本轮重构的核心定位（保留什么 vs 改造什么）

| 界面 / 子系统 | 本轮策略 | 理由与边界 |
| :--- | :--- | :--- |
| **Bot 无限画板与群聊运行现场（`Canvas` / `GroupSpace`）** | **先保留，优先不做推倒重做** | 当前多 `Bot` 群聊、点名协作与画板排错现场已相对可用；本轮只补底层 `read_only` 硬锁与分层上下文，不推翻现有画板交互。 |
| **Session 列表与看板（现有 `KanbanSessionHub` 的 `todo / inprogress / inreview / done`）** | **核心改造 → `OperationsDesk`（老板总控台）** | 现有 `todo / inreview / done` 本质是底层技术会话列表，却承担着老板“待审批单/任务看板”的心智；改造为面向 `Project` 的 `DeskStage` 泳道、`pending_approval` 待审批队列、`Bot` 认领态、`UsageLedger` 用量账本与 `Artifact / Collection` 产出聚合审阅。 |
| **`Agent` / `Skill` / `MCP` 配置面** | **核心增强 → L1 `EngineProfile` + L2 `AssetPackage` 市场** | 从原始引擎注册升级为“算力档位路由 + 强类型五类资产包（`flow_blueprint` / `domain_pack` / `role` / `skill` / `mcp_pack`）”，为未来 Flow Markets 与跨项目复用奠基。 |
| **`Project` 与 `Bot` 隔离机制** | **核心加固（最小内核切口）** | 把 `Bot`（`collaboration_members`）收口为 `Project` 内在岗实例，补齐 `write_access = read_only` 硬锁与 5 层确定性上下文装配，实现项目经验物理隔离与受控脱敏回流。 |

---

## 3. 文档清单

| 文件 | 职责 |
| :--- | :--- |
| [`01-requirements.md`](01-requirements.md) | 问题诊断、四层产品模型、用户场景 `U1..U7`、功能缺口清单与 Non-Goals |
| [`02-domain-design.md`](02-domain-design.md) | 复用优先的权威术语表（15 项复用 + 8 项新增）、严禁别名清单、锁定枚举与自检清单 |
| [`03-architecture.md`](03-architecture.md) | 端到端架构全景图、双界面边界、数据模型演进、上下文装配与脱敏管道、分阶段落地计划 |
| [`04-iteration-plan.md`](04-iteration-plan.md) | `I0`–`I10` 最小迭代拆分（1 Iteration = 1 Commit）、依赖图、防返工契约、自动化测试命令与人工验收门禁 |
