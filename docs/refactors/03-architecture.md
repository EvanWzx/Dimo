# 03 — 系统架构设计与平滑演进蓝图（AI Firm OS on Dimo）

> **目标态声明**：本文档描述基于 Dimo 既有单接缝宿主架构演进至 AI Firm OS 的目标态系统架构（当前生效基线为 [`docs/architecture.md`](../architecture.md) 与 `crates/` / `frontend/` 现有源码）。所有术语与标识符严格遵守 [`02-domain-design.md`](02-domain-design.md)。

---

## 1. 架构全景图（用户场景左列闭环）

> 图中最左侧 `U1..U10` 与 [`00-vision.md`](00-vision.md) 第 5 节及 [`01-requirements.md`](01-requirements.md) 第 3 节编号严格一一对应。

```mermaid
flowchart LR
  subgraph U["用户使用场景 (人工触点 U1..U10)"]
    U1["U1 Agent / 隔离队列 / EngineProfile\n与 L2 AssetPackage 配置"]
    U2["U2 任意界面唤起/收回悬浮 Master\n对话建项目组队或随时提问"]
    U3["U3 Workspace 左栏审阅队列\n并一键跳 Offices 看上下文"]
    U4["U4 Offices 左选项目巡检全息沙盘\n上无限画布 + 下可收起甘特图"]
    U5["U5 点击 Desk 弹多 Bot 群聊浮窗\n问 Master 或 @Bot 实时干预"]
    U6["U6 审阅台逐处审阅交付物\n联动 Master 查证后拍板"]
    U7["U7 画布在线编辑工作流 / 增删 Bot\n与就地轻量浮动设定窗"]
    U8["U8 Kanban 审计跨项目成本\n与 Agent 使用风险"]
    U9["U9 结案双通道复盘\n私密留项目 / 脱敏审批回流 L2"]
    U10["U10 带批注打回 Desk / Bot\n完善或重做"]
  end

  subgraph L4["L4 三大工作面 + 全局悬浮 Master (Frontend)"]
    WorkspaceUI["Workspace (面向人 · 纯 Free Tabs)\n左栏审阅队列 + 审阅台 / 配置 Tabs / 代码与终端"]
    OfficesUI["Offices (面向公司管理 · 按项目)\n左项目导航 | 上无限画布(DAG+Loop) | 下可收起甘特图\n可缩小/收起浮动窗 (Desk群聊 / 交付物审阅 / 轻量设定)"]
    MasterOrb["全局悬浮 Master (任意界面可拖拽图标)\n沿用 MemberBotAvatar / 自定义 Logo\n点击展开聊天窗 / 再点收回 / 接收页面上下文"]
    KanbanUI["Kanban (面向成本与风险审计)\nUsageLedger 成本审计 / Agent 风险审计"]
  end

  subgraph L23["L2 资产域 + L3 项目运行编排域 (Rust Host)"]
    AssetReg["AssetRegistry 资产注册表\nFlowBlueprint / DomainPack / Role\nSkill / mcp_pack + ExportSanitizer"]
    OpsSvc["OperationsDesk 编排服务\nProjectContext 隔离盒 / Work / DeskStage\nWorkItem / TalkWorkLink / UsageLedger"]
    CtxAsm["5-Layer Context Assembler\nRole + Desk + Skills + ProjectContext + Memory"]
    MasterTools["Master (is_supervisor=1) MCP 工具面\n提案确认卡 / 一键建项 / 交付物只读溯源"]
  end

  subgraph L1["L1 执行与持久底座 (复用 Dimo 内核)"]
    Router["隔离任务队列 + EngineProfile 路由\n分时段主备 / 额度切备 / read_only 门禁"]
    CoreExec["Dimo 现有核心底座\ncrates/agents + crates/conversations\ncrates/workflows + UserGate + Workspace"]
    Store["SQLite 单权威 + 隔离存储\nWritePool(1) / ReadPool(4)\nspaces/MEMORY.md + Collection"]
  end

  U1 --> WorkspaceUI
  U2 --> MasterOrb
  U3 --> WorkspaceUI
  U4 --> OfficesUI
  U5 --> OfficesUI
  U6 --> OfficesUI
  U6 --> WorkspaceUI
  U7 --> OfficesUI
  U8 --> KanbanUI
  U9 --> WorkspaceUI
  U10 --> WorkspaceUI
  U10 --> OfficesUI
  U9 --> OfficesUI

  WorkspaceUI -. "单据跳转项目上下文" .-> OfficesUI
  OfficesUI -. "带 Desk / 交付物上下文提问" .-> MasterOrb
  WorkspaceUI -. "带单据上下文提问" .-> MasterOrb
  WorkspaceUI --> AssetReg
  WorkspaceUI --> Router
  WorkspaceUI --> OpsSvc
  OfficesUI --> OpsSvc
  OfficesUI --> CoreExec
  MasterOrb --> MasterTools
  MasterOrb --> OpsSvc
  KanbanUI --> Router
  KanbanUI --> OpsSvc

  MasterTools --> AssetReg
  MasterTools --> OpsSvc
  OpsSvc --> CtxAsm
  OpsSvc --> CoreExec
  AssetReg --> CtxAsm
  CtxAsm --> CoreExec
  Router --> CoreExec
  CoreExec --> Store
  OpsSvc --> Store
```

