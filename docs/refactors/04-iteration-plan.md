# 04 — 最小迭代拆分与逐轮验收门禁（1 Iteration = 1 Commit）

> **目标与防返工原则**：本文档将 [`03-architecture.md`](03-architecture.md) 拆解为 **10 个严格单调递增的最小迭代（`I1`–`I10`）+ 1 个基线封板检查点（`I0`）**。每一轮严格遵循**「单一主题、只增不改旧表、前向预留接口、独立可测、每轮一 Commit」**，确保第 `N+1` 轮只在第 `N` 轮之上做加法，最大限度消除回头改上一轮代码或数据的返工。
>
> **状态说明**：本计划中 `I1`–`I10` 均属**目标态实施计划**；每轮开发前必须先读 [`02-domain-design.md`](02-domain-design.md) 锁定命名与枚举。

---

## 1. 防返工的四条硬工程规则

1. **契约先行，实现在后**：`I1` 一次性把所有核心枚举（`AssetKind`、`WriteAccess`、`Department`、`WorkItemStatus`、`DeskStageStatus`、`PromotionScope`）落到 `crates/api-types` 并生成 `shared/types.ts`，后续 9 轮直接消费，**禁止改名或重定义**。
2. **数据库只做增量迁移，绝不推倒重建**：后续迭代用到的可选外键（如 `work_items.desk_stage_id`、`collaboration_members.engine_profile_id`）与可选上下文槽位（如 5 层装配器里的 `DeskStage` 层）在首次建表/建接口时即预留为 `NULL` / `Option`，接入时纯填值、零重构。
3. **新业务逻辑严禁塞进 `crates/server/src/host/surface.rs`**：为守住 `pnpm run arch:check`（I2 端口纯净 ratchet），所有新增领域服务独立建模块/服务层，通过 `HostCommandRegistry` 单接缝暴露。
4. **每轮必过统一底线门禁（Commit Gate）**：
   - 后端改动：`cargo test`（定向 crate）+ `cargo check -p server --bin dimo-server`
   - 涉及跨端类型或 SQL：`pnpm run generate-types:check` + `pnpm run prepare-db`
   - 前端改动：`eslint --max-warnings 0` + 对应 `vitest` 单测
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

#### `I1` — 领域枚举宪法落代码 + `WriteAccess::ReadOnly` 硬锁
- **前置依赖**：`I0`
- **本轮唯一主题**：把 [`02-domain-design.md`](02-domain-design.md) 全部锁定枚举落进 `crates/api-types` 并生成 `shared/types.ts`；扩展 `collaboration_members.write_access` 支持 `read_only` 并在运行期实施只读硬拦截。
- **涉及模块**：`crates/api-types`、`crates/db/migrations/`、`crates/conversations`（`isolated_workspace` / `roles/lifecycle`）、`shared/types.ts`。
- **不动什么**：不改 `prompt.rs`、不建 `project_contexts`、不改前端看板。
- **防返工契约**：所有枚举采用 `#[serde(rename_all = "snake_case")]` + `#[derive(TS)]`，后续所有迭代直接导入使用，零重复定义。
- **自动化测试**：
  - `cargo test -p api-types`（序列化/反序列化全枚举字面量锁死测试）
  - `cargo test -p db`（migration 升级与 `CHECK` 约束测试，验证非法 `write_access` 被拒、`read_only` 合法）
  - `cargo test -p conversations write_access`（验证 `read_only` Bot 绝不创建写 Worktree、锁定只读执行模式）
  - `pnpm run generate-types:check` & `pnpm run arch:check`
- **人工验收标准**：启动桌面端，既有 `Bot` 全部正常加载；将任一 `Bot` 设为 `read_only` 后发写文件指令，系统从权限/工作区层拦截，而非仅靠 Prompt 劝说。

