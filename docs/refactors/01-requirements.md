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
| **L4** | **三工作面交互与全局悬浮 `Master`**（`Workspace` / `Offices` / `Kanban` + `Master`） | 顶栏并列 **`工作区 (Workspace) | 办公室 (Offices) | 看板 (Kanban)`** + 跨界面可拖拽的**全局悬浮 `Master` 机器人图标**：① **`Workspace`** 面向人（Free Tabs），集中处理跨项目待审批与待归档产出、配置 `Agent/Bot/Skill/MCP/AssetPackage` 并一键跳去 `Offices` 看项目上下文；② **`Offices`** 面向公司管理（按项目），左选项目、右上无限画布展示 Desk 单线/Loop 拓扑与交付物流转并支持在线编排、右下可调/可收起甘特图展示多实例行级任务态，点击 Desk/交付物/设定均弹可缩小可收起浮窗；③ **`Kanban`** 面向成本审计与 Agent 使用风险审计 | 见 [`00-vision.md`](00-vision.md)；前端顶栏与 `Offices` 全息沙盘 + 全局悬浮 `Master` 入口 |

**核心认知边界（防概念漂移）**：
- `Agent` 是**算力大脑**，不是员工；
- `Role`（存在 L2 资产库 / `collaboration_roles`）是**可复用的静态岗位原型（Class）**；
- `Bot`（存在 L3 具体 `Project` 内，代码为 `member`）是**带装备、带 `ProjectContext` 隔离上下文的在岗运行实例（Instance）**；
- `Master`（`is_supervisor = 1`）是**全局唯一跨项目常驻总管家**，通过全界面任意位置可拖拽的悬浮机器人图标（沿用自定义 Logo 能力）随时展开/收回对话，负责建项组队、后台查证交付物溯源与巡检汇报。

---

## 3. 用户使用场景与主链路（`U1..U9`）

> 本编号表与 [`00-vision.md`](00-vision.md) 第 5 节及 [`03-architecture.md`](03-architecture.md) 架构全景图左列严格一一对应。

| 编号 | 用户触点 / 场景 | 核心操作流与期望结果 | 受影响边界 |
| :--- | :--- | :--- | :--- |
| **`U1`** | **`Agent`、隔离队列、`EngineProfile` 与 L2 `AssetPackage` 配置** | 在 `Workspace` 左侧配置区打开 Free Tabs，注册本地 CLI/ACP 或只读 `api_advisor`、配置逻辑算力档位与并发上限、浏览/导入/脱敏导出 5 类 L2 `AssetPackage`。 | L1 算力层、L2 资产层、`Workspace` Free Tabs |
| **`U2`** | **全局悬浮 `Master` 唤起/收回与对话式建项组队** | 在任意工作面点击或拖拽悬浮机器人图标（沿用自定义 Logo/Avatar 能力）展开/收回 `Master` 聊天窗；向 `Master` 下达新项目目标后，经结构化提案确认卡一键实例化 `Project + ProjectContext + DeskStage + Bots` 或热换装。 | 全局悬浮 `Master`、L2 → L3、`ProjectContext` |
| **`U3`** | **`Workspace` 跨项目待审批与待归档工作台 + 一键跳 `Offices`** | 老板进入 `Workspace`（纯 Free Tabs）先看全公司待我 `Approve` 与待归档的单子；光看单子不清上下文时，一键跳转到 `Offices` 对应项目并聚焦高亮所属 `Desk` 与甘特行。 | L4 `Workspace`、`WorkItem`、`Workspace ↔ Offices` 跳转 |
| **`U4`** | **`Offices` 左侧选项目巡检全息沙盘（画布 + 甘特图）** | 在 `Offices` 左侧多项目导航切换项目，上半区看无限画布（Desk DAG + Loop 拓扑与交付物），下半区看可拖拽调比例、可一键收起/展开的多业务实例行级甘特图。 | L4 `Offices`、`DeskRun`、`DeskStage`、`WorkItem` |
| **`U5`** | **点击 `Desk` 弹多 `Bot` 群聊工作窗并实时干预** | 在 `Offices` 点击画布或甘特中的任意 `Desk` 节点，弹出可缩小/可收起的多 `Bot` 群聊浮动窗（复用 `GroupSpace`），查看讨论进度、问 `Master` 或 `@单个 Bot` 实时纠偏。 | L3/L4 `GroupSpace`、`OfficeFloatingWindowHost` |
| **`U6`** | **点击交付物弹审阅窗 + 联动全局 `Master` 查证后拍板** | 点击画布或甘特中的交付物（文件夹/报告/Diff），在审阅窗查看明细；有疑问时一键带入交付物上下文唤起全局 `Master`，由 `Master` 后台只读调阅产出该交付物的 Desk 与 Bot 记录后回答，随后在窗内点击 `Approve` 放行或打回修改。 | L4 交付物审阅窗、全局悬浮 `Master` 溯源工具、`UserGate` |
| **`U7`** | **`Offices` 无限画布在线编辑工作流 & 就地浮动设定窗** | 发现工作流范式不够好时，直接在 `Offices` 上半区无限画布增删 `Desk`、连单线或反馈 Loop 边、新建或拉入 `Bot`；查看/调整 `Bot / Agent / Skill / MCP` 设定时在 `Offices` 内以可最小化/可收起的轻量浮窗打开。 | L3/L4 `Offices` Canvas 编辑器、单组件双容器浮窗 |
| **`U8`** | **`Kanban` 跨项目成本审计与 `Agent` 使用风险审计** | 切到顶栏 `看板 (Kanban)`，按 `Project → DeskRun → DeskStage → WorkItem → Bot → Agent` 诚实钻取 `UsageLedger` 成本/Token/耗时，并审计 `read_only` 越权拦截、限流切备告警与异常消耗。 | L1/L4 `Kanban`、`UsageLedger`、`EngineProfile` |
| **`U9`** | **项目结案双通道复盘与 `UserGate` 脱敏回流** | 任务或里程碑结束时输出两类沉淀提案：① `project_private` → 写入本项目 `ProjectContext` 或 `GroupSpace` 记忆（严格隔离）；② `market_candidate` → 经 `ExportSanitizer` 脱敏扫描并过 `UserGate` 批准后递增 SemVer 回流 L2 `AssetPackage`。 | L3 → L2、`ExportSanitizer`、`UserGate` |

