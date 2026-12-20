# xiaochuang-dream · 小窗的“做梦”

隔了一阵子再打开聊天页面，模型“醒来”。开口之前，它先把你们最近聊过的事打散了拼成一个梦，起个名字，用简单图形画一张 SVG，记进梦册，然后才跟你说话。

你也可以反过来给它造梦：在“造梦工厂”里从聊过的话里剪几张纸条，拼成一句话（或者配上照片做成拼贴画），再把它叫醒。它会顺着这句话把梦讲完、把画补上。

这是从单文件聊天页面“小窗”里单独拆出来的做梦功能，带一个能直接跑的最小演示页。没有后台，没有依赖，不用构建。

## 试一试

1. 把这个文件夹放到任何能打开网页的地方（GitHub Pages、`python3 -m http.server`，或者直接双击 `index.html`）。只想要一个文件的话，用 `dist/xiaochuang-dream.html`。
2. 点“设置”，填入你自己的 Anthropic API key。
3. 聊上几句。
4. 不想真的等几个小时：设置里点“假装已经过了 7 小时”。它会马上醒过来做梦。
5. 回答下面那行“梦：《…》”点开就是梦册。最新回答下面的“造梦”是造梦工厂。

key 只存在你这台设备的浏览器里（localStorage），请求从浏览器直接发到你填的接口地址。每醒一次就是问了一次接口，一个梦大约多花一两千个输出 token。

## 它是怎么做梦的

两条路，记进同一本梦册。

**它自己做梦。** 打开页面时，如果离上一次说话隔够了时间（默认 6 小时），对话里会多一条 `wake: true` 的消息。聊天里它只显示成一行小字“隔了 7 小时，它先醒了”；发给接口时是一条用户消息，开头写明“这一条不是用户说的话”。开着“做梦”时，这条消息后面再跟一段话，请它先调用一次 `dream` 工具（名字、80 到 200 字的梦、一段 SVG），并附上几张从最近聊天里随手剪下来的“纸条”当引子。顺序是：梦 → 画 → 说话。

**你给它造梦。** 造梦工厂把当前对话和收起来的旧对话铺成一页字，轻点选词、按住划选一段，最多 14 张纸条，也可以自己写。拼好以后有两种发法：

- 让它画：只发文字，这一轮的 `dream` 工具里 `svg` 是必填的。头一趟没画成会请它补一次。
- 搭配图片：把纸条和最多 4 张照片在画板上摆好，合成一张 800×600 的 JPEG，随消息一起发过去，它只写梦不画画。

**画是怎么显示的。** 模型写的 SVG 不会直接插进页面。先过一遍白名单（`svgClean`）：只留基本图形、渐变、简单动画；`script`、`image`、`foreignObject`、外链、事件属性全部去掉；`url()` 只许引用图里自己的渐变和滤镜。清完以后当成图片放进 `<img>`，里面的东西跑不出来。

**它记得自己的梦。** 两天以内最近的那个梦会写进系统提示词（`dream.systemText()`），聊起来时它知道自己梦见过什么。

没有后台：页面关着的时候什么都不会发生，“梦”是它醒来的那一下现做的。

## 文件

| 文件 | 是什么 |
|---|---|
| `dream.js` | 做梦功能本身：提示词、`dream` 工具、醒来的时机、剪纸条、清 SVG、梦册和造梦工厂两个页面 |
| `dream.css` | 上面这些的样式 |
| `index.html` `demo.js` `demo.css` | 最小的演示页：填 key、聊天、存对话、发请求。换成你自己的页面时，这三个不用带 |
| `dist/xiaochuang-dream.html` | 上面五个文件并成的一个文件（`node build.js` 生成） |
| `test/smoke.js` | 在模拟浏览器里把整套流程走一遍，接口的回答是假造的 |
| `LICENSE` | 许可证全文（GPL-3.0） |

## 接进你自己的聊天页面

引入 `dream.css` 和 `dream.js`，然后建一个：

```js
var dream = XiaochuangDream.create({
  appName: '小窗',                       // 提示词和设置里怎么称呼你的页面
  store:  { get(k, d) {}, set(k, v) {}, del(k) {} },          // 存小东西（JSON），同步
  assets: { get(k) {}, put(k, data) {}, del(k) {} },          // 存画面，get 可以返回 Promise
  messages: function () { return state.msgs; },               // 当前对话的数组，dream 会往里 push 醒来那条
  hasKey: function () { return !!state.key; },
  saveMsgs: saveMsgs, render: render, run: run,               // 存对话、重画聊天、向接口发问
  toast: toast, openSettings: openSettings, scrollDown: scrollDown,
  busy: function () { return busy; },                         // 它正在回答
  lastError: function () { return lastError; },               // 上一次请求出了错还没处理
  quiet: function () { return !settingsOpen; },               // 没有别的窗口盖在聊天上（可不给）
  archive: { list: function () { return shelf; },             // 收起来的旧对话 [{ id }]（可不给）
             get: function (id) { return loadChat(id); } },
  mount: { sleep: composerEl, settings: settingsSlotEl }      // “它还睡着”那一条和设置的几行放哪（可不给）
});
```

