# AelionBot 开发约定

AelionBot 是 Electron 桌面应用：主进程（`electron/`）运行 Bot、模型、工具、工作电脑 VM 和存储；渲染进程（`src/`）是 React 界面。用 pnpm（版本由 `package.json` 的 `packageManager` 固定），Node 24。

## 目录与边界

- `browser-extension/`：浏览器插件（Manifest V3），让 Bot 通过 `browser` 工具操作用户的浏览器；与 app 的协议在 `shared/browser/protocol.ts`，说明见 `browser-extension/README.md`。
- `shared/`：两个进程共用的代码，不能依赖 React 或 DOM。IPC 频道只在 `shared/ipc.ts` 定义一次，主进程与 preload 按同一契约做类型检查；`electron/ipc/` 按领域注册。
- `electron/` 不得 import `src/`（oxlint `no-restricted-imports` 会报错），需要共用就移到 `shared/`。
- `electron/core/` 按领域划分：agent、context、model、tools、vm、designer、group、memory、persona 等。`src/` 按功能划分。
- 所有 Bot 都由 `electron/core/agent/harness.ts` 的 Harness 运行，设计任务也是（v0.42 起）。`bot-runtime.ts` 里 `engine === 'designer'` 只用来拒绝续跑旧设计师引擎的任务。
- `harness.ts`（约 100 KB）、`group/group-chats.ts`、`vm/vm.ts` 是最大、风险最高的文件。改之前先读调用方，小步修改。
- 工具定义在 `electron/core/agent/tools/definitions/`，实现在 `tools/handlers/`，系统提示在 `agent/prompts/`。工具描述和提示词会原样发给模型，改动会影响模型行为和提示缓存，只在确有需要时修改。

