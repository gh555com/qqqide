// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// sd-surface.js — SD 系统（独立沙箱窗）在主窗口的收发面
//
// SD 文档窗（沙箱）要什么能力都走壳层能力桥 qqqideDoc.cap；落到主窗是三类消息（qqqideBridge.ad.onEvent）：
//   sd-api   文档发 {op,data} → 本文件带登录态 POST /api/qqqide/sd/act → 回执（{ok,data,cmds?,close?}）
//   sd-pick  文档选了本地文件 → 本文件上传 /api/qqqide/sd/upload → 回执（{id,name,size,mime,sha256}）
//   sd-host  文档要主窗动作 → runHostAct（slot / notice / card / tier / dline / z / byok / url / toast / copy / login / cmds）
//   sd-close 文档窗关了 → POST /api/qqqide/sd/finish 取这次会话的回执
//
// 会话（一次 SD 交互 = 服务端 sd_sessions 一行）：
//   qqqSd.run(kind)         start → 开窗 → 窗关闭 → finish → resolve({ok,data})（阻塞式闸门 await 它）
//   qqqSd.launch(kind,o)    同上，但**窗一开就 resolve**（投放面 / 文档入口不需要等回执）
//   qqqSd.openDoc({url,id}) = launch('doc', {doc})（任意签名文档也拿得到会话，cap('api') 才可用）
//   qqqSd.cardAct(act, el)  卡片型会话：卡里的按钮 {k:'sdact',op,data} → POST /sd/act（回包可带新卡）
//                           （表单字段的采集（collect）在 activity-strip.js 完成，交给本函数的就是最终 data）
//
// 两种画法（服务端 start 回包决定）：
//   j.card → qd 主窗卡片（与活动卡片同一渲染器，不另开窗口）：采集类交互全走这条
//            （闸门 / 表单 / 验证码 / 上传；表单原语在 activity-strip.js，值只在主窗内存）
//   j.doc  → 独立沙箱窗（签名文档带脚本）：只有需要跑脚本的交互（小游戏 / 任意文档 / 投放面）才走
// 并发：同一 kind 同时只跑一场（后来的直接等同一场，不弹第二扇、也不回假否定）。
// 幂等：每次 cap('api') 带一个 act_id；api() 的 5xx 重试复用同一个 body → 服务端按 act_id 回放，不重复执行。
//
// 对外：window.qqqSd = { available, run, launch, openDoc, intercept, gateKind }
// ============================================================================

