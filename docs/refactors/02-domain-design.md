# 02 — 领域设计与全局命名规范（Ubiquitous Language & Naming Contract）

> **强制约束声明**：本文件是本轮重构的**唯一命名与领域边界宪法**。遵循**「能复用且无歧义的 Dimo 既有术语一律复用，只在真正存在语义冲突或概念空白时才引入新词」**原则。任何 AI 编程助手或开发者在 Rust、SQLite、TypeScript、Host Command、MCP Tool、资产包 Schema 或前端文案中，必须严格遵守本表，严禁另起同义词。
>
> **状态说明**：第 2 节为**直接复用的 Dimo 既有术语**（权威定义在 [`CONTEXT.md`](../../CONTEXT.md)）；第 3 节为**本轮重构确需新增的目标态术语**（尚未全部落地代码，当前生效实现以源码为准）。

---

## 1. 命名治理五条铁律

1. **复用优先原则（Reuse Before Minting）**：凡 [`CONTEXT.md`](../../CONTEXT.md) 与现有表/代码中已有清晰、无歧义的术语（如 `Agent`、`Bot`/`member`、`Master`、`Role`、`Skill`、`Project`、`Workspace`、`Conversation`、`GroupSpace`、`Workflow`、`UserGate`、`Artifact`、`Collection`、`Canvas`、`WriteAccess`），**一律原样复用，严禁另造包装新词**。
2. **一概念一名词（Zero Synonym Drift）**：同一业务概念跨后端 Struct、数据库表/列、前端 TypeScript 类型、MCP 参数与 UI 文案保持唯一映射；严禁后端写 `member`、中间层写 `worker`、前端写 `staff`、文案写 `Agent`。
3. **Rust 是跨端类型唯一真相源**：跨端 DTO 与枚举统一在 Rust 中以 `#[derive(TS)]` 定义并通过 `pnpm run generate-types` 生成到 `shared/types.ts`，前端严禁手写重复 `interface` 或私自声明状态字符串联合类型。
4. **枚举值全链路小写 `snake_case`**：SQLite `CHECK`、Rust `#[serde(rename_all = "snake_case")]`、JSON 资产包、API payload 必须逐字一致。
5. **只在存在硬歧义处设新边界**：
   - `Agent`（算力引擎）≠ `Role`（静态岗位原型）≠ `Bot`（项目内在岗实例）≠ `Conversation`（底层对话会话）；
   - `Project`（业务项目隔离战区）≠ `Workspace`（Git Worktree 目录）≠ `WorkItem`（老板总控台任务单）。

---

## 2. 直接复用的 Dimo 既有权威术语（严禁造新词替代）

以下术语直接沿用 [`CONTEXT.md`](../../CONTEXT.md) 与现有表结构，仅在必要处做增量字段演进：

