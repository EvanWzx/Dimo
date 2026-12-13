# 06 — `I8` 交付物审阅台（Review Studio）设计契约

> **文档状态**：本设计已裁决并记录于 [`ADR-0093`](../adr/0093-review-studio.md)；本文是其实施契约，功能已随 `I8` 实施（已与 `I7` 合并验收并本地封板，见 [`04-iteration-plan.md`](04-iteration-plan.md)）。`I7` 卡片式跨项目收件箱与 `I6` 交付物审阅窗已随本轮退役删除。
>
> 命名、枚举以 [`02-domain-design.md`](02-domain-design.md) 为准；迭代位置与门禁见 [`04-iteration-plan.md`](04-iteration-plan.md) 的 `I8`。

---

## 1. 一句话结论

把审阅从「收件箱里的一张卡片」重做成「**左栏审阅队列 → 主区审阅台**」：老板像在 Git 里检查修改处一样，逐处看员工改了哪里，用上下按钮在多处修改间跳转，对每一处（文本行区间或图片任意区域）写批注，右键唤起 `Master` 问「为什么这么改」，最后把全部批注（图片批注带精确区域坐标）整理成结构化反馈，打回给 `Desk` 或指定 `Bot` 并下达「完善 / 重做」，或者批准 / 归档。

---

## 2. 背景：老板对 `I7` 的验收反馈

`I7` 卡片收件箱经实机验收暴露三个根因：卡片内联形态不面向「逐处审阅 → 批注 → 打回决策」的结果交付闭环；审阅入口只在登记了 `work_item_artifacts` 的卡片上出现，占多数的 legacy 虚拟会话（无登记交付物）无处审阅，且「待归档」被 legacy done 会话塞满；顶部 4 个统计框与筛选标签上的计数重复。`I8` 因此将审阅重做为「左栏审阅队列 + 主区审阅台」形态（见 §1）。

---

## 3. 目标与 Non-Goals

**目标**
- 审阅入口常驻左栏，数量一目了然（活动栏图标角标）。
- 所有交付物（含 legacy 会话）都能进入审阅台逐处审阅。
- 批注可持久化、可分轮、可被打回的 `Bot` 精确消费。

**Non-Goals（本轮不做）**
- 不做多人协同审阅（单老板）。
- 不做 Markdown **渲染视图**上的批注锚定（只在源码 diff 上锚定；渲染预览仅供只读查看）。
- 不做视频 / 音频标注。
- 不改 `ReviewProvider` 的行为与旧 attempt 评论流程（仅从 `CommentWidgetLine` 抽出与 Provider 无关的展示组件，见 §6.3）。
- 不做画布在线编辑（归 `I9`）。

---

## 4. 用户场景（与 `01-requirements.md` 的 `U2` / `U3` / `U4` / `U6` / `U10` 同号）

| 编号 | 场景 |
| :--- | :--- |
| **`U2`** | 在审阅台右键某处修改，经全局悬浮 `Master` 问「为什么这么改」。 |
| **`U3`** | 在 `Workspace` 左栏「审阅队列」看到全公司有哪些单子等自己决策，点一条打开审阅台；不清上下文时一键跳 `Offices`。 |
| **`U4`** | 在 `Offices` 画布 / 甘特中点击交付物，经浮窗挂载同一审阅台内容组件（见 `U6`）。 |
| **`U6`** | 在审阅台逐处审阅：文本逐 hunk 导航、图片圈选，对每处写批注。 |
| **`U10`** | 批注完成后打回给 `Desk` 全员或指定 `Bot`，选「完善 / 重做」并写指令；或批准 / 归档。`Bot` 重交后回到「待我审阅」进入下一轮。 |

---

## 5. GitHub 调研与选型

> 以下信息来自联网检索摘要；**许可证与功能以各仓库 `LICENSE` / README 为准，开工前须再核对一次**。

| 项目 | 定位 | 结论 |
| :--- | :--- | :--- |
| `backnotprop/plannotator` | 本地浏览器审阅面：对 Agent 的计划 / Markdown / diff 批注，批准 / 拒绝并把结构化反馈回传 Agent。检索到「现行 MIT / Apache-2.0」与「历史提交曾为 BSL-1.1」两种说法，**以现行 `LICENSE` 为准** | **产品形态最接近**；借鉴交互与「批准 / 拒绝 + 附结构化反馈」回路；**不嵌入**（独立本地服务 + 浏览器应用，与 Host 命令单接缝和持久化模型不契合） |
| `@git-diff-view/react`（已在 `frontend/package.json` 依赖，`DiffCard.tsx` 已在用） | diff 视图 + `diffViewAddWidget` / `renderWidgetLine` / `extendData` 行级评论 | **采用**：审阅台文本 diff 主视图（hunk 导航所需 API 开工前须在依赖源码中核实） |
| Annotorious（`@annotorious/react` + `plugin-tools`） | W3C Web Annotation 图片标注（检索显示 BSD-3，**未核实**） | **采用其数据语义**（`FragmentSelector xywh=` + 形状点集），**运行时自研**：内置工具集不含箭头（需另装插件并验证）、弹窗与样式须与 Astryx 设计系统对齐适配成本高、提交给模型的坐标载荷须完全自控 |
| marker.js | 图片标记 | **否决**：检索显示为 Linkware 许可（须保留署名回链，另售商业授权），不适合内置无署名 UI |
| `dontpayfull/AInotate`、`Moy339339/SnipToss`、`petekp/vignette`、`wernerstrauch/visual-annotator` | 在截图上画框 / 箭头 / 编号并把坐标与说明交给编码 Agent | **印证载荷设计**（编号标记 + 像素与归一化 bbox + 标注图），借鉴其输出格式 |
| `md-review-plus`、`rich-diff-comments` | Markdown / PR 块级评论与上一处 / 下一处修改导航 | **借鉴修改导航器**交互；渲染视图锚定留待后续 |
| `monaco-editor` DiffEditor（已在依赖） | 代码 diff 编辑器 | **否决作审阅主视图**：体量重，批注 widget 与多媒体分流都更难做 |

