# 04 — 最小迭代拆分与逐轮验收门禁（1 Iteration = 1 Commit）

> **目标与防返工原则**：本文档将 [`03-architecture.md`](03-architecture.md) 拆解为 **11 个严格单调递增的最小迭代（`I1`–`I11`）+ 1 个基线封板检查点（`I0`）**。每一轮严格遵循**「单一主题、只增不改旧表、前向预留接口、独立可测、每轮一 Commit」**，确保第 `N+1` 轮只在第 `N` 轮之上做加法，最大限度消除回头改上一轮代码或数据的返工。
>
> **状态说明**：`I0`–`I6` 已完成验收并本地封板；`I7` 代码已本地提交（`6fdbf65`），其卡片式收件箱由 `I8` 审阅台取代。`I7` 与 `I8` 已合并验收并本地封板，`I9`–`I11` 为按最高产品愿景 [`00-vision.md`](00-vision.md) 对齐的目标态实施计划。每轮开发前必须先读 [`00-vision.md`](00-vision.md) 与 [`02-domain-design.md`](02-domain-design.md) 锁定边界、命名与枚举。

---

## 1. 防返工的四条硬工程规则

1. **契约先行，实现在后**：`I1` 一次性把所有核心枚举（`AssetKind`、`WriteAccess`、`Department`、`WorkItemStatus`、`DeskStageStatus`、`PromotionScope`）落到 `crates/api-types` 并生成 `shared/types.ts`，后续 10 轮直接消费，**禁止改名或重定义**。
2. **数据库只做增量迁移，绝不推倒重建**：后续迭代用到的可选外键（如 `work_items.desk_stage_id`、`collaboration_members.engine_profile_id`）与可选上下文槽位（如 5 层装配器里的 `DeskStage` 层）在首次建表/建接口时即预留为 `NULL` / `Option`，接入时纯填值、零重构。
3. **新业务逻辑严禁塞进 `crates/server/src/host/surface.rs`**：为守住 `pnpm run arch:check`（I2 端口纯净 ratchet），所有新增领域服务独立建模块/服务层，通过 `HostCommandRegistry` 单接缝暴露。
4. **每轮必过统一底线门禁（Commit Gate）**：
   - 后端改动：`cargo test`（定向 crate）+ `cargo check -p server --bin dimo-server`
   - 涉及跨端类型或 SQL：`pnpm run generate-types:check` + `pnpm run prepare-db`
   - **涉及新增或修改 `DomainCommand` / `HostCommand`**：必须同步跑通 Electron 壳层 IPC 契约全量测试与打包：`pnpm --dir electron exec vitest run src/main/ipc.test.ts`（强制校验 `shared/hostCommands.ts` 中每一条命令均通过 `isValidHostCommandName` 与白名单）+ `pnpm --dir electron run check` + `pnpm --dir electron run build`
   - 前端改动：`eslint --max-warnings 0` + 对应 `vitest` 单测 + `tsc --noEmit` + `pnpm run frontend:build`
   - **实机 UI 渲染与截图复核（凡涉及前端页面 / 入口 / 交互改动的迭代强制增加）**：单元与集成测试全部通过后、交付人工验收前，**必须使用最新编译的 `dimo-server` 与 `frontend/dist` 启动隔离实机实例并用真实浏览器 / Desktop App 打开界面**，实际点击走通本轮核心功能并检查控制台零报错，然后**截图并逐张视觉核对**：① 新功能入口在默认主流程下清晰可见、不被折叠或藏在无标签窄栏角落；② 文案无内部标签/系统提示词/技术术语泄漏；③ 布局无截断、错位或对比度异常。随后再整理带具体入口路径与操作步骤的详细验收指引。
   - 全轮通用：`pnpm run arch:check` 0 违规 + 保留面（`Canvas` / `GroupSpace`）零回归。
   - 不将 `/tmp` 探索性结果写成最终通过；所有最终结论必须基于最终提交内容重跑。
   - 严禁用 `it.fails`、放宽阈值、删除断言或 mock 掉真实路径让测试变绿。
   - 不新增任何治理脚本或包装门禁。
   - UI 改动必须遵守 [`DESIGN.md`](../../DESIGN.md) 与 [`frontend/CLAUDE.md`](../../frontend/CLAUDE.md)。

