# 04 — 最小迭代拆分与逐轮验收门禁（1 Iteration = 1 Commit）

> **目标与防返工原则**：本文档将 [`03-architecture.md`](03-architecture.md) 拆解为 **10 个严格单调递增的最小迭代（`I1`–`I10`）+ 1 个基线封板检查点（`I0`）**。每一轮严格遵循**「单一主题、只增不改旧表、前向预留接口、独立可测、每轮一 Commit」**，确保第 `N+1` 轮只在第 `N` 轮之上做加法，最大限度消除回头改上一轮代码或数据的返工。
>
> **状态说明**：`I0`、`I1`、`I2`、`I3` 均已完成真机验收并本地封板；`I4`–`I10` 属**目标态实施计划**（已按「每轮均含 App 可直接体验与验收的前后端竖切闭环」完成边缘微调）。每轮开发前必须先读 [`02-domain-design.md`](02-domain-design.md) 锁定命名与枚举。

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
I0 (基线封板)
 └─▶ I1 (领域枚举 + WriteAccess::ReadOnly 硬锁)
      └─▶ I2 (ProjectContext 隔离 + Bot 装备字段 + 5 层上下文装配)
           ├─▶ I3 (L2 AssetPackage 本地注册表 + ExportSanitizer + quant-analysis 样板包)
           └─▶ I4 (WorkItem / Assignment / Artifact 后端数据层与 Host Commands)
                └─▶ I5 (Frontend OperationsDesk 首版，改造 KanbanSessionHub，保留 Canvas)
                     ├─▶ I6 (DeskStage 宏观泳道与 Workflow/UserGate 咬合)
                     │    └─▶ I7 (Master 结构化建项与项目内换装/增员闭环)  [依赖 I3 + I6]
                     │         └─▶ I10 (结案双通道复盘 + UserGate 脱敏回流) [依赖 I3 + I7]
                     └─▶ I8 (UsageLedger 用量与成本账本)
                          └─▶ I9 (EngineProfile 算力档位与时段主备/额度切备) [依赖 I3 + I8]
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

#### `I4` — `WorkItem` + `Assignment` + `Artifact` 数据层 + 独立 `Offices`（办公室总控台）骨架
- **前置依赖**：`I2`（可与 `I3` 并行）
- **本轮唯一主题**：新建 `work_items`、`work_item_assignments`、`work_item_artifacts` 三表与独立后端模块 `operations_desk`，提供 `WorkItemStatus` 状态机、多 `Bot` 认领、产出聚合查询与旧 `SessionStatus` 兼容投影，经 `HostCommandRegistry` + `HostEventBus` 暴露；**同步在顶栏新增独立一级 Tab `Offices`（办公室，顺位 `工作区 | 办公室 | 看板`）挂载 `OperationsDesk` 首版看板骨架**（展示 5 列 `WorkItemStatus`、置顶高亮 `pending_approval`、兼容显示历史 Session 卡片、支持新建/推进 `WorkItem` 并保留一键下钻 `Canvas`），**同时保持 `Kanban` 原有的 `Usage` 与 `Pulse` 完全纯净不混入总控台**。
- **涉及模块**：`crates/db/migrations/`、新增 `operations_desk` 领域服务、`crates/application`、`shared/types.ts`、顶栏导航（`Toolbar.tsx` / `IDELayout.tsx` / `hostSurfaceIds.ts`）与 `frontend/src/components/kanban/operations-desk/`（保留 `SessionCanvasView` 与原 `Kanban`）。
- **不动什么**：**不动 `Kanban`（`Usage / Pulse`）、`SessionCanvasView`（无限画板）与 `GroupSpace`**；本轮暂不画右侧产出合订本抽屉、项目 `Bot` 职能清单 Tab、`DeskStage` 泳道与 `UsageLedger`。
- **防返工契约**：`work_items.desk_stage_id` 预留为可空外键、`work_item_assignments` 预留 `override_skills_json / override_mcps_json`，看板顶栏预留泳道切换槽位、卡片底部预留用量微标插槽，`I5`/`I6`/`I8` 直接填充零返工。
- **自动化测试**：
  - 后端集成测试：`queued → active → pending_approval → changes_requested → active → pending_approval → completed → archived` 完整状态机与非法流转拦截；多 `Bot` 并发认领同一 `WorkItem`；旧 `Session` 兼容投影与引导标签脱敏；
  - 前端 `vitest`：顶栏 `[workspace, offices, kanban]` 顺位、`Offices` 独立 Stage 挂载、`Kanban` 保持纯净、看板 5 列渲染、`pending_approval` 高亮、新建/流转 `WorkItem` 与 `Canvas` 下钻回归；
  - `pnpm run generate-types:check`、`eslint --max-warnings 0`、实机浏览器点测与截图核对。
