# 04 — 最小迭代拆分与逐轮验收门禁（1 Iteration = 1 Commit）

> **目标与防返工原则**：本文档将 [`03-architecture.md`](03-architecture.md) 拆解为 **10 个严格单调递增的最小迭代（`I1`–`I10`）+ 1 个基线封板检查点（`I0`）**。每一轮严格遵循**「单一主题、只增不改旧表、前向预留接口、独立可测、每轮一 Commit」**，确保第 `N+1` 轮只在第 `N` 轮之上做加法，最大限度消除回头改上一轮代码或数据的返工。
>
> **状态说明**：`I0`、`I1`、`I2`、`I3`、`I4`、`I5` 均已完成验收并本地封板；`I6`–`I10` 已按最高产品愿景 [`00-vision.md`](00-vision.md) 对齐为目标态实施计划。每轮开发前必须先读 [`00-vision.md`](00-vision.md) 与 [`02-domain-design.md`](02-domain-design.md) 锁定边界、命名与枚举。

---

## 1. 防返工的四条硬工程规则

1. **契约先行，实现在后**：`I1` 一次性把所有核心枚举（`AssetKind`、`WriteAccess`、`Department`、`WorkItemStatus`、`DeskStageStatus`、`PromotionScope`）落到 `crates/api-types` 并生成 `shared/types.ts`，后续 9 轮直接消费，**禁止改名或重定义**。
2. **数据库只做增量迁移，绝不推倒重建**：后续迭代用到的可选外键（如 `work_items.desk_stage_id`、`collaboration_members.engine_profile_id`）与可选上下文槽位（如 5 层装配器里的 `DeskStage` 层）在首次建表/建接口时即预留为 `NULL` / `Option`，接入时纯填值、零重构。
3. **新业务逻辑严禁塞进 `crates/server/src/host/surface.rs`**：为守住 `pnpm run arch:check`（I2 端口纯净 ratchet），所有新增领域服务独立建模块/服务层，通过 `HostCommandRegistry` 单接缝暴露。
4. **每轮必过统一底线门禁（Commit Gate）**：
   - 后端改动：`cargo test`（定向 crate）+ `cargo check -p server --bin dimo-server`
   - 涉及跨端类型或 SQL：`pnpm run generate-types:check` + `pnpm run prepare-db`
   - **涉及新增或修改 `DomainCommand` / `HostCommand`**：必须同步跑通 Electron 壳层 IPC 契约全量测试与打包：`pnpm --dir electron exec vitest run src/main/ipc.test.ts`（强制校验 `shared/hostCommands.ts` 中每一条命令均通过 `isValidHostCommandName` 与白名单）+ `pnpm --dir electron run check` + `pnpm --dir electron run build`
   - 前端改动：`eslint --max-warnings 0` + 对应 `vitest` 单测 + `tsc --noEmit` + `pnpm run frontend:build`
   - **实机 UI 渲染与截图复核（凡涉及前端页面 / 入口 / 交互改动的迭代强制增加）**：单元与集成测试全部通过后、交付人工验收前，**必须使用最新编译的 `dimo-server` 与 `frontend/dist` 启动隔离实机实例并用真实浏览器 / Desktop App 打开界面**，实际点击走通本轮核心功能并检查控制台零报错，然后**截图并逐张视觉核对**：① 新功能入口在默认主流程下清晰可见、不被折叠或藏在无标签窄栏角落；② 文案无内部标签/系统提示词/技术术语泄漏；③ 布局无截断、错位或对比度异常。随后再整理带具体入口路径与操作步骤的详细验收指引。
   - 全轮通用：`pnpm run arch:check` 0 违规 + 保留面（`Canvas` / `GroupSpace`）零回归。

---

## 2. 迭代依赖全景（严格单调，无环依赖）

```text
I0 (基线封板 ✅)
 └─▶ I1 (领域枚举 + WriteAccess::ReadOnly 硬锁 ✅)
      └─▶ I2 (ProjectContext 隔离 + Bot 装备字段 + 5 层上下文装配 ✅)
           ├─▶ I3 (L2 AssetPackage 本地注册表 + ExportSanitizer + quant-analysis 样板包 ✅)
           └─▶ I4 (WorkItem / Assignment / Artifact 数据层 + 独立 Offices 一级入口与基础流转 ✅)
                └─▶ I5 (Work / DeskStage / TalkWorkLink 底层干净对齐 + Project 右键复制/归档库/删除 + Offices 左项目/上画布/下 Work 甘特图 + Workspace 纯 Free Tabs ✅)
                     └─▶ I6 (全局悬浮 Master 机器人图标/聊天窗 + Offices 浮动窗口系统: Desk群聊/交付物审阅+Master查证/项目设置与就地设定窗)
                          ├─▶ I7 (Workspace 跨项目待审批与归档工作台 + 一键跳转 Offices 项目上下文)
                          ├─▶ I8 (空项目从 0 起盘 + 项目设置范式加载 + Offices 无限画布手工编辑套件 + Master 查库优先/从 0 生成闭环) [依赖 I3 + I5 + I6]
                          │    └─▶ I10 (结案双通道复盘 + UserGate 脱敏回流资产市场) [依赖 I3 + I8]
                          └─▶ I9 (隔离任务队列 + EngineProfile 算力路由 + Kanban 成本与 Agent 风险审计台) [依赖 I3 + I5]
```

---

## 3. 逐轮最小迭代明细（Scope / 防返工契约 / 测试 / 验收标准）