消息的样子：`{ role: 'user' | 'assistant', text, t }`，`t` 是毫秒时间戳。dream 会在消息上加这几个字段：`wake`（它醒来的那条）、`dz`（请它记梦）、`made` / `drawDream`（你造的梦 / 要它画）、`dream`（梦的编号）、`att`（拼贴画，数据在 `assets` 的 `att:<id>`）。

然后在这几处接上（`demo.js` 里搜“把做梦接进来”，一共十处，都只有一两行）：

| 什么时候 | 调什么 |
|---|---|
| 存完对话 | `dream.afterSave()` |
| 画完聊天 | `dream.afterRender()` |
| 画一条 `wake` 消息 | `dream.wakeNode(m)` |
| 画一条回答 | `m.dream` 有值就加 `dream.chip(m.dream)`；最新一条下面加 `dream.link()` |
| 拼请求 | 系统提示词后面接 `dream.systemText()`，`tools` 里加上 `dream.tools()` |
| 它调了工具 | `dream.handles(call)` 为真就把 `dream.take(call.input, turn)` 作为 `tool_result` 交回去，后面跟一句 `dream.hintAfterTool(turn, rounds)` |
| 三趟还没开口 | 不带工具再问一次，用户那句话后面跟 `dream.hintLastWord(turn)` |
| 这一轮说完 | `dream.stamp(回答那条消息, turn)` |
| 打开设置 | `dream.syncSettings()` |
| 打开页面 | `dream.maybeWake()` |

`turn` 是你这一轮的记事本，给一个空对象就行。

**有一处容易踩。** 系统提示词和工具，一轮对话只拼一次，工具来回的几趟原样沿用。新模型带回去的思考块只认它生成时的那份系统提示词，而它记完梦以后“最近做的梦”那段话会变。每一趟都重新拼的话，接口会整个退回（400）。

只想用其中两样小工具也可以，它们不碰页面：

```js
XiaochuangDream.svgClean(模型写的SVG)   // → { svg } 或 { err }
XiaochuangDream.cut(一段话)             // → 剪成 3～16 个字的小段
```

## 存了什么

都在使用者自己的浏览器里。

- `store`：`dreams`（梦册的名字和文字，最多 60 个）、`dreamSeq`、`dreamPool` / `dreamPoolAt`（纸条池，最多 120 张）、`dreamOn`、`wakeOn`、`wakeGap`、`wakeHold`、`talkAt`（最近一次说话的时间）、`attSeq`
- `assets`：`dream:<id>`（画面：清理过的 SVG 字符串，或拼贴画的 JPEG）、`att:<id>`（随消息发出去的拼贴画）

演示页另外存了 key、对话和收起来的旧对话，前缀是 `xcdream_`，设置里的“清除全部数据”会一起删掉。

## 和小窗里的原版有什么不同

做梦的逻辑、提示词、SVG 白名单、两个页面的样子都是原样搬过来的。因为离开了小窗，下面这些换掉了：

- 原来直接读写主程序的变量，现在通过 `create(host)` 传进来的一组函数。
- 原来靠给 `saveMsgs` / `render` 套一层来挂钩，现在由宿主调 `afterSave()` / `afterRender()`。
- 醒来的判断（`maybeWake`、间隔、那段醒来说明）原来在主程序里，一起搬进了 `dream.js`。醒来说明里“先在日记本上写一页”那半句属于小窗的日记功能，没有带；宿主想加话可以给 `wakeExtra()`。
- “唱片架”（收起来的旧对话）换成宿主给的 `archive`。演示页里点“新对话”就会把当前这段收起来。
- 工具来回时的提醒语，原来和记忆墙、档案袋的提醒写在一起，这里只留做梦用到的那几句；“不用再动记忆墙了”改成了“不用再调用工具了”。
- 演示页不显示思考过程，没有 Markdown、头像、编辑消息、小票这些，它们不属于做梦。
- 没有带任何字体文件。宋体用系统里有的；“Rêverie”那行西文斜体原来是一份内嵌的 Bodoni，这里换成系统的 Bodoni / Didot / Georgia。

## 测试

```
npm install
npm test
```

62 项检查，覆盖：自己醒来做梦的两趟来回、思考块原样带回、系统提示词不变、等我叫醒、造梦并补画、三趟不开口后的最后一问、出错重试、梦册的翻看和忘掉、SVG 白名单、设置和清除。

这套检查不连真的接口，也不是真的浏览器：排版、动画、拖动纸条的手感、拼贴画的合成，都要在真机上看。

## 许可

Copyright (C) 2026 aphasayaka-del

本项目以 GNU General Public License v3.0（GPL-3.0）发布，全文见 `LICENSE`。你可以使用、修改和再发布它；发布修改过的版本时，也要以同样的许可证公开源代码。本项目不提供任何担保。
