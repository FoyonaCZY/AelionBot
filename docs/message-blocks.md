# 回复里的图表与交互内容

Bot 直接在回复正文里写围栏代码块，应用把它们画出来，不需要调用工具。分三类：

- **数据块**：```` ```chart ````、```` ```table ````、```` ```metrics ````、```` ```timeline ````、```` ```callout ````。正文是一个 JSON 对象（规格字段加可选的 `title`），由应用自己的组件渲染，样式统一。
- **作答块**：```` ```choices ````（点一个选项）、```` ```form ````（填几项信息）、```` ```calculator ````（改数字试算）。用户在块里作答，答案作为用户自己的消息发出（见第 3 节）。
- **小组件**：```` ```widget ````。正文是一段 HTML（可带 `<style>`、`<script>`），在沙箱 iframe 里运行，用于数据块表达不了的内容：卡面对比、示意图、带插图的步骤、小工具。

v0.52.x 及更早要先调用 `message_block` 工具存块，再在正文里写 `[[block:id]]` 标记。工具已经删除；旧消息里存在 run 上的块和标记照常显示（`MessageBlockContent`）。

## 1. 为什么改成写在正文里

- 一次回答不用多一轮工具调用，流式输出时块和正文一起出现。
- 模型用熟悉的 Markdown 写法就能用，不用记工具参数和标记。
- 预设的 6 种块覆盖不了“自定义卡片、示意图”这类需求；HTML 小组件补上了这一块，数据类内容仍走统一样式的数据块。

## 2. 数据块

规格和校验沿用原来的 `createMessageBlock`（`shared/chat/message-blocks.ts`）：图表点数、表格行列、计算器公式白名单（只有数字、输入 id、`+ - * /`、括号和 `min max round floor ceil abs`）、64 KB 上限都不变。

- `inlineBlock(type, json)` 把围栏正文解析成块；`{"title", ...spec}` 和 `{"title", "spec": {...}}` 两种写法都接受。
- 解析失败时显示“这个图表没能显示：原因”，不会白屏。
- `blockText` 生成纯文本版本，用于连接器和朗读（见第 5 节）。

### 图表（`src/chat/MessageChart.tsx`、`shared/chat/chart-scale.ts`）

- 按回复给的实际宽度画 SVG（`ResizeObserver`），不再用固定 640 宽的 viewBox 缩放，文字大小不随宽度变化。
- 坐标轴取 1、2、2.5、5 乘 10 的幂的整齐刻度；柱和面积从 0 开始，折线只在数据离 0 不远时才含 0；Bot 写的 `yAxis.min/max` 原样保留。
- 折线用单调三次插值（Fritsch–Carlson），平滑但不会画出数据里没有的峰谷；`null` 断开折线。
- 鼠标悬停显示该分类所有序列的数值；序列多于一个时图例可以点击隐藏某个序列。
- 类型：`line`、`area`、`bar`、`stacked-bar`、`stacked-area`、`horizontal-bar`、`pie`、`donut`、`sparkline`。序列可用 `type` 混合柱和线，`axis: "right"` 放到右轴（`rightUnit`）；`referenceLines` 画目标线、均值线。
- 饼图超过 9 块时把最小的合成“其他”；单位是 `%` 时只显示占比，中间显示最大的一块。
- 配色是 `--chart-1…8`（`message-chart.css`），深浅色各一套；Bot 指定的 `color` 优先。
- 动画只在 `prefers-reduced-motion: no-preference` 时出现。

### 其他数据块

- 表格：数字列自动右对齐；`format` 支持 `number`、`percent`（小数，0.12 显示 12%）、`currency`（`currency` 字段给币种，默认 CNY）、`delta`（带符号、涨绿跌红）、`bar`（单元格内按列最大值画条）。超过 12 行先显示 10 行。图表和表格的标题栏有“复制数据”，复制为制表符分隔，可直接粘进表格软件（`blockTsv`）。
- 指标：最多 6 个；`delta` 没写 `tone` 时按正负号判断涨跌；`trend` 画一条小折线，`hint` 是一行说明。
- 块在回复的 Markdown 里，`.markdown` 的 `p`、`h4`、`ol/li` 规则优先级更高，所以块内不用这些标签（时间线、饼图图例用 `role="list"` 的 div），标题和 `strong` 用更具体的选择器。

## 3. 作答块

- `choices`：2–8 个选项（可以直接写字符串）。单选时点一下就发出该选项的 `reply`（没有就用 `label`）；`multiple` 时勾选几项再点“发送”，用顿号连接。
- `form`：1–10 个字段，类型 `text`、`textarea`、`number`、`select`、`multiselect`、`date`、`toggle`。必填项没填时“提交”不可用，并提示还差哪些；提交后按“字段：值”逐行发出，标题在第一行（`formReply`）。5 个以内的单选显示成并排的按钮，更多的用下拉。
- `calculator`：同时给了 `min` 和 `max` 的输入带滑块；`action.template` 里的 `{输入 id}`、`{result}` 换成当前数值后放进输入框，不直接发送。
- 发出的方式：块派发 `aelion:widget-prompt` 事件，`detail` 是 `{ text, send }`。输入框为空时 `send: true` 直接发送；输入框里已有草稿时只把文字放进去，不替用户发出草稿。小组件的 `aelion.prompt(text)` 仍然只放进输入框。

## 4. 小组件沙箱

`src/chat/MessageVisual.tsx` 把 HTML 交给 `public/widget-frame.html`（构建时原样复制到 `dist/`）。

- iframe `sandbox="allow-scripts"`，**不加** `allow-same-origin`：不透明源，拿不到应用页面、存储和 cookie。
- 框架页面有自己的 CSP：`default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:`。不能联网，也不能加载外链图片（外链图片可以把数据带出去）。
- 应用主窗口的 CSP 不放宽。`srcdoc` 和 `blob:` 的 iframe 会继承主窗口不允许内联脚本的策略，所以框架必须是一个独立的页面。
- 通信只用 `postMessage`，父窗口核对 `event.source === iframe.contentWindow`：
  - 框架发 `ready` 后，父窗口发 `render`，内容是 HTML 和解析好的主题色。主题色以 `--aelion-text`、`--aelion-muted`、`--aelion-surface`、`--aelion-border`、`--aelion-accent`、`--aelion-font` 这些 CSS 变量提供，配色方案跟随应用的深浅色。
  - 框架用 `ResizeObserver` 上报高度，父窗口按高度设置 iframe，最高 2400px。
  - `aelion.prompt(text)` 把一句追问填进当前会话的输入框，由用户决定是否发送，不会自动发出。每 0.8 秒最多一次，最长 2000 字。
  - 持久状态桥：`aelion.getState()` 同步返回当前 JSON 状态对象副本，`aelion.setState(nextObjOrUpdater)` 写入新的纯 JSON 对象（200ms 节流、不超过 64 KB）并同步到父窗口，`aelion.onState(fn)` 监听外部状态同步（例如 Bot 调用 `widget_save`、重置状态或内联/侧栏双向同步）并返回取消订阅函数。主题切换时父窗口通过 `aelion-widget-theme` 动态刷新 CSS 变量。
  - 用户可以把消息中的 ```` ```widget ```` 固定到右侧浮窗卡片（`PinnedWidgetsCard`），支持多标签切换、重命名、重置状态、取消固定和隐藏/重开；Bot 也可以通过 `widgets_list` 和 `widget_save` 读取用户在小工具中的最新状态或实时更新固定小工具（HTML 与 state 各自不超过 64 KB，单会话最多 12 个）。
