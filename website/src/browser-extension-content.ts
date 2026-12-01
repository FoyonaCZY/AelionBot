import type { SiteLanguage } from './site-i18n';

interface Item {
  title: string;
  text: string;
}

/**
 * Copy for /browser-extension/. In step, question and safety text, `backticks` mark something typed or shown
 * literally and **double asterisks** the name of a button or setting.
 */
interface BrowserExtensionCopy {
  title: string;
  description: string;
  nav: { install: string; safety: string; help: string };
  kicker: string;
  heading: string;
  lead: string;
  download: string;
  downloadFile: string;
  requirements: string[];
  getApp: string;
  points: Item[];
  installKicker: string;
  installTitle: string;
  installLead: string;
  steps: Item[];
  updateTitle: string;
  updateLead: string;
  updateSteps: string[];
  safetyKicker: string;
  safetyTitle: string;
  safetyLead: string;
  safety: Item[];
  permissionsTitle: string;
  permissions: Item[];
  helpKicker: string;
  helpTitle: string;
  questions: Array<{ question: string; answer: string }>;
  releases: string;
  feedback: string;
}

export const browserExtensionCopy: Record<SiteLanguage, BrowserExtensionCopy> = {
  en: {
    title: 'Browser extension · AelionBot',
    description:
      'Download the AelionBot browser extension and let your Bots use your own browser, on the sites you allow. For Chrome, Edge and other Chromium browsers.',
    nav: { install: 'Install', safety: 'Safety and control', help: 'Troubleshooting' },
    kicker: 'Browser extension',
    heading: 'Let your Bots use your browser',
    lead: 'Bots in the AelionBot desktop app can browse and work in your own browser, on the sites you are already signed in to, and only on the sites you allow.',
    download: 'Download the extension',
    downloadFile: 'AelionBot-Browser-Extension.zip · latest version',
    requirements: [
      'Chrome, Edge, Brave, Arc, Vivaldi or another Chromium browser, version 120 or later',
      'The AelionBot desktop app v0.59.0 or later, running on the same computer',
    ],
    getApp: 'Need the app? Download AelionBot',
    points: [
      {
        title: 'Your browser, your sign-ins',
        text: 'Bots work in the browser you already use, with the sites you are signed in to. No passwords to hand over.',
      },
      {
        title: 'Only where you allow',
        text: 'The first time a Bot works on a website in a task, AelionBot checks with your permission mode first.',
      },
      {
        title: 'Stays on this computer',
        text: 'The extension talks only to AelionBot on this computer, over 127.0.0.1. It sends nothing anywhere else.',
      },
    ],
    installKicker: 'Install',
    installTitle: 'Six steps, about two minutes',
    installLead:
      'The extension comes as a zip file rather than from a web store, so you load it into the browser yourself. Differences in Edge are noted in parentheses.',
    steps: [
      {
        title: 'Download and unzip',
        text: 'Download `AelionBot-Browser-Extension.zip` and unzip it somewhere permanent, such as your Documents folder. Keep the `AelionBot-Browser-Extension` folder: the browser loads the extension from it every time, so don’t delete or move it.',
      },
      {
        title: 'Turn on Developer mode',
        text: 'Type `chrome://extensions` in the address bar and press Enter (Edge: `edge://extensions`). Turn on **Developer mode** in the top right (in Edge it’s in the left sidebar).',
      },
      {
        title: 'Load the extension',
        text: 'Click **Load unpacked** and choose the `AelionBot-Browser-Extension` folder, the one with `manifest.json` directly inside it.',
      },
      {
        title: 'Pin it (optional)',
        text: 'Click the puzzle-piece icon in the toolbar and pin AelionBot, so its status and **Stop all** are one click away.',
      },
      {
        title: 'Allow it in AelionBot',
        text: 'Open the AelionBot desktop app. The extension connects by itself and AelionBot shows a “Connect a browser” prompt. Click **Allow**.',
      },
      {
        title: 'Hand a Bot a task',
        text: 'That’s it. Ask a Bot in chat to use your browser, for example: “Open my inbox and summarise today’s unread email.”',
      },
    ],
    updateTitle: 'Updating the extension',
    updateLead: 'When the extension is too old, its popup says “The extension needs an update”.',
    updateSteps: [
      'Download the new zip and unzip it.',
      'Replace the contents of your `AelionBot-Browser-Extension` folder with the new files.',
      'In `chrome://extensions`, click the reload button (↻) on the AelionBot card.',
    ],
    safetyKicker: 'Safety and control',
    safetyTitle: 'You see what a Bot does, and you can stop it',
    safetyLead:
      'Bots work only on the sites you allow, every page they use is marked, and you can stop them at any time.',
    safety: [
      {
        title: 'Asked first',
        text: 'The first time a Bot works on a website in a task, AelionBot asks under your current permission mode: with **Ask every time** you decide, with **Auto approval** the review model decides, and with **Full access** it goes ahead.',
      },
      {
        title: 'Always visible',
        text: 'Tabs a Bot opens go into a tab group named after the Bot. A page a Bot is using has a purple glow and a bar at the bottom with a **Stop** button. While a Bot is clicking or typing, Chrome shows its own bar saying AelionBot “started debugging this browser”; it goes away when the Bot is idle.',
      },
      {
        title: 'Stop any time',
        text: 'Click **Stop** on the page, **Stop all** in the toolbar popup, or **Cancel** on Chrome’s debugging bar.',
      },
      {
        title: 'Pages it can’t operate',
        text: 'Pages the browser protects, such as `chrome://` pages, extension stores and local files, can’t be operated. Neither can a tab with DevTools open.',
      },
    ],
    permissionsTitle: 'Why it asks for these permissions',
    permissions: [
      { title: 'Debugger', text: 'Real clicks and typing that websites accept.' },
      { title: 'Tabs and tab groups', text: 'List your tabs and group the ones a Bot opens.' },
      { title: 'Scripting and access to all sites', text: 'Read the pages you allow a Bot to use.' },
      { title: 'Storage and alarms', text: 'Remember the connection and reconnect when it drops.' },
    ],
    helpKicker: 'Troubleshooting',
    helpTitle: 'If something isn’t working',
    questions: [
      {
        question: 'The popup says “AelionBot not found”',
        answer:
          'Open AelionBot on this computer and check that **Let Bots use your browser** is on in Settings → Browser. The extension connects by itself.',
      },
      {
        question: 'The popup says “Connection declined”',
        answer:
          'This browser was declined in AelionBot earlier. Click **Connect again** in the popup, then click **Allow** in AelionBot.',
      },
      {
        question: 'A Bot says the extension has no access to a site',
        answer:
          'Open `chrome://extensions`, click **Details** on the AelionBot card and set **Site access** to **On all sites**.',
      },
      {
        question: 'AelionBot’s settings say the port is taken',
        answer:
          'AelionBot talks to the extension on local ports 47831–47835. Quit other software using those ports, then reopen AelionBot.',
      },
      {
        question: 'The browser says the manifest file is missing',
        answer:
          'The folder you chose is one level too high. Unzipping on Windows can put one `AelionBot-Browser-Extension` folder inside another; choose the inner one, with `manifest.json` directly inside.',
      },
      {
        question: 'The popup says “The extension needs an update”',
        answer:
          'Follow “Updating the extension” above. If it says “AelionBot needs an update” instead, update the desktop app first.',
      },
      {
        question: 'Does it work in Firefox or Safari?',
        answer: 'Not yet. It needs Chrome or another Chromium browser, version 120 or later.',
      },
    ],
    releases: 'Releases',
    feedback: 'Feedback',
  },
  'zh-CN': {
    title: '浏览器插件 · AelionBot',
    description:
      '下载浏览器插件，让 AelionBot 里的 Bot 在你允许的网站上使用你自己的浏览器。适用于 Chrome、Edge 等 Chromium 浏览器。',
    nav: { install: '安装步骤', safety: '安全与控制', help: '问题排查' },
    kicker: '浏览器插件',
    heading: '让 Bot 操作你的浏览器',
    lead: 'AelionBot 里的 Bot 可以在你自己的浏览器里浏览和操作网页，直接用你已经登录的网站，并且只在你允许的网站上操作。',
    download: '下载插件',
    downloadFile: 'AelionBot-Browser-Extension.zip · 最新版',
    requirements: [
      'Chrome、Edge、Brave、Arc、Vivaldi 等 Chromium 浏览器，版本 120 及以上',
      '同一台电脑上运行的 AelionBot 桌面版 v0.59.0 及以上',
    ],
    getApp: '还没有 AelionBot？下载桌面应用',
    points: [
      {
        title: '你的浏览器，你的登录',
        text: 'Bot 在你平时用的浏览器里工作，直接用你已经登录的网站，不用把账号密码交给它。',
      },
      {
        title: '只在你允许的网站',
        text: 'Bot 在一次任务中第一次操作某个网站时，AelionBot 会先按你的权限模式确认。',
      },
      {
        title: '只连接这台电脑',
        text: '插件只通过 127.0.0.1 与本机的 AelionBot 通信，不向其他任何地方发送内容。',
      },
    ],
    installKicker: '安装',
    installTitle: '六步装好，大约两分钟',
    installLead: '插件以 zip 压缩包提供，不经过扩展商店，需要你手动加载到浏览器。括号里注明了 Edge 的不同之处。',
    steps: [
      {
        title: '下载并解压',
        text: '下载 `AelionBot-Browser-Extension.zip`，解压到一个长期保留的位置，比如“文档”文件夹。浏览器每次都从 `AelionBot-Browser-Extension` 文件夹加载插件，请不要删除或移动它。',
      },
      {
        title: '打开开发者模式',
        text: '在地址栏输入 `chrome://extensions` 并回车（Edge 为 `edge://extensions`），打开右上角的**开发者模式**（Edge 的开关在左侧栏）。',
      },
      {
        title: '加载插件',
        text: '点击**加载已解压的扩展程序**，选择 `AelionBot-Browser-Extension` 文件夹，也就是直接包含 `manifest.json` 的那一个。',
      },
      {
        title: '固定到工具栏（可选）',
        text: '点击工具栏上的拼图图标，把 AelionBot 固定到工具栏，方便查看连接状态、一键**全部停止**。',
      },
      {
        title: '在 AelionBot 中允许连接',
        text: '打开 AelionBot 桌面应用。插件会自动连接，AelionBot 弹出“连接浏览器”的提示，点击**允许**。',
      },
      {
        title: '交给 Bot 一项任务',
        text: '完成。在对话里请 Bot 用你的浏览器办事，例如：“打开我的邮箱，整理今天的未读邮件”。',
      },
    ],
    updateTitle: '更新插件',
    updateLead: '插件版本过旧时，点开工具栏上的插件会看到“插件需要更新”。',
    updateSteps: [
      '下载新版 zip 并解压。',
      '用解压出的新文件替换原来 `AelionBot-Browser-Extension` 文件夹里的内容。',
      '在 `chrome://extensions` 里，点击 AelionBot 卡片上的刷新按钮（↻）。',
    ],
    safetyKicker: '安全与控制',
    safetyTitle: 'Bot 做了什么，你都看得见',
    safetyLead: 'Bot 只在你允许的网站上操作，它用到的每个页面都有标记，随时可以叫停。',
    safety: [
      {
        title: '先确认，再操作',
        text: 'Bot 在一次任务中第一次操作某个网站时，AelionBot 按当前权限模式处理：**每次询问**时由你决定，**自动审批**时由审核模型判断，**完全访问**时直接进行。',
      },
      {
        title: '操作看得见',
        text: 'Bot 打开的标签页会放进以 Bot 名字命名的标签页分组。Bot 正在使用的页面带紫色光晕，底部有一条带**停止**按钮的提示栏。Bot 点击或输入时，Chrome 会显示自己的提示条：AelionBot“已开始调试此浏览器”，Bot 空闲后提示条会消失。',
      },
      {
        title: '随时停止',
        text: '点击页面上的**停止**、工具栏弹窗里的**全部停止**，或 Chrome 调试提示条上的**取消**。',
      },
      {
        title: '不能操作的页面',
        text: '浏览器保护的页面（`chrome://` 页面、扩展商店、本地文件）无法操作；打开了开发者工具的标签页也无法操作。',
      },
    ],
    permissionsTitle: '为什么需要这些权限',
    permissions: [
      { title: '调试（debugger）', text: '发送网站能接受的真实点击和键盘输入。' },
      { title: '标签页与标签页分组', text: '列出标签页，把 Bot 打开的标签页归入分组。' },
      { title: '脚本与访问所有网站', text: '读取你允许 Bot 使用的网页。' },
      { title: '存储与定时器', text: '记住连接，断开后自动重连。' },
    ],
    helpKicker: '问题排查',
    helpTitle: '遇到问题时',
    questions: [
      {
        question: '弹窗显示“没有找到 AelionBot”',
        answer:
          '在这台电脑上打开 AelionBot，并确认 设置 → 浏览器 中的**让 Bot 操作你的浏览器**已开启。插件会自动连接。',
      },
      {
        question: '弹窗显示“连接被拒绝”',
        answer: '之前在 AelionBot 中拒绝了这个浏览器。点击弹窗里的**重新连接**，再到 AelionBot 中点击**允许**。',
      },
      {
        question: 'Bot 说“插件没有这个网站的访问权限”',
        answer: '在 `chrome://extensions` 打开 AelionBot 的**详细信息**，把**网站访问权限**设为**在所有网站上**。',
      },
      {
        question: 'AelionBot 设置里提示端口被占用',
        answer: 'AelionBot 通过本机端口 47831–47835 与插件通信。退出占用这些端口的其他软件，再重新打开 AelionBot。',
      },
      {
        question: '加载时提示找不到清单文件',
        answer:
          '选中的文件夹多了一层。在 Windows 上解压时，`AelionBot-Browser-Extension` 文件夹里可能还套着一个同名文件夹，请选择直接包含 `manifest.json` 的里面那一个。',
      },
      {
        question: '弹窗显示“插件需要更新”',
        answer: '按上面“更新插件”的步骤换成最新版。如果显示的是“AelionBot 需要更新”，请先更新 AelionBot 桌面应用。',
      },
      {
        question: 'Firefox 或 Safari 能用吗？',
        answer: '暂不支持。插件需要 Chrome 或其他 Chromium 浏览器，版本 120 及以上。',
      },
    ],
    releases: '版本更新',
    feedback: '反馈建议',
  },
  'zh-TW': {
    title: '瀏覽器擴充功能 · AelionBot',
    description:
      '下載瀏覽器擴充功能，讓 AelionBot 裡的 Bot 在你允許的網站上使用你自己的瀏覽器。適用於 Chrome、Edge 等 Chromium 瀏覽器。',
    nav: { install: '安裝步驟', safety: '安全與控制', help: '疑難排解' },
    kicker: '瀏覽器擴充功能',
    heading: '讓 Bot 操作你的瀏覽器',
    lead: 'AelionBot 裡的 Bot 可以在你自己的瀏覽器裡瀏覽和操作網頁，直接用你已經登入的網站，而且只在你允許的網站上操作。',
    download: '下載擴充功能',
    downloadFile: 'AelionBot-Browser-Extension.zip · 最新版',
    requirements: [
      'Chrome、Edge、Brave、Arc、Vivaldi 等 Chromium 瀏覽器，版本 120 以上',
      '同一台電腦上執行的 AelionBot 桌面版 v0.59.0 以上',
    ],
    getApp: '還沒有 AelionBot？下載桌面應用程式',
    points: [
      {
        title: '你的瀏覽器，你的登入',
        text: 'Bot 在你平常用的瀏覽器裡工作，直接用你已經登入的網站，不必把帳號密碼交給它。',
      },
      {
        title: '只在你允許的網站',
        text: 'Bot 在一次任務中第一次操作某個網站時，AelionBot 會先依你的權限模式確認。',
      },
      {
        title: '只連線這台電腦',
        text: '擴充功能只透過 127.0.0.1 與本機的 AelionBot 通訊，不會向其他任何地方傳送內容。',
      },
    ],
    installKicker: '安裝',
    installTitle: '六個步驟，大約兩分鐘',
    installLead: '擴充功能以 zip 壓縮檔提供，不經過擴充功能商店，需要你手動載入瀏覽器。括號裡註明了 Edge 的不同之處。',
    steps: [
      {
        title: '下載並解壓縮',
        text: '下載 `AelionBot-Browser-Extension.zip`，解壓縮到一個會長期保留的位置，例如「文件」資料夾。瀏覽器每次都從 `AelionBot-Browser-Extension` 資料夾載入擴充功能，請不要刪除或移動它。',
      },
      {
        title: '開啟開發人員模式',
        text: '在網址列輸入 `chrome://extensions` 並按 Enter（Edge 為 `edge://extensions`），開啟右上角的**開發人員模式**（Edge 的開關在左側欄）。',
      },
      {
        title: '載入擴充功能',
        text: '點擊**載入未封裝項目**，選擇 `AelionBot-Browser-Extension` 資料夾，也就是直接包含 `manifest.json` 的那一個。',
      },
      {
        title: '固定到工具列（選用）',
        text: '點擊工具列上的拼圖圖示，把 AelionBot 固定到工具列，方便查看連線狀態、一鍵**全部停止**。',
      },
      {
        title: '在 AelionBot 中允許連線',
        text: '開啟 AelionBot 桌面應用程式。擴充功能會自動連線，AelionBot 跳出「連線瀏覽器」的提示，點擊**允許**。',
      },
      {
        title: '交給 Bot 一項任務',
        text: '完成。在對話裡請 Bot 用你的瀏覽器辦事，例如：「打開我的信箱，整理今天的未讀郵件」。',
      },
    ],
    updateTitle: '更新擴充功能',
    updateLead: '擴充功能版本過舊時，點開工具列上的擴充功能會看到「擴充功能需要更新」。',
    updateSteps: [
      '下載新版 zip 並解壓縮。',
      '用解壓縮出的新檔案取代原本 `AelionBot-Browser-Extension` 資料夾裡的內容。',
      '在 `chrome://extensions` 裡，點擊 AelionBot 卡片上的重新載入按鈕（↻）。',
    ],
    safetyKicker: '安全與控制',
    safetyTitle: 'Bot 做了什麼，你都看得見',
    safetyLead: 'Bot 只在你允許的網站上操作，它用到的每個頁面都有標示，隨時可以叫停。',
    safety: [
      {
        title: '先確認，再操作',
        text: 'Bot 在一次任務中第一次操作某個網站時，AelionBot 依目前的權限模式處理：**每次詢問**時由你決定，**自動審批**時由審核模型判斷，**完全存取**時直接進行。',
      },
      {
        title: '操作看得見',
        text: 'Bot 開啟的分頁會放進以 Bot 名字命名的分頁群組。Bot 正在使用的頁面帶有紫色光暈，底部有一條附**停止**按鈕的提示列。Bot 點擊或輸入時，Chrome 會顯示自己的提示列：AelionBot「已開始對這個瀏覽器進行偵錯」，Bot 閒置後提示列就會消失。',
      },
      {
        title: '隨時停止',
        text: '點擊頁面上的**停止**、工具列彈出式視窗裡的**全部停止**，或 Chrome 偵錯提示列上的**取消**。',
      },
      {
        title: '無法操作的頁面',
        text: '瀏覽器保護的頁面（`chrome://` 頁面、擴充功能商店、本機檔案）無法操作；開著開發人員工具的分頁也無法操作。',
      },
    ],
    permissionsTitle: '為什麼需要這些權限',
    permissions: [
      { title: '偵錯（debugger）', text: '送出網站能接受的真實點擊和鍵盤輸入。' },
      { title: '分頁與分頁群組', text: '列出分頁，把 Bot 開啟的分頁歸入群組。' },
      { title: '指令碼與存取所有網站', text: '讀取你允許 Bot 使用的網頁。' },
      { title: '儲存空間與定時器', text: '記住連線，中斷後自動重新連線。' },
    ],
    helpKicker: '疑難排解',
    helpTitle: '遇到問題時',
    questions: [
      {
        question: '彈出式視窗顯示「沒有找到 AelionBot」',
        answer:
          '在這台電腦上開啟 AelionBot，並確認 設定 → 瀏覽器 中的**讓 Bot 操作你的瀏覽器**已開啟。擴充功能會自動連線。',
      },
      {
        question: '彈出式視窗顯示「連線被拒絕」',
        answer: '之前在 AelionBot 中拒絕了這個瀏覽器。點擊彈出式視窗裡的**重新連線**，再到 AelionBot 中點擊**允許**。',
      },
      {
        question: 'Bot 說擴充功能沒有這個網站的存取權',
        answer: '在 `chrome://extensions` 開啟 AelionBot 的**詳細資料**，把**網站存取權**設為**在所有網站上**。',
      },
      {
        question: 'AelionBot 設定裡提示連接埠被占用',
        answer:
          'AelionBot 透過本機連接埠 47831–47835 與擴充功能通訊。結束占用這些連接埠的其他軟體，再重新開啟 AelionBot。',
      },
      {
        question: '載入時提示找不到資訊清單檔案',
        answer:
          '選到的資料夾多了一層。在 Windows 上解壓縮時，`AelionBot-Browser-Extension` 資料夾裡可能還有一個同名資料夾，請選擇直接包含 `manifest.json` 的裡面那一個。',
      },
      {
        question: '彈出式視窗顯示「擴充功能需要更新」',
        answer:
          '依照上面「更新擴充功能」的步驟換成最新版。如果顯示的是「AelionBot 需要更新」，請先更新 AelionBot 桌面應用程式。',
      },
      {
        question: 'Firefox 或 Safari 可以用嗎？',
        answer: '目前不支援。擴充功能需要 Chrome 或其他 Chromium 瀏覽器，版本 120 以上。',
      },
    ],
    releases: '版本更新',
    feedback: '回報建議',
  },
};
