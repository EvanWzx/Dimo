# I5 → I6 交接状态（2026-12-06）

本文是当前迭代交界处的**事实交接**，不是封板声明。继续开发前先读 [`04-iteration-plan.md`](04-iteration-plan.md) 的 I5/I6 章节、本文第 3–5 节；不要把未提交 WIP 当作已验收实现。

## 1. 当前分支与提交边界

- 分支：`fix/antigravity-login-uid-arg`；未推送远程。
- 当前已提交 HEAD：`d87d15a test(plugins): align built-in panel ownership assertions`。
- I4 封板：`65fee9d [I4-seal]`。
- I5 三个实现切片已按序提交：
  1. `351c3de [I5-1/3]`：`DeskRun / DeskStage` 拓扑、迁移、`ops_desk.topology.get` 与 `ops_desk.run.create`；
  2. `2a598af [I5-2/3]`：`Offices` 左项目导航 + 上只读无限画布 + 下多实例甘特图，替换 I4 五列板挂载；
  3. `43d94ed [I5-3/3]`：`Workspace` 锁定为纯 Free Tabs，移除顶栏画布切换。
- 之后已提交的验收修复/规划：
  - `38b8199`：补充 I8「从资产包选择、预览、确认并绑定 FlowBlueprint」规划；
  - `e751c92`：修复 I4 基线 Rust clippy 7 个错误；
  - `97e1b8f`：修正协作空间助手详情页过时测试；
  - `9d8eaa7`：将 9 个既有面板中的调色板字面值/任意圆角改为语义 token；
  - `d87d15a`：修正 Agent/Skills/MCP 作为 Workspace 面板后的插件归属测试。

## 2. I5 产品状态：功能已被用户预验收，但尚未封板

用户已明确反馈：「从前端功能上看目前可以，目前不能编辑，后续实现也 ok」。这代表 I5 的**前端产品形态预验收通过**，但不是最终封板授权。

I5 已实机验证过的能力：

- `Offices` 项目导航、三 Desk 拓扑画布、DAG 与 Loop 反馈边；
- 新建两个 Business Run 后共享项目拓扑，但在甘特图中分行，任务/进度独立；
- 上下分屏拖拽、收起/恢复画布或甘特图、甘特与画布联动高亮；
- `Workspace` 顶栏不再有「自由标签 / 无限画布」竞争切换；
- 孤立浏览器验证中页面、控制台、HTTP 错误为零；I5 截图在 `/tmp/i5-shots/`（临时路径，非仓库证据）。

**I5 仍未封板**：`docs/refactors/04-iteration-plan.md` 的 I5 章节尚未改成已完成，也没有 `[I5-seal]` 提交。封板前必须先处理第 3–4 节的未提交 WIP 与全量测试残余。

## 3. 当前工作树：存在未提交 WIP，不能直接封板或进入 I6

当前工作树有一批未提交修改（截至 2026-12-06 22:42 CST），主要分两组：

1. **设置面板跨窗口交接 WIP（未完成、未通过、禁止按现状提交）**
   - 涉及：`electron/src/main/{deeplink,ipc,windows}.ts`、`shared/hostCommands.ts`、`frontend/src/MainApp*`、`SettingsAppRoutes.tsx`、`StatusBar.tsx`、`AccountStatusMenu*`、`pages/settings/*`、`pages/plugins/*`、`lib/api/settingsWindow*`、`lib/workspaceConfigPanels.ts`；
   - 新增未跟踪核心文件：`frontend/src/lib/workspaceConfigPanelChannel.ts`、`workspaceConfigPanelHandoff.ts`、`components/layout/useWorkspaceConfigPanelConsumer.ts` 及测试、`WorkspaceConfigPanelRedirect.tsx`、`hooks/useModelRouterImportWorkspaceHandoff.ts`。
   - 目的：修复 I0 后 `/settings/{agents,skills,mcp}`、插件 MCP 入口、旧 `/mcp-servers`、模型路由深链落到通用设置并丢失上下文的真实缺陷。
   - 当前状态：**重设计进行中且未完成**。`useWorkspaceConfigPanelConsumer.ts` 目前只被自己的测试引用，尚未挂载到真实 shell；`shared/hostCommands.ts` 中新增的 `reveal_workspace_window` 尚未同步到 `crates/server/src/bin/generate_types.rs` 与 `electron/src/shared/ipcContract.ts`，生成物契约不完整。
   - 最近一次相关测试（2026-12-06 12:26，日志 `/tmp/toast-related-fixed.log`）：38 个测试文件中 37 个通过，但 `workspaceConfigPanelHandoff.test.ts` 有 **10 个失败 / 478 个通过总计 488 个测试**；失败集中在远程请求发布、Host family 隔离、并发 ACK、无窗口/存储异常、超时撤回等关键路径。
   - 早前只读审查还确认初版设计存在跨窗口请求无 requestId/target、ACK 可误报成功、Dockview 未 ready 时丢请求、Kanban/Offices 无消费者、多窗口抢错目标、模型路由 pending ticket 可丢失/误消费等问题。当前 WIP 正在向「requestId + target slot + id 匹配 ACK + shell 级 consumer」方向重写，但**尚未验收**。
