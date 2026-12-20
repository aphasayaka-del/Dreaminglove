/*
 * 演示用的宿主页面：一个最小的聊天页，只为了让 dream.js 能单独跑起来。
 * 这里的东西（存储、发请求、画聊天）在小窗里都是主程序的活儿；换到你自己的页面时，
 * 照着“把做梦接进来”那几处（搜 dream.）接上就行。
 *
 * Copyright (C) 2026 aphasayaka-del
 * 以 GNU General Public License v3.0（GPL-3.0）发布，不提供任何担保。全文见 LICENSE。
 */
(function () {
'use strict';

/* ---------- 常量 ---------- */
var P = 'xcdream_';                 // 本机存储的前缀
var API_VERSION = '2026-10-21';
var DEFAULT_BASE = 'https://api.anthropic.com';
var DEFAULT_MODEL = 'claude-opus-5-5';
var DEFAULT_MAX = 24000;            // 思考也算在上限里，留宽一点；上限只是封顶，没用到的不收钱
var SHELF_MAX = 30;                 // 最多留多少段收起来的旧对话
var ATT_FULL = 3;                   // 最近几条带图的消息原样带图，更早的只说一句“当时附了图”

/* ---------- 本机存储（失败时退回内存） ---------- */
var mem = {};
var storageOK = true;
try { localStorage.setItem(P + 't', '1'); localStorage.removeItem(P + 't'); } catch (e) { storageOK = false; }
var store = {
  get: function (k, d) {
    try {
      var v = (k in mem) ? mem[k] : (storageOK ? localStorage.getItem(P + k) : null);
      return v == null ? d : JSON.parse(v);
    } catch (e) { return d; }
  },
  set: function (k, v) {
    var s = JSON.stringify(v);
    mem[k] = s;
    if (!storageOK) return false;
    try { localStorage.setItem(P + k, s); return true; } catch (e) { return false; }
  },
  del: function (k) {
    delete mem[k];
    if (storageOK) { try { localStorage.removeItem(P + k); } catch (e) {} }
  }
};

/* ---------- 大一点的东西放 IndexedDB：梦的画面、拼贴画、收起来的旧对话 ---------- */
var idb = null, assetCache = {};
var idbReady = new Promise(function (res) {
  try {
    var r = indexedDB.open('xcdream', 1);
    r.onupgradeneeded = function () {
      if (!r.result.objectStoreNames.contains('assets')) r.result.createObjectStore('assets');
    };
    r.onsuccess = function () { idb = r.result; res(true); };
    r.onerror = function () { res(false); };
    r.onblocked = function () { res(false); };
  } catch (e) { res(false); }
});
function assetStore(mode) { return idb.transaction('assets', mode).objectStore('assets'); }
var assets = {
  put: function (k, data) {
    assetCache[k] = data;
    return idbReady.then(function () { if (idb) { try { assetStore('readwrite').put(data, k); } catch (e) {} } });
  },
  get: function (k) {
    if (assetCache[k]) return Promise.resolve(assetCache[k]);
    return idbReady.then(function () {
      return new Promise(function (res) {
        if (!idb) return res(null);
        try {
          var q = assetStore('readonly').get(k);
          q.onsuccess = function () { if (q.result) assetCache[k] = q.result; res(q.result || null); };
          q.onerror = function () { res(null); };
        } catch (e) { res(null); }
      });
    });
  },
  del: function (k) {
    delete assetCache[k];
    return idbReady.then(function () { if (idb) { try { assetStore('readwrite')['delete'](k); } catch (e) {} } });
  },
  clear: function () {
    assetCache = {};
    return idbReady.then(function () { if (idb) { try { assetStore('readwrite').clear(); } catch (e) {} } });
  }
};

/* ---------- 状态 ---------- */
var state = {
  key: store.get('key', ''),
  base: store.get('base', ''),
  model: store.get('model', DEFAULT_MODEL),
  max: store.get('max', DEFAULT_MAX),
  sys: store.get('sys', ''),
  msgs: store.get('msgs', [])
};
['key', 'base', 'model', 'sys'].forEach(function (k) { if (typeof state[k] !== 'string') state[k] = ''; });
if (!state.model) state.model = DEFAULT_MODEL;
if (!Array.isArray(state.msgs)) state.msgs = [];
// 收起来的旧对话：这里只留一张目录，每段的内容在 IndexedDB 里（键 chat:<id>）
var shelf = store.get('shelf', []);
if (!Array.isArray(shelf)) shelf = [];
shelf = shelf.filter(function (r) { return r && typeof r.id === 'string'; });
var shelfSeq = +store.get('shelfSeq', 0) || 0;

var busy = false, live = null, lastError = null, ctrl = null;
var era = 0;   // 每清除一次加一：清除前发出去的请求，回来时就知道该扔掉

function $(id) { return document.getElementById(id); }
function el(tag, cls, text) {
  var n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
var scrollEl = $('scroll'), listEl = $('list'), emptyEl = $('empty');
var form = $('composer'), input = $('input'), sendBtn = $('sendBtn'), veil = $('veil');

/* ====================================================================
   把做梦接进来（1）：建一个，告诉它宿主这边的东西在哪
   ==================================================================== */
var dream = window.XiaochuangDream.create({
  appName: '小窗',
  store: store,
  assets: assets,
  messages: function () { return state.msgs; },
  hasKey: function () { return !!state.key; },
  saveMsgs: saveMsgs,
  render: render,
  run: run,
  toast: toast,
  openSettings: openSettings,
  scrollDown: scrollDown,
  busy: function () { return busy || !!live; },
  lastError: function () { return lastError; },
  quiet: function () { return !veil.open; },            // 设置开着的时候别自己醒
  archive: {
    list: function () { return shelf; },                // [{ id }]，新的在前
    get: function (id) { return assets.get('chat:' + id); }
  },
  mount: { sleep: form, settings: $('dreamSettings') }
});

/* ---------- 存对话 ---------- */
function saveMsgs() {
  var ok = store.set('msgs', state.msgs);
  dream.afterSave();   // 把做梦接进来（2）：每次存完对话调一下
  return ok;
}

/* ---------- 小提示 ---------- */
var toastTimer = 0;
function toast(text) {
  var t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { t.hidden = true; }, 2800);
}

/* ---------- 画聊天 ---------- */
function nearBottom() { return scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 90; }
function scrollDown() { scrollEl.scrollTop = scrollEl.scrollHeight; }
function shell(role) {
  var n = el('div', 'msg ' + (role === 'assistant' ? 'bot' : 'user')), main = el('div', 'main');
  n.appendChild(main);
  return { node: n, main: main };
}
function retryBtn() {
  var b = el('button', 'btn', '重试');
  b.type = 'button';
  b.addEventListener('click', function () { run(); });
  return b;
}
function msgNode(m, i) {
  // 把做梦接进来（3）：它自己醒来的那条消息不显示正文，只写一行小字
  if (m.wake) return dream.wakeNode(m);
  var sh = shell(m.role), main = sh.main;
  main.appendChild(el('div', 'body', m.text));
  if (m.role !== 'assistant') return sh.node;
  if (m.note) main.appendChild(el('div', 'note', m.note));
  if (m.dream) main.appendChild(dream.chip(m.dream));   // “梦：《…》”，点开是梦册
  if (i === state.msgs.length - 1 && !busy && !live) {
    var tools = el('div', 'tools');
    tools.appendChild(dream.link());                    // 最新回答下面的“造梦”
    main.appendChild(tools);
  }
  return sh.node;
}
function render() {
  var has = state.msgs.length > 0 || !!lastError || !!live;
  listEl.hidden = !has;
  emptyEl.hidden = has;
  $('emptyKey').hidden = !!state.key;
  $('emptyHint').hidden = !state.key;
  listEl.textContent = '';
  if (has) {
    state.msgs.forEach(function (m, i) { if (m) listEl.appendChild(msgNode(m, i)); });
    if (live) listEl.appendChild(live.node);
    var waiting = !busy && state.msgs.length && state.msgs[state.msgs.length - 1].role !== 'assistant';
    if (lastError) {
      var n = el('div', 'err');
      n.setAttribute('role', 'alert');
      n.appendChild(el('strong', null, lastError.title));
      n.appendChild(el('span', null, lastError.fix));
      if (lastError.raw) n.appendChild(el('small', null, (lastError.label || '接口返回：') + lastError.raw));
      if (waiting) n.appendChild(retryBtn());
      listEl.appendChild(n);
    } else if (waiting) {
      var w = el('div', 'note', '这条消息还没有得到回答。');
      w.appendChild(retryBtn());
      listEl.appendChild(w);
    }
  }
  dream.afterRender();   // 把做梦接进来（4）：每次画完调一下（“它还睡着”那一条该不该亮）
}
function setBusy(b) {
  busy = b;
  document.body.classList.toggle('busy', b);
  sendBtn.textContent = b ? '停止' : '发送';
  $('newBtn').disabled = b;
}

/* ---------- 接口 ---------- */
function apiUrl(path) {
  var b = String(state.base || DEFAULT_BASE).trim().replace(/\/+$/, '').replace(/\/v1$/, '');
  return b + path;
}
function apiHost() {
  try { return new URL(apiUrl('/')).host; } catch (e) { return '接口地址'; }
}
function headers() {
  return {
    'x-api-key': state.key,
    'anthropic-version': API_VERSION,
    'anthropic-dangerous-direct-browser-access': 'true',   // 从网页直接调接口要带这一行
    'content-type': 'application/json'
  };
}
function apiErr(status, j) {
  var e = (j && j.error) || {};
  return { status: status, type: e.type || '', message: e.message || '' };
}
function httpError(res) {
  return res.text().then(function (t) {
    var j = null;
    try { j = JSON.parse(t); } catch (e) {}
    if (j && j.error) return apiErr(res.status, j);
    return { status: res.status, type: '', message: (t || '').slice(0, 300) };
  }, function () {
    return { status: res.status, type: '', message: '' };
  });
}
function explain(e) {
  if (!e || (!e.status && !e.type)) {
    return {
      title: '没连上接口',
      fix: '先检查网络。如果这台设备打不开 ' + apiHost() + '，这个页面也连不上；少数账户的设置不允许网页直连接口。',
      raw: e && e.message ? String(e.message) : ''
    };
  }
  var s = e.status, t = e.type, msg = e.message || '';
  var title = '请求没有成功', fix = '稍后再试一次。';
  if (s === 401 || t === 'authentication_error') { title = 'key 不对或已失效'; fix = '打开设置，重新粘贴完整的 key。'; }
  else if (s === 403 || t === 'permission_error') { title = '这把 key 没有权限'; fix = '换一个模型试试，或到 Claude Console 检查这把 key 的权限。'; }
  else if (s === 404 || t === 'not_found_error') { title = '找不到这个模型'; fix = '到设置里检查模型的名字。'; }
  else if (s === 413 || t === 'request_too_large') { title = '对话太长了'; fix = '点“新对话”重新开始。'; }
  else if (s === 429 || t === 'rate_limit_error') { title = '请求太频繁，或用量到了上限'; fix = '等一会儿再试。'; }
  else if (s === 529 || t === 'overloaded_error') { title = '接口现在很忙'; fix = '过一会儿再试。'; }
  else if (s >= 500 || t === 'api_error') { title = '接口出了点问题'; fix = '稍后再试一次。'; }
  else if (s === 400 || t === 'invalid_request_error') {
    if (/max_tokens/i.test(msg)) { title = '回答长度上限超出了这个模型允许的范围'; fix = '到设置里把数值调小。'; }
    else if (/credit balance|billing/i.test(msg)) { title = '账户余额或额度不够'; fix = '到 Claude Console 充值或调整额度后再试。'; }
    else { title = '请求没通过接口的检查'; fix = '这不是模型不肯回答，请求还没送到它那里。换一个模型或开一个新对话通常能解决。'; }
  }
  return { title: title, fix: fix, raw: [s || '', t, msg].filter(Boolean).join(' ') };
}

/* 读取回答：流式（SSE）为主，兼容一次性返回。
   思考块原样交给 h.block：它调了工具、还没开口时要接着问，接口要求把这一轮的思考原封不动带回去 */
function consume(res, h) {
  var ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.indexOf('application/json') !== -1) {
    return res.json().then(function (j) {
      if (j && j.type === 'error') throw apiErr(res.status, j);
      ((j && j.content) || []).forEach(function (b) {
        if (!b) return;
        if (b.type === 'text' && b.text) h.text(b.text);
        else if (b.type === 'tool_use') h.tool({ id: b.id, name: b.name, input: b.input || {} });
        else if (b.type === 'thinking') { h.thinking(); h.block({ type: 'thinking', thinking: b.thinking || '', signature: b.signature || '' }); }
        else if (b.type === 'redacted_thinking') h.block({ type: 'redacted_thinking', data: b.data || '' });
      });
      if (j && j.stop_reason) h.stop(j.stop_reason);
    });
  }
  var calls = {}, thinks = {};
  function feed(line) {
    if (line.charAt(line.length - 1) === '\r') line = line.slice(0, -1);
    if (line.slice(0, 5) !== 'data:') return;
    var raw = line.slice(5).trim();
    if (!raw || raw === '[DONE]') return;
    var ev;
    try { ev = JSON.parse(raw); } catch (e) { return; }
    if (!ev) return;
    if (ev.type === 'content_block_delta' && ev.delta) {
      var tk = thinks[ev.index];
      if (ev.delta.type === 'text_delta' && ev.delta.text) h.text(ev.delta.text);
      else if (ev.delta.type === 'thinking_delta') { h.thinking(); if (tk) tk.thinking += ev.delta.thinking || ''; }
      else if (ev.delta.type === 'signature_delta') { if (tk) tk.signature += ev.delta.signature || ''; }
      else if (ev.delta.type === 'input_json_delta' && calls[ev.index]) calls[ev.index].json += ev.delta.partial_json || '';
    } else if (ev.type === 'content_block_start' && ev.content_block) {
      var cb = ev.content_block;
      if (cb.type === 'thinking') { h.thinking(); thinks[ev.index] = { type: 'thinking', thinking: cb.thinking || '', signature: cb.signature || '' }; }
      else if (cb.type === 'redacted_thinking') { h.thinking(); h.block({ type: 'redacted_thinking', data: cb.data || '' }); }
      else if (cb.type === 'text' && cb.text) h.text(cb.text);
      else if (cb.type === 'tool_use') calls[ev.index] = { id: cb.id, name: cb.name, json: '' };
    } else if (ev.type === 'content_block_stop' && thinks[ev.index]) {
      var th = thinks[ev.index];
      delete thinks[ev.index];
      h.block({ type: 'thinking', thinking: th.thinking, signature: th.signature });
    } else if (ev.type === 'content_block_stop' && calls[ev.index]) {
      var c = calls[ev.index], inp = {};
      delete calls[ev.index];
      try { inp = c.json ? JSON.parse(c.json) : {}; } catch (e) { inp = {}; }
      h.tool({ id: c.id, name: c.name, input: inp || {} });
    } else if (ev.type === 'message_delta') {
      if (ev.delta && ev.delta.stop_reason) h.stop(ev.delta.stop_reason);
    } else if (ev.type === 'error') {
      throw apiErr(0, ev);
    }
  }
  if (!res.body || !res.body.getReader || typeof TextDecoder === 'undefined') {
    return res.text().then(function (t) { t.split('\n').forEach(feed); });
  }
  var reader = res.body.getReader(), dec = new TextDecoder(), buf = '';
  function pump() {
    return reader.read().then(function (r) {
      if (r.done) {
        buf += dec.decode();
        if (buf) feed(buf);
        return;
      }
      buf += dec.decode(r.value, { stream: true });
      var parts = buf.split('\n');
      buf = parts.pop();
      for (var k = 0; k < parts.length; k++) feed(parts[k]);
      return pump();
    });
  }
  return pump();
}

/* 发给接口的消息：去掉空消息，合并连续的同一方，保证从用户开始。
   带了图的那条（你造梦时拼的拼贴画），内容换成一串块：图在前，字在后 */
function attFullSet() {
  var s = {}, n = 0;
  for (var i = state.msgs.length - 1; i >= 0 && n < ATT_FULL; i--) {
    var m = state.msgs[i];
    if (!m || m.role !== 'user' || !Array.isArray(m.att) || !m.att.length) continue;
    s[i] = true;
    n++;
  }
  return s;
}
function attBlocks(m, full) {
  var blocks = [];
  m.att.forEach(function (a) {
    var d = full ? assetCache['att:' + a.id] : null;
    if (!d) blocks.push({ type: 'text', text: full ? '（这里当时附了一张图片，这台设备上已经找不到了）' : '（这里当时附了一张图片，消息比较早，这次没再带上）' });
    else blocks.push({ type: 'image', source: { type: 'base64', media_type: a.mime || 'image/jpeg', data: d.slice(d.indexOf(',') + 1) } });
  });
  if (String(m.text || '').trim()) blocks.push({ type: 'text', text: String(m.text) });
  return blocks;
}
function joinContent(a, b) {
  if (typeof a === 'string' && typeof b === 'string') return a + '\n\n' + b;
  function arr(x) { return typeof x === 'string' ? [{ type: 'text', text: x }] : x; }
  return arr(a).concat(arr(b));
}
function buildPayload() {
  var out = [], full = attFullSet();
  state.msgs.forEach(function (m, i) {
    if (!m) return;
    var att = m.role === 'user' && Array.isArray(m.att) && m.att.length ? m.att : null;
    if (!att && (!m.text || !String(m.text).trim())) return;
    var role = m.role === 'assistant' ? 'assistant' : 'user';
    if (!out.length && role === 'assistant') return;
    var content = att ? attBlocks(m, !!full[i]) : String(m.text);
    var last = out[out.length - 1];
    if (last && last.role === role) last.content = joinContent(last.content, content);
    else out.push({ role: role, content: content });
  });
  return out;
}
function capTokens() {
  var n = parseInt(state.max, 10);
  return n >= 1 ? n : DEFAULT_MAX;
}

// 接口一时忙不过来（500、502、503、504、529）：还一个字都没收到的话，等一下再发，最多两次
var RETRY_STATUS = { 500: 1, 502: 1, 503: 1, 504: 1, 529: 1 };
function wait(ms) {
  return new Promise(function (res, rej) {
    var sig = ctrl && ctrl.signal, t = 0;
    function stop() { clearTimeout(t); var e = new Error('aborted'); e.name = 'AbortError'; rej(e); }
    if (sig && sig.aborted) return stop();
    t = setTimeout(res, ms);
    if (sig) sig.addEventListener('abort', stop);
  });
}
function requestOnce(messages, frame, h, tries) {
  tries = tries || 0;
  var body = { model: state.model, max_tokens: capTokens(), stream: true, messages: messages };
  if (frame.tools && frame.tools.length) body.tools = frame.tools;
  if (frame.system) body.system = frame.system;
  var got = false, hh = {
    thinking: h.thinking, stop: h.stop,
    text: function (t) { got = true; h.text(t); },
    block: function (b) { got = true; h.block(b); },
    tool: function (c) { got = true; h.tool(c); }
  };
  function again() {
    h.retrying();
    return wait(tries ? 2600 : 900).then(function () { return requestOnce(messages, frame, h, tries + 1); });
  }
  var req;
  try {
    req = fetch(apiUrl('/v1/messages'), { method: 'POST', headers: headers(), body: JSON.stringify(body), signal: ctrl ? ctrl.signal : undefined });
  } catch (e) { req = Promise.reject(e); }
  return req.then(function (res) {
    if (!res.ok) return httpError(res).then(function (e) {
      if (RETRY_STATUS[res.status] && tries < 2) return again();
      throw e;
    });
    h.open();
    return consume(res, hh).then(null, function (e) {
      if (!got && e && (e.type === 'overloaded_error' || e.type === 'api_error') && tries < 2) return again();
      throw e;
    });
  });
}

/* ---------- 发送 ---------- */
// 要原样带上的图还没从数据库里读出来：先读，再发
var attLoading = false;
function run() {
  if (busy || attLoading) return;
  var need = [], full = attFullSet();
  Object.keys(full).forEach(function (i) {
    state.msgs[i].att.forEach(function (a) { if (!assetCache['att:' + a.id]) need.push('att:' + a.id); });
  });
  if (!need.length) return runNow();
  attLoading = true;
  Promise.all(need.map(assets.get)).then(function () { attLoading = false; runNow(); }, function () { attLoading = false; runNow(); });
}
function runNow() {
  if (busy) return;
  if (!state.key) { openSettings('先填入 key 再发送。'); return; }
  var payload = buildPayload();
  if (!payload.length || payload[payload.length - 1].role !== 'user') return;

  lastError = null;
  var sh = shell('assistant'), status = el('div', 'status', '正在连接'), body = el('div', 'body');
  sh.main.appendChild(status);
  sh.main.appendChild(body);
  live = { node: sh.node, body: body, text: '', stop: null };
  setBusy(true);
  render();
  scrollDown();
  function say(text) { if (live && !live.text.trim()) status.textContent = text; }

  ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  // turn：这一轮的记事本，dream.take 会往上面记（dreamId、needsDreamArt）
  var aborted = false, rounds = 0, turn = {}, myEra = era;

  /* 把做梦接进来（5）：系统提示词和工具。
     一轮对话只在头一次请求时拼一次，之后工具来回都原样沿用——带回去的思考块只认它生成时的那份系统提示词；
     它记完梦以后“最近做的梦”那段话会变，这时候重新拼出来的就和原来不一样了，接口会整个退回（400）。 */
  var head = String(state.sys || '').trim(), tail = dream.systemText();
  var frame = { system: head && tail ? head + '\n\n' + tail : head || tail || null, tools: dream.tools() };

  function round(messages, fr) {
    rounds++;
    var calls = [], said = [], t0 = live.text.length;   // said：这一趟它交回来的思考块、话和工具调用，按原来的顺序
    return requestOnce(messages, fr || frame, {
      open: function () { say('正在回答'); },
      thinking: function () { say('正在思考'); },
      retrying: function () { say('接口有点忙，稍等一下再试…'); },
      text: function (t) {
        live.text += t;
        if (live.text.trim() && status.parentNode) status.parentNode.removeChild(status);
        var stick = nearBottom();
        live.body.textContent = live.text;
        if (stick) scrollDown();
      },
      block: function (b) { said.push(b); },
      stop: function (r) { live.stop = r; },
      tool: function (c) {
        var fresh = live.text.slice(t0);
        if (fresh.trim() && !said.some(function (b) { return b.type === 'text'; })) said.push({ type: 'text', text: fresh });
        calls.push(c);
        said.push({ type: 'tool_use', id: c.id, name: c.name, input: c.input });
      }
    }).then(function () {
      if (!calls.length || myEra !== era) return;
      /* 把做梦接进来（6）：它调了 dream 工具——记下来，把结果交回去 */
      var results = calls.map(function (c) {
        var out;
        try { out = dream.handles(c) ? dream.take(c.input || {}, turn) : '没有这个工具。'; } catch (e) { out = '没有成功。'; }
        return { type: 'tool_result', tool_use_id: c.id, content: out };
      });
      // 话已经说完就到此为止；只记了梦还没开口，就把结果交回去让它接着说（思考块要原样带上），最多来回三趟
      if (live.text.trim() || rounds >= dream.maxRounds) return;
      status.textContent = dream.statusText;
      var back = results.slice(), hint = dream.hintAfterTool(turn, rounds, false);
      if (hint) back.push({ type: 'text', text: hint });
      return round(messages.concat([
        { role: 'assistant', content: said },
        { role: 'user', content: back }
      ]));
    });
  }
  // 来回几趟都只在记梦、一个字没说：最后再问一次。这一次不给工具，它只能开口说话；
  // 也不带前面那几趟的思考块，所以不会和这一轮的系统提示词对不上
  function lastWord() {
    if (!live || live.text.trim() || live.stop !== 'tool_use' || myEra !== era) return;
    var tl = payload[payload.length - 1];
    status.textContent = '正在回答';
    return round(payload.slice(0, -1).concat([{ role: 'user', content: joinContent(tl.content, dream.hintLastWord(turn)) }]),
      { system: frame.system, tools: null });
  }

  round(payload).then(lastWord).catch(function (e) {
    if (e && e.name === 'AbortError') aborted = true;
    else lastError = explain(e);
  }).then(function () {
    var text = live.text, stop = live.stop;
    live = null;
    ctrl = null;
    setBusy(false);
    // 回答还在路上时点了“清除”：这次的结果一概不要
    if (myEra !== era) { lastError = null; render(); return; }
    // 它自己醒来、还没开口就被你停下了：那一下当没发生过
    var tl = state.msgs[state.msgs.length - 1];
    if (aborted && !text.trim() && tl && tl.wake) { state.msgs.pop(); saveMsgs(); }
    if (text.trim()) {
      var m = { role: 'assistant', text: text, t: Date.now() };
      if (aborted) m.note = '已停止。';
      else if (stop === 'max_tokens') m.note = '回答到长度上限被截断了。回一句“继续”可以接着写。';
      else if (stop === 'refusal') m.note = '模型没有继续回答这次请求。';
      dream.stamp(m, turn);   // 把做梦接进来（7）：这一轮记了梦，挂到这条回答上
      state.msgs.push(m);
      saveMsgs();
    } else if (!aborted && !lastError) {
      if (stop === 'refusal') lastError = { title: '模型没有回答这次请求', fix: '换个说法，或开一个新对话。', raw: '' };
      else if (stop === 'max_tokens') lastError = { title: '想得太久，还没开口就到了长度上限', fix: '思考也算在“单次回答长度上限”里。到设置里把它调大再试。', label: '详情：', raw: '结束原因 max_tokens，这次的上限是 ' + capTokens() };
      else if (stop === 'tool_use') lastError = { title: '它一直在记梦，没顾上开口', fix: '再试一次。', label: '详情：', raw: '结束原因 tool_use' };
      else lastError = { title: '没有收到回答', fix: '再试一次。', label: '详情：', raw: stop ? '结束原因 ' + stop : '' };
    }
    render();
    scrollDown();
  });
}

form.addEventListener('submit', function (e) {
  e.preventDefault();
  if (busy) { if (ctrl) ctrl.abort(); return; }
  var text = input.value.trim();
  if (!text) return;
  if (!state.key) { openSettings('先填入 key 再发送。'); return; }
  var tl = state.msgs[state.msgs.length - 1];
  if (lastError || (tl && tl.role !== 'assistant')) { toast('上一句还没得到回答，先点“重试”。'); return; }
  state.msgs.push({ role: 'user', text: text, t: Date.now() });
  input.value = '';
  fitInput();
  saveMsgs();
  run();
});
input.addEventListener('keydown', function (e) {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
});
function fitInput() {
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight + 2, 160) + 'px';
}
input.addEventListener('input', fitInput);

