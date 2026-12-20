# tgwebk

独立的 Electron 桌面壳。保留上游的 Solid.js、MTProto、存储和构建配置；
桌面代码、依赖锁文件、便携打包配置都只放在 `desktop/`，共享的前端依赖由根目录的 pnpm 管理。
应用仍使用 Web 技术绘制界面，可直接运行，不依赖浏览器窗口或外部 Web 服务器。

使用和开发说明见下文；清理目录、敏感信息检查、Git 提交和版本发布流程见 [MAINTENANCE.md](MAINTENANCE.md)。

## 网盘管理

在「设置 → 网盘管理」中可先配置光鸭代理，再登录光鸭云盘。代理只影响光鸭请求。列表中悬停文件行可显示复选框和快捷操作。

在「设置 → 网盘管理 → 光鸭云盘」选择短信登录或二维码登录。使用光鸭 App 扫码并在手机上确认，二维码过期后可刷新。短信登录遇到额外人机验证时，可改用扫码登录。

桌面版按 Telegram 账号分别记住光鸭登录。主进程通过 Electron safeStorage 加密，保存在 `Login/Guangya`。在同一 Windows 用户下重启后，打开光鸭云盘即可恢复。更换系统用户、清除应用数据或光鸭撤销授权后可能需要重新登录。要移除登录信息，请在网盘页面点「退出光鸭云盘账号」。

点击文件夹进入，点右侧「更多」操作文件夹。按图片、视频、音频、文档、压缩包、BT 种子筛选会查询整个普通网盘。可按名称、大小、时间或类型排序，并可在列表视图与缩略图网格视图间切换。「多选」在当前页生效。上传时请保持面板打开，单次选择一个文件。

列表与网格按需显示光鸭返回的缩略图（视频带有播放角标）。桌面版支持独立窗口查看图片、播放视频，也能预览音频、PDF 和文本。单击视频切换播放或暂停，双击切换全屏。左右方向键后退或快进 5 秒，上下方向键调整音量。使用顶部工具栏可复制画面、旋转、缩放或恢复适应窗口。视频优先走点播转码流（兼容 HLS `.m3u8` 分片改写与 MP4 分段拖动播放），点播流不可用时自动回退原文件流；图片在原图配额受限时自动回退高清预览图。文本预览最多显示前 1 MB。没有缩略图时显示文件图标，不会为生成封面批量拉取原文件。

创建分享时可设置有效期、提取码、免登录下载和转存限制，也可在「我的分享」修改。「转存分享」支持直接粘贴带口令/提取码的整段分享文案，默认保存全部顶层项目至当前目录，点「浏览分享」可单独预览、下载或选择部分项目转存。云下载支持链接和种子解析（种子最大 5 MB），解析后需确认创建任务，并支持查询、重试与移除任务记录。普通文件删除后可从回收站还原或单选/多选彻底删除，清空回收站需再次确认。

「保险箱」使用光鸭客户端已设置的独立密码。解锁后可浏览目录、缩略图网格查看、在线预览、上传、下载、新建目录、重命名、复制或移动。移入与移出分别以保险箱和普通文件的根目录为目标。保险箱不提供分享和永久删除。解锁状态只在内存中保留，关闭面板、切换栏目或静置不会主动上锁。主动上锁、注销、退出程序或服务端授权失效后需重新验证，上锁后立即失效所有保险箱媒体句柄。密码设置、重置和会员管理请使用光鸭官方客户端。