---

## 2. 迭代依赖全景（严格单调，无环依赖）

```text
I0 (基线封板 ✅)
 └─▶ I1 (领域枚举 + WriteAccess::ReadOnly 硬锁 ✅)
      └─▶ I2 (ProjectContext 隔离 + Bot 装备字段 + 5 层上下文装配 ✅)
           ├─▶ I3 (L2 AssetPackage 本地注册表 + ExportSanitizer + quant-analysis 样板包 ✅)
           └─▶ I4 (WorkItem / Assignment / Artifact 数据层 + 独立 Offices 一级入口与基础流转 ✅)
                └─▶ I5 (Work / DeskStage / TalkWorkLink 数据层 + Project 右键复制/归档库/删除 + Offices 左项目/上画布/下 Work 甘特图 + Workspace 纯 Free Tabs ✅)
                     └─▶ I6 (全局悬浮 Master 机器人图标/聊天窗 + Offices 浮动窗口系统: Desk群聊/交付物审阅+Master查证/项目设置与就地设定窗 ✅)
                          ├─▶ I7 (Workspace 跨项目待审批与归档工作台 + 一键跳转 Offices 项目上下文；卡片审阅形态由 I8 取代)
                          │    └─▶ I8 (交付物审阅台：审阅队列 + 逐处 diff / 图片圈选批注 + 右键问 Master + 打回 Desk/Bot 完善/重做) [依赖 I6 + I7]
                          ├─▶ I9 (空项目从 0 起盘 + 项目设置范式加载 + Offices 无限画布手工编辑套件 + Master 查库优先/从 0 生成闭环) [依赖 I3 + I5 + I6]
                          │    └─▶ I11 (结案双通道复盘 + UserGate 脱敏回流资产市场) [依赖 I3 + I9]
                          └─▶ I10 (隔离任务队列 + EngineProfile 算力路由 + Kanban 成本与 Agent 风险审计台) [依赖 I3 + I5]
```

---

## 3. 逐轮最小迭代明细（Scope / 防返工契约 / 测试 / 验收标准）

### `I0` — 基线封板（✅ 已封板）
- **本轮落地范围**：收口重构前既有改动（`local_cli` / `api_advisor` 修复、Dockview `Agent/Skills/MCP` Tab、`docs/refactors/`），并解决 `crates/server/src/host/surface.rs` 超出 `arch:check` I2 ratchet 的 2 处 pool 直连，形成干净 Git 基线。
- **复用承接**：`arch:check` 0 违规自此成为全部后续迭代的持续底线门禁。

---

### Phase 1 — 领域隔离基石（Backend Core & Contracts）

#### `I1` — 领域枚举宪法落代码 + `WriteAccess::ReadOnly` 硬锁（✅ 已完成，3 笔独立提交）
- **前置依赖**：`I0`
- **本轮唯一主题**：把 [`02-domain-design.md`](02-domain-design.md) 全部锁定枚举落进 `crates/api-types` 并生成 `shared/types.ts`；扩展 `collaboration_members.write_access` 支持 `read_only` 并在运行期实施只读硬拦截（启动白名单、漂移熔断、Kiro 切档阻断、多跳递归断连、多父级 BFS 继承）。
- **涉及模块**：`crates/api-types`、`crates/db/migrations/`、`crates/agents`、`crates/conversations`、`crates/server`、`shared/types.ts`。
- **说明**：纯后端地基已完成；对应的 Bot 界面切换开关与只读锁徽章在 `I2` 随 Bot 装备控制面一并露出，方便在 App 内直接一键体验。