---

## 6. 产品形态

### 6.1 入口与布局（`Workspace`）

- 活动栏现有「待办与审批中心」图标改为打开**左侧栏面板「审阅队列 / Review Queue」**（`PANEL_IDS.REVIEW_QUEUE = 'review-queue'`，经 `ACTIVITY_RAIL_ITEMS` 注册，使其落入 `LEFT_PANEL_IDS`），形态比照会话列表（`frontend/src/components/workspace-session-list/`）：分组可折叠、每组带计数；活动栏图标挂数字角标（待我审阅数）。
- 三个分组：
  1. **待我审阅**：`pending_approval`（含 legacy `inreview` 投影）；
  2. **已打回 · 等待重交**：`changes_requested`；
  3. **待归档**：`completed`，**只列已物化的 `work_items` 行**，legacy done 虚拟会话不再进入。
- legacy 投影条目沿用既有虚拟 id 形式（`LEGACY_SESSION_WORK_ITEM_PREFIX`）显示在「待我审阅」分组（`pending_approval`）；**只读打开不物化**，首次写入（建批注 / 提交）时调用既有 materialize 逻辑并返回真实 `work_item_id`，前端随之替换 id（见 §10）。
- 每行显示：项目标签 · `WorkItem` 标题 · `Desk` · `Bot` · 「N 处修改 / M 条批注」· 相对时间。
- 点一行 → 在主区打开（或复用）Free Tab **「审阅台 / Review Studio」**（`PANEL_IDS.REVIEW_STUDIO = 'review-studio'`）。`review-studio` 不做持久化迁移：无参数恢复时显示空态「从左栏选择一条待审」。
- 删除 `I7` 的卡片式跨项目收件箱面板及顶部 4 个统计框。旧布局里残留的 `approval-inbox` 面板 id 迁移为 **`review-queue`**（而不是 `review-studio`）。
- 队列数据**复用** `ops_desk.inbox.list`，仅调整「待归档」口径，不新增队列命令；响应 DTO 增加 `open_annotation_count`（SQL 聚合）与每条目的文件计数，列表请求不得重算完整 git diff。
- `Offices` 顶部「待办与审批中心」按钮改为打开审阅队列；`Offices` 画布 / 甘特中点击交付物，浮窗改挂审阅台内容组件（见 §12）。
- **注册点清单（均须改动）**：`frontend/src/features/plugins/builtin-contributions/approvalInbox.ts`、`frontend/src/stores/useLayoutStore.ts`、`frontend/src/components/layout/panels/WorkspaceTabAddMenu.tsx`、`frontend/src/components/layout/panels/WorkspaceDockviewTab.tsx`、`frontend/src/utils/dockviewGroupPolicy.ts`、`frontend/src/components/layout/ideLayoutGroupNormalization.ts`（`buildDefaultLayout` 的默认布局）、`frontend/src/components/layout/WorkspaceActivityRail.tsx`、`frontend/src/features/plugins/__tests__/coreFoundationPlugins.test.ts`、`frontend/src/i18n/locales/{zh-CN,en}/panels.json`。

### 6.2 审阅台布局

```text
┌──────────────┬─────────────────────────────────────────────┬─────────────────┐
│ 审阅队列     │ 审阅台 · 公司 A 多因子归因分析 · 第 2 轮   │ 批注 (3)        │
│ (左栏)       │ 项目 / Work / Desk / Bot        [在办公室查看]│  open | resolved│
│              │ 交付物: ▸ reports/x.md  charts/nav.png      │                 │
│ ▾ 待我审阅 2 │ 修改导航:  第 3/12 处修改   [↑] [↓]         │ #1 x.md L12-15  │
│   · 条目 A   │ ┌───────────────────────────────────────┐   │ #2 nav.png ◯    │
│   · 条目 B   │ │ 文本: diff（split / unified）          │   │ #3 x.md L40     │
│ ▸ 已打回 1   │ │ 图片: 前后对比 + 画圈标注层            │   │                 │
│ ▸ 待归档 4   │ │ 右键: 添加批注 / 问 Master / 复制位置  │   │                 │
│              │ └───────────────────────────────────────┘   │                 │
│              ├─────────────────────────────────────────────┴─────────────────┤
│              │ [批准]  [归档]  [打回修改…]                                    │
└──────────────┴───────────────────────────────────────────────────────────────┘
```