#### `I2` — `ProjectContext` 隔离盒 + `Bot` 归属/装备字段 + 5 层确定性上下文装配器
- **前置依赖**：`I1`
- **本轮唯一主题**：落地 `project_contexts` 表与 `collaboration_members` 的项目归属/职能/装备列；在 `crates/conversations/src/collaboration/prompt.rs` 实现 5 层确定性上下文装配器与按 `Bot` 透传 `Skill / MCP` 白名单。
- **涉及模块**：`crates/db/migrations/`、`crates/db/src/models/`、`crates/conversations/src/collaboration/prompt.rs`、会话启动 MCP/Skill 过滤层。
- **不动什么**：不建 L2 资产市场 UI、不改 `KanbanSessionHub`、不引入 `DeskStage` 运行态表。
- **防返工契约**：
  - 5 层装配器签名预留 `desk_context: Option<&DeskStageContext>`（本轮传 `None`，`I6` 直接填值，不改接口）；
  - 当新字段全空时自动兼容既有 `persona_prompt`，旧 Bot 行为零破坏；
  - `collaboration_members` 同步预留可空 `engine_profile_id`，`I9` 直接复用，免二次改表。
- **自动化测试**：
  - 单元测试：5 层拼接顺序确定性快照测试；旧单段 `persona_prompt` 兼容测试；项目 A 与项目 B 的 `ProjectContext` 零串味测试；`read_only` Bot 自动过滤非只读 MCP 工具测试。
  - `cargo test -p conversations collaboration::prompt` & `pnpm run arch:check`
- **人工验收标准**：把 `quant-analysis` 的项目红线迁入 `project_contexts`，清空 4 个 `Bot` 人设里的项目路径后，在现有 `GroupSpace` 提问，确认各 Bot 仍准确遵守 `quant-analysis` 红线且只读顾问无法越权。

