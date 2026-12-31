# tgwebk Android

手机和平板共用 Android 原生工程。前端构建复用 `desktop/` 的 Web 资源。

## 核心规格

- **CPU 架构**：应用包含 yt-dlp、Python、FFmpeg 和 QuickJS 所需的原生库，构建目标为 `armeabi-v7a`、`arm64-v8a`、`x86` 和 `x86_64`。
- **老机型兼容**：`minSdk = 24`（Android 7.0+）；低于 API 26/29/33 的通知渠道、前台服务、权限全部做运行时版本判断降级；保留 `index.html` 旧浏览器提示页。
- **Google Play 标准**：`compileSdk = 36`、`targetSdk = 36`、支持 AAB（`bundleRelease`）、无 `MANAGE_EXTERNAL_STORAGE`（使用 Scoped Storage + SAF + `FileProvider`）、声明 `foregroundServiceType="dataSync"` 与 `POST_NOTIFICATIONS`、公网强制 HTTPS（`network_security_config.xml` 仅放行 `127.0.0.1` 回环鉴权媒体代理）。
- **手机 & 平板适配**：`supports-screens` 全覆盖、`resizeableActivity="true"`、`configChanges` 旋转/折叠屏不重载 WebView、Edge-to-Edge 安全区 + `IME` 软键盘联动、无悬停触控操作常驻显示。
- **广告屏蔽与平滑升级**：内置与桌面端一致的轻量本地「广告屏蔽」（单开关，隐藏手动标记的普通消息及相同副本，保留官方赞助消息）；覆盖安装新版 APK 时自动刷新本地前端入口缓存，保持已有 Telegram / 光鸭登录态与本地数据不丢失。

## 桥接架构

`WebBridge.kt` 在 WebView 文档启动前注入与 `desktop/downloads-preload.cjs` 完全同名的 4 个全局对象：

- `window.guangya(key, args, bytes)` → `GuangyaEngine.kt`（覆盖 `desktop/drive/contract.cjs` 全部 62 个操作）
- `window.desktopDownloads` → `DriveStorageDb.kt`（原生 `SQLiteDatabase`）+ SAF + `FileProvider`
- `window.desktopMediaViewer` / `window.desktopCloudDrive` → 应用内自适应形态 + 系统栏主题联动

关键原生模块：
- `AndroidKeystoreCrypto.kt`：Keystore AES-256-GCM 硬件加密存储（替代 Electron `safeStorage`）
- `ProxyHttpClient.kt`：每账号独立 OkHttp 代理（direct / system / custom HTTP/HTTPS/SOCKS5 + Basic Auth）
- `LocalMediaServer.kt`：`127.0.0.1` 随机端口鉴权 HTTP 媒体代理（Range 拖动、HLS `.m3u8` 改写、SSRF 拦截、保险箱上锁立即失效）
- `TransferForegroundService.kt`：`foregroundServiceType="dataSync"` 前台保活与通知栏进度

## 发行许可

同步前端时会生成 `assets/web/THIRD_PARTY_NOTICES.txt`，包含项目与组件许可。发布前请检查[许可与来源](../THIRD_PARTY_NOTICES.md)，核实组件版本与授权范围。

## 常用命令

将 `ANDROID_HOME` 指向 Android SDK 目录。先按[根目录说明](../README.md#web-development)安装前端依赖，再运行 `npm --prefix desktop ci`。以下命令均从仓库根目录执行。

```powershell
# 1. 重新构建前端并同步到 android/app/src/main/assets/web/
node android/scripts/sync-web.mjs --build

# 2. 编译 Debug APK（本地安装测试）
# Gradle 构建输出: android/app/build/outputs/apk/debug/app-debug.apk
# 发行归档输出目录: android/release/（与 desktop/release/ 各自独立，不混放）
gradle -p android assembleDebug --no-daemon

# 3. 编译 Google Play 上架 AAB（配置签名环境变量后生成正式签名的 bundle）
gradle -p android bundleRelease --no-daemon
# 输出: android/app/build/outputs/bundle/release/app-release.aab

# 4. 确定性核验真实产物
node android/scripts/verify-apk.mjs
```

与桌面版一起发布及在指定设备上保留数据升级，参见[发布命令](../desktop/MAINTENANCE.md#发布命令windowspowershell-72)。

## 正式上架 Google Play 前需补充

1. 设置正式签名密钥环境变量：`RELEASE_STORE_FILE`、`RELEASE_STORE_PASSWORD`、`RELEASE_KEY_ALIAS`、`RELEASE_KEY_PASSWORD`。
2. 在 Google Play Console 填写隐私政策 URL、Data Safety 表单、账号删除入口说明。
3. 为 `foregroundServiceType="dataSync"` 上传一段简短的前台服务用途演示视频。