请求层按 [guangyaclient 48a2c0f](https://github.com/DDSRem-Dev/guangyaclient/tree/48a2c0f3f4b5755d13260dad9dfdc1c36d019ccd) 移植到 Node，许可见 [drive/LICENSE](drive/LICENSE)。搜索和空间信息参考官网接口，图标来自 [光鸭官网](https://www.guangyapan.com/icon.png)。无需另装 Python 或 Skill。

桌面版通过主进程调用。网页版需在本机通过本仓库的 Vite 或 `server.js` 访问 localhost，静态托管和远程部署无法调用本机网盘服务。网页版的光鸭登录令牌只保存在 Node 进程内存中。

## 本地运行和 Windows 便携版

先按照根项目说明安装前端依赖，配置 `.env.local` 中自己的 Telegram API ID / hash。
根项目当前要求 Node.js 22.18+ 或 24.11+ 及 pnpm 11。

在仓库根目录执行：

```cmd
npm --prefix desktop ci
npm --prefix desktop run build:web
npm --prefix desktop start
```

生成 Windows x64 文件夹便携版 ZIP（本机 Windows 上执行）：

```cmd
npm --prefix desktop run dist
```

输出为 `desktop/release/tgwebk-0.2.21-x64-Folder-Portable.zip`。
请完整解压 ZIP 到可写目录，再运行根目录 `tgwebk.exe`；不要从压缩软件内直接运行。
目录结构：

```text
tgwebk-0.2.21-Portable/
  tgwebk.exe             # 唯一程序入口
  resources/             # 前端、桌面程序和许可文件
  locales/               # 另有 Electron 运行库，需保留整个解压目录
```

首次运行会创建 `Login/`、`Data/`、`Cache/` 和 `Downloads/`。发行 ZIP 不含这些目录。

在「设置 → 传输设置」中打开高速下载后，保存 Telegram 媒体时可选择下载方式。
桌面端显示下载和缓存的完整路径。「恢复默认目录」只重置两个目录，不删除已有文件。
「重置全部传输选项」恢复传输参数、断点续传与文件规则，保留目录和高速下载开关。
点击搜索框旁的双向箭头打开「传输中心」。主菜单和设置页的「传输设置」打开同一页面，包含下载、上传和 JSON 导入。可查看进度、暂停、恢复、调整排队顺序、跳转原消息和定位文件。
在目标聊天的附件菜单中选择照片、视频、文件或「上传文件夹」，检查预览后再发送。文件夹中的文件按聊天附件发送，不保留目录层级。支持的照片和视频默认可直接在聊天中查看。选择「作为文件发送」可保留原文件。
聊天右上角菜单可独立导出 JSON 媒体清单，可选加入无媒体消息、正文及时间。
高速下载默认每个文件最多并行请求 8 个分片，每片 1 MiB，同时下载 2 个文件，每个数据中心最多 8 个连接，启动间隔 0 秒。已保存的设置继续生效。
聊天菜单保存的文件默认带会话和消息编号。如需保留原文件名，请关闭该选项。详见[下载设置与 tdl 对照](DOWNLOADS.md)。
下载目录适用于 Telegram 普通下载、高速下载和光鸭云盘下载。外部缓存不会随便携目录移动或在应用内清除，需自行管理。

### 从 Telegram 批量保存到光鸭云盘

1. 在「设置 → 网盘管理」登录光鸭云盘。在允许保存的聊天里右键文件，选择「保存到光鸭云盘」，或多选消息后点击云朵图标。
2. 在网盘管理的转存设置中选择下载后上传或边下边传。开启转存前确认后，可以核对待转存和跳过的文件、选择或新建目标文件夹。
3. 在 Telegram 传输中心和光鸭上传列表中，通过 `tg->光鸭` 标签识别同一个任务。传输中心还会标明「普通下载」或「高速下载」。两端均可暂停、继续、取消或重试同一个任务。

边下边传会在下载过程中上传已落盘的分片，仍需预留完整文件的临时空间。两种转存模式都支持续传。任务运行时关闭主窗口可在托盘继续，退出进程会停止传输，重新打开并登录原账号后可恢复。取消任务会删除对应的临时分片。

默认跳过已转存的文件，并在下载后按内容去重。取消勾选「跳过已转存文件」可允许本次重新保存。同批次的重复项和已在队列的文件仍会跳过。

### 查看光鸭传输进度

上传和下载列表按文件名、大小、状态分栏。将鼠标移到任务行可查看保存路径并操作任务。当前列表为空时只显示空任务提示。侧栏传输角标汇总上传和下载中的活动任务，不计入暂停、失败和已完成记录。

### 便携版数据与升级

请完整解压到可写且支持目录联接的本地 NTFS 盘。需要避开 C 盘时，请先把整个程序目录放在其他盘，再运行顶层的 `tgwebk.exe`。

1. 完全退出新旧客户端。在同一台电脑、同一个 Windows 用户下，先把旧版的整个 `Login` 复制到新解压目录，与 `tgwebk.exe` 并列，再首次启动。请勿合并不同账号的目录。
2. `Login/Telegram` 保存 Chromium 本地存储，包括 Telegram 会话、部分设置和光鸭账号关联。程序自动创建从 `Data/Local Storage` 指向它的目录联接。`Login/Guangya` 保存加密的网盘会话和对应的 Chromium Local State。不要编辑、公开或上传这些文件。
3. 已开启应用本地锁定密码时，Telegram 的加密会话还需要旧版 `Data/IndexedDB`。请保留原目录并连同该数据库迁移。服务器撤销授权、更换 Windows 用户或系统重装后可能需要重新登录。
4. `Cache` 为磁盘缓存，`Data` 包含会话数据库、媒体缓存、日志及传输记录。只迁移登录时无需复制下载文件。完整备份不能跟随目录联接重复遍历。

从 0.2.20 迁移时，先备份并保留原版 `TWeb Desktop Data`。将其中的 `Local Storage` 目录复制到 `Login/Telegram/`，将 `Guangya` 中的会话文件和数据根目录的 `Local State` 一起复制到 `Login/Guangya/`。使用了本地锁定密码时还需迁移上述数据库。

`pack` 只生成文件夹，不生成 ZIP。
为防止将使用过的登录数据打进 ZIP，构建器遇到已有同版本 `release/tgwebk-<版本>-Portable` 会拒绝覆盖；
重建前请将其整体移走或改名，妥善保留其中的数据。
首次打包需要联网下载 Electron 和打包工具。
当前未配置代码签名证书或应用自动更新；发布版还需要设置品牌、正式 appId 和签名。
`org.tweb.desktop` 是开发占位标识，请在公开分发前更换。

图标来源为用户提供的 16 / 32 / 192 / 512 像素透明 PNG，存于 `desktop/assets/`。
`npm --prefix desktop run icons` 使用 Windows PowerShell / System.Drawing 生成多尺寸 `icon.ico`，
保留原始 16、32、192 像素图，其余尺寸由原图缩放，包含 256 像素帧；不重新绘制图标。
程序和窗口使用相同的 ICO。

`build:web` 使用上游 Vite 配置编译，并将 public 静态资源合入桌面资源目录，
不会生成上游 Build 提交，也不会修改上游构建脚本。
桌面配置 `vite.config.mjs` 在页面和 Worker 构建中加入 `build-compat.mjs`：
CacheStorage 键转换为 HTTP(S) 命名空间，原生媒体流地址使用本地 ServiceWorker 响应的 HTTPS 虚拟地址，
并在桌面 HTML 的 media-src 中允许该虚拟地址。没有关闭 CSP 或 webSecurity。
虚拟地址的网络回退在主进程直接返回 503，其他 HTTPS 请求仍交给原生网络栈。
页面保持 `tweb://app` 源，因此旧版本登录、IndexedDB 和 LocalStorage 无需迁移。
如果上游被适配的函数发生变化，构建会报错要求复查，避免悄悄漏掉兼容处理。
它检查产物的 minifier 正确性，不等于运行上游完整发布检查。
合并上游或修改前端后，另运行 `pnpm test --run`、`pnpm run typecheck` 和 `pnpm lint`。

## 在 CMD 中启动网页和桌面开发

在 CMD 中进入仓库目录，显式使用 Git 自带的 Bash。下面的 Git 安装路径请改为本机实际路径，
不要使用 Windows 自带、可能转入 WSL 的 bash.exe：

```cmd
cd /d E:\tg\tgwebk
set "TWEB_GIT_BASH=C:\Program Files\Git\bin\bash.exe"
"%TWEB_GIT_BASH%" scripts/start-preview.sh --share --label "web-dev"
```

`--label` 后的名称不可省略。保持终端运行，在浏览器中打开脚本打印的地址；通常为 `http://localhost:9101/`，
端口被占用或已有预览运行时，以打印的地址为准。`--share` 不需要预置 Telegram 登录凭据，打开后自行登录。
网页版与便携桌面版使用不同的存储源，登录状态独立，不会自动共享。

开发桌面窗口时，另开一个 CMD，传入刚才打印的地址：

```cmd
cd /d E:\tg\tgwebk
set "TWEB_DESKTOP_URL=http://localhost:9101/"
npm --prefix desktop run dev
```

只有显式 `--dev` 才接受这个变量，且只接受本机 HTTP 地址；安装包始终加载随包发布的资源。
开发模式的 Electron 数据位于 `desktop/release/dev-data/`，与正式便携版分开。
单独运行构建后的桌面界面可用 `npm --prefix desktop start`；清理过 `desktop/web/` 后需先重新 `build:web`。

## 架构与边界

- `main.cjs` 管窗口、单实例、权限和链接；渲染器不提供 Node.js 或 IPC 接口，开启 sandbox、contextIsolation、webSecurity。
- 正式运行通过固定的 `tweb://app/` 安全标准协议加载本地构建，支持 fetch、ServiceWorker 和 SharedWorker，不占用本机 HTTP 端口。
- 开发时从 `desktop/web/` 加载本地构建。便携版从 `resources/app.asar` 读取相同的前端文件和离线表情。打包规则见 [维护说明](MAINTENANCE.md)。
- 单一 Electron 主程序在 ready 前指定用户数据、临时文件、缓存、日志、崩溃转储和下载路径。系统及 Electron 早期启动阶段的写入不受这些设置约束。
- 登录目录和应用数据分开保存。Telegram 普通下载、高速下载和光鸭云盘按 Telegram 账号共享下载目录。关闭「设为默认下载目录」时，每次下载由 Windows 选择目录，同一批次只选择一次。开启后使用已设置的目录，未自定义时使用便携版的 Downloads。旧版本自定义目录首次使用时需通过系统选择器确认。网页内部的 OPFS、IndexedDB 等仍属于会话数据。
- 正式包只显示外链 URL，不自动启动其他程序，避免外部浏览器产生不可控写入；开发模式仍可确认后打开链接。摄像头、麦克风、通知等权限只接受主窗口主框架的请求。第三方框架不获授权。
- 以上是应用路径约束，不是 Windows 文件系统沙箱。操作系统、杀毒、驱动和 Chromium 启动过程可能产生系统管理的记录。没有做全进程文件 I/O 审计，不能承诺“系统盘零写入”；需要绝对隔离时应使用操作系统沙箱或虚拟机。
- 有转存任务运行时支持最小化到托盘。暂不支持开机启动、`tg://` 深链、屏幕共享选择器和自动更新。支付弹窗、通话、Mini Apps 需要登录后专项验证。
- 上游网页的推送机制不能直接视为桌面后台推送；退出应用后不会继续接收消息。

测试：`npm --prefix desktop test` 检查资源路径和开发地址边界；
`npm --prefix desktop run test:smoke` 使用根项目 Playwright 启动真实 Electron，
检查登录界面、本地资源、secure context 及 Node 隔离，截图写到 `desktop/release/smoke.png`。
`node desktop/scripts/smoke.cjs --folder` 启动根目录的 tgwebk.exe，验证所有配置路径、子进程环境变量和工作目录均在便携目录下，并验证一次默认下载和两次指定目录的同名 Blob 下载落盘且互不覆盖。
测试会在便携文件夹生成测试数据和下载文件，但不登录或发送消息。发行 ZIP 必须在运行测试前从全新目录生成。
`npm --prefix desktop run test:regression` 使用独立测试配置，验证页面、普通 Worker、SharedWorker 和
ServiceWorker 的缓存写入，测试 12 秒本地生成的视频的连续播放、分段 Range 请求、拖动播放，
以及 beforeunload 阻止退出时取消和确认关闭的两条路径。不会使用真实账号或发送 Telegram 消息。

## 跟随上游更新

当前已配置的远程仓库如下，可用 `git remote -v` 检查：

```text
origin    https://github.com/testdemo2026/tgwebk.git
upstream  https://github.com/morethanwords/tweb.git
```

本地二次开发提交保存到自己的 fork。不要把构建产物、登录数据、API 配置提交进去。
每次同步前先保存工作并确认工作区干净，再执行：

```cmd
git fetch upstream
git merge upstream/master
npm --prefix desktop ci
npm --prefix desktop test
npm --prefix desktop run build:web
npm --prefix desktop run test:smoke
```

随后执行上游检查、打包，验证登录和关键操作后推送到自己的 origin。
这里的“上游更新”是源码同步和重新打包，与用户安装后的应用自动升级是两件事。

独立目录可以减少文本冲突，不能保证升级永远无需适配。
上游的浏览器 API、入口文件或资源组织变化仍可能影响桌面壳。
新增原生功能放在 `desktop/`，只通过最小化的 preload 接口提供给页面。
修改聊天业务界面的功能集中到独立模块，以小的接入点对接上游，避免长期重写核心文件。

上游许可证见根目录 LICENSE，打包时一并保留。

实现参考：[Electron 安全建议](https://www.electronjs.org/docs/latest/tutorial/security)、
[自定义协议 API](https://www.electronjs.org/docs/latest/api/protocol)。
