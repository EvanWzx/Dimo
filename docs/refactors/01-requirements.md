# 01 — 需求分析：AI Firm OS 产品形态与功能缺口

> **目标态说明**：本文档定义 Dimo 向「一人 AI 公司操作系统（AI Firm OS）」演进的产品目标态需求。当前生效的产品基线以 [`CONTEXT.md`](../../CONTEXT.md)、[`docs/architecture.md`](../architecture.md) 及现有 `KanbanSessionHub` / `CollaborationSpace` 源码为准。所有术语严格遵守 [`02-domain-design.md`](02-domain-design.md)。

---

## 1. 背景痛点：为什么现有形态“用起来很怪”

以真实业务场景「组建 `quant-analysis` 多模型研发团队」为例，当前 Dimo 的配置与运行机制暴露出 4 类结构性痛点：

1. **范式模板与项目私有知识硬耦合**：
   当前 `Bot` 只有单段 `persona_prompt`（见 `crates/conversations/src/collaboration/prompt.rs`）。为了约束量化项目纪律，用户被迫把“通用研发方法论”与“`quant-analysis` 专属红线、绝对路径、跨仓隔离要求”写死在同一段文本里，导致团队完全无法复用到新项目，也无法沉淀为 Flow Markets 模板。
2. **只读角色缺乏硬权限锁**：
   当前 `collaboration_members.write_access` 仅支持 `write_isolated` 与 `write_serialized`，没有 `read_only`（见 `crates/db/migrations/20261024060000_collaboration_member_write_access.sql`）。架构师与独立审查官的“只读边界”仅靠 Prompt 软约束，底层仍可配置 `yolo` 或默认写模式。
3. **算力引擎与岗位角色死绑定**：
   `Bot` 直接硬编码单一 `agent_id + model`（如 `devin` + 具体模型名），无法按时段切换主备、无法撞额度墙自动切备，也导致未来导入市场模板时因本机 CLI 环境不同而直接失效。
4. **Session 看板错位，缺少老板视角的总控台**：
   当前 `KanbanSessionHub` 的 `todo / inprogress / inreview / done`（见 `frontend/src/components/kanban/session-hub/utils.ts`）直接以**底层技术会话**为单位分列——其中 `inreview / todo / done` 看起来像老板的待审批任务单，却缺乏：
   - 业务阶段语义（哪个 `DeskStage`、是否卡在人工审批闸门 `UserGate`）；
   - 多 `Bot` 并发认领与协作归属视图；
   - 用量与成本账本（哪个 `Agent` / 模型烧了多少 Token、额度与耗时）；
   - 团队产出聚合视图（集中审阅 `Collection` / `Artifact` / ADR / Diff 并一键拍板，而不是翻几十段聊天记录）。

---

## 2. 定稿四层产品模型（AI Firm OS）

遵循奥卡姆剃刀与“复用既有术语优先”原则，取消冗余的全局员工池层，将产品收敛为边界清晰的 4 层：

| 层级 | 名称 | 核心职责 | 与现有 Dimo 实体的关系 |
| :--- | :--- | :--- | :--- |
| **L1** | **算力供给层**（Compute & Routing） | 管理原始 `Agent`（本地 CLI/ACP + 只读 `api_advisor`）、多账号额度监控与逻辑档位主备路由（`EngineProfile`） | 扩展现有 `agent_user_definition` 与认证/用量模块 |
| **L2** | **资产与范式市场**（Flow & Asset Market） | 沉淀并分发零项目耦合、脱敏可复用的 `AssetPackage`：`FlowBlueprint`、`DomainPack`、`Role`、`Skill`、`MCP` 工具包 | 复用现有 `Role`（`collaboration_roles`）、`Skill`、`MCP` 并纳入统一资产表 |
| **L3** | **项目运行层**（Project Runtime） | 以 `Project` 为经验与数据硬隔离边界；运行 `DeskStage` 流水线、多 `Bot` 并发认领任务；**先保留现有 `Canvas` 无限画板与 `GroupSpace` 群聊作为运行现场** | 复用并增强 `projects`、`collaboration_members`、`collaboration_spaces`、`workflows` |
| **L4** | **办公室总控台**（`Offices` / `OperationsDesk`） | 独立为顶栏一级 Tab **`Offices`（办公室，顺位：`工作区 | 办公室 | 看板`）**：专注呈现工作流范式下多 `Bot` 分工协作、待老板审批单、`Artifact` 交付物合订本、项目 `Bot` 职能清单与 `UsageLedger`，并保留一键下钻 `Canvas` 入口；原 **`Kanban`（看板）** 保持纯粹的计量统计与自动化任务视图 | 顶栏独立一级 Tab（`frontend/src/components/kanban/operations-desk/`），保留 `Canvas` 下钻并保持 `Kanban` 纯净 |