#### `I3` — L2 `AssetPackage` 本地注册表 + `ExportSanitizer` + `quant-analysis` 首个样板包
- **前置依赖**：`I2`
- **本轮唯一主题**：落地 `asset_packages` 表与独立 `asset_registry` 模块（加载/校验本地 5 类 `AssetKind` 目录）；实现导出脱敏门禁 `ExportSanitizer`；暴露 `asset.package.*` 命令；沉淀 `quant-analysis` 对应的 `FlowBlueprint + DomainPack + Role` 首个本地资产包。
- **涉及模块**：`crates/db/migrations/`、新增 `asset_registry` 服务模块、`crates/application`（`HostCommandRegistry`）、本地样例资产包目录。
- **不动什么**：不建远程在线市场服务端、不改 `KanbanSessionHub`。
- **防返工契约**：`asset.json` Schema 一步到位包含 `engine_tier` 逻辑槽位字段（`I9` 落地前走默认引擎映射，`I9` 接入后无需修改任何已沉淀资产包）。
- **自动化测试**：
  - 单元测试：合法/非法 `asset.json` 与四段式 ID（`<ns>/<kind>/<slug>@<semver>`）解析测试；
  - 脱敏负例测试：`ExportSanitizer` 必须拦截含 `/mnt/d/`、`/home/`、`C:\`、仓库名、`sk-...` API Key 的导出请求；
  - 正例测试：只读取 Layer 1–3 成功导出干净 `FlowBlueprint` 并重新导入解析一致。
- **人工验收标准**：经命令将 `quant-analysis` 抽象导出为 `local/flow_blueprint/multi-model-dev@1.0.0` 与 `local/domain_pack/quant-risk-guard@1.0.0`，肉眼审查导出的 `asset.json` 与 `persona.md`，确认零私有路径、零密钥、零仓库名泄漏。

---

### Phase 2 — `OperationsDesk` 改造与 `Master` 闭环

#### `I4` — `WorkItem` + `Assignment` + `Artifact` 聚合数据层与 Host Commands（纯后端）
- **前置依赖**：`I2`（可与 `I3` 并行）
- **本轮唯一主题**：新建 `work_items`、`work_item_assignments`、`work_item_artifacts` 三表与独立后端模块 `operations_desk`，提供 `WorkItemStatus` 状态机、多 `Bot` 认领、产出聚合查询与旧 `SessionStatus` 兼容投影，并经 `HostCommandRegistry` + `HostEventBus` 暴露。
- **涉及模块**：`crates/db/migrations/`、新增 `operations_desk` 领域服务、`crates/application`、`shared/types.ts`。
- **不动什么**：不改前端 UI、不新建 `desk_runs / desk_stages` 运行逻辑。
- **防返工契约**：`work_items.desk_stage_id` 预留为可空外键、`work_item_assignments` 预留 `override_skills_json / override_mcps_json`，`I6` 与 `I7` 零改表直接复用。
- **自动化测试**：
  - 集成测试：`queued → active → pending_approval → changes_requested → active → pending_approval → completed → archived` 完整状态机与非法流转拦截；
  - 多 `Bot` 并发认领同一 `WorkItem` 关联不同 `Conversation` 与独立 `Workspace`；
  - 聚合查询正确返回关联 `Collection`、`Artifact` 与旧 `Session` 兼容条目；
  - `pnpm run generate-types:check` & `pnpm run arch:check`。
- **人工验收标准**：通过 API / 集成测试完成一条 `WorkItem` 创建、认领、挂产物、置为 `pending_approval`、老板打回再批准的全链路验证。

#### `I5` — 前端 `OperationsDesk` 首版上线（改造 `KanbanSessionHub`，保留 `Canvas`）
- **前置依赖**：`I4`
- **本轮唯一主题**：将 `KanbanSessionHub` 升级为 `OperationsDesk` 首版：
  - 按 `WorkItemStatus` 展示老板看板（置顶高亮 `pending_approval` 待审批列），兼容展示历史未归属 Session；
  - `WorkItemCard` 展示认领 `Bot` 头像组、状态、产出计数、单点暂停与“下钻 `Canvas / GroupSpace`”入口；
  - 右侧产出合订本抽屉（聚合展示 `Collection / Artifact / Diff`）+ 老板审批条（批准 / 附意见打回）；
  - 项目内 `Bot` 清单 Tab（按 `Department` 分组，展示 `Role`、`WriteAccess` 只读锁徽章与挂载装备）。
- **涉及模块**：`frontend/src/components/kanban/`（重构为 `operations-desk` 视图组件）、只读消费 `shared/types.ts`、`BackendTransport`。
- **不动什么**：**不动 `SessionCanvasView`（无限画板）与 `GroupSpace` 核心交互**；不画 `DeskStage` 泳道切换与 `UsageLedger` 图表。
- **防返工契约**：在 `OperationsDesk` 顶部预留视图切换槽位（给 `I6` 挂载 Desk 泳道视图），在 `WorkItemCard` 底部预留用量微标插槽（给 `I8` 挂载 `UsageLedger`），避免后续大改布局。
- **自动化测试**：
  - `vitest` 新增 `OperationsDesk.test.tsx`（分栏渲染、审批/打回触发正确 Host Command、按 `Department` 分组、`Canvas` 下钻）；
  - 回归通过既有 `SessionCanvasView.test.tsx` 与 `KanbanSessionHub` 相关回归用例；
  - `eslint --max-warnings 0` & `pnpm run frontend:build`。
- **人工验收标准**：打开 `Dimo-Dev` 首页总控台，能一眼看到待审批单、点开右侧直接审阅报告/Diff 并点击批准或打回、查看本项目按职能分组的 `Bot` 清单，且点击下钻可秒切回原有无限画板与群聊现场。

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

#### `I9` — `EngineProfile` 逻辑算力档位路由（时段主备 + 额度切备）
- **前置依赖**：`I3`、`I8`
- **本轮唯一主题**：新建 `engine_profiles` 表与独立 `engine_router` 模块；按星期/时段解析首选 `Agent + Model`，撞限流/额度错误时自动切备链并记录 `failover_count` 至 `UsageLedger`；首页 `Agent 配置` Tab 增加 `EngineProfile` 配置面板，资产导入自动映射 `engine_tier`。
- **涉及模块**：`crates/db/migrations/`、新增 `engine_router` 模块、`crates/agents` 失败分类复用、首页 `Agent 配置` Dockview Tab。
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
3. **跑齐本轮自动化测试与底线门禁**（含 `arch:check` / `generate-types:check`）。
4. **过本轮人工验收标准**（涉及桌面 UI/运行态的必须实测确认）。
5. **独立 Commit 封板**：按一轮一提交入本地 Git，写清本轮改动与实测结果，再开下一轮。