#### `I2` — `ProjectContext` 隔离盒 + `Bot` 归属/权限/装备/记忆开关 + 5 层上下文装配器（✅ 已封板）
- **前置依赖**：`I1`
- **本轮落地范围**：已落地 `project_contexts` 表与 `collaboration_members` 的项目归属/职能/装备/记忆开关列（`project_id`、`department`、`engine_profile_id`、`mounted_skills_json`、`mounted_mcps_json`、`memory_enabled`）；`crates/conversations` 5 层确定性上下文装配器（`ProjectContext` 透传、Layer 5 记忆注入开关与跨项目记忆隔离、按 `Bot` 过滤非只读 MCP 白名单）；`collaboration.projectContext.get/upsert`、`collaboration.member.profile.get/update` 与 `collaboration.member.previewContext` 方法面（经 `collaboration_call` 承载）；App 侧 Bot 详情 4-Tab（详情 / 资产 / 任务 / 人设）信息架构、一键「预览 5 层上下文」与右键「Bot 设置」入口。
- **防返工契约**：5 层装配器签名预留 `desk_context: Option<&DeskStageContext>`（`I6` 直接填值，不改接口）；新字段全空时自动兼容既有 `persona_prompt`，旧 Bot 行为零破坏；`collaboration_members` 预留可空 `engine_profile_id` 供 `I10` 直接复用、免二次改表；新增命令全部注册在 `collaboration` / 独立模块，绝不往 `surface.rs` 新增 `.pool` 直连；Bot 详情 4-Tab 信息与 5 层上下文一一对应，`I3` 的领域包槽位与 `I10` 的时段调度均挂载在该结构上，不重排。

#### `I3` — L2 `AssetPackage` 本地注册表 + `ExportSanitizer` + `DomainPack` L0/L1 渐进披露 + `quant-analysis` 样板包（✅ 已封板）
- **前置依赖**：`I2`
- **本轮落地范围**：已落地 `asset_packages` 表与 `collaboration_members.mounted_domain_packs_json`、独立 `asset_registry` 模块（加载/校验本地 5 类 `AssetKind` 目录并同步入库，标准 `.zip` 两阶段全量检验导入）、导出脱敏门禁 `ExportSanitizer`（物理仅读 Layer 1–3）、`asset.package.list / get / sync / export / export_zip / import_zip / set_enabled` 命令、`quant-analysis` 5 类本地样板资产包（`assets/firm-packages/`）、`DomainPack` L0/L1 渐进式披露与逐层 Token 估算，以及首页「资产包」面板与 Bot 资产页 `DomainPack` 多选勾选器。
- **防返工契约**：`asset.json` Schema 一步到位包含 `engine_tier` 逻辑槽位（`I10` 接入后无需修改任何已沉淀资产包）；Layer 3 `DomainPack` 渐进披露与逐层 Token 估算直接复用至 `I6`/`I7`/`I9`。

---

### Phase 2 — `OperationsDesk` 改造与 `Master` 闭环

#### `I4` — `WorkItem` + `Assignment` + `Artifact` 数据层 + 独立 `Offices` 一级入口骨架（✅ 已完成，已通过实机截图验证并本地封板）
- **前置依赖**：`I2`（可与 `I3` 并行）
- **本轮落地范围**：已落地 `work_items`、`work_item_assignments`、`work_item_artifacts` 三表增量迁移与 `operations_desk` 后端服务（状态机、多 `Bot` 并发认领、跨项目隔离、遗留会话投影与 `<dimo-private-bootstrap>` 引导标签脱敏、8 个 `ops_desk.*` 命令与 `HostEventBus` 实时推送）；顶栏落地独立三级架构 **`工作区 | 办公室 | 看板`** 并保持 `Kanban`（`Usage / Pulse`）纯净。
- **复用承接**：三表、状态机、API/Hooks、`CreateWorkItemDialog` 与顶栏三级路由在 `I5`–`I11` 中 100% 直接复用；扁平审批队列卡片将在 `I7` 演进为 `Workspace` 跨项目待审批与归档工作台，并由 `I8` 进一步重做为「审阅队列 + 审阅台」。