- **顶栏**：`WorkItem` 标题、项目 / `Work` / `Desk` / `Bot`、第 N 轮、状态；交付物切换（多文件用文件树或标签）；**修改导航器**「第 3/12 处修改 ↑ ↓」，快捷键 **`F7` / `Shift+F7`**（避开活动栏已占用的 `Alt+方向键`），仅在审阅台获得焦点时生效；批注导航。
- **主体按媒体类型分流**：
  - 文本 / 代码 / Markdown：`@git-diff-view` 的 split / unified diff，按 hunk 计数导航；行区间批注。SVG 一律按文本处理，**不内联渲染**。Markdown 额外提供「渲染预览」只读切换。
  - 图片：前后对比（并排 / 滑杆，有基线时），叠加绘制工具（矩形 / 椭圆 / 手绘 / 箭头）+ 编号标记，每个图形对应一条批注。
  - 其他二进制：只显示元信息，只允许交付物级批注。
  - **legacy 会话（无登记交付物）**：直接审阅其 workspace 的 diff（多文件），从根上消除「No deliverables」。
- **右侧批注栏**：编号批注列表（open / resolved 过滤），点击跳到对应位置；`sent` 状态的批注只读。
- **右键菜单**（`I8` 落地时登记回 `docs/specs/context-menu-surfaces.md`；与 Diffs Review 的右键相互独立，不共用菜单项实现）：

  | 表面 | 菜单 |
  | :--- | :--- |
  | 审阅台修改块 / 图片区域 | 添加批注；问 `Master`（带文件、位置与 hunk 原文）；复制位置 |
  | 审阅台批注条目 | 编辑批注（`sent` 后不可用）；标记已解决；删除批注（`sent` 后不可用）；问 `Master` |
  | 审阅队列行 | 打开审阅台；在办公室查看上下文 |

  「问 `Master`」经 `useFloatingMasterStore` 打开全局 `Master`，带入文件路径、行区间、hunk 原文、`WorkItem` / `artifact_id`，并提示其调用 `ops_inspect_artifact_provenance`；无 `artifact_id` 的 legacy 条目仅注入文件路径、hunk 与 `work_item_id` 上下文，不强求调用按 `artifact_id` 查询的溯源工具。
- **底部决策条**：「批准」「归档」（仅 `completed` 可用）「打回修改…」。「打回修改…」打开发令框（标题「打回修改 · 发给…」）：
  - 目标单选「`Desk` 群聊（全员）」或「指定 `Bot`」（默认原执行 `Bot`）；legacy 条目（无 `desk_stage_id` 且原会话 id 可解析）目标固定为原会话（以执行 `Bot` 的名字标注），不显示「`Desk` 群聊（全员）」选项；`desk_stage_id` 与原会话 id 两者皆空的手工建单不可打回，「打回修改…」对其不可用（仅可批准 / 归档，见 §10）；
  - 模式：「完善 `refine`」或「重做 `redo`」（legacy 条目同样保留）；
  - 指令文本框；
  - 将发出的结构化反馈预览（批注数、附图数）。

### 6.3 组件复用边界

- `CommentWidgetLine`、`DiffCard` 目前直接绑定 `useReview()`，Provider 外会抛错，不能原样复用。
- 做法：从 `CommentWidgetLine` 抽出与 Provider 无关的展示组件 `AnchoredCommentEditor`（`onSave` / `onCancel` / 初始文本由 props 注入）。`CommentWidgetLine` 变成薄包装，仍绑定 `useReview`，**旧 attempt 流程的行为与测试不变**。
- 审阅台使用自己的 `@git-diff-view` 包装组件，不复用 `DiffCard`。

---

## 7. 图片标注实现

- **自研轻量 SVG 叠加层** `ImageAnnotationLayer`：坐标统一归一化到 `0..1`，同时记录原图像素值，零新依赖。
- 数据模型采用 W3C Web Annotation 选择器语义（`FragmentSelector` 的 `xywh=pixel:x,y,w,h` + 形状点集），日后可无损替换为 Annotorious。
- 坐标基准为按 EXIF 方向校正后的原图尺寸。
- 圈选记录保存稳定 ID、几何版本、图片内容哈希和审阅轮。笔记正文和状态独立保存。关联表记录一条笔记和一个圈选之间的关系，同一圈选可关联多条笔记。
- 编辑笔记时，在图上勾选或取消圈选。点击圈选或选用右键编辑，在右栏勾选或取消笔记。拖动选中圈选的内部可移动，拖动四角可调整大小，工具栏可切换形状、重绘或删除。移动和缩放在松开鼠标时保存。删除笔记移除该笔记的关系，图上圈选保留。
- `ops_desk.review.image_region` 在取得 SQLite 写锁后创建、重绘、删除圈选或设置一条关系。关系限定同一文件及审阅轮，同一笔记的圈选须属于同一图片版本。重绘和删除校验几何版本。提交时从关联表投影笔记锚点。迁移保留旧开放轮中已保存的几何和现有关系。
- 导出：用 canvas 生成「全图叠加编号图形」的 **overview** PNG，以及覆盖每条笔记关联区域的 **crop** PNG。

