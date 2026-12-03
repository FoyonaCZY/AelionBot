# 视频工作室专业版升级

日期：2026-12-02。目标：内置视频工作室在手动剪辑和 Bot 剪辑两方面都接近专业剪辑软件（Premiere、Final Cut、DaVinci、剪映）的常用能力。

## 现状要点

- 引擎（`packages/aelion-sdk`）的能力远多于界面和工具暴露的部分：形状、纯色、渐变、调整图层、嵌套序列、变速曲线、倒放、定格、遮罩、标记、A/V 链接组、slip/roll/slide、效果参数关键帧、富文本、HEVC/AV1 导出都已支持。
- 效果和转场是「材质」：宿主注册 WebGL2 程序（`WebGl2MaterialProgram`，float uniform，`u_parameter_<id>`，`u_input_source` / `u_input_from` / `u_input_to`，`v_uv`，`out_color`；转场有 `u_system_transitionProgress`）。手写 GLSL 可以直接注册（见 `packages/aelion-sdk/sdk/src/migration-materials.ts`）。
- 引擎做不到的（本次不做）：轨道级和序列级效果、LUT、10 bit/HDR、透明通道导出、ProRes、运动跟踪、光流变速、音频效果器、预览时的响度/闪避。
- 界面：单选、无素材库、无轨道管理、无变换/关键帧/调色界面、快捷键很少、导出选项少。
- Bot：`move_clip` 不带声音；关键帧在分割、修剪、去静音时不重新对齐；工具 schema 平铺且弱校验；摘要缺样式、音频、关键帧，每次编辑都回传完整摘要。
- 性能：每次编辑和每 2.5 秒轮询都传完整 `VideoProjectDetail`（含完整 projectJson 和每个片段重复的封面 data URL），播放器再整体重载。

## 契约（已落地，各工作流按此实现）

- `shared/types/video-studio-types.ts`：新增剪辑操作（轨道增删改排、标记、复制片段、图层、变速/倒放/变速曲线、定格、slip/roll/slide、范围删除、插入空隙、入场/出场/循环动画、遮罩、链接/解除链接、效果排序、项目设置、素材删除/重命名、自动字幕）；片段摘要新增关键帧、动画、图层、遮罩、链接片段、变速信息；项目详情新增 markers、backgroundColor、mastering；导出新增 codec、码率、范围、jpeg/webp/srt/vtt。
- `shared/video/video-effects-catalog.ts`：全部效果（30 个）、转场（23 个）、动画、图层的 id、中文标签（即 i18n key，已加入 en / zh-TW）、分类和参数范围。参数 id 就是 shader uniform 名（`u_parameter_<id>`）。
- 新 IPC（`shared/ipc.ts`、`shared/types/core.ts`、`electron/ipc/register-video-studio.ts` 已登记，服务里是占位实现）：`videoProjectRevision`、`videoEngineState`、`videoAssetFilmstrip`、`videoAssetWaveform`、`videoPickMedia`、`videoChooseExportPath`。
- `electron/core/video/video-presets.ts` 目前把新转场暂时映射成叠化、新效果映射成不处理，等效果工作流替换。

## 工作流与文件归属

四路并行，在同一工作区内按文件归属互不改动对方的文件。不提交、不推送（由协调者统一提交）。

### A. 剪辑操作与 Bot 工具（主进程）

文件：`electron/core/video/video-projects.ts`（可拆出新模块，如 `video-edit-ops.ts`、`video-animation.ts`）、`video-studio-service.ts` 中与编辑相关的部分（`editProject`、`withSoundPartners`、`projectRevision`、自动字幕）、`electron/core/agent/tools/definitions/video-studio.ts`、`handlers/video-studio.ts`、`electron/core/agent/prompts/system.ts` 的视频段落、`shared/preview/video-clip-sound.ts`、相关测试。

