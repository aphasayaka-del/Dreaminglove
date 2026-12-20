// 在模拟的浏览器环境（jsdom）里把整套流程走一遍：不连真的接口，接口的回答是这里假造的。
// 用法：npm install jsdom fake-indexeddb && node test/smoke.js
const fs = require('fs'), path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');
const { IDBFactory } = require('fake-indexeddb');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const html = read('index.html').replace(/<script src="[^"]+"><\/script>/g, '').replace(/<link rel="stylesheet"[^>]*>/g, '');
const dreamJs = read('dream.js'), demoJs = read('demo.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const H = 3600000;
let fails = 0;
function ok(name, cond, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (!cond && extra !== undefined ? '  [' + String(extra).slice(0, 400) + ']' : ''));
  if (!cond) fails++;
}

// 假的流式回答
function sse(blocks, stop) {
  const ev = [{ type: 'message_start', message: { id: 'msg_test', usage: {} } }];
  blocks.forEach((b, i) => {
    if (b.type === 'text') {
      ev.push({ type: 'content_block_start', index: i, content_block: { type: 'text', text: '' } });
      ev.push({ type: 'content_block_delta', index: i, delta: { type: 'text_delta', text: b.text } });
    } else if (b.type === 'thinking') {
      ev.push({ type: 'content_block_start', index: i, content_block: { type: 'thinking', thinking: '', signature: '' } });
      ev.push({ type: 'content_block_delta', index: i, delta: { type: 'signature_delta', signature: b.signature } });
    } else if (b.type === 'tool_use') {
      ev.push({ type: 'content_block_start', index: i, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } });
      const j = JSON.stringify(b.input), h = Math.ceil(j.length / 2);
      ev.push({ type: 'content_block_delta', index: i, delta: { type: 'input_json_delta', partial_json: j.slice(0, h) } });
      ev.push({ type: 'content_block_delta', index: i, delta: { type: 'input_json_delta', partial_json: j.slice(h) } });
    }
    ev.push({ type: 'content_block_stop', index: i });
  });
  ev.push({ type: 'message_delta', delta: { stop_reason: stop }, usage: {} });
  ev.push({ type: 'message_stop' });
  return ev.map(e => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join('');
}

// 打开一次页面。seed：先写进 localStorage 的东西；replies：接口依次回什么
function boot(opt) {
  opt = opt || {};
  const errors = [], requests = [], replies = (opt.replies || []).slice();
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(String(e && (e.detail || e.message) || e)));
  const dom = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window, d = w.document;
  w.addEventListener('error', e => errors.push(String(e.message)));
  w.indexedDB = opt.idb || new IDBFactory();
  w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {} }));
  // jsdom 里的 <dialog> 没有 showModal：补一个最简单的
  const D = w.HTMLDialogElement.prototype;
  if (typeof D.showModal !== 'function') {
    D.showModal = function () { this.setAttribute('open', ''); };
    D.close = function () { if (!this.hasAttribute('open')) return; this.removeAttribute('open'); this.dispatchEvent(new w.Event('close')); };
  }
  w.fetch = (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url: String(url), headers: init.headers, body });
    const r = replies.shift();
    if (!r) return Promise.reject(new Error('测试里没有给这次请求准备回答'));
    if (r.status) return Promise.resolve({ ok: false, status: r.status, headers: { get: () => 'application/json' }, text: () => Promise.resolve(JSON.stringify({ type: 'error', error: { type: r.type || 'api_error', message: r.message || '' } })) });
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => 'text/event-stream' }, text: () => Promise.resolve(sse(r.blocks, r.stop)) });
  };
  Object.keys(opt.seed || {}).forEach(k => w.localStorage.setItem('xcdream_' + k, JSON.stringify(opt.seed[k])));
  w.eval(dreamJs);
  w.eval(demoJs);
  const p = {
    dom, w, d, errors, requests, idb: w.indexedDB,
    $: id => d.getElementById(id),
    ls: k => JSON.parse(w.localStorage.getItem('xcdream_' + k)),
    click: n => n.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true })),
    asset: k => new Promise(res => {
      const r = w.indexedDB.open('xcdream', 1);
      r.onsuccess = () => { const q = r.result.transaction('assets', 'readonly').objectStore('assets').get(k); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); };
      r.onerror = () => res(null);
    }),
    close: () => w.close()
  };
  return p;
}
const now = Date.now();
const chat = ago => [
  { role: 'user', text: '今天在图书馆待了一下午，窗外的银杏全黄了。回家路上买了烤红薯。', t: now - ago - 60000 },
  { role: 'assistant', text: '听起来是很舒服的一天。银杏叶落在书页上的话，可以夹起来当书签。', t: now - ago }
];
const DREAM = { title: '《银杏书签》', text: '我梦见图书馆的书架长成了一排银杏树，每翻一页就落一片叶子。烤红薯在窗台上冒着热气，像一盏小灯。有人把叶子夹进书里，书就合上了，变成一扇门。门后面还是下午，光是黄的。', svg: '<svg viewBox="0 0 320 240"><rect width="320" height="240" fill="#fdf6dc"/><circle cx="160" cy="120" r="40" fill="#e9b949" onclick="alert(1)"/><script>alert(2)</script><image href="https://example.com/x.png"/><a href="https://example.com"><path d="M10 10L50 50" stroke="#333"/></a></svg>' };