---

## 8. 基线与快照（后端单一出处）

diff 的「旧版本」按以下顺序解析，结果以 `ReviewBaseLabel` 标注：

1. **`last_review`**：上一轮提交时为该文件拍的应用侧快照（见下）。对应「只看本轮相对上次审阅改了什么」。
2. **`branch_base`**：与 Diffs 面板**同一定义**——复用 `crates/git` 的 `get_diffs`（`DiffTarget::Worktree`）及 `crates/services/src/services/diff_stream.rs` 中 `get_base_commit` 的 base 计算。文件枚举与文本 diff 全部复用，不重写。
3. **`empty`**：空基线，标注「新文件」。

**应用侧内容寻址快照**：每次「打回修改」提交时，对审阅集合中的每个文件拍快照：
- 新表 `review_file_snapshots`（见 §9）；内容文件存放在 `dimo_team_spaces_root_dir()`（`crates/conversations/src/collaboration/collection.rs`）根下的 `review_snapshots/<sha256>`，按 sha256 去重，目录名以代码常量为准。
- 快照不依赖 git gc，legacy 会话、图片、非 git 仓库都适用。
- 快照读取失败**必须显式报错并在界面标注**，不允许静默退化成别的基线。
- 只有快照层与图片 / 二进制读取是新增实现。

**工作区根解析与路径守卫**：
- 根目录取 `WorkItem` 所属 workspace。原生条目使用 assignment 的 `workspace_id`，legacy 使用原会话所属 workspace。分派时校验 workspace 的项目归属，读取审阅文件时再次校验历史绑定。**不回落项目仓库根**；找不到 workspace 时只允许交付物级批注并提示。
- 审阅集合、Git 旧版本和工作树文件使用 `crates/utils/src/path.rs` 的同一相对路径策略。读取工作树时还校验符号链接解析后的路径及其文件名。
- 请求的 `file_path` 必须属于本次审阅集合；越界一律拒绝。
- 项目根 workspace（`use_worktree:false`）的 diff 标注「含非 Bot 改动」。

**体量限制**：上限按**原始字节**计，定义在 `crates/conversations/src/operations_desk/review/limits.rs` 的常量中（文档只写出处；初值建议单张图片 15 MB，另设单次响应聚合预算）。`submit` 入参 `attachments` 在 `limits.rs` 同设单张字节、总载荷字节与张数硬上限，并校验 PNG 魔数。磁盘读取须先查 `metadata().len()` 再加载，且在 `spawn_blocking` 中执行。超限图片降级为元信息 + 交付物级批注。图片内容按文件懒加载（见 §10）。

---

## 9. 领域模型与 migration（只增不改旧表）

审阅表由 `crates/db/migrations/20261210010000_review_studio.sql` 建立。原始投递目标由 `20261210020000_bind_review_delivery_target.sql` 补充至审阅账本。`20261210030000_review_image_regions.sql` 创建 `review_image_regions` 与 `review_image_region_links`，并迁移开放轮的既有图片圈选。必填枚举列 `NOT NULL`；可空枚举列（`rework_mode`、`target_kind`）同样带 CHECK 并允许 NULL。迁移建表顺序固定为 `review_submissions` → `review_annotations` → `review_file_snapshots`；`review_annotations` 与 `review_file_snapshots` 均建 `(work_item_id, review_round)` 索引。

- **`review_annotations`**

| 字段 | 说明 |
| :--- | :--- |
| `id TEXT PK` | |
| `work_item_id TEXT NOT NULL` | `REFERENCES work_items(id) ON DELETE CASCADE` |
| `artifact_id TEXT NULL` | `REFERENCES work_item_artifacts(id) ON DELETE CASCADE`；legacy 无登记交付物时为空 |
| `review_round INTEGER NOT NULL` | `CHECK (review_round >= 1)` |
| `anchor_kind TEXT NOT NULL` | `CHECK IN ('artifact','text_range','image_region')` |
| `anchor_json TEXT NOT NULL` | 见下 |
| `body TEXT NOT NULL` | 批注正文 |
| `state TEXT NOT NULL DEFAULT 'open'` | `CHECK IN ('open','resolved','sent')`；`sent` 后只读，update / delete 一律拒绝 |
| `submission_id TEXT NULL` | `REFERENCES review_submissions(id) ON DELETE SET NULL`，发送时回填 |
| `created_at` / `updated_at` | |

- **`review_submissions`**（每轮审阅决策的不可变账本）