| 权威术语（复用） | 中文 UI 文案 | 代码 / SQLite 权威出处 | 本轮重构中的角色与增量演进 | 严禁另造的冗余别名 |
| :--- | :--- | :--- | :--- | :--- |
| **`Agent`**（`AgentKind` / `AgentProfile`） | Agent | `crates/agents`、`agent_user_definition`、`agent_membership` | **L1 原始算力引擎**（CLI/ACP 与只读 `api_advisor`） | `AgentEngine`, `Employee`, `Worker`, `Staff` |
| **`Role`** | 岗位原型 / 角色 | 复用现有 `collaboration_roles`（可被 L2 资产包引用） | **可复用的静态岗位模板（Class）**：职能、通用人设、权限上限、算力档位需求 | `RoleBlueprint`, `BotTemplate`, `StaffProfile`, `PersonaPreset` |
| **`Bot`**（代码标识 `member`） | 助手 / Bot | 演进现有 `collaboration_members`（扩展 `project_id`, `department`, `engine_profile_id`, 挂载装备） | **L3 项目内在岗运行实例（Instance）**，归属特定 `Project` | `ProjectBot`, `GlobalStaff`, `VirtualEmployee`, `Teammate` |
| **`Master`** | 总管（Master） | 复用 `collaboration_members (is_supervisor = 1)` | **全局唯一跨项目常驻总管家**，通过全界面可拖拽悬浮机器人图标（沿用自定义 Logo）随时展开/收回对话，负责建项组队、后台查证交付物来源与进度汇报 | `SupervisorBot`, `AdminBot`, `RootBot`, `ManagerAgent` |
| **`WriteAccess`** | 写权限 | 演进 `collaboration_members.write_access` | 扩展现有枚举：新增 `read_only`，保留 `write_isolated`、`write_serialized` | `is_readonly`, `readonly_mode`, `permission_level` |
| **`Skill`** | 技能 | 现有 `SKILL.md` 体系 | 单兵方法论与规则包，可按 `Bot` / 任务动态挂载 | `PromptFile`, `RulePack` |
| **`MCP`** | MCP | 现有 MCP 服务配置 | 外部手脚与只读/读写工具能力 | `ToolPlugin`, `Connector` |
| **`Project`** | 项目 | 复用 `projects` / `project_id` | **经验与数据的最高隔离边界（项目战区）** | 用 `Session` 或 `Workspace` 指代业务项目 |
| **`Workspace`** | 工作区 | 复用 `workspaces`（`use_worktree`） | Git 仓库目录或独立 Worktree 执行隔离单元 | 与 `Project` 混用 |
| **`Conversation` / `Turn`** | 会话 / 回合 | 复用 `conversations` / `conversation_turns` | 单个 `Bot` 执行任务时的底层对话权威 | 与 `WorkItem` 混用 |
| **`GroupSpace` / `BotSpace`** | 群组 / 私聊 | 复用 `collaboration_spaces` | 实时群聊/私聊房间与动态记忆载体（`MEMORY.md` / `topics/`） | `ChatRoom`, `TeamChannel` |
| **`Canvas`** | 无限画板 | 复用 `@xyflow/react` 与现有画布内核 | **`Offices`（办公室）上半区核心流程沙盘**：呈现单线与 Loop 回环的 `Desk` 拓扑、交付物节点与在线流程编辑 | `BotCanvas`, `InfiniteBoard` |
| **`Workflow` / `UserGate`** | 工作流 / 人工审批门 | 复用 `crates/workflows`、`*.dimo-workflow.json` | 底层 DAG 执行引擎与关键节点人类硬审批闸门 | `ApprovalNode`, `StageEngine` |
| **`Artifact` / `Collection`** | 产物 / 群收藏 | 复用 `crates/artifacts`、`collaboration_space_collection_items` | 单个文件产出与空间共享文档目录；总控台直接聚合呈现 | `OutputFile`, `ResultDoc` |
| **`Usage`** | 用量 | 复用 `conversation_usage_snapshots` | 单会话原始 Token 与耗时快照（上层聚合为 `UsageLedger`） | `TokenStats`, `BillingLog` |

---

## 3. 确需新增的目标态术语（按下表逐行登记，填补语义空白或消除歧义）

仅当既有术语**不存在**或**直接复用会产生严重业务歧义**时，引入以下最小新增词表：