---

## 4. 完整产品配置与功能缺口清单（7 项）

| 优先级 | 缺口编号与名称 | 要解决的核心问题 | 落地阶段 |
| :--- | :--- | :--- | :--- |
| **P0** | **G1. `ProjectContext` 隔离盒与 `Bot` 硬权限 / 分层装备** | 消灭 `persona_prompt` 硬编码项目信息；补齐 `write_access = read_only` 硬锁；明确 `Bot` 归属 `project_id` + `Department` 分组；支持按项目/任务动态挂载 `Skill` 与 `MCP` 子集。 | Phase 1 |
| **P0** | **G2. L2 强类型 `AssetPackage` 注册表与脱敏导出** | 统一管理 `flow_blueprint`、`domain_pack`、`role`、`skill`、`mcp_pack`；为本地私有范式沉淀与未来 Flow Markets 提供唯一包规范与导出脱敏门禁。 | Phase 1 |
| **P0** | **G3. `Offices` 全息沙盘（无限画布 + 可收起甘特图 + 浮动窗）与 `Workspace` 审批台解耦** | 按 [`00-vision.md`](00-vision.md) 彻底分离三大工作面：`Offices` 承接「左选项目 + 上无限画布（Desk DAG/Loop + 交付物 + 在线编辑）+ 下可收起甘特图 + Desk 群聊/交付物审阅/设定浮动窗」；`Workspace` 专注 Free Tabs 跨项目审批与配置；全局悬浮 `Master` 机器人图标任意界面可展开/收回；`Kanban` 锚定成本与 Agent 风险审计。 | Phase 2–3 |
| **P0** | **G4. `Master` 结构化建项与编组确认闭环** | 让 `Master` 通过标准 Host/MCP 工具盘点资产与在岗 `Bot`，输出结构化提案卡片供老板一键确认，告别手工逐项填表配置团队。 | Phase 2 |
| **P1** | **G5. `DeskStage` 宏观泳道与多 `Bot` 并发编排咬合** | 打通 Dimo 既有 `Workflow`（DAG + `UserGate`）与 `GroupSpace`（群聊），实现阶段间刚性门禁、阶段内多 `Bot` 并发认领与自动独立 `Workspace`（Worktree）。 | Phase 2 |
| **P1** | **G6. `UsageLedger` 资源与成本消耗账本** | 将 Dimo 现有 `conversation_usage_snapshots` 按 `Project → DeskStage → WorkItem → Bot → Agent` 聚合成透明账本（Token、额度占比、耗时、切备次数）。 | Phase 2–3 |
| **P1** | **G7. `EngineProfile` 算力档位路由与结案双通道复盘** | 实现逻辑档位与本机多 CLI/API 账号的解耦映射（含时段主备与额度切备），以及结案后“私密留项目 / 通用脱敏回流 L2”的 `UserGate` 闭环。 | Phase 3 |

---

## 5. 明确不做什么（Non-Goals）

1. **不推倒重写 `@xyflow/react` 画布内核与 `GroupSpace` 群聊内核**：而是收口入口定位——在 `I5` 移除 `Workspace` 顶栏竞争性的画布切换开关（让 `Workspace` 专注 Free Tabs），把无限画布统一收敛至 `Offices` 上半区承载工作流拓扑与在线编排，并把 `GroupSpace` 复用挂载至 `Offices` 的 `Desk` 浮动工作窗。
2. **不重写 Dimo 核心执行底座**：严格复用既有 `crates/agents`（含已扩展的 `local_cli` / `api_advisor`）、`crates/conversations` SQLite 单权威投影、`crates/workflows` 与 `GroupSpace` 记忆存储。
3. **不做无人工闸门的“全自动自我进化”**：任何从项目复盘回流到 L2 市场/通用模板的改动，必须经过脱敏扫描与人类 `UserGate` 显式批准。
4. **不引入全局跨项目有状态员工进程**：跨项目复用只通过 L2 静态 `Role` / `Skill` 实现，禁止把携带项目 A 记忆的运行态 `Bot` 直接拉入项目 B。
5. **不强行兼容 n8n JSON 当作 Agent 流程范式**：如确需外部 SaaS 触发，仅通过既有 Pulse Webhook 接入。