---

## 2. 三大工作面 + 全局悬浮 `Master` 架构边界

完整产品心智模型见 [`00-vision.md`](00-vision.md)，前端架构严格遵循「**三工作面解耦 + 单组件双容器 + 全局悬浮管家**」：

### 2.1 `Offices`（办公室 · 面向公司管理）
1. **左侧多项目导航栏（方案 A + 生命周期管理）**：按项目切换右侧公司沙盘，展示各项目待审批与运行状态角标；支持右键 **复制项目**（仅复制流程拓扑与 Layer 1–3 装备，绝不复制历史 `Work` 与 Layer 5 记忆）、**归档项目**（移入底部可折叠 **「归档库」**，通过独立 `projects.archived_at` 持久化，随时可右键恢复使用）与 **删除项目**（二次确认，不删本地磁盘代码目录）；
2. **右上弹性分区 — 无限画布（`@xyflow/react`）**：作为无限画布的唯一主承载面，展示 `DeskStage` 节点（含组内 `Bot`）、交付物节点（文件夹/报告/Diff/审批状态）、从左到右流水线边与反馈 Loop 边，支持在线编辑流程与新建/拉入 `Bot`；
3. **右下弹性分区 — 多工作行级甘特图**：按 **`Work`**（`works` 表，如「公司 A 量化分析」「公司 B 量化分析」）分行展示规划子任务（`WorkItem`）、负责 `Bot`、队列/执行/待审批状态，上下分屏支持拖拽调比例及一键收起/展开；
4. **浮动窗口容器（`OfficeFloatingWindowHost`）**：点击 Desk 节点打开多 `Bot` **`Talk`** 群聊窗（复用 `GroupSpace`）、点击交付物打开审阅台（`I8` 起，`I6` 现状为审阅窗）、点设定打开 Bot/Agent/Skill/MCP 轻量浮窗——所有浮窗均支持打开、拖拽、缩小（最小化停靠底条）与收起。

### 2.2 `Workspace`（工作区 · 面向人）
- 专注 **Free Tabs（Dockview 自由标签）**，收回旧顶栏竞争性的无限画布模式开关；
- 提供跨全部项目的 **左栏「审阅队列」+ Free Tab「审阅台」**（契约见 [`06-review-studio.md`](06-review-studio.md)）（支持点击任意单子一键跳转至 `Offices` 对应项目并高亮所属 Desk 与甘特行），并通过左侧配置区以 Free Tabs 形态复用同一套 `Agent / Bot / Skill / MCP / AssetPackage` 设定组件。

### 2.3 `Kanban`（看板 · 面向成本与风险审计）与全局悬浮 `Master`
- **`Kanban`**：保持独立，暂保留 `Usage` 与 `Pulse`，后续演进为跨项目成本审计与 Agent 权限/切备风险审计台；
- **全局悬浮 `Master`**：任意界面均可拖拽悬浮的机器人图标（沿用现有 `MemberBotAvatar` / `MemberBotAvatarConfig` 自定义机器人图标与 `resolveAppLogo` 回退能力），点击展开聊天窗、再点收回；可接收当前项目/Desk/交付物上下文，并经只读溯源工具后台调阅产出记录后回答老板。

