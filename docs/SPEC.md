# CCGame 游戏制作规范

> **转线规则**：如果 `docs/polish/<slug>.lock` 存在，而你的任务是「打磨」或「验收」，说明这款已转入精修线，由别人接手。不要改任何文件，立刻返回（列表留空，说明「已转精修线」）。「制作」和「试玩」照常完成。
>
> **当前分工（19:40 更新）**：画面由后续的专门轮次用 WebGL2 整个重做，标准见 `docs/ART.md`。「制作」阶段请把精力集中在玩法、手感逻辑、关卡内容、数值平衡、教学、存档、桌面和手机操作上，做到扎实、用机器人测过。
> - 逻辑和渲染彻底分开：逻辑只更新纯数据状态并发出事件（合成、碰撞、得分、预警等），渲染、特效、声音只读状态和事件。下一位会整层替换渲染，要让他换得动；在笔记里写清状态结构和事件清单。
> - 画面做到清楚、能玩即可，不必继续打磨标题、封面和绘制细节。玩法扎实了就尽早返回。

每个游戏是一个独立的单文件：`games/<slug>/index.html`。双击就能玩，不联网，不依赖任何库。
目标水准：独立开发者认真做了两周、敢挂到 itch.io 上卖的作品，而不是技术演示。

## 1. 好玩（最重要）

- **3 秒看懂，30 秒爽到，5 分钟后还想再来一局。** 点「开始」之后立刻能操作，不要先读一屏说明。
- **教学融进游玩**：第一次遇到某个操作时，在操作发生的地方提示，做对了提示就消失；老玩家不再看到。
- **要有自己的主张**：每个游戏有一个别处玩不到的核心想法，简报里写明了的必须做透。
- **手感**：输入在同一帧响应；给玩家宽容（土狼时间、输入缓冲、略小的受击框、略大的拾取框、吸附）。
  每个关键动作都有视觉、声音、时间三重反馈（形变、粒子、镜头、顿帧、音高变化）。反馈要分轻重，不要什么都抖屏。
- **节奏**：紧张和放松交替，难度是一条有意画出来的曲线。新机制登场时先降一档。尖峰是 bug。
- **死得服气**：危险要看得清、有预警。失败时让玩家明白原因，一次按键就能重来，1 秒内回到游戏。
- **有余味**：结算页给出具体的成绩和一个「差一点」的理由，让人想再来（离最高分差多少、下一个解锁是什么）。
- **内容量**：首次游玩至少 10 分钟不重样；有长期目标（关卡、解锁、纪录、收集之一）。

手感、难度、无障碍的具体数值可以查 `2d-game-dev-from-zero-to-hero` 这份技能资料（按需读，不必通读）里的 `cheatsheet.md`、`patterns.md`，以及 `chapters/` 里的 ch12（感知公平）、ch19（手感机制）、ch20（难度曲线）、ch21（无障碍）。

## 2. 好看

- **每个游戏有自己的世界**：从题材的材料、工艺、时代里找颜色、字体、质感和版式。把标题和界面也当成这个世界的一部分来设计。
- **不要用这些套路**：紫蓝渐变加霓虹发光；毛玻璃圆角卡片；奶油底加衬线字加陶土色；近黑底加一个荧光色；
  emoji 当美术；没有造型的纯圆形、方块；「大标题 + 副标题 + 居中一列圆角按钮」的模板标题页；每个标题上面挂一行英文小字。
- 图形用 Canvas / SVG / WebGL 自己画，要有造型、有光影或笔触、有统一的线条语言。常用图形预渲染到离屏画布。
- 标题画面就是游戏的招牌：最好让游戏世界在背后活着。
- 动效有目的：回应玩家的操作，或引导视线。支持 `prefers-reduced-motion`（关掉抖屏、闪烁和大幅位移）。
- 不只靠颜色区分关键信息，同时用形状、图案或文字。正文与背景对比度足够。
- 字体只用系统自带的，写完整的回退：
  黑体 `"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans SC",sans-serif`；
  宋体 `"Songti SC","STSong","Noto Serif SC","SimSun",serif`；楷体 `"Kaiti SC","STKaiti","KaiTi",serif`；
  圆体 `"Yuanti SC","YouYuan","PingFang SC",sans-serif`。数字可以用 `"Avenir Next"`、`"DIN Alternate"`、`"Futura"`、`"Didot"` 等再接回退。