| 字段 | 说明 |
| :--- | :--- |
| `id TEXT PK` | 同时作为投递幂等的 `operation_id` |
| `work_item_id TEXT NOT NULL` | `REFERENCES work_items(id) ON DELETE CASCADE` |
| `review_round INTEGER NOT NULL` | `UNIQUE (work_item_id, review_round)` |
| `decision TEXT NOT NULL` | `CHECK IN ('approve','request_changes','archive')` |
| `rework_mode TEXT NULL` | `CHECK IN ('refine','redo')` |
| `target_kind TEXT NULL` | `CHECK (target_kind IS NULL OR target_kind IN ('desk','bot','conversation'))` |
| `target_member_id TEXT NULL` | `REFERENCES collaboration_members(id)` |
| `target_group_space_id TEXT NULL` | 提交时选定的 Desk 群空间，供投递与恢复共用。旧记录可从已持久化的群消息回填。 |
| `target_conversation_id TEXT NULL` | 会话 id 以与 `work_items.legacy_session_id` 相同的编码存为 TEXT；`sessions.id` 为 BLOB，故不设外键，存在性由服务层在提交前校验。legacy 直投原会话时非空（见 §10） |
| `instruction TEXT NOT NULL DEFAULT ''` | |
| `payload_markdown TEXT NOT NULL DEFAULT ''` | 实际发出的结构化反馈（避开禁用别名 `Feedback`） |
| `delivered_at` / `group_message_id` / `delivery_error` | 投递状态，均可空 |
| `created_at` | |

  组合 CHECK：
  - `decision = 'request_changes'` 要求 `rework_mode IS NOT NULL` 且 `target_kind IS NOT NULL`，并满足三者之一：(`target_kind = 'desk'` 且 `target_member_id IS NULL` 且 `target_conversation_id IS NULL`)、(`target_kind = 'bot'` 且 `target_member_id IS NOT NULL` 且 `target_conversation_id IS NULL`)、(`target_kind = 'conversation'` 且 `target_member_id IS NULL` 且 `target_conversation_id IS NOT NULL`)；
  - `decision IN ('approve','archive')` 要求 `rework_mode`、`target_kind`、`target_member_id` 与 `target_conversation_id` 全部 `IS NULL`。

- **`review_file_snapshots`**

| 字段 | 说明 |
| :--- | :--- |
| `id TEXT PK` | |
| `work_item_id TEXT NOT NULL` | `REFERENCES work_items(id) ON DELETE CASCADE` |
| `review_round INTEGER NOT NULL` | |
| `file_path TEXT NOT NULL` | 相对 workspace 根 |
| `content_sha256 TEXT NOT NULL` | `CHECK (length(content_sha256) = 64)` |
| `byte_size INTEGER NOT NULL` | |
| `media_type TEXT NOT NULL` | |
| `captured_at TEXT NOT NULL` | |
| | `UNIQUE (work_item_id, review_round, file_path)` |

- **轮次规则**：当前轮 = 该 `WorkItem` 已有 `review_submissions` 的最大 `review_round` + 1（无则为 1）。每个 submission 关闭一轮；`Bot` 重交（`ChangesRequested → PendingApproval`，沿用既有状态机的直接转移）不改变轮次计数，只让条目回到「待我审阅」。`submit` 必须携带 `expected_round`，不一致返回 `conflict`。
- **`anchor_json`**（统一带 `v:1`，并带 `head_sha256`、`base_label`，当前 head 与之不一致时 UI 标注「位置可能已过期」）：
  - `text_range`：`{v, file_path, side:'old'|'new', start_line, end_line, quote, hunk_header?, head_sha256, base_label}`
  - `image_region`：`{v, file_path, natural_width, natural_height, shape:'rect'|'ellipse'|'freehand'|'arrow', bbox_px:{x,y,w,h}, bbox_norm:{x,y,w,h}, points_norm?:[[x,y],…], fragment:'xywh=pixel:x,y,w,h', marker_index, head_sha256, base_label}`
  - `artifact`：`{v, file_path?}`

枚举定义见 [`02-domain-design.md`](02-domain-design.md) §4.7。

---

## 10. Host 命令契约

全部经 `HostCommandRegistry` 单接缝注册（`crates/application`），同步 `shared/hostCommands.ts`，权限沿用 `ops_desk` 现有读 / 写口径；新增 DTO 在 `crates/api-types`，在 `crates/server/src/bin/generate_types.rs` 注册并经 `generate-types` 生成 `shared/types.ts`。读命令走 `ReadPool(4)`；写命令走 `WritePool(1)` + `CommitVisibilityFence`，并在状态变更后发射 `HostEventBus` 事件 `dimo://operations-desk-changed`（已注册于 `shared/hostCommands.ts`）。后端逻辑放在新子模块目录 `crates/conversations/src/operations_desk/review/`（`mod.rs`、`baseline.rs`、`annotations.rs`、`image_regions.rs`、`submit.rs`、`payload.rs`、`limits.rs`），**不塞进 `operations_desk/mod.rs`**；server 侧仅在 `crates/server/src/domains/` 做命令分发，严禁改动 `crates/server/src/host/surface.rs` 或新增 `.pool` 直连。新增前后端源码文件严格满足单文件 ≤ 1500 行（审阅台前端按队列、文本 diff、图片标注、批注栏、发令框拆分），不新增任何治理脚本或包装门禁。