### 2.4 `I5`–`I6` 核心接口与前端承载契约（已落地封板）

`I5`（全息分屏 + `Workspace` 收口）与 `I6`（全局悬浮 `Master` + 浮动窗口系统）已封板，以下接口契约已落地，后续迭代（`I7`–`I11`）直接复用、不得返工：

1. **`I5` 拓扑、`Work`、甘特与 `Project` 生命周期单接缝命令（注册在 `crates/application` → `shared/hostCommands.ts`）**：
   - `ops_desk.topology.get`（输入 `{ project_id }`）：一次返回 `OfficeTopologySnapshot` = `{ project_id, flow_blueprint_ref, stages: DeskStageSummary[], edges: DeskStageEdge[], works: WorkGanttRow[] }`；
     - `DeskStageSummary` 含 `id, stage_key, name, status (DeskStageStatus), group_space_id, member_ids, position: { x, y }, exit_contract, pending_artifact_count`；
     - `DeskStageEdge` 含 `id, source_stage_key, target_stage_key, edge_kind: 'flow' | 'loop', deliverable_label, requires_approval`（`I9` 画布编辑器直接复用同一边模型）；
     - `WorkGanttRow` 代表老板发起的一整项业务工作 **`Work`**（如「公司 A 量化分析」「公司 B 量化分析」），含 `id, title, status (WorkStatus), created_at` 及该项目下按 `desk_stage_id` 归组的 `WorkItem` 子任务甘特条（`planned_start_at / planned_end_at / started_at / completed_at`、认领 `Bot`、审批状态与交付物角标）；
   - `ops_desk.work.create`（输入 `{ project_id, title, flow_blueprint_ref? }`）：从已登记 `FlowBlueprint`（或默认 3-Desk 拓扑）幂等初始化项目 `desk_stages` 并新建一条 **`works`** 记录与初始 `work_items` 子任务；既支持在 `Offices` 点 **`+ 新建工作`**（弹窗可选择目标 `Project`）手动建，也供 `I6/I9` 全局 `Master` 在 `Talk` 中代建；
   - `project.archive` / `project.restore` / `project.duplicate`：支持左侧 `Project` 右键归档至折叠归档库（独立 `projects.archived_at` 列）、随时恢复、以及事务性复制项目（只带流程与 Layer 1–3 装备，绝不复制旧 `works` 与 Layer 5 记忆）；
   - **`Offices` 弹性上下分屏状态**：提供 `splitRatio`（默认 `0.55`，支持拖拽分割条在 `0.25..0.80` 调节）与 `paneMode: 'split' | 'canvas_only' | 'gantt_only'`（一键收起甘特、收起画布或恢复双屏），并维护 `selectedStageKey` / `selectedWorkId` 双向联动高亮；
   - **`Workspace` 收口（`I5` 同期完成）**：在 `frontend/src/components/layout/Toolbar.tsx` 的 `WorkspaceLayoutToggles` 中移除顶栏「自由标签 / 无限画布」切换按钮并锁定 `Workspace` 舞台模式为 `tabs`（Free Tabs），**严禁删除 `@xyflow/react` 依赖与既有画布基础能力**，以便 `Offices` 上半区稳定复用。