### `I0` — 基线封板（重构前干净起点）
- **目的**：收口当前本地未提交的既有改动（`local_cli` / `api_advisor` 修复、Dockview `Agent/Skills/MCP` Tab、`docs/refactors/`），并解决 `crates/server/src/host/surface.rs` 当前超出 `arch:check` I2 ratchet 的 2 处 pool 直连，为 `I1` 提供 100% 干净的 Git 基线。
- **不动什么**：不新增任何重构新表或新业务页面。
- **自动化验证**：`pnpm run arch:check`（0 违规）、`cargo test -p agents`、`pnpm --dir frontend exec vitest run src/pages/settings/AgentSettings.test.tsx`。
- **验收标准**：工作区形成清晰基线提交，`Dimo-Dev` 桌面端正常启动且 `gpt-astra` 只读顾问可用。

---

### Phase 1 — 领域隔离基石（Backend Core & Contracts）

#### `I1` — 领域枚举宪法落代码 + `WriteAccess::ReadOnly` 硬锁（✅ 已完成，3 笔独立提交）
- **前置依赖**：`I0`
- **本轮唯一主题**：把 [`02-domain-design.md`](02-domain-design.md) 全部锁定枚举落进 `crates/api-types` 并生成 `shared/types.ts`；扩展 `collaboration_members.write_access` 支持 `read_only` 并在运行期实施只读硬拦截（启动白名单、漂移熔断、Kiro 切档阻断、多跳递归断连、多父级 BFS 继承）。
- **涉及模块**：`crates/api-types`、`crates/db/migrations/`、`crates/agents`、`crates/conversations`、`crates/server`、`shared/types.ts`。
- **说明**：纯后端地基已完成并通过 `claude-haiku-5-5-xhigh` 终轮 `PASS`；对应的 Bot 界面切换开关与只读锁徽章在 `I2` 随 Bot 装备控制面一并露出，方便在 App 内直接一键体验。

#### `I2` — `ProjectContext` 隔离盒 + `Bot` 归属/权限/装备/记忆开关 + 5 层上下文装配器（✅ 已完成，已通过真机验收并本地封板）
- **前置依赖**：`I1`
- **本轮唯一主题**：
  1. **后端地基**：落地 `project_contexts` 表与 `collaboration_members` 的项目归属/职能/装备/记忆开关列（`project_id`、`department`、`engine_profile_id`、`mounted_skills_json`、`mounted_mcps_json`、`memory_enabled`）；在 `crates/conversations/src/collaboration/project_context/mod.rs` 与 `crates/conversations/src/collaboration/prompt.rs` 实现 5 层确定性上下文装配器（预留 `desk_context: Option<&DeskStageContext>`）并在会话启动/提示装配阶段透传 `ProjectContext`、按 `memory_enabled` 控制 Layer 5 记忆注入与跨项目记忆隔离，以及按 `Bot` 过滤非只读 MCP 白名单；经 `HostCommandRegistry` 暴露 `collaboration.projectContext.get/upsert`、`collaboration.member.profile.get/update` 与 `collaboration.member.previewContext`。
  2. **App 可体验切面**（复用到 `I5`–`I7`，非一次性 UI）：
     - **Bot 详情 4-Tab 信息架构与 5 层上下文 1 对 1 对齐**：
       - **`详情`（Details）**：会话运行态与 Token 概览（`I9` 挂载该 Bot 的 Agent 时段 Schedule 与主备额度切备）；
       - **`资产`（Assets）**（右键 **`Bot 设置`** 直达）：纯粹的可复用能力装备（Layer 3）—— **`WriteAccess`（只读 / 隔离可写 / 串行可写）+ 只读锁徽章**、**`Department` 职能归属**、基于本地目录扫描的 **Skills / MCPs 搜索下拉多选勾选器**、L2 领域包 (`DomainPack`) 预留槽位（`I3` 开放），以及一键 **「预览 5 层上下文」**；
       - **`任务`（Tasks）**：顶部子页切换 **「自动化（Pulse）」**（`I4/I5` 补入历史 `WorkItem` 清单）、**「项目上下文（`ProjectContext` · Layer 4 必读宪法路径与项目私有红线）」**、**「收藏资料（`Collection` 项目附件与资料夹）」**；
       - **`人设`（Persona）**：顶部子页切换 **「身份与人设」**（名称、头像、默认 Agent / 会话参数、Layer 1 独立人设提示词）与 **「记忆与主题」**（顶部 **「启用记忆（Layer 5 自动注入）」勾选框** + 短记忆 `Facts` 与长专题笔记 `Topics` 管理）；
     - **快捷入口**：保留顶栏「助手详情」按钮，同时在**左侧 Bot 右键菜单**与**群聊成员头像右键菜单**新增 **「Bot 设置」** 入口，直达「资产」页。
- **不动什么**：不建 L2 资产市场注册表与脱敏导出、不改 `KanbanSessionHub` 看板、不引入 `DeskStage` 运行态表、不改 `Canvas` 无限画板核心交互、不做 `details` 页的 Agent 时段 Schedule/额度切备（归 `I9`）。
- **防返工契约**：
  - 5 层装配器签名预留 `desk_context: Option<&DeskStageContext>`（本轮传 `None`，`I6` 直接填值，不改接口）；
  - 当新字段全空时自动兼容既有 `persona_prompt`，旧 Bot 行为零破坏；
  - `collaboration_members` 同步预留可空 `engine_profile_id`，`I9` 直接复用，免二次改表；
  - 新增命令全部注册在 `collaboration` / 独立模块，绝不往 `surface.rs` 新增 `.pool` 直连。