- 实现契约中的全部新操作。
- 画面和声音改为真正的链接组（`linkGroupId`，kind `av-sync`）：新加的有声视频、从视频建项目都建链接；旧项目按 `sameFootage` 识别后在第一次编辑时补建。移动、修剪、分割、删除、变速、slip/roll/slide 对链接组整体生效；`unlink_clip` 后可单独移动声音。
- 关键帧在分割、修剪开头、去静音、定格、变速时按 item 时间重新对齐；入场/出场/循环动画存在 `extensions['aelion.animation']`，片段长度变了要重新生成。
- 修正已知问题：`rateToRational` 与 schema 的下限不一致、`collectTrackSilences` 忽略速度、音频轨转场误用画面材质。
- 详情：填 markers、keyframes、animation、layer、mask、linkedClipIds、speedRamp/reverse、track pan、backgroundColor、mastering；不再给每个片段填 posterDataUrl（界面改用素材封面）。
- `projectRevision` 实现为只读 revision，不构造详情。
- 自动字幕：`auto_captions` 在 `editProject` 里先执行（与去静音分析同样的预处理），用 `SpeechService.transcribeTimeline`（短分段）得到时间段，按标点和停顿切成不超过 `maxCueUs` / `maxChars` 的字幕，再转成 `import_subtitles` cues。速度不是 1 的片段要换算时间。需要把语音服务接到视频服务的依赖里。
- Bot 工具：`video_edit` 的说明列出新操作；`style`（文字样式）和 `clipStyle`（片段样式）分开；效果和转场 enum 取自目录；编辑结果只回传精简摘要（变化的片段 + 修订号 + 警告），完整摘要用 `video_project_inspect`；摘要里加入样式、音量、关键帧、动画、标记；`video_project_inspect` 不带 projectId 时列出项目；`video_export` 增加 codec、码率、范围参数。
- 系统提示的视频段落保持简短，只补关键能力名。

### B. 效果与转场库

文件：`electron/core/video/video-presets.ts`（可拆出 `video-shaders.ts` 等）、新测试、`scripts/verify-video-effects.ts`。

- 为目录中每个效果和转场写 WebGL2 程序并注册（播放器和导出引擎都走 `registerBuiltinVideoMaterials`）。保留旧 materialId，旧项目不变。
- `effectMaterialSpec(preset, { intensity, params, width, height })` 对所有效果返回完整参数（目录默认值 + 传入值，夹在范围内；隐藏参数如 blur 的 width/height 用画布尺寸）；`effectIntensityFromParameters`、`presetForEffectDefinition`、`presetForTransitionDefinition` 覆盖全部。
- 需要像素尺寸的效果（锐化、马赛克、色差、方向模糊）用 `textureSize(u_input_source, 0)`。颗粒没有时间输入，靠关键帧 seed 变化。
- 验证：写一个 Electron 脚本，用隐藏窗口编译全部程序，并用测试图渲染每个效果和转场（转场取 progress 0.25/0.5/0.75），输出 PNG 联系表供人检查。

### C. 编辑器界面

文件：`src/preview/VideoStudioWorkbench.tsx`（拆到 `src/preview/video-studio/` 下多个模块）、`src/preview/video-studio.css`、`src/preview/video-timeline-plan.ts`、`shared/i18n/locales/*`、`src/preview/PreviewContent.tsx` 中挂载工作室的部分。播放器 iframe 内部（`video-player-frame.ts`）归 D，界面通过消息协议使用。

- 布局：左侧资源面板（素材 / 文字 / 图层 / 效果 / 转场 / 动画，可拖到时间轴或片段上；导入按钮和从 Finder 拖入）、中间监视器、右侧检查器、底部时间轴，分隔条可拖动。
- 时间轴：选择 (V) / 切割 (B) 工具，多选（Shift/⌘ 点击、框选）、跨轨拖动、复制/粘贴/重复、吸附开关 (N)、链接片段一起选中（Option 点击单选）、轨道增删/重命名/锁定/静音/独奏/隐藏/调高度、标记 (M) 显示和编辑、入出点 (I/O) 与范围播放/导出、J/K/L、Home/End、↑/↓ 跳到剪辑点、⌘+/⌘- 缩放和触控板缩放（缩放到逐帧）、真实缩略图（`videoAssetFilmstrip`）和高精度波形（`videoAssetWaveform`）、转场在剪辑点可点选和拖动改时长。
- 检查器分页：画面（位置/缩放/旋转/不透明度/裁剪/混合模式/适配，每项带关键帧开关和上一/下一关键帧）、调色和效果（效果栈：添加/删除/启用/排序/参数滑块/参数关键帧，取色器用于抠像颜色）、动画（入场/出场/循环）、变速（数值、倒放、变速曲线预设、定格、保持音调）、音频（音量/声像/淡入淡出，带关键帧）、文字（字体、字号、粗细、颜色、描边、背景、对齐、行距、字距、文本框）、图层属性。
- 监视器上直接拖动、缩放、旋转选中的画面和文字，双击文字编辑。
- 导出对话框：格式、编码、分辨率、帧率、码率/质量、范围（全部 / 入出点）、保存位置（`videoChooseExportPath`）、声音处理；只列出设备支持的编码（`videoEngineState`）。
- 项目设置（画幅、尺寸、帧率、背景色）。
- 同步：轮询改用 `videoProjectRevision`，只有修订号变化时才取详情。
- 片段封面改用素材的 posterDataUrl（片段上的已弃用）。