(function () {
  'use strict';
  if (window.top !== window.self) return;   // 仅主窗口

  var API_BASES = ['https://www.gh555.com/api', 'https://direct-cn.gh555.com/api'];

  var _wins = {};         // winId → {sid, kind, resolve}
  var _cardRun = null;    // 进行中的卡片型会话 {sid, kind, resolve, finished}
  var _early = {};        // 窗比 open 回包先关的极端情况：winId → true
  var _unattached = [];   // 会话已 start、sd.open 回包还没回来的那几毫秒
  var _inflight = {};     // 同一 kind 的进行中会话：key → Promise
  var _bound = false;
  var _actSeq = 0;

  // ── 环境 ────────────────────────────────────────────────────────────────
  function bridge() { try { return window.qqqideBridge || null; } catch (e) { return null; } }
  function adBridge() { var b = bridge(); return (b && b.ad) || null; }
  function sdBridge() { var b = bridge(); return (b && b.sd) || null; }
  function token() {
    try { return (window.qqqLogin && window.qqqLogin.getAuthToken && window.qqqLogin.getAuthToken()) || ''; } catch (e) { return ''; }
  }
  function lang() {
    try { if (window.i18n && window.i18n.getLang) return String(window.i18n.getLang() || 'zh'); } catch (e) { }
    return 'zh';
  }
  function theme() {
    try { return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'; } catch (e) { return 'light'; }
  }
  function toast(msg, type) {
    if (!msg) return;
    try { if (window.qqqideQoast && window.qqqideQoast.show) window.qqqideQoast.show(msg, { type: type || 'info', duration: 4000 }); } catch (e) { }
  }
  function pick(o, fb) {
    if (o === null || o === undefined) return fb || '';
    if (typeof o === 'string') return o;
    var l = lang(), base = l.split('-')[0];
    var v = o[l] || o[base] || o.zh || o.en;
    if (v === undefined || v === null) {
      for (var k in o) { if (Object.prototype.hasOwnProperty.call(o, k)) { v = o[k]; break; } }
    }
    return (v === undefined || v === null) ? (fb || '') : String(v);
  }
  function openExternal(url) {
    if (!url) return;
    try {
      if (window.qqqideBridge && window.qqqideBridge.shell && window.qqqideBridge.shell.openExternal) {
        window.qqqideBridge.shell.openExternal(url);
        return;
      }
    } catch (e) { }
    try { window.open(url, '_blank'); } catch (e2) { }
  }
  function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(String(text)); return; }
    } catch (e) { }
    try {
      var ta = document.createElement('textarea');
      ta.value = String(text);
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
    } catch (e2) { }
  }

  // ── 网络（登录态只在这里；SD 窗永远拿不到 token）────────────────────────
  function api(path, method, body) {
    var t = token();
    if (!t) return Promise.resolve(null);
    var i = 0;
    function once() {
      if (i >= API_BASES.length) return Promise.resolve(null);
      var base = API_BASES[i++];
      return fetch(base + path, {
        method: method || 'GET',
        headers: { 'Authorization': 'Bearer ' + t, 'Content-Type': 'application/json' },
        body: (method === 'POST') ? JSON.stringify(body || {}) : undefined,
        cache: 'no-cache'
      }).then(function (r) {
        if (r && r.status >= 500) return once();
        return r ? r.json().catch(function () { return null; }) : null;
      }, function () { return once(); });
    }
    return once();
  }
  function upload(path, fd) {
    var t = token();
    if (!t) return Promise.resolve(null);
    return fetch(API_BASES[0] + path, {
      method: 'POST', headers: { 'Authorization': 'Bearer ' + t }, body: fd
    }).then(function (r) { return r ? r.json().catch(function () { return null; }) : null; }, function () { return null; });
  }

  function available() {
    var s = sdBridge(), a = adBridge();
    return !!(s && typeof s.open === 'function' && typeof s.res === 'function' && a && typeof a.onEvent === 'function');
  }

  function sdRes(rid, result) {
    var s = sdBridge();
    if (!s || typeof s.res !== 'function' || !rid) return;
    try { s.res({ rid: rid, result: result || { ok: false } }); } catch (e) { }
  }

  // ── 会话：start → 开窗 →（窗关闭 → finish）──────────────────────────────

  function newActId() {
    _actSeq = (_actSeq + 1) % 0x100000;
    return 'a' + Date.now().toString(36) + '.' + _actSeq.toString(36) + '.' + Math.floor(Math.random() * 1e6).toString(36);
  }

  function startBody(kind, opts) {
    var o = opts || {}, body = { kind: String(kind || '') };
    if (o.id) body.id = String(o.id);
    if (o.doc) {
      body.doc = {
        url: String(o.doc.url || ''), id: String(o.doc.id || ''),
        w: Number(o.doc.w) || 0, h: Number(o.doc.h) || 0
      };
    }
    return body;
  }

  // 开窗：窗一开就 resolve {ok, winId}；会话记录落进 _wins（rid 回执按 winId 找 sid）
  function openSession(started, rec) {
    return new Promise(function (resolve) {
      var sd = sdBridge();
      if (!sd || typeof sd.open !== 'function') { resolve({ ok: false, unavailable: true }); return; }
      var settled = false;
      function done(r) { if (settled) return; settled = true; resolve(r); }
      _unattached.push({ sid: started.sid });
      Promise.resolve(sd.open({
        url: started.doc.url, id: started.doc.id || '', sid: started.sid, kind: started.kind || '',
        w: started.doc.w || 0, h: started.doc.h || 0, lang: lang(), theme: theme()
      })).then(function (r) {
        release();
        if (!r || !r.ok || !r.winId) {
          done({ ok: false, unavailable: true, error: (r && r.error) || '内容加载失败' });
          return;
        }
        rec.winId = r.winId;
        _wins[r.winId] = rec;
        if (_early[r.winId]) { delete _early[r.winId]; onClosed(r.winId); }
        done({ ok: true, winId: r.winId });
      }, function () { release(); done({ ok: false, unavailable: true, error: '内容加载失败' }); });

      function release() {
        for (var i = 0; i < _unattached.length; i++) {
          if (_unattached[i].sid === started.sid) { _unattached.splice(i, 1); return; }
        }
      }
    });
  }

  function onClosed(winId) {
    var w = _wins[winId];
    if (!w) return;
    delete _wins[winId];
    api('/qqqide/sd/finish', 'POST', { sid: w.sid }).then(function (j) {
      if (!w.resolve) return;
      // 取不到回执（网络 / 服务端错）= 这次交互的结论未知 → unavailable，交调用方回落；
      // 绝不能当「用户拒绝」——那是答了却被判没答。
      if (!j || !j.ok) { w.resolve({ ok: false, unavailable: true, error: (j && j.error) || '网络异常' }); return; }
      w.resolve({ ok: !!j.done, data: j.data || null });
    });
  }

  function startSession(kind, opts) {
    return api('/qqqide/sd/start', 'POST', startBody(kind, opts));
  }

  // run：窗关闭（拿到 finish 回执）才 resolve —— 阻塞式闸门（如年龄申报）用它
  function run(kind, opts) {
    if (!available()) return Promise.resolve({ ok: false, unavailable: true });
    if (!token()) return Promise.resolve({ ok: false, unavailable: true });
    var key = String(kind || '') + ':' + String((opts && opts.id) || '');
    if (_inflight[key]) return _inflight[key];   // 并发同 kind：等同一场，不弹第二扇
    var p = startSession(kind, opts).then(function (j) {
      if (!j || !j.ok || !j.sid) {
        return { ok: false, unavailable: true, error: (j && j.error) || '' };
      }
      if (j.card) return runCardSession(j);        // 主窗卡片（不另开窗口）
      if (!j.doc || !j.doc.url) {
        return { ok: false, unavailable: true, error: (j && j.error) || '' };
      }
      return new Promise(function (resolve) {
        var rec = { sid: j.sid, kind: j.kind || '', winId: 0, resolve: resolve };
        openSession(j, rec).then(function (r) {
          // 窗都开不起来（文档拉不到 / 验签失败）也算 unavailable：让调用方回落其它交互，不把用户卡死
          if (!r.ok) resolve({ ok: false, unavailable: true, error: r.error || '' });
        });
      });
    }, function () { return { ok: false, unavailable: true }; });
    _inflight[key] = p;
    function clear() { delete _inflight[key]; }
    p.then(clear, clear);
    return p;
  }

  // launch：窗一开就 resolve（不等回执）；会话照常收尾
  function launch(kind, opts) {
    if (!available()) return Promise.resolve({ ok: false, unavailable: true });
    if (!token()) return Promise.resolve({ ok: false, unavailable: true });
    return startSession(kind, opts).then(function (j) {
      if (!j || !j.ok || !j.sid) {
        return { ok: false, unavailable: true, error: (j && j.error) || '内容加载失败' };
      }
      if (j.card) {
        return openCardSession(j) ? { ok: true, card: true } : { ok: false, unavailable: true, error: '内容加载失败' };
      }
      if (!j.doc || !j.doc.url) {
        return { ok: false, unavailable: true, error: (j && j.error) || '内容加载失败' };
      }
      var rec = { sid: j.sid, kind: j.kind || '', winId: 0, resolve: null };
      return openSession(j, rec).then(function (r) {
        return r.ok ? { ok: true, winId: r.winId } : { ok: false, unavailable: true, error: r.error || '内容加载失败' };
      });
    }, function () { return { ok: false, unavailable: true, error: '网络异常' }; });
  }

  // 任意签名文档也要会话（否则文档里的 cap('api') 会拿到「会话已失效」）
  function openDoc(doc) {
    if (!doc || !doc.url) return Promise.resolve({ ok: false, error: '缺少文档' });
    return launch('doc', { doc: doc });
  }

  // ── 卡片型会话（主窗卡片，与活动卡片同一渲染器；不开窗口、不占编队）──
  // 卡一关（点「完成」/ Esc / 点遮罩 / 被别的卡片顶掉）→ finish → resolve。
  function openCardSession(started) {
    var q = actDoc();
    if (!q || typeof q.gate !== 'function') return false;
    var rec = { sid: started.sid, kind: started.kind || '', resolve: null, finished: false };
    _cardRun = rec;
    if (!q.gate(started.card, function () { cardClosed(rec); })) { _cardRun = null; return false; }
    return true;
  }

  function runCardSession(started) {
    return new Promise(function (resolve) {
      var q = actDoc();
      if (!q || typeof q.gate !== 'function') { resolve({ ok: false, unavailable: true }); return; }
      var rec = { sid: started.sid, kind: started.kind || '', resolve: resolve, finished: false };
      _cardRun = rec;
      if (!q.gate(started.card, function () { cardClosed(rec); })) {
        _cardRun = null;
        resolve({ ok: false, unavailable: true });
      }
    });
  }

  function cardClosed(rec) {
    if (_cardRun === rec) _cardRun = null;
    if (rec.finished) return;
    rec.finished = true;
    if (!rec.resolve) return;
    api('/qqqide/sd/finish', 'POST', { sid: rec.sid }).then(function (j) {
      if (!j || !j.ok) { rec.resolve({ ok: false, unavailable: true, error: (j && j.error) || '网络异常' }); return; }
      rec.resolve({ ok: !!j.done, data: j.data || null });
    }, function () { rec.resolve({ ok: false, unavailable: true, error: '网络异常' }); });
  }

  // 卡片里的按钮（{k:'sdact', op, data}）→ 服务端 /sd/act；回包可带新卡（服务端换画面）
  function cardAct(act, el) {
    var rec = _cardRun;
    if (!rec) { toast('会话已失效，请重新打开', 'error'); return; }
    var op = String((act && act.op) || '');
    if (!op) return;
    var btn = (el && el.tagName === 'BUTTON') ? el : null;
    var oldText = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; if (act.pend) btn.textContent = pick(act.pend); }
    function restore() { if (btn) { btn.disabled = false; btn.textContent = oldText; } }
    api('/qqqide/sd/act', 'POST', {
      sid: rec.sid, op: op, data: (act && act.data) || {}, act_id: newActId()
    }).then(function (j) {
      restore();
      if (!j) { toast('操作失败，请稍后重试', 'error'); return; }
      if (!j.ok) {
        if (j.retry) { toast(j.error || '正在处理中，请稍后重试', 'info'); return; }
        toast(j.error || '操作失败，请稍后重试', 'error');
        return;
      }
      if (j.toast) toast(pick(j.toast.s), j.toast.type);
      if (Array.isArray(j.cmds)) runCmds(j.cmds);
      var q = actDoc();
      if (j.card && q && q.paint) q.paint(j.card);
      if (j.close && q && q.close) q.close();
    }, function () { restore(); toast('网络异常', 'error'); });
  }

  // ── 文档窗消息 ──────────────────────────────────────────────────────────

  function sidOf(winId) {
    var w = _wins[winId];
    if (w && w.sid) return w.sid;
    if (_unattached.length === 1) return _unattached[0].sid;
    return '';
  }

  // sd-api：文档发 op → 主窗带登录态投 /qqqide/sd/act → 回执原样返回（close 由壳层看 result.close 关窗）
  function onApi(ev) {
    var sid = sidOf(ev.winId);
    if (!sid) { sdRes(ev.rid, { ok: false, error: '会话已失效' }); return; }
    api('/qqqide/sd/act', 'POST', {
      sid: sid, op: String(ev.op || ''), data: ev.data || {}, act_id: newActId()
    }).then(function (j) {
      if (j && j.ok) {
        if (j.toast) toast(pick(j.toast.s), j.toast.type);
        if (Array.isArray(j.cmds)) runCmds(j.cmds);
      }
      sdRes(ev.rid, j || { ok: false, error: '操作失败，请稍后重试' });
    }, function () { sdRes(ev.rid, { ok: false, error: '网络异常' }); });
  }

  // sd-pick：壳层选好文件（字节数组）→ 主窗上传 → 只回 {id,name,size,mime,sha256}
  function onPick(ev) {
    try {
      var raw = ev.bytes;
      var arr = (raw && raw.buffer) ? new Uint8Array(raw.buffer, raw.byteOffset || 0, raw.byteLength || 0) : new Uint8Array(0);
      if (!arr.length) { sdRes(ev.rid, { ok: false, error: '上传失败' }); return; }
      var fd = new FormData();
      fd.append('file', new Blob([arr], { type: String(ev.mime || 'application/octet-stream') }), String(ev.name || 'file'));
      upload('/qqqide/sd/upload', fd).then(function (j) {
        if (j && j.ok) sdRes(ev.rid, { ok: true, id: j.id, name: j.name, size: j.size, mime: j.mime, sha256: j.sha256 });
        else sdRes(ev.rid, { ok: false, error: (j && j.error) || '上传失败' });
      }, function () { sdRes(ev.rid, { ok: false, error: '上传失败' }); });
    } catch (e) { sdRes(ev.rid, { ok: false, error: '上传失败' }); }
  }

  // sd-host：主窗动作
  function onHost(ev) {
    var ok = false;
    try { ok = runHostAct(ev.act); } catch (e) { ok = false; }
    sdRes(ev.rid, { ok: !!ok });
  }

  function actDoc() { try { return window.qqqActDoc || null; } catch (e) { return null; } }
  // AI 面板可能被搬到左右翼（三个 zone 任一）——按 qqqDzSurface 认人，不写死中面板
  var PANEL_ZONES = ['qqq-wing-left', 'qqq-ai-zone', 'qqq-wing-right'];
  function panelWin() {
    var first = null;
    for (var i = 0; i < PANEL_ZONES.length; i++) {
      try {
        var z = document.getElementById(PANEL_ZONES[i]);
        var fr = z ? z.querySelector('iframe') : null;
        var w = fr && fr.contentWindow;
        if (!w) continue;
        if (!first) first = w;
        if (w.qqqDzSurface) return w;
      } catch (e) { /* 跨源 / 已销毁 → 下一个 */ }
    }
    return first;
  }
  function dzCmd(name, a) {
    try {
      var w = panelWin();
      if (w && w.qqqDzSurface && typeof w.qqqDzSurface.cmd === 'function') { w.qqqDzSurface.cmd(String(name), a || {}); return true; }
    } catch (e) { }
    return false;
  }
  function runCmds(list) {
    if (!Array.isArray(list)) return;
    for (var i = 0; i < list.length; i++) { try { runHostAct(list[i]); } catch (e) { } }
  }

  function runHostAct(act) {
    if (!act || typeof act !== 'object') return false;
    var k = String(act.k || '');
    if (k === 'cmds') { runCmds(act.items || act.cmds); return true; }
    if (k === 'slot') { var q = actDoc(); return !!(q && q.slot && q.slot(String(act.id || ''))); }
    if (k === 'notice') {
      var qn = actDoc();
      if (qn && qn.notice) { qn.notice(act.id ? String(act.id) : ''); return true; }
      return false;
    }
    if (k === 'card') {
      var qc = actDoc();
      if (!qc) return false;
      if (act.card && qc.card) { qc.card(act.card, null); return true; }
      if (act.id && qc.slot) return !!qc.slot(String(act.id));
      return false;
    }
    if (k === 'tier') return dzCmd('tier', { v: act.v });
    if (k === 'dline' || k === 'z' || k === 'byok') return dzCmd(k, {});
    if (k === 'cmd') return dzCmd(act.n, act.a || {});
    if (k === 'doc') {
      if (!act.url) return false;
      openDoc({ url: String(act.url), id: String(act.id || '') }).then(function (r) {
        if (!r || !r.ok) toast((r && r.error) || '内容加载失败', 'error');
      }, function () { toast('内容加载失败', 'error'); });
      return true;
    }
    if (k === 'url') {
      var u = String(act.url || '');
      if (!/^https:\/\//i.test(u)) return false;
      openExternal(u);
      return true;
    }
    if (k === 'toast') { toast(pick(act.s), act.type); return true; }
    if (k === 'copy') { copyText(act.text); toast(pick(act.msg) || '已复制', 'success'); return true; }
    if (k === 'login') {
      try { if (window.qqqLogin && window.qqqLogin.login) { window.qqqLogin.login(); return true; } } catch (e) { }
      return false;
    }
    return false;
  }

  function bind() {
    if (_bound) return;
    var ad = adBridge();
    if (!ad || typeof ad.onEvent !== 'function') return;
    _bound = true;
    try {
      ad.onEvent(function (ev) {
        if (!ev || !ev.type) return;
        if (ev.type === 'sd-close') {
          var id = ev.winId;
          if (!id) return;
          if (_wins[id]) onClosed(id); else _early[id] = true;
          return;
        }
        if (ev.type === 'sd-api') { onApi(ev); return; }
        if (ev.type === 'sd-pick') { onPick(ev); return; }
        if (ev.type === 'sd-host') { onHost(ev); return; }
      });
    } catch (e) { _bound = false; }
  }

  // 闸门回包 → kind（唯一解析点；ai-panel/agent-gateway.js 也调它）
  //   {code:"NEED_SD", kind} · {code:"NEED_AGE_DECLARE"} · {need_sd:{kind}}
  function gateKind(json) {
    if (!json || typeof json !== 'object') return '';
    if (json.code === 'NEED_SD') return String(json.kind || '');
    if (json.code === 'NEED_AGE_DECLARE') return 'age';
    if (json.need_sd && typeof json.need_sd === 'object') return String(json.need_sd.kind || '');
    return '';
  }

  // 服务端回包统一入口：闸门 → 自动跑一次会话（阻塞请求的通用闸门）
  function intercept(json) {
    var kind = gateKind(json);
    if (!kind) return null;
    return run(kind);
  }

  bind();
  try {
    if (window.qqqLogin && window.qqqLogin.onStateChange) {
      window.qqqLogin.onStateChange(function () { bind(); });
    }
  } catch (e) { }

  window.qqqSd = { available: available, run: run, launch: launch, openDoc: openDoc, intercept: intercept, gateKind: gateKind, cardAct: cardAct };
})();