- **自动化测试**：
  - 后端单测：5 层拼接顺序确定性快照测试；旧单段 `persona_prompt` 兼容测试；项目 A 与项目 B 的 `ProjectContext` 与 Layer 5 记忆零串味测试；`memory_enabled = false` 停注记忆测试；`project_contexts` 与 `collaboration_members` 迁移升级/默认值测试；
  - `cargo test -p db`、`cargo test -p agents --lib read_only`、`cargo test -p conversations --lib project_context`、`cargo test -p conversations --lib collaboration::prompt`、`cargo check -p server --bin dimo-server`、`pnpm run generate-types:check`；
  - 前端 `vitest`（覆盖 `WriteAccess` 切换、`Department`、Skills/MCPs 下拉多选、`memory_enabled` 勾选开关、`ProjectContext` 读写、5 层预览与右键 `Bot 设置` 菜单）+ `eslint --max-warnings 0`。
- **App 人工验收路径**：
  1. 在左侧栏右键任意 Bot，点击 **「Bot 设置」**，确认直达「资产」页；将其切换为 `只读硬锁 (read_only)` 并选定 `Department`（如 `architecture`），确认界面出现只读锁徽章，发写文件指令被硬锁拦截（顺手实机验 `I1`）；
  2. 在「资产」页的「可用 Skills / 允许 MCP 白名单」下拉勾选器里搜索勾选本机已有 Skill/MCP；再切到「人设 → 记忆与主题」子页勾选/取消「启用记忆」开关确认持久化生效；
  3. 切到「任务 → 项目上下文」写入一条本项目私有红线（如“回复末尾必须标注 `[QUANT-RULE]`”），在「人设 → 身份与人设」页保持人设纯净不含项目路径；
  4. 回到「资产」页点「预览 5 层上下文」确认 Layer 1（Role）与 Layer 4（ProjectContext）物理分层清晰，随后给 Bot 提问验证红线生效且不污染其他项目。

#### `I3` — L2 `AssetPackage` 本地注册表 + `ExportSanitizer` + `DomainPack` L0/L1 渐进披露 + `quant-analysis` 样板包（✅ 已完成，已通过真机验收并本地封板）
- **前置依赖**：`I2`
- **本轮唯一主题**：
  1. 落地 `asset_packages` 表与 `collaboration_members.mounted_domain_packs_json` 增量迁移，建立独立 `asset_registry` 模块（加载/校验本地 5 类 `AssetKind` 目录并同步入库，支持标准 `.zip` 打包与两阶段全量检验导入）；
  2. 实现导出脱敏门禁 `ExportSanitizer`（物理仅读 Layer 1–3，阻断本机绝对路径、凭据/密钥、私有仓库路径与 Layer 4/5 私有字段）；
  3. 经 `HostCommandRegistry` (`DomainCommand`) 暴露 `asset.package.list / get / sync / export / export_zip / import_zip / set_enabled`；
  4. 沉淀 `quant-analysis` 对应的 5 类本地样板资产包（`FlowBlueprint` + `DomainPack` + `Role` + `Skill` + `McpPack`，含 `engine_tier` 逻辑槽位）；
  5. **Host 侧全 Agent 适配上下文优化首版**：Layer 3 `DomainPack` 采用 **L0/L1 渐进式披露**（仅注入精简摘要 + 触发条件与资产引用，不灌入整篇原文），并在 `AssembledContextPreview` 暴露逐层字符数与估算 Token 数（`char_count` / `estimated_tokens`）；
  6. **App 可体验切面**：
     - 首页左侧配置区新增 **「资产包（AssetPackage）」** Dockview 面板（按 5 类筛选浏览、可读性资产详情与折叠清单、顶部 **「导入资产包 (.zip)」** 及 **「脱敏导出」** 弹窗：支持保存地址选择、重命名、导出清单反勾选、确认后自动运行 `ExportSanitizer` 检查并生成标准 `.zip`）；
     - Bot 详情「资产 (`Assets`)」页激活 `I2` 预留的 **`领域包 (DomainPack)` 多选下拉勾选器**，并在 5 层上下文预览卡片中展示逐层估算 Token 占比条。
- **涉及模块**：`crates/db/migrations/`、`crates/api-types`、`crates/conversations/src/asset_registry/`、`crates/conversations/src/collaboration/project_context/`、`crates/application`（`DomainCommand`）、`crates/server/src/domains/`、`assets/firm-packages/`、首页配置区「资产包」Dockview 面板、`AssetPackageExportDialog.tsx`、`AssistantDetailsLoadoutTab.tsx`。
- **不动什么**：不建远程在线市场服务端、不改 `KanbanSessionHub`、不做 `Canvas` / `GroupSpace` 改动、不做 `I9` 时段路由实现。
- **防返工契约**：`asset.json` Schema 一步到位包含 `engine_tier` 逻辑槽位字段（`I9` 落地前走默认引擎映射，`I9` 接入后无需修改任何已沉淀资产包）；Layer 3 `DomainPack` 渐进披露与逐层 Token 估算直接复用至 `I6`/`I7`/`I8`。
- **自动化测试**：
  - 单元测试：合法/非法 `asset.json` 与四段式 ID（`<ns>/<kind>/<slug>@<semver>`）解析测试；
  - 脱敏负例与安全测试：`ExportSanitizer` 拦截本机路径、凭据/密钥、Layer 4 私有字段；ZIP 导入拦截 Zip Slip 路径穿越、超限压缩炸弹与脏包回滚；
  - 正例测试：只读取 Layer 1–3 成功脱敏导出标准 `.zip` 并重新导入解析一致；`DomainPack` L0/L1 渐进披露与逐层 Token 估算测试；
  - Electron IPC 门禁：`HOST_COMMANDS` 全量命令通过 `isValidHostCommandName` 与预置白名单构建检查；
  - 前端 `vitest`：资产包列表、`.zip` 导入、`脱敏导出` 弹窗清单反勾选/重命名/保存与阻断展示、Bot 资产页 `DomainPack` 下拉勾选与 Token 占比条渲染。