## 3. 好听

- 全部用 WebAudio 现场合成（振荡器、噪声、滤波、包络、自制混响），不引用音频文件。
- 首次用户操作时创建或恢复 `AudioContext`（iOS 需要在 `touchend`/`click` 里 resume）。
- 音效有轻微的音高和音量随机，连击时音高递进。背景音乐是能长时间听的生成式循环，音量低于音效。
- 总线上放限幅器（DynamicsCompressor），不爆音。暂停、切走标签页时音乐停下。
- `M` 键和界面按钮都能静音，设置持久保存。

## 4. 技术要求

- 单文件，内联 CSS 和 JS；不得请求任何外部资源（字体、CDN、图片链接）；用普通 `<script>`，不用 ES 模块；直接用 `file://` 打开必须正常。需要 Worker 时用 Blob URL，并在失败时退回主线程。
- `<html lang="zh-CN">`、viewport meta（含 `viewport-fit=cover`）、`<title>`。界面文字用简体中文，说人话，不写技术词。
- **桌面和手机都能完整游玩**：键盘 + 鼠标，以及纯触屏。360×640 到 1920×1080、横屏竖屏都不裁切、不溢出、不出现滚动条；尺寸变化时画面重新适配，局面不丢。
  触屏按钮至少 44px；手机正文至少 14px；画布 `touch-action:none`；禁止双击缩放、长按菜单、文字选中；考虑刘海安全区。
- 画布按 `devicePixelRatio` 渲染（上限 2）。60fps；手机上避免大面积 `shadowBlur`、`filter`、每帧新建渐变和大量对象。
- 逻辑用固定步长或把 `dt` 截断到 50ms 以内。切走再回来不能瞬移、不能暴毙。
- 失去焦点时清空按键状态。空格、方向键不能滚动页面。点击过 DOM 按钮后要让它失焦，否则空格会再次触发它。
- 用 Pointer Events 并处理 `pointercancel`；考虑多指误触。
- 不用原生 `alert/confirm/prompt`。不往控制台打日志。
- 存档键统一为 `ccgame:<slug>:<名字>`，读写都包 try/catch，内容损坏或类型不对时回到默认值，不能崩。
- 标题界面有返回大厅的链接 `<a href="../../index.html">`（样式融入游戏，写「大厅」或「返回大厅」）。
- 可暂停的实时游戏：`P` / `Esc` 和界面按钮暂停；`visibilitychange` 隐藏时自动暂停。

### 测试接口（必须提供）

```js
window.__game = {
  slug: '<slug>',
  realtime: true,            // 回合制、不需要暂停的写 false
  state() { return { screen, score, best, muted, /* 其他便于测试的纯数据 */ }; },
  start() { /* 等同于玩家点击主按钮：直接进入可操作的游戏 */ },
  debug: { /* 可选：seed(n)、goto(level)、win()、lose() 等，方便测试跳关和结算 */ },
};
```

`screen` 取值：`title`、`playing`、`paused`、`over`（失败或结束）、`win`，需要时可另加（如 `shop`、`map`、`reward`）。
调用 `start()` 后 `screen` 必须是 `playing`。`state()` 返回能 JSON 化的数据，测试机器人靠它读局面。

## 5. 试玩工具

`tools/browser.mjs` 用本机 Chrome 无头模式真实操作游戏（真实的鼠标、触摸、键盘事件）。测试脚本和截图放到你的临时目录，不要放进项目。