#### `I5` — `Work / DeskStage / TalkWorkLink` 数据层 + `Project` 右键复制/归档库/删除 + `Offices` 全息分屏 + `Workspace` 收口纯 Free Tabs（✅ 已封板）
- **前置依赖**：`I3`、`I4`
- **本轮落地范围**：已落地 `works`、`desk_stages`、`talk_work_links` 三表、`projects.archived_at`、`work_items` 可空 `work_id` 与甘特时间列、`work_item_assignments` 的 `agent_task_id` / `agent_session_id` 执行关联列（与人机 `Talk` 物理分离）；`ops_desk.topology.get`、`ops_desk.work.create` 与 `project.archive / restore / duplicate` 命令；`Offices` 左项目导航（右键复制/归档库/删除）+ 上无限画布 + 下多 `Work` 行级甘特弹性分屏；`Workspace` 收口为纯 Free Tabs（顶栏画布切换移除、无限画布唯一归属 `Offices`）。
- **防返工契约**：`desk_stages.edges_json` 一步到位包含 `edge_kind: 'flow' | 'loop'` 与 `deliverable_label`，`I9` 直接复用同一节点/边数据结构开启编辑态；`talk_work_links` 与 `work_item_assignments.{agent_task_id, agent_session_id}` 提前落表，`I6`/`I10` 零改表直接接入；`@xyflow/react` 依赖与既有画布基础能力严禁删除，`Offices` 上半区稳定复用。

#### `I6` — 全局悬浮 `Master` 管家图标/聊天窗 + `Offices` 浮动窗口系统（Desk 群聊 / 交付物审阅+查证 / 项目设置与就地设定窗）（✅ 已封板）
- **前置依赖**：`I5`
- **本轮落地范围**：已落地全局可拖拽悬浮 `Master` 图标与展开/收回聊天窗（沿用自定义 Logo / 头像能力，跨 `Workspace / Offices / Kanban` 根层挂载，支持注入页面上下文）；`OfficeFloatingWindowHost` 浮动窗口系统——点 `Desk` 开多 `Bot` 群聊窗（复用 `GroupSpace`）、点交付物开审阅窗并可一键问 `Master`（后端交付物只读溯源：Host 命令 `ops_desk.artifact.provenance` / MCP 工具 `ops_inspect_artifact_provenance`）、项目右键 `项目设置` 浮窗与就地 `Bot / Agent / Skill / MCP` 设定浮窗（直接挂载 `I2/I3` 设定组件）。
- **防返工契约**：`OfficeFloatingWindowHost` 仅作薄窗口壳层，内部内容组件 100% 复用 `Workspace` Free Tabs 的同一份组件，杜绝双份维护；`OfficeProjectSettingsWindow` 预留「流程范式（FlowBlueprint）」区块槽位，供 `I9` 无缝开放范式选择与预览绑定；Desk 群空间锚定、`data-floating-layer` 浮层、群聊组件复用边界与 MCP 工具同步约束见 [`03-architecture.md`](03-architecture.md) §2.4。

#### `I7` — `Workspace` 面向人的跨项目审批与归档工作台（Free Tabs）+ `Workspace ↔ Offices` 跳转闭环（代码已提交 `6fdbf65`；卡片审阅形态由 `I8` 取代，已合并封板）
- **前置依赖**：`I5`、`I6`
- **已提交范围**：跨项目只读聚合命令 `ops_desk.inbox.list`（复用 `I4` 三表，按紧急度聚合全部项目的 `pending_approval` 待审批单与 `completed` 待归档产出）；`Workspace`「待办与审批中心」卡片工作台；每张单子的「在办公室查看上下文」一键跳转（切换 `Offices`、选中对应 `Project`、聚焦高亮所属 `Desk` 并在甘特图定位对应行）。
- **验收口径**：`ops_desk.inbox.list` 聚合与 `Workspace ↔ Offices` 跳转上下文能力保留，由 `I8` 审阅队列直接复用；卡片式跨项目收件箱形态由 `I8`「左栏审阅队列 + 审阅台」取代，不再单独验收，`I7` 与 `I8` 合并验收封板。

