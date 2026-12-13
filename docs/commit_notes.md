===PURPOSE===

I8 将交付物审阅收口到队列和审阅台，在 Workspace 与 Offices 复用入口。Rust Host 保存审阅轮、批注、快照和投递账本。图片圈选有独立身份，笔记和圈选通过多对多关系关联。

实施依据为 [ADR-0093](adr/0093-review-studio.md) 与 [I8 审阅契约](refactors/06-review-studio.md)。

- 前端 Vitest 26 个定向测试文件共 222 项通过。Electron IPC 测试 9 项通过。前端构建、前端 ESLint、Electron 类型检查与 Electron 构建完成。
- `cargo test --locked --offline -p conversations --lib operations_desk` 通过 66 项。`cargo test --locked --offline -p server operations_desk` 通过 17 项，覆盖 Desk、指定 Bot、legacy 会话和投递重试。
- `cargo test --locked --offline -p utils -p db -p application` 通过 330 项，其中审阅迁移测试 6 项。
- `cargo check --locked --offline -p server --bin dimo-server` 和涉及模块的 Clippy 检查通过。
- `pnpm run prepare-db` 和 `pnpm run prepare-db:check` 通过。共享类型与 Host 命令表与生成器一致。架构门禁 0 违规、11 警告，插件门禁通过。
- 隔离 Dimo Dev 实测右键进入编辑，移动、缩小、放大和切换形状。刷新后从 SQLite 读回几何，圈选 ID 与两条笔记关联均保留。首轮复测受初始设置窗遮挡，关闭后完整重测并核对截图。

===GAP===

打回、重交、批准与归档由 Host 集成测试覆盖。本次桌面截图覆盖队列进入审阅台和图片圈选链路。此次封板为本地提交，桌面开发版使用本地构建。

===META===

system: dimo
level: L2
adr: docs/adr/0093-review-studio.md
branch: fix/antigravity-login-uid-arg
developer: Codex
reviewer: Codex 场外验证
docs_synced: true
deployed: false