```js
import { open, launch, sleep } from './tools/browser.mjs';   // 按脚本所在位置改路径
const p = await open('<slug>', { viewport: 'desktop' });   // desktop laptop wide phone phone-landscape small tablet，或 {width,height,dpr,touch}
await p.clickOn('button', '开始');        // 真实点击可见元素；被遮挡会报错
await p.key('Space'); await p.keyDown('ArrowRight'); await sleep(300); await p.keyUp('ArrowRight');
await p.click(x, y); await p.drag([[x1,y1],[x2,y2]], { duration: 300 });        // 鼠标
await p.tap(x, y); await p.swipe([[x1,y1],[x2,y2]]); await p.touchStart([[x,y],[x2,y2]]); await p.touchEnd();  // 触摸
await p.shot('/临时目录/a.png');           // 截图，然后用 Read 工具打开看
await p.burst('/临时目录/b.png', { n: 9, every: 100, cols: 3 });   // 连拍拼图，检查动画
console.log(await p.state(), p.errors, await p.layout(), await p.frames(1500), await p.buttons());
await p.eval(() => __game.debug.goto(5)); // 在页面里执行代码
await p.close();
```

- **手动时钟**：`open(slug, { clock: 'manual' })` 后用 `await p.advance(60000)` 瞬间快进 60 秒游戏时间。用来跑机器人测难度曲线、测长局、逐帧截图。
- 其他：`storage: {...}` 预置存档，`reducedMotion: true`，`p.blur()` / `p.focus()` 模拟切走标签页，`p.setViewport('phone')` 模拟旋转，`p.throttleCPU(4)`，`p.audio(ms)` 采样声音输出。
- **要快**：每个脚本控制在一分钟内跑完。互不依赖的检查用 `const b = await launch()` 共享一个 Chrome、`Promise.all` 并行多个 `open(slug, { browser: b })`。长局用手动时钟，不要真等。
- 这台电脑上同时有好几个人在跑测试：同一时间最多开 2 个 Chrome，用完必须 `close()`。
- **通用验收**：`node tools/check.mjs <slug> <截图目录>`，十几秒，必须「通过」，警告逐条看过。

## 6. 制作步骤

1. 想清楚再动手：核心循环、那一个独特想法、难度曲线、美术方向（4–6 个颜色、字体、材质、版式）。检查一遍：如果换个题材也成立，说明方向太平庸，重想。
2. 先做出能玩的核心循环，用真实输入玩，直到不加任何包装也有意思，再做内容和包装。
3. 每做完一块就截图看。像挑剔的美术总监那样看：层次、留白、对齐、可读性、是否像模板。
4. 写机器人跑难度：新手水平、普通水平、高手水平各能撑多久、过几关，按结果调数值，不要靠猜。
5. 走一遍完整流程：标题、首次教学、暂停、失败、重来、通关、刷新后续玩；桌面和手机都走。
6. 在 `docs/notes/<slug>.md` 写不超过 60 行的笔记：核心想法、关键数值及理由、代码结构速览、已知取舍。给下一个接手的人看。
7. 只改自己游戏的目录和笔记，不要动 `tools/`、`docs/SPEC.md`、大厅和别人的游戏。

### meta.json（大厅用）

```json
{
  "slug": "example", "title": "中文名", "tagline": "一句话说清楚玩什么、妙在哪（25 字内）",
  "genre": "类型，如 物理合成", "tags": ["放松", "单手"], "duration": "3 分钟一局", "players": 1,
  "controls": { "desktop": "鼠标拖动瞄准，松开发射", "touch": "拖动瞄准，松手发射" },
  "colors": { "bg": "#主背景", "fg": "#主文字", "accent": "#强调色" },
  "best": { "key": "ccgame:example:best", "path": "", "label": "最高 {v} 分" }
}
```

`best.key` 是存最好成绩的 localStorage 键；值是 JSON 数字时 `path` 留空，是对象时写字段路径（如 `stats.best`）。