/* ---------- 新对话：把现在这一段收起来（造梦工厂还能从里面挑字） ---------- */
$('newBtn').addEventListener('click', function () {
  if (busy) return;
  var real = state.msgs.filter(function (m) { return m && !m.wake && String(m.text || '').trim(); });
  if (real.length) {
    var id = 'r' + (++shelfSeq).toString(36), lastT = 0;
    state.msgs.forEach(function (m) { if (m && m.t > lastT) lastT = m.t; });
    assets.put('chat:' + id, state.msgs);
    shelf.unshift({ id: id, t1: lastT || Date.now(), n: real.length });
    while (shelf.length > SHELF_MAX) assets.del('chat:' + shelf.pop().id);
    store.set('shelf', shelf);
    store.set('shelfSeq', shelfSeq);
  }
  state.msgs = [];
  lastError = null;
  saveMsgs();
  render();
});
$('bookBtn').addEventListener('click', function () { dream.openBook(); });
$('dzTrial').addEventListener('click', function () { dream.openLab(); });
$('emptyBtn').addEventListener('click', function () { openSettings(); });

/* ---------- 设置 ---------- */
function openSettings(msg) {
  $('keyInput').value = state.key;
  $('baseInput').value = state.base;
  $('modelInput').value = state.model;
  $('maxInput').value = capTokens();
  $('sysInput').value = state.sys;
  $('setStatus').textContent = msg || '';
  $('setStatus').hidden = !msg;
  dream.syncSettings();   // 把做梦接进来（8）：把做梦那几行开关摆成现在的样子
  if (!veil.open) veil.showModal();
}
$('setBtn').addEventListener('click', function () { openSettings(); });
function bind(id, key, clean) {
  $(id).addEventListener('change', function () {
    state[key] = clean ? clean(this.value) : this.value;
    store.set(key, state[key]);
  });
}
bind('keyInput', 'key', function (v) { return v.trim(); });
bind('baseInput', 'base', function (v) { return v.trim(); });
bind('modelInput', 'model', function (v) { return v.trim() || DEFAULT_MODEL; });
bind('maxInput', 'max', function (v) { var n = parseInt(v, 10); return n >= 1 ? n : DEFAULT_MAX; });
bind('sysInput', 'sys');
veil.addEventListener('close', function () {
  render();
  setTimeout(dream.maybeWake, 400);
});
veil.addEventListener('click', function (e) { if (e.target === veil) veil.close(); });