| 新增术语（目标态） | 所属层 | 中文 UI 文案 | English UI | Rust / TS 类型名 | SQLite 表 / 字段 | Host Command / MCP 前缀 | 为什么不能复用既有词（引入理由） | 严禁使用的别名 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`EngineProfile`** | L1 | 算力档位 | Engine Profile | `EngineProfile` | `engine_profiles` / `engine_profile_id` | `engine_profile.*` | 既有 `AgentProfile` 是单引擎接入档案、`Model Provider preset` 是单端点凭据，均无法表达「跨引擎分时段主备 + 额度切备路由」 | `ModelGroup`, `AgentPool`, `RouteRule` |
| **`AssetPackage`** | L2 | 资产包 | Asset Package | `AssetPackage` | `asset_packages` / `asset_package_id` | `asset.*` | 既有 `Dimo Plugin Package` 是全信任可执行代码包、`Skill` 仅是单兵指令，缺轻量的声明式 Flow/Domain/Role/Skill/MCP 市场包统一容器 | 笼统把 L2 资产都叫 `Skill` 或 `Template` |
| **`FlowBlueprint`** | L2 | 流程范式 | Flow Blueprint | `FlowBlueprint` | `asset_packages (kind='flow_blueprint')` | `asset.flow.*` | 既有 `WorkflowDefinition` 是已发布的不可变运行 DAG；本词专指含 Desk 拓扑、Role 槽位与门禁的可流通市场范式 | `WorkflowTemplate`, `TeamTemplate`, `PipelinePreset` |
| **`DomainPack`** | L2 | 领域包 | Domain Pack | `DomainPack` | `asset_packages (kind='domain_pack')` | `asset.domain.*` | 既有系统无此概念；专指可叠加在通用流程上的领域增强包（附加 `Role` + 领域 `Skill` + `MCP` 只读标签） | `KnowledgePack`, `BusinessPlugin`, `DomainSkill` |
| **`ProjectContext`** | L3 | 项目专属知识 | Project Context | `ProjectContext` | `project_contexts` / `project_id` | `collaboration_call`（`collaboration.projectContext.*` 方法面） | 既有 `MEMORY.md` 是动态对话记忆、`Workspace` 是代码目录；本词专指开工前静态挂载且导出必剥离的私有红线与知识入口 | `ProjectMemory`, `GlobalPrompt`, `RepoRules` |
| **`Department`** | L3 | 职能分组 | Department | `Department` | `collaboration_members.department` | — | 既有 `Team` 与 `ContactGroup` 在旧协作设置中语意重叠；本词明确表达项目内 `Bot` 的职能分类（产品/架构/研发/审查测试/投研等） | `Team`, `ContactGroup`, `Category` |
| **`DeskStage`** | L3 | 阶段工位（Desk） | Desk Stage | `DeskStage` | `desk_stages` | `ops_desk.topology.*` | 既有 `Workflow` 步骤粒度偏技术节点；本词代表面向业务协作的宏观工位（内部可并发多 `Bot`，出口卡 `UserGate`） | `Lane`, `Phase`, `Column`, `StepGroup` |
| **`Work`** | L3/L4 | 工作（Work） | Work | `Work`, `WorkGanttRow`, `WorkStatus` | `works`（`id`, `project_id`, `title`, `flow_blueprint_ref`），`work_items.work_id` | `ops_desk.work.*` | 既有底层 `tasks` 表是面向单个底层 `Agent` 的原子工作区任务；老板在 `Offices` 发起的一整项业务工作（如「公司 A 量化分析」，甘特图一整行）需独立命名 `Work`，支持手动新建选项目或由 `Master` 在 `Talk` 中代建 | `BusinessRun`, `DeskRun`, `Job`, `PipelineRun` |
| **`Talk`** | L4 | 对话（Talk） | Talk | `Talk`, `TalkWorkLink` | `talk_work_links`（多对多关联 `talk_id` ↔ `work_id`，底层承载复用 `collaboration_spaces` / `collaboration_threads`） | `talk.*` / `collaboration.*` | **专指「老板与 Dimo（`Master` 或 `Desk` 群聊）之间的人机对话」**，与底层具体 `Agent` 的执行 `Session`（`agent_session_id`）彻底物理分离；老板可在多个 `Talk` 里追问同一项 `Work` | 将人机 `Talk` 混称为底层 `Agent Session` |
| **`WorkItem`** & **`Offices`（`OperationsDesk`）** | L4 | 子任务 / 办公室（总控台） | Task (`WorkItem`) / Offices (`OperationsDesk`) | `WorkItem`, `OperationsDesk`, `UsageLedger` | `work_items`（`work_id`, `desk_stage_id`）, `work_item_assignments`（`agent_task_id`, `agent_session_id`, `workspace_id`）, `work_item_artifacts`, `usage_ledger_entries` | `ops_desk.*`, `project.archive / restore / duplicate`, `ledger.*` | 一项 `Work` 拆到各 `Desk` 分派给 `Bot` 认领与交付的具体子任务；执行时向下关联底层 `tasks`（`agent_task_id`）与具体 `Agent` 执行会话（`agent_session_id`），绝不混挂到人机 `Talk` 上 | `Ticket`, `BossBoard`, `KanbanSession`, `TodoItem`, `ResourceLedger` |
| **`ReviewAnnotation`** | L4 | 审阅批注 | Review Annotation | `ReviewAnnotation`, `ReviewAnnotationAnchorKind`, `ReviewAnnotationState`, `ReviewShape`, `ReviewSide` | `review_annotations`（`work_item_id`, `artifact_id`, `review_round`, `anchor_kind`, `anchor_json`, `body`, `state`, `submission_id`） | `ops_desk.review_annotation.*` | 既有前端 `ReviewComment`（`contexts/ReviewProvider.tsx`）仅是内存态的代码行评论，承载不了持久化、图片区域锚点与多轮审阅；本词专指老板在审阅台对交付物某处（文本行区间 / 图片区域 / 整个交付物）写下的、随 `WorkItem` 持久化的批注 | `Feedback`, `Markup`, `ReviewNote`, `Critique` |
| **`ReviewImageRegion`** | L4 | 图片圈选 | Review Image Region | `ReviewImageRegion`, `ReviewImageRegionMutation` | `review_image_regions` 与 `review_image_region_links` | `ops_desk.review.image_region` | 圈选拥有独立 ID、几何和版本，归属于一张图片及一次审阅轮。圈选和笔记通过多对多关系关联 | — |
| **`ReviewSubmission`** | L4 | 审阅提交 | Review Submission | `ReviewSubmission`, `ReviewDecision`, `ReworkMode`, `ReviewTargetKind`, `ReviewAttachmentKind`, `ReviewBaseLabel`, `ReviewFileSnapshot`, `ReviewFileKind` | `review_submissions`（`work_item_id`, `review_round`, `decision`, `rework_mode`, `target_kind`, `target_member_id`, `target_conversation_id`, `instruction`, `payload_markdown`, 投递状态）；同轮文件快照表 `review_file_snapshots` | `ops_desk.review.*` | 既有 `ops_desk.artifact.review` 只改 `approval_state` 与一条留言，不记录「第几轮、发给谁、完善还是重做、发了什么批注」；本词是每一轮审阅决策的不可变账本行 | `Verdict`, `ReviewResult`, `Feedback` |

