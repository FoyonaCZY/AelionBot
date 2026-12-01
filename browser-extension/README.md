# 浏览器插件

让 Bot 通过 `browser` 工具操作用户自己的浏览器（Chrome 及其他 Chromium 浏览器，120 以上）。用户的下载和安装说明在官网 <https://aelion.chat/browser-extension/>，这里是开发说明。

## 结构

- `manifest.json`：Manifest V3。`key` 是公钥，让“加载已解压的扩展程序”安装的插件在每台电脑上都是同一个 ID（`fhmonaknoldjlmmlnmkcmdhfijppmfic`）。app 只接受这个来源的连接（`shared/browser/protocol.ts` 的 `BROWSER_EXTENSION_IDS`）。私钥没有保存，也不需要：插件以 zip 分发，不打包 crx。将来上架 Chrome 应用商店时，把商店分配的 ID 加进 `BROWSER_EXTENSION_IDS`。
- `src/background.ts`：service worker。先用 HTTP 在 `127.0.0.1:47831–47835` 上找到 app，再连 WebSocket；第一次连接时由用户在 app 里允许（配对），之后带令牌连接。读页面用 `chrome.scripting` 注入 `src/page.ts` 里的函数，不挂调试器；点击、输入、截图才用 `chrome.debugger`（Chrome DevTools 协议，网站收到的是可信事件），空闲 30 秒后自动断开。
- `src/page.ts`：在页面里执行的函数，运行在插件的隔离环境中。每个函数会被单独序列化，不能引用函数体外的任何东西。
- `src/input.ts`：鼠标、键盘事件。
- `src/popup.ts`、`popup.html`、`popup.css`：工具栏弹窗，显示连接状态和正在被操作的标签页，可以全部停止。
- `_locales/`：插件界面的简体中文、繁体中文和英文文案。

app 一侧：连接与配对在 `electron/core/browser/browser-bridge.ts`，`browser` 工具在 `electron/core/browser/browser-control.ts`，协议在 `shared/browser/protocol.ts`。改动消息格式时提高 `BROWSER_PROTOCOL`，两边会提示用户更新较旧的一方。

## 构建与调试

```sh
pnpm run browser-extension:build        # 输出到 browser-extension/dist，可直接“加载已解压的扩展程序”
node scripts/build-browser-extension.mjs --zip release/github/AelionBot-Browser-Extension.zip
pnpm run browser-extension:verify       # 端到端检查，需要 Playwright 的 Chromium，并先退出 AelionBot
```

插件版本跟随 `package.json`。发版时 `release.yml` 的 publish 任务构建 zip 并作为 Release 附件上传，官网链接到最新 Release 的这个文件。