- **App 人工验收路径**：
  1. 点击左侧配置区 **「资产包」** 图标，按 5 类 `AssetKind` 筛选浏览本地样板包（含 `quant-analysis` 的 `FlowBlueprint`、`DomainPack`、`Role`、`Skill`、`McpPack`）；
  2. 点击 **「脱敏导出」**：在弹窗中查看或选择保存位置、重命名文件名并反勾选关联项，确认后自动通过脱敏检查导出 `.zip`，再点顶部 **「导入资产包 (.zip)」** 重新导回验证；填入额外禁止关键词验证被明确标红拦截并阻断落盘；
  3. 右键任意 Bot → **「Bot 设置」**（进入「资产」页），在 **「领域包 (DomainPack)」** 下拉框中勾选 `quant-risk-guard` 保存，点 **「预览 5 层上下文」**，确认 Layer 3 显示 L0/L1 精简摘要而非全文灌入，并可查看各层字符与估算 Token 分布条。

---

### Phase 2 — `OperationsDesk` 改造与 `Master` 闭环

#### `I4` — `WorkItem` + `Assignment` + `Artifact` 数据层 + 独立 `Offices` 一级入口骨架（✅ 已完成，已通过实机截图验证并本地封板）
- **前置依赖**：`I2`（可与 `I3` 并行）
- **本轮落地范围**：已落地 `work_items`、`work_item_assignments`、`work_item_artifacts` 三表增量迁移与 `operations_desk` 后端服务（状态机、多 `Bot` 并发认领、跨项目隔离、遗留会话投影与 `<dimo-private-bootstrap>` 引导标签脱敏、8 个 `ops_desk.*` 命令与 `HostEventBus` 实时推送）；顶栏落地独立三级架构 **`工作区 | 办公室 | 看板`** 并保持 `Kanban`（`Usage / Pulse`）纯净。
- **复用承接**：三表、状态机、API/Hooks、`CreateWorkItemDialog` 与顶栏三级路由在 `I5`–`I10` 中 100% 直接复用；扁平审批队列卡片将在 `I7` 演进为 `Workspace` 跨项目待审批与归档工作台。

#### `I5` — `Work / DeskStage / TalkWorkLink` 底层干净对齐 + `Project` 右键复制/归档库/删除 + `Offices` 全息分屏 + `Workspace` 收口纯 Free Tabs（✅ 已完成，已通过实机截图验证并本地封板）
- **前置依赖**：`I3`、`I4`
- **本轮唯一主题**：
  1. **后端增量迁移与干净对齐**：
     - 落地 `works`（由 `desk_runs` 干净对齐：`id`、`project_id`、`title`、`flow_blueprint_ref`）与 `desk_stages`（`stage_key`、名称、状态、预留 `group_space_id`、`edges_json` 含 DAG 与 Loop 边、`position_json`、`exit_contract_json`）；
     - `work_items` 对齐可空 `work_id` + 甘特时间列（`planned_start_at / planned_end_at / started_at / completed_at`）；
     - `work_item_assignments` 将执行关联列对齐为 `agent_task_id`（→ 底层 `tasks.id`）与 `agent_session_id`（→ 具体 `Agent` 执行 `Session`），彻底与人机 `Talk` 物理分离；
     - 新增预留关联表 `talk_work_links`（支持老板在多个 `Talk` 中围绕同一项 `Work` 讨论/查证，供 `I6` 接入）；
     - `projects` 新增可空 `archived_at TEXT`（与内部 `hidden` 隔离），经 `HostCommandRegistry` 暴露 `ops_desk.topology.get`、`ops_desk.work.create` 与 `project.archive` / `project.restore` / `project.duplicate`。
  2. **`Offices` 全息分屏 UI**：
     - **左侧多项目导航栏（方案 A + 生命周期管理）**：列出全部活跃项目并显示待审批/活跃数角标；右键菜单支持 **复制项目**（仅带流程与 Layer 1–3 装备，绝不带历史 `Work` 与 Layer 5 记忆）、**归档项目**（移入底部可折叠 **「归档库」**，随时可右键恢复）与 **删除项目**（二次确认，不删本地磁盘目录）；
     - **右上分区（无限画布）**：复用 `@xyflow/react` 渲染该项目的工作流拓扑——自定义 `DeskNode`（展示组内 Bot 头像、职能与队列/运行状态）、自定义 `DeliverableNode`/连线徽章（展示文件夹/报告/Diff 与审批态）、支持单线与 Loop 反馈边；
     - **右下分区（多工作甘特图）**：按 **`Work`** 分行呈现各 `Desk` 拆出的子任务（`WorkItem`）、负责 `Bot`、状态与待审批交付物标记；右上角 **`+ 新建工作`** 弹窗支持选择目标 **`Project`**（默认当前项目，改选其他项目创建后自动切至对应项目展示新 `Work` 行）；
     - **弹性分屏控制**：上下分割线可拖拽调比例，支持一键收起画布、收起甘特图或双屏展开；点击甘特行/子任务块联动高亮画布对应 Desk 节点。
  3. **`Workspace` 空间心智收口**：同步移除 `Workspace` 顶栏右侧竞争性的「自由标签 / 无限画布」切换按钮，使 `Workspace` 专注 **Free Tabs**、无限画布唯一归属 `Offices`（彻底消除两套画布入口混乱），且顶栏项目选择器自动过滤已归档项目。