2. **`I6` 全局悬浮 `Master` 与 `OfficeFloatingWindowHost` 契约**：
   - **全局悬浮 `Master`（`FloatingMasterWidget`）**：挂载于应用根布局层（`Workspace` / `Offices` / `Kanban` 切换时不卸载、不丢失对话）；图标优先渲染 `Master`（`is_supervisor = true`）的 `MemberBotAvatar`（复用 `frontend/src/features/collaboration/MemberBotAvatar.tsx` 自定义机器人头像/配色/配件配置，无配置时回退 `frontend/src/lib/appIcon.ts -> resolveAppLogo`）；支持任意坐标拖拽（自动吸附视口安全边界并持久化至本地偏好），点击图标展开聊天浮窗、再点图标或收起按钮收回；
   - **统一上下文锚点（`MasterContextAnchor`）**：支持从任意工作面注入 `{ kind: 'project' | 'desk' | 'deliverable' | 'work_item', project_id, ref_id, title }`，聊天窗顶部显示当前上下文芯片（可一键清除），并作为结构化上下文随消息传给 `Master`；
   - **交付物后台只读溯源**：同一只读查询经两种方式暴露——Host 命令 `ops_desk.artifact.provenance`（注册于 `crates/application` → `shared/hostCommands.ts`）与 MCP 工具 `ops_inspect_artifact_provenance`（`crates/dimo-mcp` 暴露、`crates/delegation/src/host_features.rs` 分发）——按 `artifact_id` + `project_id` 校验项目边界后，返回该交付物关联的 `WorkItem`、对应 `Desk` 群聊近期摘要及产出 `Bot` 会话轨迹片段，供 `Master` 有据可查地回答老板提问；
   - **`OfficeFloatingWindowHost`（单组件双容器）**：在 `Offices` 视口内维护窗口列表 `{ id, kind: 'desk_chat' | 'deliverable_review' | 'config_panel', title, targetId, bounds, minimized, zIndex }`，支持拖拽、置顶、最小化至底部停靠条与关闭；窗口内部零重复实现，分别直接挂载既有 `GroupSpace` 群聊组件、审阅台内容组件（见 [`06-review-studio.md`](06-review-studio.md)）与 `I2/I3` 的 `Bot / Agent / Skill / MCP` 设定组件。
3. **Desk 群空间与浮层边界的持久约束（后续迭代同样遵守）**：
   - `desk_stages.group_space_id` 必须真实创建 `GroupSpace` 后回填，严禁伪造 UUID；Desk 群空间锚定该项目的 canonical root workspace（`use_worktree=false`），创建/打开时强校验 `desk_stage.project_id == workspace.project_id`，并处理 root workspace 归档/删除导致的悬空风险；
   - 浮层（浮动窗口、全局悬浮 `Master` 等覆盖层）根节点必须携带 `data-floating-layer`，否则会被原生 `<webview>` 遮挡；
   - Desk 群聊复用 `WorkspaceCollaborationStagePanel` / `GroupSpace` 边界，严禁复制 `CollaborationSpaceRuntime.tsx` 的内部逻辑；`Master` 创建/解析逻辑需要复用时必须下沉为共享 hook / 工具；
   - 增改 MCP 工具必须同步 orchestration 工具数量断言与其测试（`crates/delegation/src/orchestration/tests.rs`）。

---

## 3. 核心架构不变量与最小内核切口

严格守住 [`AGENTS.md`](../../AGENTS.md) 确立的四条 Dimo 架构不变量：
- **Single-Seam Rust Host**：新增命令（`ops_desk.*`（含 `ops_desk.work_item.*`）、`asset.*`、`engine_profile.*`、`ledger.*`，以及经 `collaboration_call` 承载的 `collaboration.projectContext.*` 方法面）全部注册进 `HostCommandRegistry`（`crates/application` → `shared/hostCommands.ts`），经 `HostEventBus` 推送，Desktop 与 Headless/Mobile 一致。
- **SQLite Single-Authority 与 `Talk` / `Agent Session` 语义隔离**：人机对话（**`Talk`**）通过 `talk_work_links` 与 **`Work`** 多对多关联，不与执行链死绑；底层 `Agent` 执行事件与时间线继续由 `tasks` / `sessions` / `agent_sessions` 权威维护，`WorkItem` 通过 `work_item_assignments.agent_task_id` 与 `agent_session_id` 向下关联具体某个 `Agent` 的执行会话，绝不复制会话流。
- **Plugin Zero-Privilege**：L2 `AssetPackage` 不引入特权插件后门。

### 仅需动 Dimo 既有内核的 3 处最小外科切口（均已于 `I1`–`I3` 落地封板）

1. **切口 1：`WriteAccess::ReadOnly` 硬权限锁（✅ 已落地 `I1`）**
   - 已演进 `collaboration_members.write_access` 的 SQLite `CHECK` 约束为 `('read_only', 'write_isolated', 'write_serialized')`；
   - 运行时在会话启动与工具边界强制执行：`read_only` 禁止分配写 Worktree、锁定只读 `api_advisor` 或 ACP `ask/plan` 模式，并在 MCP 注入层过滤非只读工具。