## 常用命令

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm test                                    # 全量，tests/*.test.ts
node --import tsx --test tests/xxx.test.ts   # 单个文件
pnpm run lint && pnpm run format:check && pnpm run knip
pnpm run build
python -m unittest discover -s tests -p bundled_skill_helpers_test.py   # 需要 openpyxl、python-pptx
```

- CI 只在 Linux 上跑 format:check、lint、knip 和 `audit:publish`，Windows 上看不到这些失败，提交前在本地跑一遍。
- 依赖 Python 的测试读取 `AELION_TEST_PYTHON`，未设置时用 PATH 上的 `python`/`python3`。部分测试依赖本地模型或 VM，本机环境不全时会失败；判断失败是不是改动引入的，先用 `git stash` 在干净工作树上对比。
- 不要为了改几个文件就运行 `pnpm run format`，它会重写整个仓库。只格式化改动过的文件。

## 代码约定

- Prettier：120 列、单引号、尾逗号；EditorConfig：2 空格、UTF-8；`.cmd`/`.ps1` 用 CRLF。
- 错误使用 `shared/errors.ts` 的 `AppError` 并带上稳定的 code，测试断言 code，不断言中文文案。
- 界面里的圆角、阴影、控件高度、字号取 `src/styles/tokens.css` 的变量，动效时长和曲线取 `src/styles/motion.css` 的变量，不写死数值；弹窗、输入框、按钮、标签、复选框的外观统一在 `src/styles/controls.css`，新页面直接沿用，不另画一套。牌桌（`group-games.css`、`card-games.css`）、Bot 形象（`avatar.css`）和预览里的文档纸面不在此列。
- 材质在 `src/styles/materials.css`：侧栏和窗口边缘带当前 Bot 的淡色，对话区是左侧圆角的一层，标签、分段、列表行的选中块是同一个会滑动的元素。新的标签行或列表把容器类名加进该文件的名单，再用 `aria-pressed`/`aria-selected` 标出当前项即可，不自己画选中背景。平时可见的元素不加 `backdrop-filter`，承载文字的面要有不透明底色，否则周围文字会失去 ClearType；只有弹窗后面的遮罩层做模糊。
- 设置页用 `SettingsWindow.tsx` 和 `settings.css` 里的公共件：`SettingsSection`、`SettingsSearch`、`SettingsEmpty`、`.settings-toolbar`、`.settings-filters`、`.settings-card`、`.settings-badge`。页面样式表先于 `settings.css`、`controls.css` 加载，同优先级会被它们盖掉且没有提示；公共规则写成 `:where()` 降低优先级，页面规则至少多一个类名，改完看一眼实际渲染。
- 预览（`src/preview/`）：标签页由 `FilePreviewContext` 管理，打开或切换文件时面板不重建，草稿留在面板里。查看器自己的控件用 `PreviewToolbar` 放进底部浮条；网页是盖在应用上面的原生视图，它的控件放 `place="bar"` 那一行。Ctrl+F 用 `usePreviewFind`（整页在 DOM 里的用 `useTextFind`）接入；文件在磁盘上变化时原地刷新，旧内容通过 `before` 传给查看器标出改动。按圆角裁切的面板不要同时带阴影，表格里钉住的单元格不要自己裁切，否则文字会失去 ClearType。
- 样式表不要在 `body`、`.app-shell`、`.conversation` 这类大容器上用 `:has()`：页面任何变化（包括按下鼠标）都会让整页样式重算一遍。需要按“开着什么”改样式时，由组件用 `usePageState`（`src/ui/page-state.ts`）写到 `body` 的属性上。会随拖动或逐帧变化的 CSS 变量，用 `@property` 声明为不继承，只写在用到它的元素上。
- 模型历史（`store.data.conversations`、`peerContexts`、`groupContexts`）用到才从数据库读，闲置几分钟后放掉。按 scope 取用照常，不要用 `Object.values`、`Object.entries` 或展开运算遍历它们，复制用 `copyHistories`。
- 界面收到的已结束步骤不含正文（`heldBack`，见 `shared/state-sync.ts` 的 `listedMessage`），展开时用 `useFullMessages` 读取；界面代码要用到某个工具的结果时，先看它是否会被省略。每次状态更新都要跑的计算不要遍历全部消息，按会话取用 `messagesByConversation`。
- 界面文案的 key 就是简体中文原文（`shared/i18n`）。新增或修改中文文案，要同步更新 `shared/i18n/locales/en.ts` 和 `zh-TW.ts`。
- knip 会检查未使用的文件、导出和依赖，删掉功能时把对应导出一起清理掉。
- 测试共用 `tests/helpers.ts`。等待异步结果用轮询，不用固定 sleep；不要写扫描源码文本的测试。

## 内置技能（`assets/skills`）

- 8 个技能包均为手工维护。每个 `SKILL.md` 末尾都有一段相同的 “Aelion workspace and delivery”，改其中一份就要同步改全部 8 份，`tests/bundled-skills.test.ts` 会检查关键句。
- 技能里引用的工具名必须是当前真实存在的工具；新增或改名工具时，检查技能文本是否要跟着改。
- 新增上游来源需要在 `manifest.json` 记录固定的 commit、sha256 和许可证，规则见 `docs/bundled-skills.md`。

## 提交与发版

- 提交信息用 Conventional Commits：`feat(scope): ...`、`fix:`、`perf:`、`test:`、`docs:`。功能提交和发版提交分开。
- 发版流程见 `docs/RELEASING.md`：发版提交只改 `package.json` 的 version，并新增 `docs/releases/vX.Y.Z.md`（`# AelionBot vX.Y.Z`，下面先 `## 简体中文` 再 `## English`，各自按功能分 `###` 小节）。提交信息写 `Release vX.Y.Z: 摘要`。打 tag `vX.Y.Z` 后先推 main，再推 tag；tag 会触发 `.github/workflows/release.yml`。
- 发版前先跑 `git status`，确认功能代码已经提交；本地打包是从工作区构建的，它正常不能证明 tag 里包含了这些代码。提交后用 `git show --name-only HEAD` 核对。
- 提交前运行 `pnpm run audit:publish --worktree`，暂存后再运行一次 `pnpm run audit:publish`。`.local/`、`output/`、`release/`、`runtime/` 下的下载内容和任何密钥都不进仓库。