- **涉及模块**：`crates/db/migrations/`、`crates/api-types`、`crates/conversations/src/operations_desk/`、`crates/application`、`crates/server/src/domains/`、`shared/types.ts`、`shared/hostCommands.ts`、`frontend/src/components/offices/`、`frontend/src/components/layout/Toolbar.tsx`、`IDELayout.tsx`。
- **不动什么**：本轮画布暂为只读展示态（在线编辑归 `I8`）；暂不实现浮动群聊/交付物审阅/全局悬浮 `Master` 窗口（归 `I6`）；不动 `Kanban` 审计页面。
- **防返工契约**：`desk_stages.edges_json` 一步到位包含 `edge_kind: 'flow' | 'loop'` 与 `deliverable_label`，`I8` 直接复用同一节点/边数据结构开启编辑态；`talk_work_links` 与 `work_item_assignments.{agent_task_id, agent_session_id}` 提前干净落表，`I6`/`I9` 零改表直接接入。
- **自动化测试 + 实机截图门禁**：
  - 后端单测：增量迁移、`Work / DeskStage / TalkWorkLink` 读写、`project.archive / restore / duplicate`（含复制隔离与归档过滤）、`quant-analysis` 范式实例化与 `work_items` 甘特时间字段聚合；
  - Electron IPC 门禁：`pnpm --dir electron exec vitest run src/main/ipc.test.ts` + `check` + `build`；
  - 前端 `vitest`：左项目切换与右键复制/归档库/删除、画布 DAG+Loop 渲染、多 `Work` 甘特图渲染、新建 `Work` 跨项目选择、上下分屏收起/展开与联动高亮、`Workspace` 顶栏无竞争画布开关回归；
  - **实机 Chrome 截图复核**：打开最新 `dimo-server` 与 `frontend/dist`，逐张检查 `Workspace` 纯 Free Tabs 顶栏、`Offices` 左项目（含归档库展开/恢复/复制）+ 上画布 + 下 `Work` 甘特双屏、收起上半区、收起下半区截图零报错。
- **App 人工验收路径**：点顶栏 **`办公室`** → 点 **`+ 新建工作`** 分别创建两个不同 `Work`（可测试切换不同 `Project`）→ 确认画布与多行 `Work` 甘特图及弹性分屏正常 → 在左侧项目右键测试 **复制项目 / 归档进归档库 / 从归档库恢复 / 删除** → 切回 **`工作区`** 确认顶栏清爽保持纯 Free Tabs 且归档项目不再占主下拉。

#### `I6` — 全局悬浮 `Master` 管家图标/聊天窗 + `Offices` 浮动窗口系统（Desk 群聊 / 交付物审阅+查证 / 项目设置与就地设定窗）（✅ 已完成，已通过实机截图验证并本地封板）
- **前置依赖**：`I5`
- **本轮唯一主题**：
  1. **全局悬浮 `Master`（跨 `Workspace / Offices / Kanban`）**：在应用根层挂载可自由拖拽停靠任意位置的**悬浮机器人图标**（**直接复用既有自定义 Logo / 头像能力**），点击弹出 `Master` 聊天浮窗，再点击平滑收回；支持从任意页面（项目、Desk、交付物、待办单）注入上下文引用并打开对话。
  2. **`OfficeFloatingWindowHost`（单组件双容器）**：在 `Offices` 内提供支持打开多窗、拖拽、最小化到底部停靠条、收起的统一浮动窗口管理器：
     - **点击画布/甘特 `Desk` 节点** → 打开该 Desk 的多 `Bot` 群聊工作窗（直接复用现有 `GroupSpace` 组件），支持查看组内讨论、`@单个 Bot` 追问或干预、并一键唤起全局 `Master` 问进度；
     - **点击交付物节点（文件夹/报告/Diff）** → 打开交付物审阅窗（浏览文件夹明细、报告正文或 Diff），点击「向 `Master` 提问」即带入该交付物上下文唤起全局 `Master`；后端为 `Master` 补充只读溯源工具（按 `artifact_id` 后台查阅产出该交付物的 Desk 群聊与 Bot 会话记录），老板确认无误后在窗内直接 **批准放行（Approve）** 或 **打回修改（Request Changes）**；
     - **左侧项目右键 `项目设置（Project Settings）` 与就地设定浮窗**：左侧项目右键新增 **`项目设置`** 入口，以可最小化/可收起浮窗打开该项目的基础信息（名称/仓库）、专属知识与红线（`ProjectContext`）、当前流程范式摘要（范式加载与绑定在 `I8` 开放编辑）与项目内 `Bot` 编组列表；在 `Offices` 内点击某个 `Bot` / `Agent` / `Skill` / `MCP` 设定时同样以浮窗直接挂载 `I2/I3` 已有设定组件（不跳离沙盘）。