- **App 人工验收路径**：点击顶栏中央 **`工作区 | 办公室 | 看板`** 中的 **`办公室`** 即可直达 `WorkItem` 五列总控台（旧 Session 自动兼容映射不丢失，原 `看板` 仍保持计量统计与自动化任务不变）；亲手新建一条 `WorkItem`、指派 Bot、将其推进到 `pending_approval` 待审批列，并可一键下钻原有无限画板后返回办公室。

#### `I5` — `OperationsDesk` 老板审批抽屉与项目 `Bot` 清单完整版（保留 `Canvas`）
- **前置依赖**：`I4`
- **本轮唯一主题**：补齐 `OperationsDesk` 核心决策体验：
  - 右侧**产出合订本抽屉**（聚合展示该 `WorkItem` 关联的 `Collection` / `Artifact` / ADR / Git Diff 摘要）；
  - 底部常驻**老板审批操作条**（批准放行 `Approve` / 附意见打回 `Request Changes` / 单点暂停）；
  - 侧边/切换 Tab — **本项目 `Bot` 清单**（按 `Department` 分组，展示 `Role`、`WriteAccess` 只读锁徽章与挂载装备，点击可快速打开 `I2` 的装备配置）。
- **涉及模块**：`frontend/src/components/kanban/`（`operations-desk` 抽屉与清单子组件）、`operations_desk` 产出聚合与审批命令。
- **不动什么**：**不动 `SessionCanvasView`（无限画板）与 `GroupSpace` 核心交互**；不画 `DeskStage` 泳道切换与 `UsageLedger` 图表。
- **自动化测试**：
  - `vitest` 新增/扩展 `OperationsDesk.test.tsx`（合订本抽屉渲染、批准/打回触发正确 Host Command、按 `Department` 分组、`Canvas` 下钻）；
  - 回归通过既有 `SessionCanvasView.test.tsx`；`eslint --max-warnings 0` & `pnpm run frontend:build`。
- **App 人工验收路径**：在 App 首页总控台点开 `pending_approval` 卡片，右侧直接审阅聚合的报告/Diff 并点击「批准」或「附意见打回」，切到「本项目 Bot 清单」按职能核对只读锁与装备，再一键下钻回无限画板与群聊现场。

#### `I6` — `DeskStage` 宏观泳道引擎与 `Workflow / UserGate` 咬合
- **前置依赖**：`I3`、`I5`
- **本轮唯一主题**：落地 `desk_runs` 与 `desk_stages` 表，将 `FlowBlueprint` 实例化为带 `UserGate` 门禁的阶段泳道；把当前 `DeskStage` 纪律注入 `I2` 预留的 Layer 2 上下文；在 `OperationsDesk` 顶部点亮「Desk 泳道视图」。
- **涉及模块**：`crates/db/migrations/`、`operations_desk` 泳道编排子模块、`crates/workflows` 门禁桥接、`OperationsDesk` 泳道视图组件。
- **不动什么**：不做 `Master` 对话确认卡、不做 `UsageLedger`。
- **防返工契约**：`DeskStage` 出口门禁直接复用既有 `UserGate` 审批记录，不造第二套审批表。
- **自动化测试**：
  - 后端集成测试：未满足出口交付物或 `UserGate` 未通过时，推进下一 `DeskStage` 返回明确阻断错误；通过后自动流转并激活下一阶段 `WorkItem`；验证 Layer 2 上下文已注入目标 `Bot` 会话；
  - 前端 `vitest`：Desk 泳道列渲染与 `waiting_gate` 状态高亮。