### D. 导出、媒体与播放器

文件：`electron/windows/video-engine-entry.ts`、`video-engine-window.ts`、`src/preview/video-player-frame.ts`、`electron/core/video/video-engine-protocol.ts`、新文件 `electron/core/video/video-studio-media.ts`，以及 `video-studio-service.ts` 中导出、缩略图、波形、对话框相关的方法。

- 导出：codec 选择与回退、码率随分辨率和帧率缩放（可被覆盖）、NTSC 帧率保持为有理数、范围导出（入出点）、JPEG/WebP 静帧、SRT/VTT 字幕导出、`scaleProjectForExport` 补齐 fit none、模糊半径、柔光半径。
- `videoEngineState`、`videoAssetFilmstrip`（缓存到项目 cache 目录）、`videoAssetWaveform`（每秒 50 点，上限 20000，缓存）、`videoPickMedia`（打开文件对话框，视频/音频/图片）、`videoChooseExportPath`（保存对话框，默认文件名取项目标题）。
- 播放器：`setRate` 支持负数和 2/4/8 倍（J/K/L）；1 倍以外尽量保留声音，做不到就静音但画面流畅；新增 `setLoop {startUs, endUs} | null` 范围循环；`seek` 精确到帧。
- 安全：播放器在收到宿主第一条消息前不向 `*` 发消息；`aelion-video://` 的 CORS 不再对任意来源开放（确认默认 session 里谁需要访问）。

## 约定

- 遵守仓库 `AGENTS.md`：Prettier 120 列、`AppError` 带稳定 code、界面文案 key 为简体中文并同步 en / zh-TW、样式取 tokens/motion/controls 变量、测试用 `tests/helpers.ts`、不写扫描源码文本的测试。
- 只格式化自己改过的文件，不运行 `pnpm run format`。
- 运行与自己相关的测试文件；`pnpm run typecheck` 时只处理自己文件里的错误（其他工作流可能正在改）。
- 本机正在运行已安装的 AelionBot，不要关闭它；要启动 Electron 验证时用独立的 userData 目录。

## 实施结果（2026-12-02）

- 四路全部完成。编辑主循环改为「改草稿 → 比对生成一次事务」（`video-edit-draft.ts`），新操作分布在 `video-edit-timeline.ts`、`video-edit-content.ts`、`video-edit-project.ts`、`video-timing.ts`、`video-animation.ts`、`video-captions.ts`；`video-projects.ts` 从约 2900 行降到约 950 行。
- 坐标约定：SDK 渲染器原先把 `positionPx.y`、`anchor.y` 当作从下往上量，`crop.top` 实际裁的是底边，与文字框、形状框和 `PreviewCanvasController.toProjectPoint`（都从上往下）相反。已在 `ir-renderer.ts` 的 `computeVisualParameters` 统一翻转，项目里的位置、锚点、裁剪一律从左上往下量。居中的片段（默认值）不受影响；以前由 Bot 设成非居中位置的片段会上下翻过来。
- 形状和渐变图层按输出尺寸栅格化，必须用 `fit: 'fill'`；用 `none` 会在预览缩放时缩小。
- 没写轨道的文字和图层放到该时段空闲的叠加轨，没有就新建一条，同一轨道上的片段不互相覆盖。只作用于部分轨道的插入空隙、范围删除不移动序列标记。
- 验证：
  - 单元测试全部通过，仅 VM 补丁脚本一项因为本机没有 python 失败，这是原有的问题。
  - `scripts/verify-video-effects.ts`：GPU 上编译并渲染全部效果和转场，输出联系表。
  - `scripts/verify-video-export.ts`：真实引擎下 35 项检查，包括坐标约定、各编码导出、范围导出、字幕、缩略图、波形和播放器倍速/循环。
  - 隔离数据目录下的开发版 app：用真实 IPC 搭建的测试项目，监视器拖动时实时预览、提交后渲染位置正确。
- 未做 / 局限：
  - 关键帧缓动的编辑界面（新关键帧为线性）。
  - 轨道头上的音量/声像。
  - 时间轴上的淡入淡出手柄。
  - 1 倍以外的播放声音是变调的（不保持音高）。
  - 自动字幕需要先在设置里配置语音识别。
  - 引擎本身不支持的能力（LUT、轨道级效果、透明通道导出、运动跟踪等）。