- 流式输出时，如果最后一个围栏还没闭合，只显示“正在生成图示…”，不会渲染半截 HTML 或半截 JSON（`MessageMarkdown` 的 `openFenceStart`）。
- 小组件直接运行，不需要点击：它没有网络，也没有能把数据带出去的通道，能做的事只有展示和往输入框里填字。

2026-11-14 在 Electron 44 下验证过：主窗口用 `file://` 加 CSP 时框架能正常加载，内联脚本和 `onclick` 都能执行；访问父页面、cookie、`fetch`、外链图片都会被拦截。

- 样式套件：框架页面自带一套 `:where()` 样式（权重为 0，小组件自己的 CSS 总能覆盖），标题、段落、按钮（`primary` 是主按钮）、输入框、表格直接就是应用的样子；另有 `card`、`soft`、`grid`、`row`、`stack`、`tag`、`big`、`muted`、`good`、`bad`、`warn`、`accent` 几个类，以及 `--aelion-soft`、`--aelion-good`、`--aelion-bad`、`--aelion-warn`、`--aelion-chart-1…6` 变量。这样模型用很少的 CSS 就能做出和应用一致的卡片和对比。

## 5. 提示词

`harness` 的 `richReplies` 选项打开时，系统提示加入 `RICH_REPLIES` 段落：先按内容说明该用哪种块（随时间或分类的数字用图表、3 项以上的多属性比较用表格、给用户几个明确选项时用 choices 等），要求合适时默认使用、写在文字旁边而不是代替文字，不要用文字画图或用代码出图；再列出各块的 JSON 格式和小组件的约束与样式套件。条件为在应用里显示的交互会话（主对话、工作会话与群聊，不含 Bot 私聊与 headless），并且上下文不小于 32k 或处于工作会话。

## 6. 应用之外的地方

- **连接器**（飞书、企微、微信）：`visualsAsText` 把数据块换成文字，把小组件换成其中的可见文字（去掉 `<style>`、`<script>`、`<svg>`）。小组件没有文字时，提示“请在 AelionBot 里查看”。
- **朗读**：`spokenText` 先做同样的替换。
- **模型上下文**：围栏留在消息正文里，后续轮次模型能看到自己写过的内容。代价是小组件的 HTML 会占用上下文。

## 7. 测试

- `tests/message-blocks.test.ts`：规格校验、公式、计算器、旧标记分段、围栏解析、纯文本转换、选项和表单发出的文字、复制数据。
- `tests/chart-scale.test.ts`：刻度、坐标轴是否含 0、平滑曲线不越界、单位和标签间隔。
- `tests/system-prompt.test.ts`：只在 `richReplies` 时出现围栏说明。
- 沙箱行为（CSP、隔离、高度、`aelion.prompt`）目前靠在 Electron 里手动验证，没有自动化测试。