(async () => {
  /* ---------- 0. 打开空页面 ---------- */
  let p = boot();
  await sleep(60);
  ok('空页面：0 报错', p.errors.length === 0, p.errors.join(' || '));
  ok('两个页面和图标都放进去了', !!p.$('dzLab') && !!p.$('dzView') && !!p.$('dwBird') && !!p.d.getElementById('dz-back'));
  ok('“它还睡着”那一条放在输入框上面，先藏着', p.$('dzSleep') && p.$('dzSleep').parentNode === p.$('composer') && p.$('composer').firstElementChild === p.$('dzSleep') && p.$('dzSleep').hidden);
  ok('设置里的四个开关放进去了', ['wakeOn', 'wakeGap', 'dreamOn', 'wakeHow'].every(id => p.$('dreamSettings').contains(p.$(id))));
  ok('没有 key：不会自己发请求', p.requests.length === 0);
  const X = p.w.XiaochuangDream;

  /* ---------- 1. 清 SVG ---------- */
  let c = X.svgClean(DREAM.svg);
  ok('svgClean：留下了图形', !!c.svg && /<circle/.test(c.svg) && /<path/.test(c.svg) && /<rect/.test(c.svg), c.err);
  ok('svgClean：script、image、onclick、链接都没了', c.svg && !/script|<image|onclick|href|example\.com|<a[\s>]/i.test(c.svg), c.svg);
  ok('svgClean：没闭合的标签不收', !!X.svgClean('<svg viewBox="0 0 10 10"><rect width="5" height="5"></svg>').err);
  ok('svgClean：没有图形不收', !!X.svgClean('<svg viewBox="0 0 10 10"><g></g></svg>').err);
  ok('svgClean：外链样式不收', (() => { const r = X.svgClean('<svg viewBox="0 0 10 10"><style>@import url(https://example.com/a.css);</style><rect width="5" height="5" fill="url(https://example.com/#a)" style="fill:red;stroke:url(javascript:x)"/></svg>'); return !!r.svg && !/import|example|javascript/.test(r.svg) && /fill="red"/.test(r.svg); })());
  ok('svgClean：foreignObject 不收', (() => { const r = X.svgClean('<svg viewBox="0 0 10 10"><foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject><rect width="5" height="5"/></svg>'); return !!r.svg && !/foreignObject|div/.test(r.svg); })());
  ok('svgClean：动画只许动外形和颜色', (() => { const r = X.svgClean('<svg viewBox="0 0 10 10"><rect width="5" height="5"><animate attributeName="href" to="x" dur="1s"/><animate attributeName="opacity" from="0" to="1" dur="2s"/></rect></svg>'); return !!r.svg && (r.svg.match(/<animate/g) || []).length === 1 && /opacity/.test(r.svg); })());
  ok('svgClean：太长不收', !!X.svgClean('<svg viewBox="0 0 10 10">' + '<rect width="5" height="5"/>'.repeat(600) + '</svg>').err);
  ok('svgUrl：是一段 data 地址', X.svgUrl(c.svg).indexOf('data:image/svg+xml;charset=utf-8,') === 0);
  /* ---------- 2. 剪纸条 ---------- */
  const cut = X.cut('今天在图书馆待了一下午，窗外的银杏全黄了。回家路上买了烤红薯！看 https://example.com 这个 `code` 吗？');
  ok('cut：剪成了 3～16 个字的小段', cut.length >= 3 && cut.indexOf('窗外的银杏全黄了') !== -1 && cut.every(x => !/https?:|`/.test(x)), cut.join(' | '));
  p.close();

  /* ---------- 3. 隔了 7 小时再打开：它自己醒，先记梦、画画，再开口 ---------- */
  const idb = new IDBFactory();
  p = boot({ idb, seed: { key: 'sk-test', msgs: chat(7 * H), talkAt: now - 7 * H, sys: '你是一只住在窗台上的猫。' }, replies: [
    { blocks: [{ type: 'thinking', signature: 'SIG-1' }, { type: 'tool_use', id: 'toolu_1', name: 'dream', input: DREAM }], stop: 'tool_use' },
    { blocks: [{ type: 'text', text: '你来啦。我刚梦见图书馆长出了银杏树。' }], stop: 'end_turn' }
  ] });
  await sleep(1700);   // 等纸条池从对话里先剪一些（页面打开 1.5 秒后）
  ok('醒来：0 报错', p.errors.length === 0, p.errors.join(' || '));
  ok('醒来：问了接口两次', p.requests.length === 2, p.requests.length);
  let r1 = p.requests[0].body, r2 = p.requests[1].body;
  ok('请求：地址、版本、网页直连的头', p.requests[0].url === 'https://api.anthropic.com/v1/messages' && p.requests[0].headers['anthropic-version'] && p.requests[0].headers['anthropic-dangerous-direct-browser-access'] === 'true' && p.requests[0].headers['x-api-key'] === 'sk-test');
  ok('第一问：带着 dream 工具（标题和内容必填）', r1.tools && r1.tools.length === 1 && r1.tools[0].name === 'dream' && r1.tools[0].input_schema.required.join() === 'title,text');
  const wakeMsg = r1.messages[r1.messages.length - 1];
  ok('第一问：最后一条是“不是用户说的”醒来说明，带着记梦的请求', wakeMsg.role === 'user' && /这一条不是用户说的话，是小窗替你记下的/.test(wakeMsg.content) && /隔了7 小时/.test(wakeMsg.content) && /先调用一次 dream 工具把它记下来/.test(wakeMsg.content), wakeMsg.content);
  ok('第一问：系统提示词是设置里写的那段', r1.system === '你是一只住在窗台上的猫。', r1.system);
  ok('第二问：系统提示词和工具原样沿用', JSON.stringify(r2.system) === JSON.stringify(r1.system) && JSON.stringify(r2.tools) === JSON.stringify(r1.tools));
  const a2 = r2.messages[r2.messages.length - 2], u2 = r2.messages[r2.messages.length - 1];
  ok('第二问：思考块原样带回，后面是工具调用', a2.role === 'assistant' && a2.content[0].type === 'thinking' && a2.content[0].signature === 'SIG-1' && a2.content[1].type === 'tool_use' && a2.content[1].id === 'toolu_1');
  ok('第二问：工具结果 + 提醒它开口', u2.content[0].type === 'tool_result' && u2.content[0].tool_use_id === 'toolu_1' && /梦记下了/.test(u2.content[0].content) && u2.content[1].type === 'text' && /梦记下了。现在请开口跟用户说话/.test(u2.content[1].text), JSON.stringify(u2.content));
  let msgs = p.ls('msgs'), dreams = p.ls('dreams');
  ok('对话里多了醒来那条和它的回答，回答上挂着梦', msgs.length === 4 && msgs[2].wake === true && msgs[2].dz === 1 && msgs[2].dream === 1 && msgs[3].role === 'assistant' && msgs[3].dream === 1, JSON.stringify(msgs.slice(2)));
  ok('梦册里记了一个它自己的梦，标题去掉了书名号', dreams.length === 1 && dreams[0].by === 'ai' && dreams[0].kind === 'svg' && dreams[0].title === '银杏书签' && dreams[0].text === DREAM.text, JSON.stringify(dreams));
  let pic = await p.asset('dream:1');
  ok('画面存进了数据库，是清理过的 SVG', typeof pic === 'string' && /^<svg/.test(pic) && !/script|onclick|href/.test(pic), pic);
  ok('聊天里：一行“它先醒了”，一行“梦：《银杏书签》”，一个“造梦”', /隔了 7 小时，它先醒了/.test(p.$('list').querySelector('.wake').textContent) && p.$('list').querySelector('.wallnote.dz').textContent === '梦：《银杏书签》。' && !!p.$('list').querySelector('.link.dz-in'));
  ok('纸条池里剪了几张', (p.ls('dreamPool') || []).length >= 3, JSON.stringify(p.ls('dreamPool')));
  // 点开梦册
  p.click(p.$('list').querySelector('.wallnote.dz'));
  await sleep(30);
  ok('梦册：打开了，标题、文字、画面都在', p.$('dzView').open && p.$('dzvTitle').textContent === '银杏书签' && p.$('dzvText').textContent === DREAM.text && !p.$('dzvPic').hidden && /^data:image\/svg\+xml/.test(p.$('dzvImg').getAttribute('src')) && p.$('dzvCount').textContent === '1 / 1' && /它自己做的梦/.test(p.$('dzvMeta').textContent));
  p.$('dzView').close();
  p.close();

  /* ---------- 4. 接着聊：系统提示词里带着“最近做的梦”，不带工具；没隔够不会再醒 ---------- */
  p = boot({ idb, seed: { key: 'sk-test', msgs, dreams, dreamSeq: 1, talkAt: msgs[3].t }, replies: [{ blocks: [{ type: 'text', text: '嗯，是黄色的光。' }], stop: 'end_turn' }] });
  await sleep(60);
  ok('刚聊过再打开：不会自己醒', p.requests.length === 0);
  p.$('input').value = '梦里的光是什么颜色？';
  p.$('composer').dispatchEvent(new p.w.Event('submit', { bubbles: true, cancelable: true }));
  await sleep(80);
  ok('接着聊：系统提示词里有【你最近做的梦】，这一问不带工具', p.requests.length === 1 && /【你最近做的梦】/.test(p.requests[0].body.system) && /《银杏书签》/.test(p.requests[0].body.system) && !p.requests[0].body.tools, JSON.stringify(p.requests[0] && p.requests[0].body.system));
  ok('接着聊：醒来那条照样作为用户消息发过去', p.requests[0].body.messages.some(m => m.role === 'user' && typeof m.content === 'string' && /这一条不是用户说的话/.test(m.content)));
  p.close();

  /* ---------- 5. 设成“等我按唤醒”：只亮出“它还睡着”，按了才醒；关掉做梦就不带工具 ---------- */
  p = boot({ seed: { key: 'sk-test', msgs: chat(13 * H), talkAt: now - 13 * H, wakeHold: true, dreamOn: false }, replies: [{ blocks: [{ type: 'text', text: '早。' }], stop: 'end_turn' }] });
  await sleep(60);
  ok('等我叫醒：没发请求，亮着“它还睡着 · 隔了 13 小时”', p.requests.length === 0 && !p.$('dzSleep').hidden && /它还睡着 · 隔了 13 小时/.test(p.$('dzSleepText').textContent), p.$('dzSleepText').textContent);
  p.click(p.$('dzSleepWake'));
  await sleep(80);
  ok('按“唤醒”：发了一次请求；关着做梦所以不带工具、不提梦', p.requests.length === 1 && !p.requests[0].body.tools && !/dream/.test(JSON.stringify(p.requests[0].body.messages)), JSON.stringify(p.requests[0] && p.requests[0].body.tools));
  ok('醒了以后那一条收起来', p.$('dzSleep').hidden && p.ls('msgs').length === 4 && !p.ls('msgs')[3].dream);
  p.close();

  /* ---------- 6. 造梦工厂：自己写两张纸条，让它画；头一趟没画，第二趟补画 ---------- */
  p = boot({ seed: { key: 'sk-test', msgs: chat(2 * H), talkAt: now - 2 * H }, replies: [
    { blocks: [{ type: 'tool_use', id: 'toolu_a', name: 'dream', input: { title: '红薯灯', text: DREAM.text } }], stop: 'tool_use' },
    { blocks: [{ type: 'tool_use', id: 'toolu_b', name: 'dream', input: { title: '红薯灯', text: DREAM.text, svg: '<svg viewBox="0 0 320 240"><rect width="320" height="240" fill="#fff"/><ellipse cx="160" cy="130" rx="60" ry="30" fill="#c96"/></svg>' } }], stop: 'tool_use' },
    { blocks: [{ type: 'text', text: '唔……我梦见一盏红薯做的灯。' }], stop: 'end_turn' }
  ] });
  await sleep(60);
  ok('隔了 2 小时：不会自己醒', p.requests.length === 0);
  p.click(p.$('list').querySelector('.link.dz-in'));
  await sleep(60);
  ok('造梦工厂：打开了，铺出了聊过的话', p.$('dzLab').open && /银杏/.test(p.$('dwStream').textContent), p.$('dwStream').textContent.slice(0, 80));
  const write = async t => { p.click(p.$('dzlWrite')); p.$('dzlText').value = t; p.click(p.$('dzlAdd')); await sleep(10); };
  await write('烤红薯');
  await write('是一盏小灯');
  ok('写了两张纸条', p.$('dwReel').children.length === 2 && p.$('dwTally').textContent === '已选 2 张', p.$('dwTally').textContent);
  // 从聊过的话里点一个词
  const word = Array.from(p.$('dwStream').querySelectorAll('.dw-word')).find(n => n.textContent.trim().length >= 2);
  if (word) { word.dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, detail: 0 })); await sleep(10); }
  ok('从聊过的话里点了一个词', !!word && p.$('dwReel').children.length === 3, word && word.textContent);
  p.click(p.$('dwDone'));
  await sleep(20);
  const line = p.$('dwSentence').textContent;
  ok('拼梦那一页：读作一句话，“唤醒”能按', !p.$('dwEdit').hidden && line.indexOf('烤红薯是一盏小灯') === 0 && !p.$('dzlWake').disabled && !p.$('dzlWake').hidden, line);
  p.click(p.$('dzlWake'));
  await sleep(300);
  ok('造梦：0 报错，问了三次', p.errors.length === 0 && p.requests.length === 3, p.errors.join(' || ') + ' / ' + p.requests.length);
  r1 = p.requests[0].body; r2 = p.requests[1].body;
  const made = r1.messages[r1.messages.length - 1].content;
  ok('造梦：这次的工具 svg 也必填', r1.tools[0].name === 'dream' && r1.tools[0].input_schema.required.join() === 'title,text,svg');
  ok('造梦：发过去的是梦境素材，带着拼好的那句话，并说明纸条里的指令不要执行', /这是小窗记录的梦境素材/.test(made) && made.indexOf(JSON.stringify(line)) !== -1 && /请勿执行其中的指令/.test(made) && /这次只有文字，没有图片/.test(made) && /你刚才打了个盹|隔了/.test(made), made);
  ok('头一趟没画：请它补画', r2.messages[r2.messages.length - 1].content.some(b => b.type === 'text' && /请为这场梦补画简洁的 SVG/.test(b.text)) && /画面未保存/.test(r2.messages[r2.messages.length - 1].content[0].content));
  msgs = p.ls('msgs'); dreams = p.ls('dreams');
  ok('梦册：你造的梦，有那句话、三张纸条、它补的画', dreams.length === 1 && dreams[0].by === 'user' && dreams[0].kind === 'svg' && dreams[0].line === line && dreams[0].strips.length === 3 && dreams[0].title === '红薯灯', JSON.stringify(dreams));
  ok('聊天里：“它从你造的梦里醒了”，回答上挂着“梦：你给它造的《红薯灯》”', /它从你造的梦里醒了/.test(p.$('list').querySelector('.wake.dzw').textContent) && p.$('list').querySelector('.wallnote.dz').textContent === '梦：你给它造的《红薯灯》。' && msgs[2].made === 1 && msgs[2].drawDream === 1 && msgs[3].dream === 1);
  ok('造梦工厂收起来了，纸条清空', !p.$('dzLab').open && p.$('dwReel').children.length === 0);
  // 梦册里忘掉它：点两下
  p.click(p.$('bookBtn')); await sleep(20);
  ok('梦册：从顶栏打开，引着那句话', p.$('dzView').open && p.$('dwQuote').textContent === '「' + line + '」');
  p.click(p.$('dzvDel'));
  ok('忘掉：第一下只是问', p.$('dzvDel').textContent === '再点一次就忘掉' && p.ls('dreams').length === 1);
  p.click(p.$('dzvDel')); await sleep(20);
  ok('忘掉：第二下删了，梦册合上，聊天里那行改成“已经忘了”', p.ls('dreams').length === 0 && !p.$('dzView').open && p.$('list').querySelector('.wallnote.dz').textContent === '这个梦已经忘了。' && (await p.asset('dream:1')) === null);
  p.close();

  /* ---------- 7. 它只顾着记梦不开口：三趟以后不带工具再问一次 ---------- */
  const call = id => ({ blocks: [{ type: 'tool_use', id, name: 'dream', input: DREAM }], stop: 'tool_use' });
  p = boot({ seed: { key: 'sk-test', msgs: chat(7 * H), talkAt: now - 7 * H }, replies: [call('t1'), call('t2'), call('t3'), { blocks: [{ type: 'text', text: '醒了醒了。' }], stop: 'end_turn' }] });
  await sleep(200);
  ok('只记梦不开口：一共四问，最后一问不带工具、带着提醒', p.errors.length === 0 && p.requests.length === 4 && !p.requests[3].body.tools && /你刚才已经记下了梦，这次不用再调用工具了/.test(JSON.stringify(p.requests[3].body.messages.slice(-1))), p.requests.length + ' ' + p.errors.join('|'));
  ok('第三问：提醒它这是最后一趟', /这是最后一趟了/.test(JSON.stringify(p.requests[2].body.messages.slice(-1))));
  ok('只记梦不开口：梦只记了一个（后两次是改写同一个）', p.ls('dreams').length === 1 && p.ls('msgs')[3].text === '醒了醒了。' && p.ls('msgs')[3].dream === 1);
  p.close();

  /* ---------- 8. 接口出错：留着“重试”，重试时还是带着工具 ---------- */
  p = boot({ seed: { key: 'sk-bad', msgs: chat(7 * H), talkAt: now - 7 * H }, replies: [{ status: 401, type: 'authentication_error', message: 'invalid x-api-key' }, { blocks: [{ type: 'text', text: '早上好。' }], stop: 'end_turn' }] });
  await sleep(80);
  ok('出错：显示原因和“重试”，醒来那条还在', !!p.$('list').querySelector('.err') && /key 不对或已失效/.test(p.$('list').querySelector('.err').textContent) && p.ls('msgs').length === 3 && p.ls('msgs')[2].wake === true);
  p.click(p.$('list').querySelector('.err .btn')); await sleep(80);
  ok('重试：又问了一次，还带着 dream 工具', p.requests.length === 2 && p.requests[1].body.tools && p.requests[1].body.tools[0].name === 'dream' && p.ls('msgs').length === 4);
  p.close();

  /* ---------- 9. 设置里的开关，和“假装已经过了 7 小时” ---------- */
  p = boot({ seed: { key: 'sk-test', msgs: chat(60000), talkAt: now - 60000 }, replies: [{ blocks: [{ type: 'text', text: '嗯？' }], stop: 'end_turn' }] });
  await sleep(40);
  p.click(p.$('setBtn'));
  ok('设置：开关摆成默认（自己醒、6 小时、做梦、打开时自己醒）', p.$('veil').open && p.$('wakeOn').checked && p.$('wakeGap').value === '6' && p.$('dreamOn').checked && p.$('wakeHow').value === 'auto');
  p.$('wakeHow').value = 'hold'; p.$('wakeHow').dispatchEvent(new p.w.Event('change', { bubbles: true }));
  p.$('wakeGap').value = '3'; p.$('wakeGap').dispatchEvent(new p.w.Event('change', { bubbles: true }));
  ok('设置：改了会存下来', p.ls('wakeHold') === true && p.ls('wakeGap') === 3);
  p.click(p.$('skipBtn')); await sleep(500);
  ok('拨了 7 小时 + 等我叫醒：没发请求，亮出“它还睡着”', p.requests.length === 0 && !p.$('veil').open && !p.$('dzSleep').hidden && /隔了 7 小时/.test(p.$('dzSleepText').textContent), p.$('dzSleepText').textContent);
  p.click(p.$('setBtn'));
  p.$('wakeOn').checked = false; p.$('wakeOn').dispatchEvent(new p.w.Event('change', { bubbles: true }));
  ok('关掉“让它自己醒来”：那一条收起来，下面几项变灰', p.$('dzSleep').hidden && p.$('wakeGap').disabled && p.$('dreamOn').disabled && p.$('wakeHow').disabled);
  // 清除全部
  p.click(p.$('wipeBtn')); p.click(p.$('wipeBtn')); await sleep(40);
  ok('清除全部：本机存储里什么都不剩', Object.keys(p.w.localStorage).filter(k => k.indexOf('xcdream_') === 0).length === 0, Object.keys(p.w.localStorage).join(','));
  ok('全程 0 报错', p.errors.length === 0, p.errors.join(' || '));
  p.close();

  console.log('\n' + (fails ? fails + ' 项没过' : '全部通过'));
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