2. **toast 生命周期修复 WIP（定向测试通过但未提交）**
   - 涉及：`frontend/src/components/ui/toast.tsx`、`toast.test.tsx`。
   - 目的：修复 jsdom teardown 后全局 toast timer 再访问已销毁 `window` 导致的 unhandled error。
   - 定向验证：`toast.test.tsx` + `toast.styles.test.ts` 共 **27/27 通过**（`/tmp/toast-green-1.log`）。
   - 该修复尚未单独审查与提交，也尚未通过全量套件确认。

**处理原则**：先完成或明确回滚上述 WIP，再做 I5 封板。不要把这些未提交文件混进 I5 三个实现切片，也不要把跨窗口 WIP 当作 I6 功能。

## 4. 全量测试与门禁现状

已提交的 I5/基线修复中，已确认：

- `cargo clippy --workspace --all-targets --features qa-mode -- -D warnings` 通过；
- `cargo test -p conversations`：626 passed / 0 failed / 1 ignored；
- Electron IPC、类型检查与构建此前通过；
- 样式修复定向测试、eslint、Tailwind 类生成通过；
- 样式修复已用隔离实例在浅色/深色 Chrome 实机复核资产包列表、导出弹窗、Bot Loadout、只读提示；无 page error。I4 旧运营台三组件当前未挂载，无法用实机路径验证，只能由组件测试覆盖，待 I6/I7 复用时补实机验收。

在已提交快照 `d87d15a` 上进行过一次**探索性**完整前端测试（隔离 ext4 快照 `/tmp/dimo-i5-tests-fuFr3OXl/repo`，离线安装，非最终封板证据）：

- `vitest list` 权威测试文件数：**790**；
- 实际报告文件数：**790/790**，无遗漏；
- 结果：**787 个文件通过、3 个文件失败；5569/5573 个测试通过；另有 1 个 unhandled error**；
- 失败项：
  1. `MainAppRoutes.test.tsx` 两个旧路由断言失败——快照不含当前未提交的跨窗口修复，需在 WIP 完成后重新判定；
  2. `Markdown.test.tsx` 10k streaming p99 `39.23ms`（阈值 `<30ms`）；
  3. `markdownBlockCache.test.ts` 10k streaming p99 `11.51ms`（阈值 `<8ms`）；
  4. toast teardown 后 `window is not defined` 未处理异常——定向修复已做但未全量确认。
- Markdown 性能失败目前**只能定性为高负载下的可疑抖动，不能宣称无问题**：同轮 median 已通过、50k streaming 通过，但尚未在低负载单 worker 下完成 3 次复跑确认。
- 该次运行耗时约 655 秒，日志 `/tmp/dimo-i5-tests-fuFr3OXl/exploratory-vitest.log`；`/tmp` 是临时证据，不可作为长期文档依赖。

I5 封板前必须重新形成一次以最终提交内容为准的门禁结果，至少包括：前端全量 790 文件、前端 lint/typecheck/build、Electron IPC/check/build、`arch:check`、`generate-types:check`、`prepare-db:check`、必要 Rust 测试与实机截图。