---

## 4. 核心枚举值硬锁（Exact Enum Contract）

所有枚举在 SQLite、Rust、TypeScript 与 JSON 资产包中**逐字锁定为小写 `snake_case`**：

### 4.1 `AssetKind`（L2 资产包类型，直接复用 `role` / `skill`）
- `flow_blueprint` — L1 通用流程范式
- `domain_pack` — L2 领域增强包
- `role` — 静态岗位原型（与 `Role` 同名复用）
- `skill` — 单兵技能包（与 `Skill` 同名复用）
- `mcp_pack` — MCP 工具与权限标签组

### 4.2 `WriteAccess`（演进既有 `collaboration_members.write_access`）
- `read_only` — **（已落地 `I1`）** 强制只读：禁止写工具与写 Worktree，锁定只读 MCP / `api_advisor` / ACP `ask|plan`
- `write_isolated` — （已生效）独立 Worktree 写入
- `write_serialized` — （已生效）租约串行写入共享工作区

### 4.3 `Department`（项目内 `Bot` 职能分组，已落地 `I2`）
- `management` | `product` | `architecture` | `engineering` | `review_qa` | `research` | `operations` | `custom`

### 4.4 `WorkItemStatus`（`OperationsDesk` 任务与审批状态，已落地 `I4`）

| `WorkItemStatus`（权威） | 中文 UI | English UI | 语义 | 兼容映射自旧 `SessionStatus` |
| :--- | :--- | :--- | :--- | :--- |
| `queued` | 待启动 | Queued | 待认领或等待前置 `DeskStage` 完成 | `todo` |
| `active` | 执行中 | Active | 至少一个 `Bot` 正在执行或协作 | `inprogress` |
| `pending_approval` | 待老板审批 | Pending Approval | 卡在 `UserGate` 或阶段交付审阅，等待老板拍板 | `inreview` |
| `changes_requested` | 已打回修改 | Changes Requested | 老板审阅打回并附纠偏意见 | （新增） |
| `completed` | 已交付 | Completed | 验收通过并归档 | `done` |
| `archived` | 已归档 | Archived | 历史封存 | `archived` |

> **兼容规则**：底层单会话仍保留既有 `SessionStatus`（`todo/inprogress/inreview/done/archived`）以免破坏现有会话列表与历史数据；新建 `OperationsDesk` 看板与审批队列统一消费 `WorkItemStatus`。

### 4.5 `DeskStageStatus`（阶段泳道状态，已落地 `I5`）
- `pending` | `active` | `waiting_gate` | `completed` | `blocked`

### 4.6 `PromotionScope`（结案复盘分流目标，目标态）
- `project_private` — 沉淀至本项目 `ProjectContext` 或 `GroupSpace` 记忆（绝不导出）
- `market_candidate` — 经脱敏扫描生成 L2 `AssetPackage` 更新提案，待 `UserGate` 审批入库

