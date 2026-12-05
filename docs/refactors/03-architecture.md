# 03 — 系统架构设计与平滑演进蓝图（AI Firm OS on Dimo）

> **目标态声明**：本文档描述基于 Dimo 既有单接缝宿主架构演进至 AI Firm OS 的目标态系统架构（当前生效基线为 [`docs/architecture.md`](../architecture.md) 与 `crates/` / `frontend/` 现有源码）。所有术语与标识符严格遵守 [`02-domain-design.md`](02-domain-design.md)。

---

## 1. 架构全景图（用户场景左列闭环）

> 图中最左侧 `U1..U7` 与 [`01-requirements.md`](01-requirements.md) 第 3 节及本文契约编号严格一一对应。

```mermaid
flowchart LR
  subgraph U["用户使用场景 (人工触点 U1..U7)"]
    U1["U1 Agent 与 EngineProfile 配置\n(CLI / ACP / api_advisor / 额度路由)"]
    U2["U2 L2 AssetPackage 市场管理\n(FlowBlueprint / DomainPack / Role / Skill / MCP)"]
    U3["U3 Master 对话建项目与组队\n(选范式 + 挂 ProjectContext + 审批确认)"]
    U4["U4 项目内 Bot 盘点与换装\n(Department 分组 / 热加装装备 / 增员)"]
    U5["U5 OperationsDesk 审阅与审批\n(待审批单 / Artifact 合订本 / UsageLedger)"]
    U6["U6 下钻 Canvas 运行现场\n(保留无限画板 / GroupSpace @ 干预 / 排错)"]
    U7["U7 结案双通道复盘回流\n(project_private / market_candidate 审批)"]
  end

  subgraph L4["L4 交互与总控面 (Frontend / Host Command)"]
    OpsDesk["Offices 办公室总控台 (独立顶栏 Tab)\n(工作区 | 办公室 | 看板)\nWorkItem 看板 / 审批队列 / 产出审阅 / UsageLedger"]
    Canvas["Canvas 运行现场 (下钻保留)\n无限画板 / GroupSpace 群聊 / Conversation"]
    ConfigTabs["配置与资产 Tab + Kanban (Usage / Pulse)\nAgent 配置 / AssetPackage / 计量与自动化"]
  end

  subgraph L23["L2 资产域 + L3 项目运行编排域 (Rust Host)"]
    AssetReg["AssetRegistry 资产注册表\nFlowBlueprint / DomainPack / Role\nSkill / mcp_pack + ExportSanitizer"]
    OpsSvc["OperationsDesk 编排服务\nProjectContext 隔离盒 / DeskRun / WorkItem\nAssignment / UsageLedger"]
    CtxAsm["5-Layer Context Assembler\nRole + Desk + Skills + ProjectContext + Memory"]
    MasterTools["Master (is_supervisor=1) MCP 工具面\n提案确认卡 / 一键建项 / 热换装"]
  end

  subgraph L1["L1 执行与持久底座 (复用 Dimo 内核)"]
    Router["EngineProfile 路由器\n分时段主备 / 额度切备 / read_only 门禁"]
    CoreExec["Dimo 现有核心底座\ncrates/agents + crates/conversations\ncrates/workflows + UserGate + Workspace"]
    Store["SQLite 单权威 + 隔离存储\nWritePool(1) / ReadPool(4)\nspaces/MEMORY.md + Collection"]
  end

  U1 --> ConfigTabs
  U2 --> ConfigTabs
  U3 --> OpsDesk
  U4 --> OpsDesk
  U5 --> OpsDesk
  U6 --> Canvas
  U7 --> OpsDesk

  ConfigTabs --> AssetReg
  ConfigTabs --> Router
  OpsDesk --> OpsSvc
  OpsDesk --> MasterTools
  OpsDesk -. "任务卡下钻排错" .-> Canvas
  Canvas --> CoreExec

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

## 2. 三区域清晰分离：`Offices（办公室）` vs `Kanban（看板）` vs `Canvas`

这是前端入口划分的核心边界（对应 `U5` 与 `U6`）：

### 2.1 顶栏一级独立 Tab：`Offices`（办公室总控台，顺位：`工作区 | 办公室 | 看板`）

将 `OperationsDesk` 设为顶栏独立一级 Tab **`Offices`（办公室）**，与代码工作台（`Workspace`）及计量/自动化监控（`Kanban`：`Usage` / `Pulse`）职责彻底解耦，让用户一眼看清“工作流范式下多 Bot 如何分工协作、产生了哪些交付物、何时需要老板介入拍板”：
- **不混入 `Kanban`**：原 `Kanban` 保留其原有的 `计量统计 (Usage)` 与 `自动化任务 (Pulse)` 纯净布局与默认页；
- **内部结构**：`Offices` 挂载 `<KanbanSessionHub presentation="operations_desk" />` 呈现 `OperationsDeskBoard`，以 **`Project` 为作用域、以 `WorkItem`（任务单）为核心对象**，包含 5 个清晰区块：
1. **顶部项目指挥栏**：切换当前 `Project`、显示当前 `DeskStage` 进度条、项目总消耗概览（来自 `UsageLedger`）与“下钻 `Canvas`”入口。
2. **核心主区 — 老板决策与任务看板（支持双视图切换）**：
   - **审批/状态视图（改造旧 4 列）**：按 `WorkItemStatus` 呈现 `queued`（待启动） / `active`（执行中） / **`pending_approval`（待老板审批，高亮置顶）** / `changes_requested`（已打回） / `completed`（已交付）；
   - **Desk 泳道视图**：按当前项目的 `DeskStage`（如 `调研 → 架构圆桌 → 开发实现 → 独立审查`）分列，清晰看到 `UserGate` 卡点。
3. **任务单卡片（`WorkItemCard`）**：每张卡直接聚合展示：
   - 所属 `DeskStage` 与认领该任务的 `Bot` 头像组（支持多 `Bot` 并发）；
   - 实时状态与单点控停按钮（暂停 / 打回 / 跳转 `Canvas` 或 `GroupSpace`）；
   - **用量微标**：本任务累计 Token、主/备 `Agent` 占比与耗时；
   - **产出计数徽章**：聚合关联的 `Collection` 文档与 `Artifact`（如“2 份报告 · 1 份 ADR · 6 个文件 Diff”）。
4. **右侧抽屉 — 产出合订本与审批台**：
   - 点击任意 `WorkItem`（尤其是 `pending_approval`），右侧直接聚合呈现该任务关联的 `Collection`、`docs/arch/` ADR、`Artifact` 与 Git Diff 摘要；
   - 底部常驻老板审批操作条：**批准放行（Approve）** / **附意见打回（Request Changes）** / **触发结案复盘**。
5. **侧边/切换 Tab — 本项目 `Bot` 清单**：
   - 按 `Department`（产品 / 架构 / 研发 / 审查测试 / 投研等）分组展示当前项目在岗 `Bot`；
   - 查看每个 `Bot` 源自哪个 `Role`、`WriteAccess` 硬权限标徽（如只读锁）、绑定的 `EngineProfile`、以及已挂载的 `DomainPack / Skill / MCP`，支持通过 `Master` 或界面热调整本项目装备。

### 2.2 明确保留面：`Canvas` 与 `GroupSpace`（当前已生效，保持稳定）

- 现有 `Canvas`（`SessionCanvasView` 无限画板）、多窗口并发监控与 `GroupSpace` 群聊交互**保持原样可用**，不推倒重写；
- 定位明确收口为**“运行态协作与排错现场”**：老板在 `OperationsDesk` 发现某张 `WorkItem` 跑偏或需要深度圆桌讨论时，一键下钻到对应 `GroupSpace` / `Canvas` 进行 `@Bot` 干预，处理完回到 `OperationsDesk` 审阅产出并拍板。

---

## 3. 核心架构不变量与最小内核切口

严格守住 [`AGENTS.md`](../../AGENTS.md) 确立的四条 Dimo 架构不变量：
- **Single-Seam Rust Host**：新增命令（`ops_desk.*`、`work_item.*`、`asset.*`、`project.context.*`、`engine_profile.*`、`ledger.*`）全部注册进 `HostCommandRegistry`（`crates/application` → `shared/hostCommands.ts`），经 `HostEventBus` 推送，Desktop 与 Headless/Mobile 一致。
- **SQLite Single-Authority**：底层对话事件与时间线继续由 `conversation_events` / `conversation_timeline_rows` 唯一权威维护；`WorkItem` 仅通过 `work_item_assignments.conversation_id` 关联底层 `Conversation`，不复制会话流。
- **Plugin Zero-Privilege**：L2 `AssetPackage` 不引入特权插件后门。

### 仅需动 Dimo 既有内核的 3 处最小外科切口（目标态）

1. **切口 1：`WriteAccess::ReadOnly` 硬权限锁**
   - 演进 `collaboration_members.write_access` 的 SQLite `CHECK` 约束为 `('read_only', 'write_isolated', 'write_serialized')`；
   - 运行时在会话启动与工具边界强制执行：`read_only` 禁止分配写 Worktree、锁定只读 `api_advisor` 或 ACP `ask/plan` 模式，并在 MCP 注入层过滤非只读工具。
2. **切口 2：5 层确定性上下文装配器（升级 `crates/conversations/src/collaboration/prompt.rs`）**
   - 废除将通用人设与项目红线混写的单段 `persona_prompt`，改为确定性分层装配（见第 4 节）。
3. **切口 3：按 `Bot` 与 `work_item_assignments` 透传 `Skill` / `MCP` 子集**
   - 会话创建与热刷新时，按当前 `Bot` 常驻装备 ∪ 本次任务临时装备解析 `Skill` 与 `MCP` 白名单并注入该 `Conversation`。

---

## 4. 运行时 5 层上下文装配与项目隔离机制（目标态）

### 4.1 确定性上下文装配管道（5-Layer Context Assembler）

每次 `Bot` 在某个 `DeskStage` / `WorkItem` 中启动或冷恢复底层 `Conversation` 时，Host 按固定顺序拼装上下文，**各层物理分源存储**：

| 装配顺序 | 层级来源 | 物理出处 | 是否随 L2 模板导出 |
| :--- | :--- | :--- | :--- |
| **Layer 1** | **岗位原型指令（`Role`）** | `collaboration_roles` / `asset_packages (kind='role')` | **是**（纯通用方法论与职责视角） |
| **Layer 2** | **阶段流程纪律（`DeskStage` / `FlowBlueprint`）** | `flow_blueprint` 当前阶段定义（交接契约、门禁条件） | **是** |
| **Layer 3** | **动态挂载装备（`Skill` & `MCP`）** | `Bot` 常驻装备 ∪ `work_item_assignments` 临时装备（含 `DomainPack`） | **仅导出资产引用 ID** |
| **Layer 4** | **项目私有上下文（`ProjectContext`）** | `project_contexts`（本项目代码仓路径、必读 `AGENTS.md` / `docs/arch/` 指针、私有红线） | **严禁导出（物理剥离）** |
| **Layer 5** | **项目动态记忆（`GroupSpace` Memory）** | 本项目隔离的 `~/.dimo/spaces/<space_id>/MEMORY.md`、`topics/`、`Collection` | **严禁导出（物理隔离）** |

### 4.2 导出脱敏门禁（`ExportSanitizer`）与结案双通道复盘（对应 `U7`）

- **导出保护**：从现有 `Project` 导出 `FlowBlueprint` / `DomainPack` / `Role` 时，**仅读取 Layer 1–3**，并强制经过静态扫描——检测到本机绝对路径（`/mnt/d/`、`/home/`、`C:\`）、具体仓库名、未脱敏业务专有名词或密钥模式（复用 `member_memory::contains_secret_or_credential`）即阻断导出。
- **双通道复盘（Promote with `UserGate`）**：
  - `project_private`：本项目私有经验 → 确认后写入本项目 `ProjectContext` 或 `GroupSpace` `topics/*.md`；
  - `market_candidate`：通用工程纪律或岗位检查项改进 → 自动脱敏生成 L2 `AssetPackage` Diff 提案 → 挂起至 `OperationsDesk` 的 `pending_approval`（`UserGate`）→ 老板批准后递增 SemVer 写入本地 L2 资产库。

---

## 5. 数据模型与 SQLite 演进设计（目标态）

最大限度复用既有表（`projects`、`collaboration_roles`、`collaboration_members`、`collaboration_spaces`、`workflow_runs`、`conversation_usage_snapshots`），仅增量新增确有必要的新表：

| 表名 | 类型 | 核心字段与职责 |
| :--- | :--- | :--- |
| `engine_profiles` | 新增（L1） | `id`, `name`, `tier`, `routing_policy_json`（时段主备链、额度切备、回退 `api_advisor`）, `default_write_access` |
| `asset_packages` | 新增（L2） | `id`（四段式资产 ID）, `kind`（`AssetKind`）, `namespace`, `slug`, `version`, `source_uri`, `manifest_json`, `enabled`, `digest` |
| `project_contexts` | 新增（L3） | `project_id`（PK → `projects.id`）, `flow_blueprint_ref`, `mounted_domain_packs_json`, `constitution_paths_json`, `private_rules_md`, `isolated_memory_root` |
| `collaboration_members` | 演进（L3 `Bot`） | 保留既有列；扩展 `project_id`（`Master` 即 `is_supervisor=1` 时可空）, `department`（`Department`）, `engine_profile_id`, `mounted_skills_json`, `mounted_mcps_json`；`write_access` 放开 `read_only` |
| `desk_runs` / `desk_stages` | 新增（L3） | 桥接 `projects` 与 `workflow_runs`；记录 `stage_key`, `name`, `status`（`DeskStageStatus`）, `group_space_id`, `gate_approval_id`, `exit_contract_json` |
| `work_items` | 新增（L4） | `id`, `project_id`, `desk_stage_id`, `title`, `summary`, `status`（`WorkItemStatus`）, `legacy_session_id`（兼容迁移旧 Session 卡片）, `created_by`, `updated_at` |
| `work_item_assignments` | 新增（L3/L4 桥梁） | `id`, `work_item_id`, `member_id`（→ `collaboration_members.id`）, `conversation_id`（关联底层 `Conversation`）, `workspace_id`（独立 Worktree）, `override_skills_json`, `override_mcps_json`, `write_access`, `claim_state` |
| `work_item_artifacts` | 新增（L4 关联表） | `id`, `work_item_id`, `desk_stage_id`, `source_kind`（`artifact` / `collection` / `diff` / `file`）, `title`, `relative_path`, `source_member_id`, `approval_state` |
| `usage_ledger_entries` | 新增（L4 聚合） | `id`, `project_id`, `desk_stage_id`, `work_item_id`, `member_id`, `conversation_id`, `agent_kind`, `model_id`, `input_tokens`, `output_tokens`, `cached_tokens`, `duration_ms`, `failover_count`, `recorded_at` |

---

## 6. L2 `AssetPackage` 目录规范骨架（目标态）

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

### Phase 1 — 领域隔离基石（对应缺口 G1、G2）
- **改动范围**：
  1. SQLx migration 落地 `write_access = 'read_only'`、`project_contexts`、`asset_packages` 及 `collaboration_members` 的 `project_id / department / mounted_*` 字段；
  2. 实现 `crates/conversations` 5 层确定性上下文装配器与 `read_only` 权限拦截；
  3. 落地最小 `AssetRegistry`（读取本地目录 + `ExportSanitizer`）；
  4. 将本机 `quant-analysis` 现有 4 个 `Bot` 迁移为首个样板：`FlowBlueprint` + `DomainPack` + `quant-analysis ProjectContext`。
- **验收门禁**：`read_only` `Bot` 无法触发文件写工具；导出 `FlowBlueprint` 零泄漏 `quant-analysis` 路径与红线；新开第二个 `Project` 可复用同一模板实例化且记忆完全隔离。

### Phase 2 — `OperationsDesk` 改造与 `Master` 建项闭环（对应缺口 G3、G4、G5）
- **改动范围**：
  1. 落地 `desk_runs / desk_stages`、`work_items`、`work_item_assignments`、`work_item_artifacts` 与对应 `HostCommandRegistry` 命令；
  2. 将 `OperationsDesk` 作为独立顶栏 Tab **`Offices`（办公室）** 接入（顺位 `工作区 | 办公室 | 看板`，保持 `Kanban` 原有 `Usage / Pulse` 纯净），支持旧 `SessionStatus` 兼容投影、`pending_approval` 审批队列、右侧产出聚合审阅抽屉、本项目 `Bot` 按 `Department` 分组清单，并保留一键下钻 `Canvas`）；
  3. 为 `Master` 开放结构化编排工具与前端提案确认卡（新项目一键实例化 + 项目内热换装/增员）。
- **验收门禁**：老板全程无需翻底层 `Conversation` 即可在 `OperationsDesk` 完成“建项确认 → 看并发进展 → 审阅产出 → 批准放行下一 `DeskStage`”；既有 `Canvas` 与 `GroupSpace` 零回归。

### Phase 3 — `UsageLedger`、算力路由与市场复盘闭环（对应缺口 G6、G7）
- **改动范围**：
  1. 落地 `usage_ledger_entries` 聚合管道与 `OperationsDesk` 用量消耗视图（按 `Project / DeskStage / WorkItem / Agent` 钻取）；
  2. 落地 `engine_profiles`（分时段主备 + 额度切备）并接入 `Role` 槽位解析；
  3. 落地结案双通道复盘节点与 `UserGate` 脱敏回流（`project_private` vs `market_candidate`），打通本地私有库到 Flow Markets 的导出发布。
- **验收门禁**：每个 `WorkItem` 精确展示各 `Agent` 消耗；主用模型撞额度后自动按 `EngineProfile` 切备并记入账本；复盘回流经脱敏扫描与人工审批后生成新 SemVer `AssetPackage`。
