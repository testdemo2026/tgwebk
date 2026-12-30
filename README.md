# tgwebk

基于 Telegram Web K 的非官方客户端，支持 Web、Windows 便携版和 Android，集成光鸭云盘、yt-dlp 下载、文件转存和本地广告过滤。

[下载最新版本](https://github.com/testdemo2026/tgwebk/releases/latest) · [更新记录](desktop/CHANGELOG.md) · [反馈问题](https://github.com/testdemo2026/tgwebk/issues)

## 下载与安装

| 平台 | 选择的附件 | 使用方法 |
| --- | --- | --- |
| Windows x64 | `*-x64-Folder-Portable.zip` | 完整解压到可写目录，运行 `tgwebk.exe`。无需另装 Node.js。 |
| Android 7.0 及以上 | `*-Android-debug-signed.apk` | 适用于手机和平板。此包使用调试签名，仅供测试。 |
| Web | 源码 | 参照下方开发步骤在本机启动。 |

下载时一并保存同名的 `.sha256` 文件。在 PowerShell 中进入下载目录，按实际文件名执行以下命令。校验失败时请勿运行。

```powershell
$file = "tgwebk-0.2.29-x64-Folder-Portable.zip"
$expected = ((Get-Content -LiteralPath "$file.sha256" -Raw) -split '\s+')[0]
if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $expected) { throw "校验失败" }
```

**升级前请备份。** Windows 用户先完全退出程序，再按[便携版升级指南](desktop/README.md#便携版数据与升级)操作。请勿分享已运行过的便携目录，其中可能有登录会话、下载文件和传输记录。Android 覆盖安装需要签名一致，遇到签名冲突时请先保留旧应用和数据。

## 常用功能

- **下载与转存**　在传输设置中选择保存位置和传输方式，查看队列、取消任务或重试。支持下载后上传，部分任务可边下边传。详见[传输设置](desktop/DOWNLOADS.md)。
- **光鸭云盘**　在「设置 → 网盘管理」登录，可浏览、预览、分享和转存文件。浏览器端需通过本机服务访问，纯静态托管无法调用本机云盘接口。
- **视频工具**　在「工具 → yt-dlp」设置画质、字幕、命名和代理，选择本地、Telegram 或光鸭云盘作为目标。请仅处理你有权下载和转存的内容。
- **本地广告过滤**　在「设置 → 广告屏蔽」添加关键词、域名或账号规则。可折叠或隐藏匹配消息，也可以查看原文或放行单个会话。规则不处理 Telegram 官方赞助消息。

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

## 反馈与许可

提交 [Issue](https://github.com/testdemo2026/tgwebk/issues) 时请注明平台、应用版本和复现步骤。请先移除日志与截图中的个人资料。安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。

本项目基于 [Telegram Web K](https://github.com/morethanwords/tweb) 和 [Webogram](https://github.com/zhukov/webogram)，采用 [GPL-3.0-only](LICENSE) 许可证。光鸭相关代码见[许可与来源](desktop/drive/LICENSE)。

<details>
<summary>第三方依赖与许可</summary>

* [BigInteger.js](https://github.com/peterolson/BigInteger.js) ([Unlicense](https://github.com/peterolson/BigInteger.js/blob/master/LICENSE))
* [fflate](https://github.com/101arrowz/fflate) ([MIT License](https://github.com/101arrowz/fflate/blob/master/LICENSE))
* [cryptography](https://github.com/spalt08/cryptography) ([Apache License 2.0](https://github.com/spalt08/cryptography/blob/master/LICENSE))
* [emoji-data](https://github.com/iamcal/emoji-data) ([MIT License](https://github.com/iamcal/emoji-data/blob/master/LICENSE))
* [emoji-test-regex-pattern](https://github.com/mathiasbynens/emoji-test-regex-pattern) ([MIT License](https://github.com/mathiasbynens/emoji-test-regex-pattern/blob/main/LICENSE))
* [tlottie](https://github.com/dkaraush/tlottie) (MIT License)
* [fast-png](https://github.com/image-js/fast-png) ([MIT License](https://github.com/image-js/fast-png/blob/master/LICENSE))
* [opus-recorder](https://github.com/chris-rudmin/opus-recorder) ([BSD License](https://github.com/chris-rudmin/opus-recorder/blob/master/LICENSE.md))
* [Prism](https://github.com/PrismJS/prism) ([MIT License](https://github.com/PrismJS/prism/blob/master/LICENSE))
* [Solid](https://github.com/solidjs/solid) ([MIT License](https://github.com/solidjs/solid/blob/main/LICENSE))
* [TinyLD](https://github.com/komodojp/tinyld) ([MIT License](https://github.com/komodojp/tinyld/blob/develop/license))
* [libwebp.js](https://libwebpjs.appspot.com/)
* fastBlur
* [Mediabunny](https://github.com/Vanilagy/mediabunny) ([Mozilla Public License 2.0](https://github.com/Vanilagy/mediabunny/blob/main/LICENSE))
* [Temml](https://github.com/ronkok/Temml) ([MIT License](https://github.com/ronkok/Temml/blob/main/LICENSE))

</details>