### 4.7 审阅枚举（`I8` 审阅台，目标态）
- `ReviewDecision` — `approve` | `request_changes` | `archive`
- `ReworkMode` — `refine`（在现有成果上完善）| `redo`（推倒重做），仅 `request_changes` 时有值
- `ReviewAnnotationAnchorKind` — `artifact`（整个交付物）| `text_range`（文本行区间）| `image_region`（图片区域）
- `ReviewAnnotationState` — `open` | `resolved` | `sent`（已随某次 `ReviewSubmission` 发出）
- `ReviewTargetKind` — `desk`（`Desk` 群聊全员）| `bot`（指定 `Bot`）| `conversation`（legacy 直投原会话）
- `ReviewBaseLabel` — `last_review`（上一轮快照）| `branch_base`（与 Diffs 面板同一基线）| `empty`（新文件）
- `ReviewFileKind` — `text` | `image` | `binary`
- `ReviewShape` — `rect` | `ellipse` | `freehand` | `arrow`
- `ReviewSide` — `old` | `new`
- `ReviewAttachmentKind` — `overview`（全图标注）| `crop`（区域裁剪）

> **UI 文案登记**：`request_changes` 统一称 **「打回修改」**（沿用既有 `workItemMeta.ts` 文案，严禁使用「发回修改」）；`approve`=批准，`archive`=归档，`refine`=完善，`redo`=重做。

---

## 5. 资产标识与跨层代码命名细则

### 5.1 L2 资产包规范 ID
```text
<namespace>/<asset_kind>/<slug>@<semver>
```
合法示例：`local/flow_blueprint/multi-model-dev@1.0.0`、`local/domain_pack/quant-risk-guard@1.0.0`、`local/role/independent-reviewer@1.0.0`。

### 5.2 各技术层格式锁

| 技术层 | 格式规则 | 正例 | 反例（禁止） |
| :--- | :--- | :--- | :--- |
| **SQLite** | 全小写 `snake_case`，复数表名，外键 `<singular>_id` | `work_items`, `member_id`, `write_access` | `WorkItem`, `botId`, `isReadOnly` |
| **Rust** | 模块 `snake_case`，类型 `PascalCase`，跨端 DTO 必带 `#[derive(TS)]` | `struct WorkItem`, `enum WriteAccess`, `mod operations_desk` | 同模块混用 `Ticket` 与 `WorkItem` |
| **TypeScript** | 类型消费 `shared/types.ts`，组件 `PascalCase`，Hook `use<Domain><Action>` | `OperationsDeskPage.tsx`, `useWorkItems.ts`, `WorkItemStatus` | `BossBoard.tsx`, 手写重复 enum |
| **Host Command** | `<domain>.<entity>.<verb>` 全小写点分 | `ops_desk.work_item.transition`, `asset.package.export` | `approveSession`, `exportTemplate` |
| **MCP Tool** | 全小写 `snake_case`，与 `Dimo-superagent-mcp` 风格一致 | `ops_list_work_items`, `project_instantiate`, `manage_bot` | `createTeamBot`, `deployAgent` |

---

## 6. AI 代码与文档评审命名自检清单（合并前必查）

1. 能复用 `CONTEXT.md` 既有词的地方（`Agent`、`Bot`/`member`、`Master`、`Role`、`Skill`、`Project`、`Workspace`、`Conversation`、`GroupSpace`、`Canvas`、`Artifact`、`Collection`、`Usage`）是否已直接复用、未私造新别名？
2. 是否把 `Agent`（算力引擎）误写成了 `Bot` / `Employee` / `Staff`？
3. 是否把业务项目（`Project`）误写成了 `Session` 或 `Workspace`？
4. 是否把 `FlowBlueprint` 或 `DomainPack` 笼统写成了 `Skill`？
5. 是否严格复用 `write_access = 'read_only'`，未新增 `is_readonly` 布尔字段？
6. `OperationsDesk` 代码是否统一使用 `WorkItem` / `WorkItemStatus` / `UsageLedger`，未混造 `Ticket` / `BossCard` / `ResourceLedger`？
7. 审阅相关代码是否统一使用 `ReviewAnnotation` / `ReviewSubmission` / `ReviewDecision`，未混造 `Feedback` / `Markup` / `ReviewNote` / `Critique` / `Verdict`？