**核心认知边界（防概念漂移）**：
- `Agent` 是**算力大脑**，不是员工；
- `Role`（存在 L2 资产库 / `collaboration_roles`）是**可复用的静态岗位原型（Class）**；
- `Bot`（存在 L3 具体 `Project` 内，代码为 `member`）是**带装备、带 `ProjectContext` 隔离上下文的在岗运行实例（Instance）**；
- `Master`（`is_supervisor = 1`）是**全局唯一跨项目常驻总管**，负责协助老板建项目、盘点岗位与装备、巡检汇报。

---

## 3. 用户使用场景与主链路（`U1..U7`）

> 本编号表与 [`03-architecture.md`](03-architecture.md) 架构全景图左列及契约说明保持严格一致。

| 编号 | 用户触点 / 场景 | 核心操作流与期望结果 | 受影响边界 |
| :--- | :--- | :--- | :--- |
| **`U1`** | **`Agent` 注册与 `EngineProfile` 路由配置** | 在首页配置 Tab 注册本地 CLI/ACP 或只读 `api_advisor`，查看额度健康度，并配置逻辑算力档位（`EngineProfile`），不把具体模型写死到模板中。 | L1 算力层、`Agent` / `EngineProfile` |
| **`U2`** | **L2 `AssetPackage` 资产与范式市场管理** | 浏览、安装、启停或导出本地私有/市场资产：明确区分 `FlowBlueprint`、`DomainPack`、`Role`、`Skill` 与 `mcp_pack`。 | L2 资产层、`AssetPackage` |
| **`U3`** | **`Master` 对话式建项目与组队确认** | 老板向 `Master` 下达新项目目标（如“开发 quant-system”）→ `Master` 推荐 `FlowBlueprint + DomainPack`、映射本机 `EngineProfile`、挂载 `ProjectContext`（目录/红线）→ 弹出结构化确认卡，老板一键批准实例化 `Project`、`DeskStage` 与项目内 `Bot`。 | L2 → L3、`Master`、`ProjectContext` |
| **`U4`** | **项目内 `Bot` 盘点、换装与增员** | 随着项目推进（如新增基本面分析需求），老板在 `OperationsDesk` 查看按 `Department` 分组的本项目 `Bot` 清单，或与 `Master` 确认：给现有 `Bot` 热加装/替换 `DomainPack / Skill / MCP`，还是在项目内新增专职 `Bot`（绝不污染其他项目）。 | L3 `Bot`、`work_item_assignments` |
| **`U5`** | **`OperationsDesk` 审阅与审批拍板** | 老板打开改造后的 `OperationsDesk`（取代旧 Session `todo/inreview/done` 列表），直观看到：当前项目各 `DeskStage` 的任务认领态、卡在 `pending_approval` 的待审批单、聚合后的 `Artifact / Collection` 产出与 `UsageLedger` 用量账本，直接批准放行或打回修改。 | L4 `OperationsDesk`、`WorkItem`、`UserGate` |
| **`U6`** | **下钻 `Canvas` 运行现场干预（保留无限画板）** | 需要细粒度介入讨论或并发排错时，从总控台任务卡一键下钻到**保留的 `Canvas`（无限画板）与 `GroupSpace` 群聊**，直接 `@Bot` 纠偏、查看实时过程或单点暂停单个会话。 | L3 `Canvas`、`GroupSpace`、`Conversation` |
| **`U7`** | **项目结案双通道复盘与脱敏回流** | 任务或里程碑结束时，系统自动输出两类沉淀提案：① `project_private` → 确认写入本项目 `ProjectContext` 或 `GroupSpace` 记忆（严格隔离）；② `market_candidate` → 自动脱敏扫描后经 `UserGate` 审批更新回 L2 `AssetPackage` 资产库。 | L3 → L2、`ExportSanitizer`、`UserGate` |

