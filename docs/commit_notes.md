===PURPOSE===

API 顾问可从供应商目录选模型，保存后发布会话模型选项，同一连接保留已存密钥。Qoder 的 ACP 探测遇到未登录时提供终端登录动作，完成后重新检查。

- Agent 注册和鉴权的 Vitest 定向测试 3 个文件共 20 项通过。
- `cargo test --locked --offline -p agents --lib engine::api_advisor::protocol::tests` 通过 2 项。
- `cargo build --locked --offline -p server --bin dimo-server` 成功，共享类型生成器校验通过。
- 隔离 Host 验证了 Advisor 模型目录、默认模型更新和下一回合发包。真实 Qoder ACP 确认未登录，XFCE 虚拟桌面用模拟 CLI 验证注册页与设置页的终端登录和重新探测。

===GAP===

全量前端类型检查仍受既有的 useSpaceComposerExecution.ts 类型错误阻塞。真实 Qoder 账户保持未登录。本地缺少 Paseo，未运行角色委员会。

===META===

system: dimo
level: L2
branch: fix/antigravity-login-uid-arg
developer: Codex
docs_synced: true
deployed: false