#### `I8` — 交付物审阅台（Review Studio）：左栏审阅队列 + 逐处修改 diff / 图片圈选批注 + 右键问 `Master` + 打回 `Desk` / `Bot`（完善 / 重做）（已本地封板）
- **前置依赖**：`I6`、`I7`；设计契约全文见 [`06-review-studio.md`](06-review-studio.md)（[`ADR-0093`](../adr/0093-review-studio.md)），本节不再维护第二份范围与门禁清单。
- **目标**：把 `I7` 的卡片式收件箱重做为面向「结果交付与决策」的审阅形态——左栏「审阅队列」选单，主区「审阅台」逐处审阅并写批注，右键问 `Master` 查证，最后一键打回 `Desk` / 指定 `Bot`（完善 / 重做）或批准 / 归档；`I7` 与 `I8` 合并验收封板。
- **不动什么**：不改 `ReviewProvider` 的行为与旧 attempt 评论流程；不做多人协同审阅、Markdown 渲染视图批注锚定、视频标注与画布编辑（归 `I9`）。
- **验收门禁**：自动化测试命令、实机截图门禁与人工验收路径统一以 [`06-review-studio.md`](06-review-studio.md) §15 为唯一权威源；开工前先以独立前置整理提交清理代码注释中残留的旧迭代编号（清单见 §15，不与 `I8` 功能提交混杂）。

#### `I9` — 空项目从 0 起盘 + `项目设置` 范式加载 + `Offices` 无限画布手工编辑套件 + `Master` 查库优先/从 0 生成闭环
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
  - **旧项目兼容**：I5 已落地的无绑定拓扑（有阶段、无范式绑定）保留原拓扑与实例，可查看、编辑与运行；来源无法可靠确认时标注为「未知」并给出明确提示；若有可靠且可验证的来源记录，则如实展示。I9 不得将任意范式事后绑定为其来源，也不得仅凭名称、单条运行记录或拓扑相似性推断或伪造来源。如未来确需迁移或关联，须明确区分「来源」与「关联」，并保证兼容既有数据。
- **涉及模块**：`crates/conversations/src/operations_desk/`、`crates/conversations/src/asset_registry/`、`crates/workflows`、`crates/dimo-mcp` 与 `crates/delegation/src/host_features.rs`（`Master` 工具面暴露与分发）、`frontend/src/components/offices/`（画布编辑器与新建实例对话框）、项目创建表单与范式选择框、`Master` 确认卡组件。
- **依赖与契约**：复用 `I3` 的已登记资产列表与内容读取，以及 `I5` 的项目拓扑与实例模型；新增 Host 命令按既有单接缝约定注册，具体签名在实现时确定。
- **不动什么**：不做跨引擎额度切备、不做结案复盘回流；不做同项目多范式并存（需另设隔离）与已绑定项目换范式。
- **防返工契约**：画布编辑、范式绑定与 `Master` 建项共享同一套 `FlowBlueprint / DeskStage` 事务写入器与 `AssetPackage` ID 引用；项目拓扑为快照，资产包仅作溯源引用。
- **自动化测试 + 实机截图门禁**：拓扑编辑保存与非法环路校验单测、多项目隔离实例化集成测试、前端画布增删节点/拉入 Bot 单测与实机截图核验；两种已登记范式分别初始化两个项目且互不串味；已绑定但未初始化的项目须经确认后才初始化；同一项目两个实例共享拓扑、任务与进度独立；资产版本变更、重新导入与新建实例均不覆盖已编辑拓扑；取消、缺包、无效范式与写入失败可见且可恢复；无来源的既有拓扑保留原样且来源标注未知，不被覆盖或事后绑定；依赖缺失资源的操作给出可恢复提示；范式选择框的列表、预览、确认与取消，以及 `Master` 提案确认卡中的范式展示。
- **App 人工验收路径**：在 `Offices` 画布开启编辑，新增一个 Desk、拉入新 Bot 并连一条风控反馈 Loop 边保存刷新验证持久化；唤起悬浮 `Master` 对话“按量化范式建一个新项目”，确认提案卡（展示建议范式 ID、版本与预览）一键落成。用 `quant-analysis` 与 `quant-multi-model-dev` 两种已登记范式各建一个项目，拓扑分别正确；在其中一个项目内新建两个实例，确认共享拓扑而任务与进度各自独立；编辑画布后修改资产版本或新建实例，项目拓扑保持不变；制造取消、缺包、无效范式场景，确认提示可见且可恢复；禁用已绑定项目的范式包后，既有拓扑与实例仍可见；若新建实例依赖该缺失资源，则给出可恢复提示；对来源无法可靠确认的 I5 旧项目，确认拓扑与实例保留、来源显示为未知且不伪造来源；有可靠且可验证来源的项目则如实展示。