| 命令 | 读 / 写 | 入参 → 出参（要点） |
| :--- | :--- | :--- |
| `ops_desk.review.files` | 读 | `{work_item_id}` → 审阅集合元信息（`file_path`、`kind: ReviewFileKind`、`media_type`、`base_label`、`byte_size`、`too_large`）+ 预算内的文本内容（`base_text?`、`head_text?`）；legacy 只读不物化 |
| `ops_desk.review.file_blob` | 读 | `{work_item_id, file_path, side}` → 单个图片 / 二进制的 base64 内容（懒加载） |
| `ops_desk.review_annotation.list` / `create` / `update` / `delete` | 读 / 写 | 审阅批注的读写。读取批注时同步返回独立圈选及其笔记关联。legacy 首次写入触发物化并返回真实 `work_item_id` |
| `ops_desk.review.image_region` | 写 | 以 `work_item_id` 和操作更新独立圈选。新建绑定审阅轮，改形与删除校验圈选版本，勾选只改一条关联 |
| `ops_desk.review.submit` | 写 | `{work_item_id, expected_round, decision, rework_mode?, target_kind?, target_member_id?, instruction?, attachments:[{annotation_id?, kind:'overview'\|'crop', png_b64}]}`；legacy 首次提交时触发物化并返回真实 `work_item_id` |
| `ops_desk.review.retry_delivery` | 写 | `{submission_id}`：重试失败的投递（幂等） |

`ops_desk.review.submit` 行为（严格三阶段，磁盘 I/O 不进事务）：
1. **事务前**（文件读写均在 `spawn_blocking` 中执行）：
   - 校验 `limits.rs` 限额；若入参 `work_item_id` 为尚未物化的 legacy 虚拟 id，先调用既有 materialize 逻辑幂等物化（依赖 `work_items.legacy_session_id` 的 `UNIQUE` 约束去重）并取得真实 `work_item_id`，后续步骤与响应一律使用真实 id；
   - 仅当 `decision = 'request_changes'` 时执行落盘与拼装：`target_kind` 为 `desk` / `bot` 且 `WorkItem` 带 `desk_stage_id` 时，先调用 `ops_desk.stage.ensure_group_space` 背后的服务函数 `ensure_stage_group_space`（`crates/conversations/src/operations_desk/provenance.rs`）确保 `Desk` `GroupSpace` 存在并取得 `space_id`；再以临时文件 + 原子重命名落盘 `review_snapshots/<sha256>` 快照内容文件与附图（overview / crop PNG：`desk` / `bot` 目标写入 `space_collection_dir(space_id)/review/<work_item_id>/round-<n>/<submission_id>/`，沿用 `collaboration/prompt.rs` 中「长文写入 `~/.dimo/spaces/<space_id>/collection/`、其他成员可直接读取」的既有约定；legacy 目标写入第 5 条的应用数据 review 附图目录）；最后拼装嵌入对应附图路径的 `payload_markdown`。
2. **单个 `WritePool(1)` 事务**：写 `review_submissions` 并改状态。打回时在事务中比对生成载荷时使用的开放批注，若有变化则返回冲突。提交将本轮开放批注置 `sent` 并回填 `submission_id`。`request_changes` 时写 `review_file_snapshots` 行。事务经 `CommitVisibilityFence` 确认提交可见后才进入投递阶段。
3. **事务提交后投递**：目标为 `desk` / `bot` 时调用 `collaboration/delivery/post.rs` 的投递函数——`caller_id = None` 即以老板身份，`operation_id = submission.id` 作为 `message_id` 保证幂等。目标为 `desk` 时 `to` 取 `everyone`（`collaboration/routing.rs` 已支持的广播写法）；目标为 `bot` 时用 `routing.rs` 支持的成员提及写法（实现时核对）。群消息使用正式投递上下文唤醒目标会话。投递成功写 `delivered_at` 与 `group_message_id`，失败写 `delivery_error`。进程启动恢复有确定目标的待投递记录。审阅台也允许用户重试，重试使用原目标和提交 ID。历史记录缺少可核实的群空间时返回明确错误。目标为 `conversation` 的 legacy 直投见下。
4. 状态变更：`request_changes` → `WorkItem` 与其 artifacts 置 `changes_requested`；`approve` → artifacts 全部 `approved`、`WorkItem` → `completed`；`archive` → `completed` → `archived`。均复用既有状态机。
5. **legacy 条目打回直投原会话**（适用口径：`desk_stage_id` 为空且原会话 id 可解析；`desk_stage_id` 与原会话 id 两者皆空的手工建单没有可投递的打回目标，`request_changes` 一律拒绝，仅允许 `approve` / `archive`）：
   - 跳过 `ensure_stage_group_space`（无 `Desk` `GroupSpace` 可确保）；legacy 条目只接受 `target_kind = 'conversation'`；
   - `review_submissions` 写 `target_kind = 'conversation'`，`target_conversation_id` 取物化后 `work_items.legacy_session_id` 中的原会话 id（TEXT 编码与校验口径见 §9）；
   - 事务提交后，把同一份结构化反馈作为**一条** user 角色输入投入该会话，走既有会话输入路径：`crates/conversations/src/input.rs` 的 `ConversationInputControl::submit`（`operation_id = submission.id`，重试由既有 operation 查重保证幂等），随后按既有队列派发逻辑唤醒执行；投递成功写 `delivered_at`（`group_message_id` 对会话直投留空），失败写 `delivery_error`，同样可经 `ops_desk.review.retry_delivery` 重试；
   - 附图**不写入 workspace 或任何 worktree**：写入 Dimo 应用数据根目录下的 review 附图目录——该根即 §8 快照内容文件 `review_snapshots/<sha256>` 所在的 `~/.dimo`（根解析以 `crates/conversations/src/collaboration/collection.rs` 的 `dimo_team_spaces_root_dir()` 为准：默认经 `utils::path::expand_tilde` 展开 `~/.dimo`，可被 `DIMO_TEAM_SPACES_ROOT` 环境变量覆盖），其下按 `<work_item_id>/round-<n>/<submission_id>` 分层的具体目录名以 review 模块常量为准；`payload_markdown` 嵌入该目录下的附图路径。

