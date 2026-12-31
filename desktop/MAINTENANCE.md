# 桌面版维护与发布

本文的命令在仓库根目录执行，适用于 CMD。日常启动方法见 [README.md](README.md)。

## 源码与上游边界

桌面外壳、图标、打包脚本和桌面端测试位于 `desktop/`。下载设置、队列和分片调度位于 `src/`，见 [下载设置与 tdl 对照](DOWNLOADS.md)。
`vite.config.mjs` 读取上游配置，`build-compat.mjs` 只在桌面构建时适配缓存键和媒体 URL，不改写上游的协议适配代码。
适配位置的签名改变会使构建失败，此时应复查上游实现并更新桌面适配。

`main.cjs`、`windowLifecycle.cjs` 管窗口、协议和退出确认。`downloads-preload.cjs` 提供下载目录、查重和光鸭云盘操作接口。`storage.cjs` 与 `login.cjs` 管应用数据路径。
不要通过关闭 sandbox、contextIsolation、CSP 或 webSecurity 绕过兼容问题。

## 哪些文件可以清理

| 路径 | 处理方式 |
|---|---|
| `desktop/web/` | 前端构建中间产物，可在测试、打包结束后删除；下次使用先运行 `build:web` |
| `desktop/release/win-unpacked/` | electron-builder 中间产物；确认最终便携目录和 ZIP 正常后可删除 |
| `desktop/release/builder-debug.yml`、`smoke.png` | 本地构建信息和测试截图，可删除，不上传 |
| 本次产生的 `tmp/desktop-*.log`、诊断脚本和截图 | 确认属于本次任务后删除，不批量清空 `tmp/` |
| 已发布的旧版 ZIP 与对应摘要 | 远程 Release 已保留且无需本地归档时可删除 |
| `desktop/node_modules/` | 构建依赖，保留以便继续开发；删除后先运行 `npm --prefix desktop ci` |
| `desktop/tests/fixtures/stream.mp4` | 必须保留：由 FFmpeg testsrc2 生成的 12 秒测试片，不是聊天视频 |
| 任何 `Login/`、`Data/`、`Transfers/`、`Downloads/`、`Cache/`、`Logs/`、旧版 `TWeb Desktop Data/` 和 `desktop/release/dev-data/` | 视为私有数据，不能作为垃圾目录自动删除 |
| `tmp/previews`、预览会话和共享缓存 | 可能正被其他会话使用，不随桌面清理删除；停止预览遵循根目录 AGENTS.md |

保留最新 ZIP 及其 SHA-256 摘要，以及用户正在使用的整个便携文件夹。
不要按通配符删除所有 release 子目录；版本目录中也可能已有真实登录数据。

## 登录信息与 Git