- **涉及模块**：`crates/conversations/src/operations_desk/`（交付物溯源只读查询）、`crates/server/src/product_mcp.rs`（`Master` 交付物查证只读工具）、`frontend/src/components/master/FloatingMasterWidget.tsx`、`frontend/src/components/offices/OfficeFloatingWindowHost.tsx`、`DeliverableReviewWindow.tsx`、`OfficeProjectSettingsWindow.tsx`、`OfficeProjectNav.tsx`。
- **不动什么**：不做画布在线改拓扑与范式加载写入（归 `I8`）、不做 `Workspace` 跨项目待办收件箱（归 `I7`）、不做隔离任务队列调度（归 `I9`）。
- **防返工契约**：`OfficeFloatingWindowHost` 仅作薄窗口壳层，内部内容组件 100% 复用 `Workspace` Free Tabs 的同一份组件，杜绝双份维护；`OfficeProjectSettingsWindow` 预留「流程范式（FlowBlueprint）」区块槽位，供 `I8` 无缝开放范式选择与预览绑定。
- **自动化测试 + 实机截图门禁**：
  - 后端单测：交付物溯源只读查询严格遵守项目隔离与只读边界；审批通过/打回正确更新 `work_item_artifacts.approval_state` 与 `WorkItemStatus`；
  - 前端 `vitest`：悬浮 `Master` 图标拖拽与点击展开/收回、上下文注入、Desk 群聊浮窗、交付物审阅+审批浮窗、项目右键 `项目设置` 浮窗、多浮窗最小化与恢复；
  - 实机 Chrome 截图复核：在 `Workspace` / `Offices` / `Kanban` 三个界面验证悬浮 `Master` 图标均可展开/收回，并在 `Offices` 实机点开项目右键 `项目设置`、Desk 群聊窗、交付物审阅窗与最小化底条截图核验。
- **App 人工验收路径**：在任意界面拖动并点击悬浮 `Master` 图标测试展开/收回；进入 `Offices` 右键项目打开 `项目设置` 浮窗检查项目信息与上下文；点击某个 Desk 节点在群聊窗内 `@Bot` 干预；点击待审批交付物看明细、点「问 Master」验证 Master 后台查阅产出记录后作答，并完成 Approve；验证多浮窗可最小化到底部条并随时恢复。

#### `I7` — `Workspace` 面向人的跨项目审批与归档工作台（Free Tabs）+ `Workspace ↔ Offices` 跳转闭环
- **前置依赖**：`I5`、`I6`
- **本轮唯一主题**：
  1. 后端新增跨项目只读聚合命令 `ops_desk.inbox.list`（复用 `I4` 三表，按紧急度聚合全部项目的 `pending_approval` 待审批任务单/交付物与 `completed` 待归档产出）；
  2. 在 `Workspace`（Free Tabs）落地 **「待办与审批中心」** 默认首屏工作台 Tab（复用 `I4` 审批卡片与 `I6` 交付物预览组件）：老板进入 `Workspace` 一眼看清全公司有哪些单子等批、哪些产出等归档；
  3. **一键上下文跳转**：每张单子提供 **「在办公室查看上下文」** 按钮，点击后自动切换到顶栏 **`办公室`**、选中对应 `Project`、在画布中聚焦高亮所属 `Desk` 并在甘特图滚动定位到对应行。
- **涉及模块**：`crates/conversations/src/operations_desk/`、`crates/application`、`shared/types.ts`、`shared/hostCommands.ts`、`frontend/src/components/panels/DockviewApprovalInboxPanel.tsx`（及 `Workspace` 跨 Tab 跳转上下文）。
- **不动什么**：不做画布编辑、不做 `Kanban` 成本审计改造。
- **自动化测试 + 实机截图门禁**：跨项目收件箱聚合单测、Electron IPC 契约全量测试、前端跨 Tab 跳转与聚焦高亮单测、实机 Chrome 截图核验从 `Workspace` 单子一键跳入 `Offices` 对应项目高亮效果。
- **App 人工验收路径**：在两个不同项目各造一条待审批单，进入 `工作区` 确认跨项目收件箱同屏可见；点击某单的「去办公室看上下文」确认精准跳转至 `办公室` 对应项目与 Desk；回到 `工作区` 直接完成审批与归档，并用左侧配置区在 Free Tabs 中调整 Bot/Agent 设定。

