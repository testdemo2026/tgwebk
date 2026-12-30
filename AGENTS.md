# tgwebk 项目约定

## 开发与测试

- 从仓库根目录解析路径。修改 `src/` 或 `e2e/` 前分别阅读 [源码约定](src/AGENTS.md) 和 [浏览器测试约定](e2e/AGENTS.md)。上下文压缩后重读本文件。
- 优先复用现有实现，控制改动范围。共享技能放在 `.claude/skills/`，入口放在 `.agents/skills/`。用户要求审查时，非 Codex 代理先用 [codex-review](.claude/skills/codex-review/SKILL.md) 并核实发现，只有退出码 3 允许改为自行审查并在报告中说明。
- 迭代时跑相关小测试，交付前后台运行必要的大型套件。不要中止排队中的测试重试。测试队列本身时使用独立的 `TWEB_TEST_QUEUE_DIR`。仅发行构建可优先排队。
- 交付时检查重复实现、性能影响和受影响的测试。说明已验证的内容、未运行的检查及原因。

## 数据与预览

- 环境配置、密钥、登录资料、聊天记录、下载文件和调试输出留在本机。清理前确认文件用途，保护用户数据和正在使用的便携目录。未经明确授权，保持沙盒写入关闭。
- 发送真实消息或创建聊天前先确认。测试结束后清理测试聊天。
- 获准预览后使用 `TWEB_PREVIEW_HOLDER=<agent> bash scripts/start-preview.sh --detach --label '<用户语言的任务简述>'`。使用返回的 URL，停止时用相同 holder 和 `--stop --port <port>`。不要按 PID、端口或 tmux 强制停止。独立账号或干净源用不同的 `--id`。
- `test:focus:app` 只允许测试 DC。将 `TWEB_MASTER_SEED` 指向 `tmp/` 内的测试种子，用专属 `--id` 启动预览并设置 `PLAYWRIGHT_BASE_URL`。登录后的编辑和发送测试会写入收藏夹。

## 提交与发布

- 本仓库为 `testdemo2026/tgwebk`。只在项目内配置 Git 身份，提交前核对作者和远端。默认在 `main` 创建一个范围明确的提交。
- 提交、推送和发布需要用户明确授权。用户要求完成整个发布时，可代为执行这三步。单独的 `/finalize` 或「Финализируй」仅授权审查、修复、测试和提交。先解决尚未确定的用户决策。
- Web K Build 前按 [更新日志流程](.claude/skills/changelog/SKILL.md) 处理根目录英、俄、中三份日志，在获准的 Build 提交中包含 Unreleased。不要手改 `public/changelogs/`。
- 桌面版遵循 [发布检查](desktop/MAINTENANCE.md)，Android 遵循 [构建说明](android/README.md)。检查暂存内容、版本、签名类型和 SHA-256。发行文件只作为 Release 附件上传，发布后核对标签、提交和下载文件。