登录资料位于程序旁的 `Login/`，不允许打包或提交。加密会话需要的本地状态见 [便携版数据与升级](README.md#便携版数据与升级)。未设置本地锁定密码时，
账号会话按 JSON 值存于 Chromium Local Storage 的 LevelDB；设置本地锁定密码后，
敏感会话记录转入 IndexedDB 加密存储。它不是 Telegram Desktop 的 tdata 或单独的 session 文件。
Telegram 两步验证密码（2FA）不同于应用的本地锁定密码，不能据此认定本地会话已经加密。
迁移前完全退出程序，备份整个数据目录，不手工编辑数据库文件。

`desktop/.gitignore` 排除了发行目录、依赖、构建目录、私有数据、下载、日志、环境文件和签名密钥。
转存数据库、分片和上传断点也属于私有数据。清除本机登录前先退出桌面端，核对下载目录及未完成任务。仅在用户明确要求时清理便携版、开发版和测试副本的本机数据。清理不会撤销服务端会话。
`.git/info/exclude` 可以补充本机规则，但它不会随仓库同步，不能替代已提交的 `.gitignore`。
忽略规则不作用于已经被跟踪的文件。根目录只提交 `.env.example` 和 `.env.local.example` 模板，实际配置保存在已忽略的 `.env` 和 `.env.local`。

按本次改动逐项暂存后，检查工作区、忽略规则和暂存区。

```cmd
git status --short
git check-ignore -v "desktop/release/example/Login/Telegram/Local Storage/leveldb/CURRENT" ".env.local"
git diff --cached --name-only
git diff --cached --check
```

暂存区中只能有预期的源码、文档、图标、锁文件和人工生成的测试素材。
不能包含账号会话、验证码、密码、API 私密配置、访问令牌、聊天截图或下载文件。
验证通过后按根目录 [AGENTS.md](../AGENTS.md) 自动提交并推送本次改动。仅在用户要求发版时创建 Release。

## 验证与生成发行包

桌面版把 Vite 生成的前端和必要的静态文件放入 `resources/app.asar`，运行时通过 `tweb://app/` 读取。保留 Chromium 的语言包、媒体和图形组件，以及 Electron、Chromium、光鸭和上游项目的许可证。

`scripts/public-assets.cjs` 只从共享 `public/` 补充运行资源。这里可能有本机网站构建，不能把整个目录复制到桌面包。脚本检查当前 JS、CSS 和 HTML 的静态引用，额外保留按名称加载的媒体封面、支付图标、表情、反应动画、语音 Worker 和当前 Web K 版本的更新说明。新增动态路径时同步更新规则和 `tests/publicAssets.test.cjs`。保留 `desktop/web/` 中供构建检查使用的源映射，electron-builder 将它们排除在发行包外。

核对发行内容时请同时检查 ZIP 和内部的 `app.asar`。确认 `resources/THIRD_PARTY_NOTICES.txt` 包含项目及组件许可。发版前核实[第三方许可说明](../THIRD_PARTY_NOTICES.md)中的版本和兼容性。ZIP 中没有散落的图片不代表表情被删除。统计文件数时按 ZIP 的文件条目计，跳过目录，分别比较 ZIP 字节数和所有文件解压后的字节数。

```cmd
npm --prefix desktop test
pnpm exec oxlint desktop
npm --prefix desktop run dist
node desktop/scripts/smoke.cjs --folder
npm --prefix desktop run test:regression
```

`dist` 会先安装本仓库的 Git 防泄漏钩子，再生成图标、前端、全新的版本目录、ZIP 和 SHA-256。冒烟测试在临时副本中运行。同版本目录已存在时会拒绝覆盖，
应先将已有目录改名或移走，保留其中数据。不要直接压缩已经登录的程序目录来发布。
顺序应为先生成干净发行 ZIP，再运行会创建本地数据和下载文件的测试。

`test:regression` 使用独立的开发数据目录，不复制真实登录信息，也不发送 Telegram 消息。
完整前端或上游变化还需运行根项目要求的测试、类型检查和 lint；桌面专项验证不替代上游检查。

## 发布版本

1. 更新 `desktop/package.json`、对应锁文件版本，以及 [CHANGELOG.md](CHANGELOG.md)。
2. 完成上述验证，检查 ZIP 条目不含运行数据、环境文件、日志或测试临时目录。
3. 为实际要上传的 ZIP 计算 SHA-256；若包内说明文档或其他字节变动，必须重新计算。
4. 核对远端 `main`、待发布提交和 CI 结果，确认许可说明随包分发。
5. 发布使用 `desktop-v<版本>` 标签。把标签推至已通过 CI 的 `main` 提交后，使用以下命令完成发布与本机升级。

### 发布命令（Windows，PowerShell 7.2+）

按 [Android 构建说明](../android/README.md) 同步同一版前端并构建 Debug APK。设置 `ANDROID_HOME`。发布凭据仅从进程环境中的 `GH_TOKEN`、`GITHUB_TOKEN` 或 `GITHUB_API_KEY` 取得。

```powershell
# 核验主分支、标签、CI、干净的便携目录、ZIP 和 APK，上传并验证草稿附件，公开发行后自动升级本机
npm --prefix desktop run release -- -Publish

# 如果已通过其他方式发布，核对四个附件后只执行本机升级
npm --prefix desktop run release

# 只核对发行包及远端 SHA-256，不启动程序或修改数据
npm --prefix desktop run release:check
```

指定已授权的安卓设备时，在发布或本机升级命令末尾附加 `-AndroidSerial <设备序列号>`（无其他参数时先加 `--`）。只对已安装的应用执行 `adb install -r`，由系统验证签名兼容性，启动后等待调试版的本地登录回执。默认只处理本机 APK。

脚本请求旧版正常退出，离线复制六个资料目录并重建联接，逐文件核对内容、大小和时间。新版须以原会话完成首次同步并连续三次通过联网和聊天列表检查。90 秒内未收到本次启动的回执、出现多个旧版、目标已有资料或数据比对失败时，保留旧版及已有副本。先排查原因，保留失败副本，使用从已核验 ZIP 解压的全新目录重试。成功后将旧便携目录和旧发行文件移入回收站。

新克隆可在首次提交前运行 `node desktop/scripts/private-files.cjs install`。已有自定义钩子时安装会停止，脚本不会覆盖它们。钩子检查敏感路径和常见密钥格式，推送前逐提交检查，仍需审阅差异。

已发布的旧版本和附件保留原样，不用新的构建覆盖历史附件。
GitHub 认证交给系统凭据管理器，不在脚本、文档、远程 URL 或提交中写入令牌。

## 同步上游

先确认工作区干净，用 `git remote` 核对自己的仓库 `origin` 和上游 `upstream`。从上游获取更新后，用 `git branch -r` 核对目标分支。以下示例使用 `upstream/master`。

```cmd
git fetch upstream
git branch -r
git merge upstream/master
npm --prefix desktop ci
npm --prefix desktop test
npm --prefix desktop run build:web
npm --prefix desktop run test:smoke
```

复查桌面构建适配点，按[验证与生成发行包](#验证与生成发行包)完成对应检查。源码同步不会更新用户已安装的应用。