---

## 11. 打回载荷模板（契约示例）

```text
## 老板审阅意见 · 第 N 轮 · 完善|重做
<指令>

### 批注（共 K 条）
1. `reports/x.md` 第 12–15 行（side=new，对比基线=last_review，head=ab12cd34）
   > 引用原文（超过长度上限则截断并标注）
   意见正文
2. `charts/nav.png` 区域 #2（椭圆，对比基线=branch_base）
   像素 x=320,y=180,w=240,h=120；归一化 x=0.25,y=0.19,w=0.19,h=0.12；原图 1280×960（已按 EXIF 方向校正）
   全图标注：~/.dimo/spaces/<space_id>/collection/review/<work_item_id>/round-N/overview.png
   区域裁剪：~/.dimo/spaces/<space_id>/collection/review/<work_item_id>/round-N/crop-2.png
   意见正文
3. `charts/nav.png` 区域 #3（箭头）起点 (0.10,0.40)，终点 (0.32,0.52)（归一化）
   意见正文
4. `charts/nav.png` 区域 #4（手绘）归一化点列（抽稀后）[(0.50,0.50),(0.52,0.53),…]
   意见正文
```

- 引用长度上限、手绘点列上限均以 `limits.rs` 常量为准。
- 附图术语固定为「全图标注 overview」与「区域裁剪 crop」。

---

## 12. 既有入口处置

| 既有入口 | 处置 |
| :--- | :--- |
| `ops_desk.artifact.review` / `ops_desk.work_item.transition` | 保留命令名。整单批准、打回与已完成交付物归档转入同一审阅提交路径。兼容命令发起打回时默认使用完善模式。 |
| `I6` 交付物审阅窗（被 `OfficesStage.tsx` 的 `deliverable_review` 浮窗与 `I7` 抽屉使用） | **退役**：`Offices` 的 `deliverable_review` 浮窗挂载审阅台内容组件。打开时绑定具体 `WorkItem`，多个候选时由用户选择，列表更新时保留已选单据；`I7` 抽屉随卡片面板一并删除 |
| `I7` 卡片式跨项目收件箱面板 | 删除，由审阅队列 + 审阅台取代 |

---

## 13. 端到端全景图

```mermaid
flowchart LR
  subgraph U["用户使用场景"]
    U2["U2 右键问 Master"]
    U3["U3 左栏审阅队列选单"]
    U4["U4 Offices 点交付物进入审阅台"]
    U6["U6 审阅台逐处批注 / 圈选"]
    U10["U10 带批注打回 Desk 或 Bot"]
  end

  subgraph FE["前端"]
    Queue["审阅队列 review-queue\n待审阅 / 已打回 / 待归档"]
    Studio["审阅台 review-studio\ndiff + 图片标注 + 批注栏 + 决策条"]
  end

  subgraph HOST["Rust Host"]
    Cmd["ops_desk.review.* / ops_desk.review_annotation.*\nfiles / annotation / submit"]
    Store["SQLite\nannotations / submissions / snapshots"]
  end

  subgraph EXEC["执行侧"]
    Space["Desk GroupSpace\n老板消息 + 附图"]
    Conv["原会话 legacy\nConversationInputControl::submit"]
    Bot["Bot 完善或重做后重交"]
  end

  U3 --> Queue
  U4 --> Studio
  Queue --> Studio
  U6 --> Studio
  U10 --> Studio
  U2 -.-> Studio
  Studio -->|"读内容 / 读写批注"| Cmd
  Cmd --> Store
  Studio -->|"打回修改"| Cmd
  Cmd -->|"结构化反馈"| Space
  Cmd -->|"结构化反馈（legacy 一条 user 输入）"| Conv
  Space --> Bot
  Bot -->|"重交: 回到待我审阅"| Queue
  Studio -. "带位置上下文提问" .-> MasterOrb["全局悬浮 Master"]
```

---

## 14. 备选方案与否决理由

