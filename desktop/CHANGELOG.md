# Desktop releases

## 0.1.0

首个 Windows x64 文件夹便携版，以独立 Electron 桌面壳运行 Telegram Web K。

- 桌面代码、构建依赖和发布配置集中在 desktop/，保留上游源码与历史。
- 完整解压 ZIP 后运行根目录 TWeb Desktop.exe，无需安装。
- 启动器、主程序和窗口使用提供的多尺寸图标。
- 登录数据、会话缓存、临时文件、日志和崩溃目录放在 TWeb Desktop Data/。
- 下载固定保存在 Downloads/，重名自动编号。
- 启动器在 Electron 启动前重定向临时目录和 AppData 环境变量。
- 保留渲染器沙箱、上下文隔离，关闭 Node.js 集成。
- 私有会话、下载、日志、环境配置和签名密钥由 Git 忽略规则保护。

发行 ZIP 为不含账号数据的干净构建。升级时保留自己的 TWeb Desktop Data/ 和 Downloads/。

限制：当前未签名，未接入自动更新；通话、支付和 Mini Apps 尚未完整验证。
路径重定向不是操作系统沙箱，无法保证 Windows、驱动或运行库不在目录外产生系统记录。
