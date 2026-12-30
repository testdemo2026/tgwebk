# tgwebk

基于 Telegram Web K 的非官方客户端，支持 Web、Windows 便携版和 Android，集成光鸭云盘、yt-dlp 下载、文件转存和本地广告过滤。

[下载最新版本](https://github.com/testdemo2026/tgwebk/releases/latest) · [更新记录](desktop/CHANGELOG.md)

## 下载与安装

| 平台 | 选择的附件 | 使用方法 |
| --- | --- | --- |
| Windows x64 | `*-x64-Folder-Portable.zip` | 完整解压到可写目录，运行 `tgwebk.exe`。无需另装 Node.js。 |
| Android 7.0 及以上 | `*-Android-debug-signed.apk` | 适用于手机和平板。此包使用调试签名，仅供测试。 |
| Web | 源码 | 参照下方开发步骤在本机启动。 |

下载时一并保存同名的 `.sha256` 文件。在 PowerShell 中进入下载目录，按实际文件名执行以下命令。校验失败时请勿运行。

```powershell
$file = "tgwebk-0.3.1-x64-Folder-Portable.zip"
$expected = ((Get-Content -LiteralPath "$file.sha256" -Raw) -split '\s+')[0]
if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $expected) { throw "校验失败" }
```

**升级前请备份。** Windows 用户先完全退出程序，再按[便携版升级指南](desktop/README.md#便携版数据与升级)操作。请勿分享已运行过的便携目录，其中可能有登录会话、下载文件和传输记录。Android 覆盖安装需要签名一致，遇到签名冲突时请先保留旧应用和数据。

## 常用功能

- **下载与转存**　在传输设置中选择保存位置和传输方式，查看队列、取消任务或重试。支持下载后上传，部分任务可边下边传。详见[传输设置](desktop/DOWNLOADS.md)。
- **光鸭云盘**　在「设置 → 网盘管理」登录，可浏览、预览、分享和转存文件。浏览器端需通过本机服务访问，纯静态托管无法调用本机云盘接口。
- **视频工具**　在「工具 → yt-dlp」设置画质、字幕、命名和代理，选择本地、Telegram 或光鸭云盘作为目标。请仅处理你有权下载和转存的内容。
- **本地广告过滤**　在普通消息菜单中选择「标记为广告」。开启「设置 → 广告屏蔽」后，本机隐藏这条消息及相同副本。误标时点「撤销」，或在「设置 → 已标记广告」中选择「不是广告」，无需关闭屏蔽。Telegram 官方赞助消息不能标记，展示不受影响。

## Web development

需要 Node.js 22.18 及以上的 22.x 版本或 Node.js 24.11 及以上版本，以及 pnpm 11.16.0。版本约束见 [package.json](package.json)。

```sh
git clone https://github.com/testdemo2026/tgwebk.git
cd tgwebk
pnpm install --frozen-lockfile
```

首次运行时，将 `.env.example` 复制为 `.env`，将 `.env.local.example` 复制为 `.env.local`。已有配置请保留。向 [Telegram 申请应用参数](https://my.telegram.org/apps)，在 `.env.local` 填写 `VITE_API_ID` 和 `VITE_API_HASH`。前端构建会嵌入使用到的 `VITE_*` 值，切勿将账户密码、会话或服务端密钥放入其中。

```sh
pnpm start
```

打开 Vite 输出的本地地址，通常为 `http://localhost:8080/`。使用 `pnpm run build` 运行测试、类型检查并生成 `dist/`，随后运行 `node server.js --dist` 或 `docker compose up -d --build tweb.production`。静态资源位于 `public/`。独立脚本 `build.js` 会修改版本文件，并可能通过 SSH 部署。

| 开发目标 | 说明 |
| --- | --- |
| Windows 桌面端 | [本地运行与打包](desktop/README.md) · [发行检查](desktop/MAINTENANCE.md) |
| Android | [构建前端、编译 APK 和签名](android/README.md) |
| 检查改动 | `pnpm exec vitest run <测试文件>`、`pnpm run typecheck`、`pnpm lint`、`npm --prefix desktop test` |
| 本机调试 | `?test=1` 连接测试 DC，`?debug=1` 开启调试日志。请保护[本地快照](snapshot-server/README.md)中的账号数据。 |

## 开源许可

tgwebk 基于 [Telegram Web K](https://github.com/morethanwords/tweb) 和 [Webogram](https://github.com/zhukov/webogram)。项目主代码沿用 [GNU GPL 第 3 版（GPL-3.0-only）](LICENSE)。第三方组件保留各自的版权和许可。

[第三方许可与来源](THIRD_PARTY_NOTICES.md) · [各版本源码与安装包](https://github.com/testdemo2026/tgwebk/releases)

从 0.2.30 起，星形效果由[项目自身的绘制代码](src/components/star3D)生成。需要再分发时请使用新版，历史版本说明见[版本兼容性](THIRD_PARTY_NOTICES.md#版本兼容性)。