- **人工验收标准**：真实跑通 2 个连续 `DeskStage`（`架构评审 → [UserGate 待老板审批] → 开发实现`），未审批前开发 `Bot` 不会被唤醒，老板在 `OperationsDesk` 点批准后自动推进。

#### `I7` — `Master` 结构化建项与项目内热换装/增员闭环
- **前置依赖**：`I3`、`I6`
- **本轮唯一主题**：为 `Master` 开放结构化 MCP / Host 工具（`asset_list`、`project_propose_setup`、`project_instantiate`、`project_bot_update_loadout`）；前端为 `Master` 渲染结构化提案确认卡；一键批准后事务性实例化完整 `Project + ProjectContext + DeskRun + GroupSpace + Bots`，并支持项目内热换装或增员。
- **涉及模块**：`crates/server/src/product_mcp.rs`（或对应 MCP 桥接）、`operations_desk` 事务性实例化器、前端确认卡组件。
- **不动什么**：不做跨引擎自动切备、不做结案复盘回流。
- **防返工契约**：实例化参数全部引用 `AssetPackage` ID 与 `engine_tier`，天然兼容 `I9` 算力路由。
- **自动化测试**：
  - 集成测试：同一 `FlowBlueprint` 分别实例化到 `Project A` 与 `Project B`，验证两边 `ProjectContext`、`Bot` 装备、`GroupSpace` 记忆物理隔离；
  - 集成测试：热更新 `Project A` 某 `Bot` 的 `DomainPack / Skill / MCP` 后下一回合立即生效，且 `Project B` 零受影响。
- **人工验收标准**：在 `Master` 对话框说“新建一个测试研发项目”，审查弹出的结构化组队/装备/目录挂载确认卡，点一次确认即自动建好全套泳道与 `Bot`；随后让 `Master` 给现有某 `Bot` 热加装一个 Skill，验证生效。

---

### Phase 3 — 用量账本、算力路由与市场复盘闭环

#### `I8` — `UsageLedger` 资源与成本消耗账本
- **前置依赖**：`I5`（可与 `I6`/`I7` 并行）
- **本轮唯一主题**：新建 `usage_ledger_entries` 表；在 `Turn` 终态事件挂钩确定性归集器，把 `conversation_usage_snapshots` 与执行耗时聚合到 `Project → DeskStage → WorkItem → Bot → Agent / Model`；在 `OperationsDesk` 预留插槽点亮用量微标与钻取明细。
- **涉及模块**：`crates/db/migrations/`、`operations_desk` 账本归集模块、`OperationsDesk` 用量展示组件。
- **不动什么**：不伪造无报告来源的 Token 数字（严格遵守 `ADR-0058` 诚实原则）。
- **防返工契约**：`usage_ledger_entries.failover_count` 字段本轮建好（默认 `0`），`I9` 直接写入，免改表。
- **自动化测试**：
  - 单元测试：多 `Bot`（含 `api_advisor` 与本地 CLI）并发完成同一 `WorkItem` 时，账本聚合值精确等于各底层 `Turn` 之和；缺失用量时保持 `None`（不填 `0`）；
  - 前端 `vitest`：`WorkItemCard` 用量微标与钻取面板渲染。
- **人工验收标准**：真实运行一轮多 `Bot` 任务后，在 `OperationsDesk` 卡片与项目顶栏直观看到每个 `Agent / Model` 的 Token、耗时与调用次数。