2. **切口 2：5 层确定性上下文装配器（✅ 已落地 `I2`，`I3` 补齐 `DomainPack` L0/L1 渐进披露）**
   - 已升级 `crates/conversations/src/collaboration/prompt.rs`，以物理分源的 5 层确定性装配取代单段混写（预留 `desk_context: Option<&DeskStageContext>` 供 `I6` 直接填值）。
3. **切口 3：按 `Bot` 与 `work_item_assignments` 透传 `Skill` / `MCP` 子集（✅ `Bot` 常驻装备已落地 `I2`，任务级覆盖已在 `I4` 表预留）**
   - 会话创建与热刷新时，按当前 `Bot` 常驻装备 ∪ 本次任务临时装备解析 `Skill` 与 `MCP` 白名单并注入该 `Conversation`。

---

## 4. 运行时 5 层上下文装配与项目隔离机制（装配器与脱敏门禁已落地 `I2`–`I3`）

### 4.1 确定性上下文装配管道（5-Layer Context Assembler）

每次 `Bot` 在某个 `DeskStage` / `WorkItem` 中启动或冷恢复底层 `Conversation` 时，Host 按固定顺序拼装上下文，**各层物理分源存储**：

| 装配顺序 | 层级来源 | 物理出处 | 是否随 L2 模板导出 |
| :--- | :--- | :--- | :--- |
| **Layer 1** | **岗位原型指令（`Role`）** | `collaboration_roles` / `asset_packages (kind='role')` | **是**（纯通用方法论与职责视角） |
| **Layer 2** | **阶段流程纪律（`DeskStage` / `FlowBlueprint`）** | `flow_blueprint` 当前阶段定义（交接契约、门禁条件） | **是** |
| **Layer 3** | **动态挂载装备（`Skill` & `MCP`）** | `Bot` 常驻装备 ∪ `work_item_assignments` 临时装备（含 `DomainPack`） | **仅导出资产引用 ID** |
| **Layer 4** | **项目私有上下文（`ProjectContext`）** | `project_contexts`（本项目代码仓路径、必读 `AGENTS.md` / `docs/arch/` 指针、私有红线） | **严禁导出（物理剥离）** |
| **Layer 5** | **项目动态记忆（`GroupSpace` Memory）** | 本项目隔离的 `~/.dimo/spaces/<space_id>/MEMORY.md`、`topics/`、`Collection` | **严禁导出（物理隔离）** |

### 4.2 导出脱敏门禁（`ExportSanitizer`）与结案双通道复盘（对应 `U9`）