## 5. 下一步顺序（先收尾 I5，再开始 I6）

严格按以下顺序，不要跳步：

1. **处理跨窗口设置交接 WIP**
   - 先决定继续修复还是干净回滚；不得保留半成品。
   - 若继续：挂载 shell 级 consumer，补全 generated command 注册链，修复 10 个 handoff 测试失败，并用测试覆盖并发请求、Host/local family 隔离、目标窗口、Dockview 延迟 ready、Kanban/Offices、无项目、存储异常、超时撤回、连续两个模型路由深链与冷启动。
   - 桌面壳内可做窗口路由/原子队列，但不得把产品业务逻辑塞进 Electron；Web 与 Electron 行为要一致或有明确、可恢复的降级。
2. **审查并提交 toast 生命周期修复**。
3. **低负载复跑 Markdown 两个性能用例至少 3 次**；若仍失败，按真实性能问题查根因，不得放宽阈值或忽略。
4. **以最终代码重建隔离快照，跑完整 790 文件前端套件**，确认无 missing/extra 文件、无 unhandled error、无断言失败。
5. **补齐其他门禁与实机截图**，再单独提交跨窗口修复、toast 修复或其他必要修复；每个修复保持独立原子提交。
6. **用户确认后创建 `[I5-seal]` 文档提交**：更新 `04-iteration-plan.md` 的 I5 状态；同步 `02-domain-design.md` 中过时的 `desk.*` 命令前缀表述；必要时更新索引。
7. **I5 封板后才启动 I6**。

## 6. I6 已勘察出的关键约束

I6 目标是全局悬浮 `Master` + `Offices` 浮动窗口系统（Desk 群聊、交付物审阅+查证、轻量设定窗）。只读勘察结论：

- `desk_stages.group_space_id` 是 I6 预留位：schema 存在，I5 刻意不覆盖，但当前从未写入；不能伪造 UUID，必须真实创建 GroupSpace 后回填。
- Desk 是 project-level singleton，而现有 `collaboration_spaces` / `collaboration_threads` 是 workspace-scoped，且一个项目可有多个 workspace/worktree。**不能随意选择当前/最新 workspace 建群**。
- 推荐 I6 短期方案：把 Desk GroupSpace 锚定到该项目的 canonical project-root workspace（`use_worktree=false`），并在创建/打开时强校验 `desk_stage.project_id == workspace.project_id`；同时处理 root workspace 归档/删除导致的悬空风险。长期可考虑 project-scoped GroupSpace，但迁移面大，不应在 I6 隐式展开。
- `OfficeFloatingWindowHost` 与 `FloatingMasterWidget` 不存在，需要新建薄壳；浮层根节点必须带 `data-floating-layer`，否则会被原生 WebView 遮挡。
- Desk 群聊内容应复用 `WorkspaceCollaborationStagePanel` / `GroupSpace` 边界，禁止复制 `CollaborationSpaceRuntime.tsx`（约 9577 行）的内部逻辑；Master 创建/解析逻辑若要复用，必须下沉为共享 hook/工具。
- 交付物审批已有整条 WorkItem 级 transition；是否增加 per-artifact 审批命令要按验收口径先定，不要过度实现。
- `ops_desk_trace_artifact` 应优先按单 Host seam 做只读聚合命令；若按规格加入 product MCP 工具，需要同步 orchestration tool 数量与测试。
- Offices 画布当前点击只做视觉选中，I6 需要把 Desk/交付物点击接到浮动窗宿主。

## 7. 继续开发时的硬性提醒

- 不推送远程；不 force-push；不删除用户数据。
- 不将探索性 `/tmp` 结果写成最终通过；所有最终结论必须基于最终提交内容重跑。
- 不用 `it.fails`、放宽阈值、删除断言或 mock 掉真实路径来让测试变绿。
- 不新增治理脚本/包装门禁；新 Host 命令必须同步 `generate-types`、shared mirror、Electron IPC 契约与测试。
- UI 改动必须遵守 `DESIGN.md` / `frontend/CLAUDE.md`，并使用真实浏览器截图验收。