#### `I8` — 空项目从 0 起盘 + `项目设置` 范式加载 + `Offices` 无限画布手工编辑套件 + `Master` 查库优先/从 0 生成闭环
- **前置依赖**：`I3`、`I5`、`I6`
- **目标**：彻底取消无 Flow 项目的静默兜底——空项目支持通过 **「和 Master 聊（优先查流程库修改，无匹配则从 0 设计草案）」**、**「在项目设置/空态引导中从 L2 流程库加载范式」** 或 **「空白画布从 0 手工搭建」** 三种路径建立项目级工作流；之后新建 `Work` 只复用项目当前拓扑，项目编辑绝不回写资产包，资产更新也不覆盖已编辑的项目。
- **本轮唯一主题**：
  1. **无限画布手工编辑套件**：在 `Offices` 上半区无限画布开放完整编辑工具栏——支持 `+ 新增 Desk`、重命名与编辑职责、拖拽调整位置、删除 `Desk`（已有历史 `WorkItem` 的工位给出保护提示）、绘制正向交付物边（填写交付物名称）与反馈 `Loop` 虚线回环边、一键开关人工审批门禁（`UserGate`）、直接**新建 `Bot` 或从 L2 `Role` 拉入已有 `Bot`** 到目标 `Desk`，保存前校验拓扑合法性并事务性写回 `desk_stages` 与底层 `workflow` 定义；
  2. **无 Flow 项目从 0 起盘与 `项目设置` 范式绑定**：
     - 取消 `I5` 过渡态在 `work.rs` 中对无拓扑项目静默回退 `quant-analysis` 的行为；无拓扑项目在 `Offices` 主区域展示清晰的三入口起盘卡：**① 和 Master 聊定流程（首选）**、**② 从流程库加载范式**、**③ 从 0 手工搭建画布**；
     - 在 `I6` 已落地的右键 **`项目设置`** 浮窗及创建项目表单（`ProjectFormDialog`）中开放已登记 `flow_blueprint` 列表，支持预览阶段、流转/Loop 边与门禁、展示完整 ID 与版本，经人工确认后初始化并绑定项目级 `DeskStage`；
     - 既有项目若已有 I3 绑定但尚未初始化拓扑，先展示已绑定范式，经人确认后再初始化；如更换候选，须显式确认；`Offices` 与 `项目设置` 持续展示项目已选范式及版本；
  3. **新建 `Work` 收紧**：`CreateWorkDialog` 选择目标项目与名称，并只读展示目标项目当前范式/工位数。新 `Work` 复用项目当前拓扑，各 `Work` 的子任务与进度独立；对无拓扑的未初始化项目，禁止静默塞入默认模板，直接引导走上述三入口之一完成流程初始化；与绑定不一致的显式范式参数不得静默生效；
  4. **`Master` 优先查流程库 → 无匹配则从 0 设计草案的建项/扩流闭环**：为全局 `Master` 开放 `asset_list`、`project_propose_setup`、`project_instantiate`、`project_topology_propose_patch`、`project_bot_update_loadout` 与 `ops_desk_create_work` 工具及结构化提案确认卡——老板与 `Master` 聊需求时，`Master` **必须优先检索本地 L2 `flow_blueprint` 流程库**：若命中相近范式，提案卡明示「复用范式 `<id>@<version>` + 差异改造清单」；若库里无合适范式，`Master` 从 0 设计一套结构化 `Desk` / 交付物 / `Loop` / 审批门 / `Bot` 草案；所有提案均经老板在确认卡拍板后才事务性落盘为本项目独立快照，落盘后老板仍可随时在画布手工微调。
- **范式生命周期与异常**：
  - **不覆盖**：资产包本体只读，项目编辑不回写资产包；资产版本更新、禁用或重新导入不改写已存在项目；新建实例与范式绑定均不得覆盖已编辑拓扑；更换候选须显式确认，且不覆盖已有拓扑或历史实例；既有实例与任务保持原样；
  - **取消 / 缺包 / 无效 / 失败**：取消不写入，项目保持原状态；无已登记范式时给出导入或启用引导；已绑定范式被禁用或删除后，既有拓扑与实例记录保持可见并标注「范式包不可用」；依赖缺失资源的继续运行或新建实例须提示缺失原因并可恢复（如重新启用或重新导入），不保证必然成功；无效范式在预览阶段说明原因并阻断确认；写入失败整体回滚，可重试或换选；
  - **旧项目兼容**：I5 已落地的无绑定拓扑（有阶段、无范式绑定）保留原拓扑与实例，可查看、编辑与运行；来源无法可靠确认时标注为「未知」并给出明确提示；若有可靠且可验证的来源记录，则如实展示。I8 不得将任意范式事后绑定为其来源，也不得仅凭名称、单条运行记录或拓扑相似性推断或伪造来源。如未来确需迁移或关联，须明确区分「来源」与「关联」，并保证兼容既有数据。
- **涉及模块**：`crates/conversations/src/operations_desk/`、`crates/conversations/src/asset_registry/`、`crates/workflows`、`crates/server/src/product_mcp.rs`、`frontend/src/components/offices/`（画布编辑器与新建实例对话框）、项目创建表单与范式选择框、`Master` 确认卡组件。
- **依赖与契约**：复用 `I3` 的已登记资产列表与内容读取，以及 `I5` 的项目拓扑与实例模型；新增 Host 命令按既有单接缝约定注册，具体签名在实现时确定。
- **不动什么**：不做跨引擎额度切备、不做结案复盘回流；不做同项目多范式并存（需另设隔离）与已绑定项目换范式。
- **防返工契约**：画布编辑、范式绑定与 `Master` 建项共享同一套 `FlowBlueprint / DeskStage` 事务写入器与 `AssetPackage` ID 引用；项目拓扑为快照，资产包仅作溯源引用。
- **自动化测试 + 实机截图门禁**：拓扑编辑保存与非法环路校验单测、多项目隔离实例化集成测试、前端画布增删节点/拉入 Bot 单测与实机截图核验；新增覆盖：两种已登记范式分别初始化两个项目且互不串味；已绑定但未初始化的项目须经确认后才初始化；同一项目两个实例共享拓扑、任务与进度独立；资产版本变更、重新导入与新建实例均不覆盖已编辑拓扑；取消、缺包、无效范式与写入失败可见且可恢复；无来源的既有拓扑保留原样且来源标注未知，不被覆盖或事后绑定；依赖缺失资源的操作给出可恢复提示；范式选择框的列表、预览、确认与取消，以及 `Master` 提案确认卡中的范式展示。
- **App 人工验收路径**：在 `Offices` 画布开启编辑，新增一个 Desk、拉入新 Bot 并连一条风控反馈 Loop 边保存刷新验证持久化；唤起悬浮 `Master` 对话“按量化范式建一个新项目”，确认提案卡（展示建议范式 ID、版本与预览）一键落成。补充：用 `quant-analysis` 与 `quant-multi-model-dev` 两种已登记范式各建一个项目，拓扑分别正确；在其中一个项目内新建两个实例，确认共享拓扑而任务与进度各自独立；编辑画布后修改资产版本或新建实例，项目拓扑保持不变；制造取消、缺包、无效范式场景，确认提示可见且可恢复；禁用已绑定项目的范式包后，既有拓扑与实例仍可见；若新建实例依赖该缺失资源，则给出可恢复提示；对来源无法可靠确认的 I5 旧项目，确认拓扑与实例保留、来源显示为未知且不伪造来源；有可靠且可验证来源的项目则如实展示。

