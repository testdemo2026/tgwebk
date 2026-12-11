# TWeb Desktop

独立的 Electron 桌面壳。保留上游的 Solid.js、MTProto、存储和构建配置；
桌面代码、依赖锁文件、便携打包配置都只放在 `desktop/`，无需修改根目录的 package.json。
应用仍使用 Web 技术绘制界面，可直接运行，不依赖浏览器窗口或外部 Web 服务器。

## 本地运行和 Windows 便携版

先按照根项目说明安装前端依赖，配置 `.env.local` 中自己的 Telegram API ID / hash。
根项目当前要求 Node.js 22.18+ 或 24.11+ 及 pnpm 11。

在仓库根目录执行：

```powershell
npm --prefix desktop ci
npm --prefix desktop run build:web
npm --prefix desktop start
```

生成 Windows x64 文件夹便携版 ZIP（本机 Windows 上执行）：

```powershell
npm --prefix desktop run dist
```

输出为 `desktop/release/TWeb-Desktop-0.1.0-x64-Folder-Portable.zip`。
请完整解压 ZIP 到可写目录，再运行根目录 `TWeb Desktop.exe`；不要从压缩软件内直接运行。
目录结构：

```text
TWeb-Desktop-Portable/
  TWeb Desktop.exe       # 带原图标的启动器，先设置环境再启动 Electron
  app/                   # Electron 和前端资源，运行时无需再解压
  TWeb Desktop Data/     # 登录数据、缓存、Temp、Logs、CrashDumps、System
  Downloads/             # 固定下载位置，同名文件自动编号
  PORTABLE.txt
```

后两个数据目录在首次运行时创建。移动应用时一起移动整个文件夹。
更新时只替换启动器和 app，保留 `TWeb Desktop Data` 和 `Downloads`。
旧单文件便携版的 `TWeb Desktop Data` 可在程序关闭时复制到新启动器旁边沿用。
不会自动迁移此前 AppData 中的数据，也不会因目录不可写而退回到 AppData。
启动器使用 Windows 自带 .NET Framework 4.x；构建时使用其 csc.exe 编译。
`pack` 只生成文件夹，不生成 ZIP。
为防止将使用过的登录数据打进 ZIP，构建器遇到已有 `release/TWeb-Desktop-Portable` 会拒绝覆盖；
重建前请将其整体移走或改名，妥善保留其中的数据。
首次打包需要联网下载 Electron 和打包工具。
当前未配置代码签名证书或应用自动更新；发布版还需要设置品牌、正式 appId 和签名。
`org.tweb.desktop` 是开发占位标识，请在公开分发前更换。

图标来源为用户提供的 16 / 32 / 192 / 512 像素透明 PNG，存于 `desktop/assets/`。
`npm --prefix desktop run icons` 使用 Windows PowerShell / System.Drawing 生成多尺寸 `icon.ico`，
保留原始 16、32、192 像素图，其余尺寸由原图缩放，包含 256 像素帧；不重新绘制图标。
同一 ICO 用于根目录启动器、内部主程序和窗口图标。

`build:web` 使用上游 Vite 配置编译，并将 public 静态资源合入桌面资源目录，
不会生成上游 Build 提交，也不会修改上游构建脚本。
它检查产物的 minifier 正确性，不等于运行上游完整发布检查。
合并上游或修改前端后，另运行 `pnpm test --run`、`pnpm run typecheck` 和 `pnpm lint`。

## 开发

按根目录 AGENTS.md 使用 `scripts/start-preview.sh --share --detach --label 桌面开发`
启动前端；将脚本实际打印的地址传给桌面壳：

```powershell
$env:TWEB_DESKTOP_URL='http://localhost:9101/'
npm --prefix desktop run dev
```

只有显式 `--dev` 才接受这个变量，且只接受本机 HTTP 地址；安装包始终加载随包发布的资源。
Windows 上可用 Git Bash 运行预览脚本。

## 架构与边界

- `main.cjs` 管窗口、单实例、权限和链接；渲染器不提供 Node.js 或 IPC 接口，开启 sandbox、contextIsolation、webSecurity。
- 正式运行通过固定的 `tweb://app/` 安全标准协议加载本地构建，支持 fetch、ServiceWorker 和 SharedWorker，不占用本机 HTTP 端口。
- Web 资源只有 `desktop/web/`，不把仓库、环境文件、预览登录凭据打进安装包。
- 启动器在 Electron 进程创建前将 TEMP / TMP / TMPDIR、APPDATA / LOCALAPPDATA 和 Chromium 日志位置改到本目录；程序再次在 ready 前设置 appData、userData、sessionData、temp、logs、crashDumps 和 downloads，以及磁盘缓存、崩溃转储和日志命令行路径。
- 登录数据和会话缓存保存在 `TWeb Desktop Data/`；下载强制写入 `Downloads/`，不弹另存为对话框，拒绝网页 File System Access 直接访问文件的权限。网页内部的 OPFS、IndexedDB 等仍属于会话数据。
- 正式包只显示外链 URL，不自动启动其他程序，避免外部浏览器产生不可控写入；开发模式仍可确认后打开链接。摄像头、麦克风、通知等权限只接受主窗口主框架的请求。第三方框架不获授权。
- 以上是应用路径约束，不是 Windows 文件系统沙箱。操作系统、杀毒、驱动和 .NET / Chromium 启动过程可能产生系统管理的记录。没有做全进程文件 I/O 审计，不能承诺“系统盘零写入”；需要绝对隔离时应使用操作系统沙箱或虚拟机。
- 系统托盘、开机启动、`tg://` 深链、屏幕共享选择器、原生桥接、自动更新均尚未实现。支付弹窗、通话、Mini Apps 需要登录后专项验证。
- 上游网页的推送机制不能直接视为桌面后台推送；退出应用后不会继续接收消息。

测试：`npm --prefix desktop test` 检查资源路径和开发地址边界；
`npm --prefix desktop run test:smoke` 使用根项目 Playwright 启动真实 Electron，
检查登录界面、本地资源、secure context 及 Node 隔离，截图写到 `desktop/release/smoke.png`。
`node desktop/scripts/smoke.cjs --folder` 从根目录原生启动器启动真实程序，验证所有配置路径、子进程环境变量和工作目录均在便携目录下，并验证两个同名 Blob 下载落盘且互不覆盖。
测试会在便携文件夹生成测试数据和下载文件，但不登录或发送消息。发行 ZIP 必须在运行测试前从全新目录生成。

## 跟随上游更新

当前已配置的远程仓库如下，可用 `git remote -v` 检查：

```powershell
origin    https://github.com/testdemo2026/tgwebk.git
upstream  https://github.com/morethanwords/tweb.git
```

本地二次开发提交保存到自己的 fork。不要把构建产物、登录数据、API 配置提交进去。
每次同步前先保存工作并确认工作区干净，再执行：

```powershell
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
今后的托盘等原生功能继续放 desktop；需要页面调用时再设计最小 preload 接口。
修改聊天业务界面的功能集中到独立模块，以小的接入点对接上游，避免长期重写核心文件。

上游许可证见根目录 LICENSE，打包时一并保留。

实现参考：[Electron 安全建议](https://www.electronjs.org/docs/latest/tutorial/security)、
[自定义协议 API](https://www.electronjs.org/docs/latest/api/protocol)。