// 试一试：把这段对话的时间往前拨 7 小时
$('skipBtn').addEventListener('click', function () {
  var last = dream.talkAt(), shift = 7 * 3600000;
  if (!last) { toast('先聊上几句，再来拨时间。'); return; }
  state.msgs.forEach(function (m) { if (m && m.t > 0) m.t -= shift; });
  store.set('msgs', state.msgs);
  store.set('talkAt', last - shift);
  veil.close();   // 关上设置：画一遍聊天，再看要不要醒
});
// 清除：点两下
var wipeArm = 0;
$('wipeBtn').addEventListener('click', function () {
  var b = this;
  if (!b.hasAttribute('data-armed')) {
    b.setAttribute('data-armed', '1');
    b.textContent = '再点一次，全部删掉';
    wipeArm = setTimeout(function () { b.removeAttribute('data-armed'); b.textContent = '清除全部数据'; }, 3200);
    return;
  }
  clearTimeout(wipeArm);
  b.removeAttribute('data-armed');
  b.textContent = '清除全部数据';
  era++;
  if (ctrl) ctrl.abort();
  dream.wipe();   // 把做梦接进来（9）：梦册、纸条池、做梦的几个开关
  ['key', 'base', 'model', 'max', 'sys', 'msgs', 'shelf', 'shelfSeq'].forEach(store.del);
  assets.clear();
  state.key = state.base = state.sys = '';
  state.model = DEFAULT_MODEL;
  state.max = DEFAULT_MAX;
  state.msgs = [];
  shelf = [];
  shelfSeq = 0;
  lastError = null;
  openSettings('都清掉了。');
  render();
});

/* ---------- 跟着键盘算看得见的那一块（--vh / --vt）：键盘弹起来时输入框不会被盖住 ---------- */
(function () {
  var vv = window.visualViewport;
  if (!vv) return;
  function fit() {
    document.documentElement.style.setProperty('--vh', vv.height + 'px');
    document.documentElement.style.setProperty('--vt', vv.offsetTop + 'px');
  }
  vv.addEventListener('resize', fit);
  vv.addEventListener('scroll', fit);
  fit();
})();

/* ---------- 开始 ---------- */
render();
scrollDown();
dream.maybeWake();   // 把做梦接进来（10）：打开页面时看一眼要不要醒
})();