- **导出保护**：从现有 `Project` 导出 `FlowBlueprint` / `DomainPack` / `Role` 时，**仅读取 Layer 1–3**，并强制经过静态扫描——检测到本机绝对路径（`/mnt/d/`、`/home/`、`C:\`）、具体仓库名、未脱敏业务专有名词或密钥模式（复用 `member_memory::contains_secret_or_credential`）即阻断导出。
- **双通道复盘（Promote with `UserGate`，目标态 `I11`）**：
  - `project_private`：本项目私有经验 → 确认后写入本项目 `ProjectContext` 或 `GroupSpace` `topics/*.md`；
  - `market_candidate`：通用工程纪律或岗位检查项改进 → 自动脱敏生成 L2 `AssetPackage` Diff 提案 → 挂起至 `OperationsDesk` 的 `pending_approval`（`UserGate`）→ 老板批准后递增 SemVer 写入本地 L2 资产库。

---

## 5. 数据模型与 SQLite 演进设计（现状与目标态对照）

最大限度复用既有表（`projects`、`collaboration_roles`、`collaboration_members`、`collaboration_spaces`、`workflow_runs`、`conversation_usage_snapshots`），仅增量新增确有必要的新表：

| 表名 | 状态与归属层 | 核心字段与职责 |
| :--- | :--- | :--- |
| `engine_profiles` | **目标态新增（`I10` · L1）** | `id`, `name`, `tier`, `routing_policy_json`（时段主备链、并发上限、额度切备、回退 `api_advisor`）, `default_write_access` |
| `asset_packages` | **已落地（`I3` · L2）** | `id`（四段式资产 ID）, `kind`（`AssetKind`）, `namespace`, `slug`, `version`, `source_uri`, `manifest_json`, `enabled`, `digest` |
| `project_contexts` | **已落地（`I2` · L3）** | `project_id`（PK → `projects.id`）, `flow_blueprint_ref`, `mounted_domain_packs_json`, `constitution_paths_json`, `private_rules_md`, `isolated_memory_root` |
| `collaboration_members` | **已演进（`I1`–`I3` · L3 `Bot`）** | 保留既有列；已扩展 `project_id`（`Master` 即 `is_supervisor=1` 时可空）, `department`（`Department`）, `engine_profile_id`, `mounted_skills_json`, `mounted_mcps_json`, `mounted_domain_packs_json`, `memory_enabled`；`write_access` 已放开 `read_only` |
| `works` / `desk_stages` / `talk_work_links` | **已落地（`I5` · L3/L4）** | `works` 记录每项顶层业务工作（`id`, `project_id`, `title`, `flow_blueprint_ref`, `created_at`, `updated_at`）；`desk_stages` 记录工作组拓扑（`id`, `project_id`, `stage_key`, `name`, `status`, `group_space_id`, `edges_json`, `position_json`, `exit_contract_json`）；`talk_work_links` 预留 `Talk`（人机对话）↔ `Work` 多对多讨论关联 |
| `projects` | **已演进（`I5` · L3）** | 保留既有列；新增可空 `archived_at TEXT` 支撑 `Offices` 左侧项目归档与归档库随时恢复（与内部 `hidden` 物理隔离） |
| `work_items` | **已落地（`I4`–`I5`）** | `id`, `project_id`, `work_id`, `desk_stage_id`, `title`, `summary`, `status`（`WorkItemStatus`）, `legacy_session_id`, `approval_note`, `created_by`, `planned_start_at`, `planned_end_at`, `started_at`, `completed_at`, `created_at`, `updated_at` |
| `work_item_assignments` | **已落地（`I4`–`I5`）** | `id`, `work_item_id`, `member_id`（→ `collaboration_members.id`）, `agent_task_id`（→ 底层 `tasks.id`）, `agent_session_id`（→ 具体 `Agent` 执行 `Session`）, `workspace_id`（独立 Worktree）, `override_skills_json`, `override_mcps_json`, `write_access`, `claim_state`（`I10` 扩展队列排队态） |
| `work_item_artifacts` | **已落地（`I4` · L4 关联表）** | `id`, `work_item_id`, `desk_stage_id`, `source_kind`（`artifact` / `collection` / `diff` / `file`）, `title`, `relative_path`, `source_member_id`, `approval_state` |
| `review_annotations` / `review_submissions` / `review_file_snapshots` | **目标态新增（`I8` · L4 审阅）** | 批注（锚点 `anchor_json`、`state`、`submission_id`）、每轮审阅决策账本（`decision`、`rework_mode`、`target_kind`、`payload_markdown`、投递状态）、应用侧内容寻址文件快照；字段与约束见 [`06-review-studio.md`](06-review-studio.md) §9，不 ALTER 既有表 |
| `usage_ledger_entries` | **目标态新增（`I10` · L4 审计）** | `id`, `project_id`, `work_id`, `desk_stage_id`, `work_item_id`, `member_id`, `agent_session_id`, `agent_kind`, `model_id`, `input_tokens`, `output_tokens`, `cached_tokens`, `duration_ms`, `failover_count`, `recorded_at` |

---

## 6. L2 `AssetPackage` 目录规范骨架（已落地 `I3`，`assets/firm-packages/`）

```text
<asset-root>/
├── flow-blueprints/multi-model-dev/
│   ├── asset.json          # 声明 DeskStage 拓扑、Role 槽位引用、出口契约与 UserGate
│   └── workflow.dimo-workflow.json
├── domain-packs/quant-risk-guard/
│   ├── asset.json          # 声明追加 Role 槽位、领域 Skill 引用、只读 MCP 标签与校验清单
│   └── skills/
├── roles/independent-reviewer/
│   ├── asset.json          # 声明 department、write_access='read_only'、所需 engine_profile tier
│   └── persona.md          # 纯通用岗位方法论（严禁出现项目名与绝对路径）
├── skills/
└── mcp-packs/
```

**强约束**：`asset.json` 中只允许出现逻辑引用（`engine_tier`、`role_ref`、`mcp_tags`），严禁出现本机路径、API Key 或项目仓库名。

---

## 7. 分阶段平滑演进路线与验收门禁

每阶段独立可验证，且全程保持现有 `Canvas`（无限画板）与 `GroupSpace` 可用：

### Phase 1 — 领域隔离基石（对应缺口 G1、G2）（已封板 `I1`–`I3`）
- **改动范围**：
  1. SQLx migration 落地 `write_access = 'read_only'`、`project_contexts`、`asset_packages` 及 `collaboration_members` 的 `project_id / department / mounted_*` 字段；
  2. 实现 `crates/conversations` 5 层确定性上下文装配器与 `read_only` 权限拦截；
  3. 落地最小 `AssetRegistry`（读取本地目录 + `ExportSanitizer`）；
  4. 将本机 `quant-analysis` 现有 4 个 `Bot` 迁移为首个样板：`FlowBlueprint` + `DomainPack` + `quant-analysis ProjectContext`。
- **验收门禁**：`read_only` `Bot` 无法触发文件写工具；导出 `FlowBlueprint` 零泄漏 `quant-analysis` 路径与红线；新开第二个 `Project` 可复用同一模板实例化且记忆完全隔离。

### Phase 2 — `Offices` 全息沙盘、全局悬浮 `Master` 与 `Workspace` 审批台闭环（对应缺口 G3、G4、G5）
- **改动范围**：
  1. `I4`（已封板）：落地 `work_items`、`work_item_assignments`、`work_item_artifacts`、独立 `Offices` 顶栏一级入口与纯净 `Kanban`；
  2. `I5`（已封板）：落地并对齐 `works / desk_stages / talk_work_links` 与 `projects.archived_at`、`work_item_assignments.{agent_task_id, agent_session_id}`，升级 `Offices` 为「左项目导航（支持右键复制/归档库/删除）+ 右上无限画布 + 右下可调/可收起 `Work` 甘特图（`+ 新建工作` 支持选项目）」，并同步将 `Workspace` 收口为纯粹 Free Tabs（移除旧画布模式切换冲突）；
  3. `I6`（已封板）：落地全局可拖拽悬浮 `Master` 机器人图标与展开/收回聊天窗（沿用自定义 Logo），以及 `Offices` 统一浮动窗口容器（Desk 群聊窗 + 交付物审阅与 `Master` 后台查证联动 + 就地 Bot/Agent/Skill/MCP 轻量设定浮窗）；
  4. `I7`–`I8`：在 `Workspace` 落地跨项目待审批与待归档工作台（`I7` 提供跨项目聚合与一键跳去 `Offices` 看项目上下文，代码已提交 `6fdbf65`、与 `I8` 合并验收；`I8` 将卡片形态重做为「左栏审阅队列 + 审阅台」，支持逐处 diff / 图片圈选批注、右键问 `Master`、打回 `Desk` / `Bot` 完善或重做，契约见 [`06-review-studio.md`](06-review-studio.md)）；
  5. `I9`：在 `Offices` 无限画布开放工作流在线编辑、新建/拉入 `Bot` 与 `Master` 结构化提案建项。
- **验收门禁**：老板在 `Workspace` 审单缺上下文一键跳 `Offices`，在 `Offices` 看清画布拓扑与甘特排期，随时点悬浮 `Master` 查证证据并拍板，点 Desk 进群 `@Bot` 干预。

### Phase 3 — 隔离任务队列、算力路由、`Kanban` 审计台与市场复盘闭环（对应缺口 G6、G7）
- **改动范围**：
  1. `I10`：落地 `usage_ledger_entries`、`engine_profiles`（分时段主备 + 额度切备）与 Host 侧 **Agent/Bot 串并行隔离任务队列调度**；将 `Kanban` 升级为跨项目成本审计与 Agent 使用风险审计台；
  2. `I11`：落地结案双通道复盘节点与 `UserGate` 脱敏回流（`project_private` vs `market_candidate`），打通本地私有库到 Flow Markets 的导出发布。
- **验收门禁**：受限引擎下多 Bot 有序隔离排队不互相踩踏；主用撞额度自动切备并记入成本与风险审计；复盘回流经脱敏扫描与人工审批后递增 SemVer 生成新 `AssetPackage`。