---

### Phase 3 — 隔离任务队列、`Kanban` 成本与风险审计台及市场复盘闭环

#### `I10` — 隔离任务队列 + `EngineProfile` 算力路由 + `Kanban` 升级为「成本与 Agent 风险审计台」
- **前置依赖**：`I3`、`I5`
- **本轮唯一主题**：
  1. **隔离任务队列与 `EngineProfile` 路由**：落地 `engine_profiles` 表、`usage_ledger_entries` 表与 Host 侧 **Agent/Bot 串并行隔离任务队列调度器**——按 `EngineProfile` 并发上限与 `WriteAccess` 锁管理同 Desk 多 Bot（如 3 个数据源采集 Bot）的串行排队或隔离并发，支持分时段主备与撞限流/额度墙自动切备，实时将 `queued / running / blocked` 与切备次数回写至 `work_item_assignments`（驱动 `Offices` 甘特图）与 `usage_ledger_entries`；
  2. **`Kanban` 升级为成本与风险审计台**：面向成本与风险审计重构 `Kanban` 视图——① **成本审计**（按 `Project → Work → DeskStage → WorkItem → Bot → Agent/Model` 诚实钻取 Token、费用与耗时，缺失值绝不伪造 `0`）；② **Agent 使用风险审计**（汇总 `read_only` 写操作拦截记录、限流/切备告警、失败率与异常高消耗任务，支持一键跳转 `Offices` 干预）。
- **涉及模块**：`crates/db/migrations/`、新增 `engine_router` 与隔离队列模块、`crates/agents` 失败分类复用、`operations_desk` 账本归集、`frontend/src/components/kanban/`（成本与风险审计视图）、Bot `详情` Tab 调度配置。
- **不动什么**：不引入违反合规红线的订阅制 CLI 反代；不伪造无协议来源的 Token 数字（`ADR-0058`）。
- **自动化测试 + 实机截图门禁**：串/并行隔离队列单测（同受限引擎严格互斥排队、独立引擎真并发）、时段主备与撞额度切备单测、成本账本精确加和单测、`Kanban` 审计台前端单测与实机截图核验。
- **App 人工验收路径**：在同一 Desk 并发派发 3 个受限引擎任务，在 `Offices` 甘特图观察有序排队与依次执行；故意触发主用限流验证自动切备；切到 **`看板`** 查看跨项目成本钻取与 Agent 风险审计日志。

#### `I11` — 结案双通道复盘与 `UserGate` 脱敏回流资产市场闭环
- **前置依赖**：`I3`、`I9`
- **本轮唯一主题**：在 `FlowBlueprint` 结案阶段支持双通道复盘提案（`project_private` vs `market_candidate`）；`market_candidate` 经 `ExportSanitizer` 强校验后以待审批交付物形式进入 `Workspace` 审阅队列与审阅台（`I8`）（展示脱敏 Diff，支持唤起全局 `Master` 讨论）；老板批准后自动递增 SemVer 更新本地 `asset_packages`。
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