---

### Phase 3 — 隔离任务队列、`Kanban` 成本与风险审计台及市场复盘闭环

#### `I9` — 隔离任务队列 + `EngineProfile` 算力路由 + `Kanban` 升级为「成本与 Agent 风险审计台」
- **前置依赖**：`I3`、`I5`
- **本轮唯一主题**：
  1. **隔离任务队列与 `EngineProfile` 路由**：落地 `engine_profiles` 表、`usage_ledger_entries` 表与 Host 侧 **Agent/Bot 串并行隔离任务队列调度器**——按 `EngineProfile` 并发上限与 `WriteAccess` 锁管理同 Desk 多 Bot（如 3 个数据源采集 Bot）的串行排队或隔离并发，支持分时段主备与撞限流/额度墙自动切备，实时将 `queued / running / blocked` 与切备次数回写至 `work_item_assignments`（驱动 `Offices` 甘特图）与 `usage_ledger_entries`；
  2. **`Kanban` 升级为成本与风险审计台**：面向成本与风险审计重构 `Kanban` 视图——① **成本审计**（按 `Project → Work → DeskStage → WorkItem → Bot → Agent/Model` 诚实钻取 Token、费用与耗时，缺失值绝不伪造 `0`）；② **Agent 使用风险审计**（汇总 `read_only` 写操作拦截记录、限流/切备告警、失败率与异常高消耗任务，支持一键跳转 `Offices` 干预）。
- **涉及模块**：`crates/db/migrations/`、新增 `engine_router` 与隔离队列模块、`crates/agents` 失败分类复用、`operations_desk` 账本归集、`frontend/src/components/kanban/`（成本与风险审计视图）、Bot `详情` Tab 调度配置。
- **不动什么**：不引入违反合规红线的订阅制 CLI 反代；不伪造无协议来源的 Token 数字（`ADR-0058`）。
- **自动化测试 + 实机截图门禁**：串/并行隔离队列单测（同受限引擎严格互斥排队、独立引擎真并发）、时段主备与撞额度切备单测、成本账本精确加和单测、`Kanban` 审计台前端单测与实机截图核验。
- **App 人工验收路径**：在同一 Desk 并发派发 3 个受限引擎任务，在 `Offices` 甘特图观察有序排队与依次执行；故意触发主用限流验证自动切备；切到 **`看板`** 查看跨项目成本钻取与 Agent 风险审计日志。

#### `I10` — 结案双通道复盘与 `UserGate` 脱敏回流资产市场闭环
- **前置依赖**：`I3`、`I8`
- **本轮唯一主题**：在 `FlowBlueprint` 结案阶段支持双通道复盘提案（`project_private` vs `market_candidate`）；`market_candidate` 经 `ExportSanitizer` 强校验后以待审批交付物形式进入 `Workspace` 审批收件箱与 `Offices` 审阅窗（展示脱敏 Diff，支持唤起全局 `Master` 讨论）；老板批准后自动递增 SemVer 更新本地 `asset_packages`。
- **涉及模块**：`asset_registry`（版本递增与回写）、`operations_desk`（复盘审批流转）、交付物 Diff 审批视图。
- **不动什么**：不做未经人工批准的自动回写。
- **自动化测试 + 实机截图门禁**：含私有路径/密钥的 `market_candidate` 被 `ExportSanitizer` 硬阻断；合法提案批准后版本 `1.0.0 → 1.0.1` 且旧项目快照不变；`project_private` 绝不进入 `asset_packages`；实机截图验证审阅与回流闭环。
- **App 人工验收路径**：完整跑完一轮量化分析并触发复盘，在 `Workspace` / `Offices` 审阅两条分流提案：私密条目写入本项目知识库，通用改进批准后在 L2 资产包列表看到新版本号生效。

---

## 4. 每轮 Commit 执行节奏检查表（防飘移）

每开启一轮迭代（如 `I5`），固定按 6 步收口后再进入下一轮：
1. **核对前置**：确认上一轮已 Commit 且工作区干净；复读 [`02-domain-design.md`](02-domain-design.md) 锁定本轮标识符。
2. **仅改本轮边界**：严格遵守本轮「不动什么」，若发现跨轮需求记入待办、不顺手改。
3. **跑齐本轮自动化测试与底线门禁**（含 `arch:check` / `generate-types:check` / `frontend:build` / Sidecar Binary 重编）。
4. **实机启动与截图复核（UI 改动必做）**：在隔离或真实本地运行态打开最新构建产物，实际点通本轮功能并查看截图确认入口明显、交互和视觉无误后，再给出带精确入口位置与每步预期结果的详细人工验收指引。
5. **过本轮人工验收标准**（用户实机确认符合预期）。
6. **独立 Commit 封板**：按一轮原子提交入本地 Git，写清本轮改动与实测结果，再开下一轮。