| 备选 | 为什么不选 |
| :--- | :--- |
| 收件箱卡片内联审阅（`I7` 现状）、前端拼装反馈 Markdown、`git hash-object` blob 基线 | 三项否决依据已记录于 [`ADR-0093`](../adr/0093-review-studio.md)（Context 与 Decision 第 4、5 条），此处不复述 |
| Monaco DiffEditor 主视图 / Annotorious 运行时 / marker.js | 技术选型否决理由统一见 §5 调研表 |
| 附图写入 worktree 的 `.dimo/reviews/`（含自带 `.gitignore`） | `WriteIsolated` 成员各自有独立 worktree，`@全员` 时其他 `Bot` 读不到；desk / bot 目标改为 Desk 群收藏目录，legacy 目标改为应用数据 review 附图目录（见 §10 第 5 条） |
| 把「上次审阅」基线存成 `work_item_artifacts` 的单列 | 粒度错误：legacy 无 artifact 行，多文件 / 文件夹 / collection 无法逐文件记录；改为独立 `review_file_snapshots` 表 |
| 把批注写进 `ReviewProvider`（前端内存） | 不持久、不分轮、无图片锚点；仅保留其服务旧 attempt 流程 |

---

## 15. 实施拆分与验收命令（与 `04-iteration-plan.md` 的 `I8` 一致）

- **开工第一个提交**（独立前置整理提交，不与 `I8` 功能提交混杂）：清理代码注释中残留的旧迭代编号（`I9`→`I10`、`I8`→`I9`、`I10`→`I11`），涉及 `crates/api-types/src/firm_domain.rs`、`frontend/src/components/offices/OfficeCanvas.tsx`、`DeskStageNode.tsx`、`OfficeProjectSettingsWindow.tsx`、`crates/conversations/src/asset_registry/mod.rs`，具体位置以开工时 grep 为准；改完重跑 `generate-types` 刷新 `shared/types.ts`。
- **后端**：增量 migration；`api-types` DTO / 枚举；`operations_desk/review/` 子模块；`resolve_inside` 下沉 `crates/utils`；`ops_desk.artifact.review` 改为委托；Host 命令注册。
- **前端**：`review-queue` 面板、`review-studio` Free Tab、`ImageAnnotationLayer`、`AnchoredCommentEditor` 抽取、发令框、右键菜单、活动栏角标、§6.1 注册点清单、`Offices` 浮窗改挂审阅台；删除旧卡片面板与 `I6` 交付物审阅窗。
- **验收命令（Commit Gate，仓根执行）**：
  - `cargo test -p utils -p db -p application`
  - `cargo test -p conversations --lib operations_desk`（含基线三级解析、快照读写与读取失败显式报错、路径穿越拒绝、批注 CRUD 与项目隔离、`sent` 只读、`submit` 三种决策状态机与 `expected_round` 冲突、投递幂等与失败重试、legacy 首次写入物化、载荷 Markdown 快照、附图落盘位置）
  - `cargo test -p server operations_desk`
  - `cargo check -p server --bin dimo-server`
  - `cargo clippy -p utils -p db -p api-types -p application -p conversations -p server --all-targets -- -D warnings`
  - `pnpm run prepare-db` + `pnpm run prepare-db:check`（验证 `crates/db/.sqlx/` 离线缓存无漂移）+ `pnpm run generate-types:check`
  - `pnpm --dir electron exec vitest run src/main/ipc.test.ts` + `pnpm --dir electron run check` + `pnpm --dir electron run build`
  - `pnpm --dir frontend exec vitest run src/components/review src/features/plugins/__tests__/coreFoundationPlugins.test.ts`（含修改导航、图片标注坐标归一化、发令框、队列分组、旧 `approval-inbox` → `review-queue` 迁移、`CommentWidgetLine` 回归与右键菜单单测）+ `pnpm run check` + `pnpm run lint` + `pnpm run frontend:build`
  - `pnpm run arch:check`（0 违规）+ `pnpm run plugin:no-privilege`（0 违规）
  - 实机：最新 `dimo-server` + `frontend/dist` 启动，Chrome 点通「队列 → 审阅台 → 批注 → 打回 → 重交 → 批准」并逐张核对截图；验证 `Workspace` 跨项目单据「在办公室查看上下文」一键跳 `Offices` 并高亮对应 `Desk` 与甘特行；验证 `Offices` 点击交付物打开审阅台浮窗及最小化 / 恢复；确认 `Canvas` / `GroupSpace` 保留面零回归。

---

## 16. 回滚策略与风险边界

- 审阅数据迁移创建专用表，并为审阅提交增加原始群空间列。回滚时可停用审阅命令和面板，保留历史账本。
- 快照读取失败显式报错，不静默退化。
- 超限图片 / 文件只返回元信息。
- 路径穿越：`resolve_inside` 复用并有单测。
- 投递失败不回滚账本，可重试；`operation_id` 保证幂等，不会重复发消息。
- desk / bot 目标附图位于 Desk 群收藏目录，随群空间生命周期清理。
- legacy 目标附图位于 `dimo_team_spaces_root_dir()` 根下的应用数据 review 附图目录，随审阅条目的留存策略清理。
