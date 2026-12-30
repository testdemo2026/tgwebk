# tgwebk 第三方许可与来源

主项目沿用 [Telegram Web K](https://github.com/morethanwords/tweb) 的 [GPL-3.0-only](LICENSE)。本分支增加了 Windows 便携版、Android 客户端、云盘与下载管理等功能。保留各上游项目的版权声明。下载对应版本的源代码时，请在 [Releases](https://github.com/testdemo2026/tgwebk/releases) 选择同一标签的 Source code。

## 版本兼容性

0.2.30 已移除旧版 3D 星形组件及其模型、纹理和静态图。新的[星形绘制与交互代码](https://github.com/testdemo2026/tgwebk/tree/desktop-v0.2.30/src/components/star3D)随主项目按 GPL-3.0-only 分发。

0.2.29 使用了授权不同的组件。其[历史许可说明](https://github.com/testdemo2026/tgwebk/blob/c294a0338fa571d29e0f2fe5555b9b14056e5fab/THIRD_PARTY_NOTICES.md)仍适用于原有安装包。建议使用 0.2.30 或更新版本。

## 0.2.30 发行内容

[源码与构建说明](https://github.com/testdemo2026/tgwebk/tree/desktop-v0.2.30) · [Windows 打包](https://github.com/testdemo2026/tgwebk/blob/desktop-v0.2.30/desktop/MAINTENANCE.md) · [Android 构建](https://github.com/testdemo2026/tgwebk/blob/desktop-v0.2.30/android/README.md)

| 组件 | 来源与声明 |
| --- | --- |
| 光鸭云盘接口 | 从 [guangyaclient](https://github.com/DDSRem-Dev/guangyaclient/tree/48a2c0f3f4b5755d13260dad9dfdc1c36d019ccd) 移植，© 2026 DDSRem，[MIT](desktop/drive/LICENSE) |
| Electron 与 Chromium | [Electron 45.7.0](https://github.com/electron/electron/tree/v45.7.0)，Windows 包的 `resources/` 内含 `LICENSE.electron` 和 `LICENSES.chromium.html` |
| Windows 视频工具 | [Deno 2.9.10](https://github.com/denoland/deno/tree/v2.9.10)、[FFmpeg 与 FFprobe 9.1](https://ffmpeg.org/releases/)（[Gyan essentials 构建](https://www.gyan.dev/ffmpeg/builds/)，启用 GPL 与 version3，见 [FFmpeg 许可](https://ffmpeg.org/legal.html)） |
| yt-dlp | [2026.12.12 源码与发行说明](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.12)。Windows 使用可执行版，Android 使用 Python zipapp，依赖项许可见[上游说明](https://github.com/yt-dlp/yt-dlp#licensing) |
| Android 媒体工具 | [youtubedl-android](https://github.com/yausername/youtubedl-android) 的 [library](https://central.sonatype.com/artifact/io.github.junkfood02.youtubedl-android/library/0.18.1) 和 [ffmpeg](https://central.sonatype.com/artifact/io.github.junkfood02.youtubedl-android/ffmpeg/0.18.1) 0.18.1，含 Python、FFmpeg、QuickJS 及相关本机库 |

## 前端和音视频组件

仓库内保留 [Opus](src/vendor/opus/COPYING)、[Opus DRED](src/vendor/opus-dred/LICENSE)、[RNNoise](src/vendor/rnnoise/LICENSE)、[Solid](src/vendor/solid/LICENSE)、[tlottie](src/vendor/tlottie/LICENSE)、[QuickJS 绑定](src/vendor/widget-sandbox-quickjs/LICENSE.quickjs-emscripten) 和 [Widget 沙盒的第三方声明](src/vendor/widget-sandbox/THIRD_PARTY_NOTICES.md)。

以下为上游项目列出的部分依赖。具体版本请查阅各平台的依赖清单与锁文件。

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