---

## 4. 完整产品配置与功能缺口清单（7 项）

| 优先级 | 缺口编号与名称 | 要解决的核心问题 | 落地阶段 |
| :--- | :--- | :--- | :--- |
| **P0** | **G1. `ProjectContext` 隔离盒与 `Bot` 硬权限 / 分层装备** | 消灭 `persona_prompt` 硬编码项目信息；补齐 `write_access = read_only` 硬锁；明确 `Bot` 归属 `project_id` + `Department` 分组；支持按项目/任务动态挂载 `Skill` 与 `MCP` 子集。 | Phase 1 |
| **P0** | **G2. L2 强类型 `AssetPackage` 注册表与脱敏导出** | 统一管理 `flow_blueprint`、`domain_pack`、`role`、`skill`、`mcp_pack`；为本地私有范式沉淀与未来 Flow Markets 提供唯一包规范与导出脱敏门禁。 | Phase 1 |
| **P0** | **G3. 独立顶栏 `Offices`（办公室总控台）** | 将面向公司运行状态、多 `Bot` 协作分工与产出审批的 `OperationsDesk` 从 `Kanban` 解耦为顶栏独立一级 Tab（**`工作区 | 办公室 | 看板`**）：直观呈现 `DeskStage` 泳道、`Bot` 认领态、老板待审批单（`pending_approval`）、项目 `Bot` 职能清单与 `Artifact / Collection` 产出聚合审阅；原 `Kanban` 保持 `计量统计 / 自动化任务` 纯净不变 | Phase 2 |
| **P0** | **G4. `Master` 结构化建项与编组确认闭环** | 让 `Master` 通过标准 Host/MCP 工具盘点资产与在岗 `Bot`，输出结构化提案卡片供老板一键确认，告别手工逐项填表配置团队。 | Phase 2 |
| **P1** | **G5. `DeskStage` 宏观泳道与多 `Bot` 并发编排咬合** | 打通 Dimo 既有 `Workflow`（DAG + `UserGate`）与 `GroupSpace`（群聊），实现阶段间刚性门禁、阶段内多 `Bot` 并发认领与自动独立 `Workspace`（Worktree）。 | Phase 2 |
| **P1** | **G6. `UsageLedger` 资源与成本消耗账本** | 将 Dimo 现有 `conversation_usage_snapshots` 按 `Project → DeskStage → WorkItem → Bot → Agent` 聚合成透明账本（Token、额度占比、耗时、切备次数）。 | Phase 2–3 |
| **P1** | **G7. `EngineProfile` 算力档位路由与结案双通道复盘** | 实现逻辑档位与本机多 CLI/API 账号的解耦映射（含时段主备与额度切备），以及结案后“私密留项目 / 通用脱敏回流 L2”的 `UserGate` 闭环。 | Phase 3 |

---

## 5. 明确不做什么（Non-Goals）

1. **本轮不推倒或删除 `Canvas`（Bot 无限画板与群聊界面）**：保留其作为运行态并发监控与微调现场，改造重心锁定在 `Session Hub → OperationsDesk`、资产分层与权限隔离。
2. **不重写 Dimo 核心执行底座**：严格复用既有 `crates/agents`（含已扩展的 `local_cli` / `api_advisor`）、`crates/conversations` SQLite 单权威投影、`crates/workflows` 与 `GroupSpace` 记忆存储。
3. **不做无人工闸门的“全自动自我进化”**：任何从项目复盘回流到 L2 市场/通用模板的改动，必须经过脱敏扫描与人类 `UserGate` 显式批准。
4. **不引入全局跨项目有状态员工进程**：跨项目复用只通过 L2 静态 `Role` / `Skill` 实现，禁止把携带项目 A 记忆的运行态 `Bot` 直接拉入项目 B。
5. **不强行兼容 n8n JSON 当作 Agent 流程范式**：如确需外部 SaaS 触发，仅通过既有 Pulse Webhook 接入。
