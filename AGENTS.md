# tgwebk

## 默认工作方式

- 用户已授权本项目自动交付。完成有文件改动的任务后，检查差异、运行相关测试，将本次改动合成一个提交并推送到 `origin/main`，无需重复询问。用户要求仅本地、不提交或不推送时按该次指示执行。纯咨询、只读检查和无改动的任务不创建提交。
- 提交前核对目标为 [testdemo2026/tgwebk](https://github.com/testdemo2026/tgwebk)，Git 姓名为 `testdemo2026`，邮箱以本仓库的本地配置为准，核对是否与首个提交一致。不要更改全局身份或把令牌写进远端地址。
- 只提交本次任务的文件或变更块。保留其他人的工作，检查暂存区和待推送的提交。遇到分支冲突、身份不符或需要覆盖历史时先停下相关操作。禁止自动强推、重置或重写已发布历史。
- 推送后核对远端提交和相关 CI。报告结果、未运行的检查及原因。只有用户要求发布时才创建版本标签和 GitHub Release。更新发布说明不替换附件。

## 数据保护

- 不读取、改动或清理用户登录数据。保护整个在用的便携目录、`Login/`、`Data/`、`Transfers/`、`Downloads/`、`Cache/`、`Logs/`、`dev-data/` 和旧版数据目录。清理仅限已核实可再生成的文件及本次临时产物，优先使用回收站。
- 提交和发布前排查环境文件、密钥、会话、个人路径、截图、日志及构建缓存。只提交脱敏模板。检查压缩包和内部资源，安装包及校验文件只上传到 Release。
- 发送真实消息、创建聊天、开启沙盒写入前需用户明确同意。清理自己创建的测试聊天。

## 开发与验证

- 从仓库根目录解析路径。修改 `src/` 或 `e2e/` 前分别阅读 [源码约定](src/AGENTS.md) 和 [浏览器测试约定](e2e/AGENTS.md)。上下文压缩后重读本文件。
- 优先复用现有实现，控制改动范围。共享技能放在 `.claude/skills/`，入口放在 `.agents/skills/`。用户要求审查时，非 Codex 代理先用 [codex-review](.claude/skills/codex-review/SKILL.md) 并核实发现，只有退出码 3 允许改为自行审查并在报告中说明。
- 迭代时跑相关小测试，交付前后台运行必要的大型套件。不要中止排队中的测试重试。测试队列本身时使用独立的 `TWEB_TEST_QUEUE_DIR`。仅发行构建可优先排队。
- 检查重复代码和性能影响。开发时优先使用隔离的测试目录，避免加载用户资料。

## 预览

- 获准预览后使用 `TWEB_PREVIEW_HOLDER=<agent> bash scripts/start-preview.sh --detach --label '<用户语言的任务简述>'`。使用返回的 URL，停止时用相同 holder 和 `--stop --port <port>`。不要按 PID、端口或 tmux 强制停止。独立账号或干净源用不同的 `--id`。
- `test:focus:app` 只允许测试 DC。将 `TWEB_MASTER_SEED` 指向 `tmp/` 内的测试种子，用专属 `--id` 启动预览并设置 `PLAYWRIGHT_BASE_URL`。登录后的编辑和发送测试会写入收藏夹。

## 发版

- Web K Build 前按 [更新日志流程](.claude/skills/changelog/SKILL.md) 处理根目录英、俄、中三份日志，在获准的 Build 提交中包含 Unreleased。不要手改 `public/changelogs/`。
- 桌面版遵循 [发布检查](desktop/MAINTENANCE.md)，Android 遵循 [构建说明](android/README.md)。检查暂存内容、版本、签名类型和 SHA-256。发行文件只作为 Release 附件上传，发布后核对标签、提交和下载文件。