#### `I9` — `EngineProfile` 逻辑算力档位路由（Bot `详情` 页 Agent 时段 Schedule + 额度切备）
- **前置依赖**：`I3`、`I8`
- **本轮唯一主题**：新建 `engine_profiles` 表与独立 `engine_router` 模块；按星期/时段解析首选 `Agent + Model`，撞限流/额度错误时自动切备链并记录 `failover_count` 至 `UsageLedger`；首页 `Agent 配置` Tab 增加全局 `EngineProfile` 模板管理，并在 **Bot `详情 (details)` Tab 直接挂载该 Bot 的 Agent 绑定调度（何时使用哪个 Agent、主 Agent 额度用尽后的备用 Agent 切换链）**，资产导入自动映射 `engine_tier`。
- **涉及模块**：`crates/db/migrations/`、新增 `engine_router` 模块、`crates/agents` 失败分类复用、首页 `Agent 配置` Dockview Tab、Bot `详情 (details)` Tab（`AssistantDetailsSessionTab`）。
- **不动什么**：不引入任何违反合规红线的订阅制 CLI 反代代理。
- **防返工契约**：直接激活 `I2` 在 `collaboration_members` 预留的 `engine_profile_id` 列与 `I8` 预留的 `failover_count` 列，零返工。
- **自动化测试**：
  - 单元测试：工作日/周末分时段路由命中；主用返回限流/额度墙错误自动切换备选并递增 `failover_count`；全备选耗尽时诚实报错不静默吞错。
- **人工验收标准**：为某 `EngineProfile` 配置“主用（故意指向限流/无效端点）→ 备用（可用 `api_advisor` 或本地 CLI）”，触发任务验证自动切备成功且账本准确记录 `failover_count = 1`。

#### `I10` — 结案双通道复盘与 `UserGate` 脱敏回流市场闭环
- **前置依赖**：`I3`、`I7`
- **本轮唯一主题**：在 `FlowBlueprint` 结案阶段支持双通道复盘提案（`project_private` vs `market_candidate`）；`market_candidate` 经 `ExportSanitizer` 强校验后进入 `OperationsDesk` 的 `pending_approval`（展示脱敏 Diff）；老板批准后自动递增 SemVer 更新本地 `asset_packages`。
- **涉及模块**：`asset_registry`（版本递增与回写）、`operations_desk`（复盘审批流转）、前端 Diff 审批视图。
- **不动什么**：不做未经人工批准的自动回写。
- **自动化测试**：
  - 集成测试：含私有路径/密钥的 `market_candidate` 提案被 `ExportSanitizer` 硬阻断；合法提案批准后资产包版本由 `1.0.0 → 1.0.1`，且旧项目运行记录保持快照不变；`project_private` 条目绝不进入 `asset_packages`。
- **人工验收标准**：完整跑完一轮真实任务并触发复盘，在 `OperationsDesk` 审阅两条分流提案：私密条目确认写入本项目知识库，通用改进批准后在 L2 资产列表看到新版本号生效。

---

## 4. 每轮 Commit 执行节奏检查表（防飘移）

每开启一轮迭代（如 `I1`），固定按 5 步收口后再进入下一轮：
1. **核对前置**：确认上一轮已 Commit 且工作区干净；复读 [`02-domain-design.md`](02-domain-design.md) 锁定本轮标识符。
2. **仅改本轮边界**：严格遵守本轮「不动什么」，若发现跨轮需求记入待办、不顺手改。
3. **跑齐本轮自动化测试与底线门禁**（含 `arch:check` / `generate-types:check` / `frontend:build` / Sidecar Binary 重编）。
4. **实机启动与截图复核（UI 改动必做）**：在隔离或真实本地运行态打开最新构建产物，实际点通本轮功能并查看截图确认入口明显、交互和视觉无误后，再给出带精确入口位置与每步预期结果的详细人工验收指引。
5. **过本轮人工验收标准**（用户实机确认符合预期）。
6. **独立 Commit 封板**：按一轮原子提交入本地 Git，写清本轮改动与实测结果，再开下一轮。
