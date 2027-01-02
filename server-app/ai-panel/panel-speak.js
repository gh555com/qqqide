// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ════════════════════════════════════════════════════════════════════════════
// panel-speak.js — 朗读（每条消息一枚按钮）
//   用户可见面只有一枚扬声器图标：语种判断 / 引擎与声音包下载 / 选音色 全在壳层做。
//   点击 = 从头读这一条（提问读提问，回复读回复）；再点 = 停。
//   分块合成 + 预取下一块：块与块之间用引擎的 speech_done 事件衔接（不靠计时器）。
// ════════════════════════════════════════════════════════════════════════════

(function () {
    'use strict';
    if (window.qqqSpeak) return;

    // ── 桥 ──
    function _br() {
        try { if (window.parent && window.parent !== window && window.parent.qqqideBridge) return window.parent.qqqideBridge; } catch (_) { }
        try { if (window.qqqideBridge) return window.qqqideBridge; } catch (_) { }
        return null;
    }
    // 朗读音量固定 = 1（不跟设置主音量）；响度靠壳层合成后的归一 + 限幅
    var SPEAK_VOLUME = 1.0;

    // ── 状态 ──
    var S = {
        el: null,        // 正在朗读的消息元素（null = 空闲）
        rest: '',        // 还没合成完的剩余文本
        limit: 60,       // 下一块的字数上限（按实测速度调）
        token: 0,        // 每次开始/停止自增；异步回调对不上号即作废
        speed: 1,
        prefetch: null,  // { p, chunk, rest }
        waiters: {},     // seq → resolve(speech_done)
        seq: 0,
        bound: false,
        loadBtn: null,
        loadPct: 0,
    };

    (function _loadSpeed() {
        try {
            var v = parseFloat(localStorage.getItem('qqq.speak.rate') || '');
            if (isFinite(v) && v >= 0.5 && v <= 3) S.speed = v;
        } catch (_) { }
    })();

    // ── 文本净化 ──
    function _mdToSpeech(md) {
        var t = String(md || '');
        t = t.replace(/```[\s\S]*?```/g, '\n');                     // 围栏代码块不念
        t = t.replace(/`([^`]*)`/g, '$1');
        t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, '');
        t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
        t = t.replace(/<\/?[a-zA-Z][^>]*>/g, '');
        t = t.replace(/^\s{0,3}#{1,6}\s*/gm, '');
        t = t.replace(/^\s{0,3}>\s?/gm, '');
        t = t.replace(/^\s*[-*+]\s+/gm, '');
        t = t.replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, '');
        t = t.replace(/\|/g, '，');
        t = t.replace(/\*\*|__|~~/g, '');
        t = t.replace(/(^|\s)\*(\S[^*]*)\*/g, '$1$2');
        t = t.replace(/^\s*(-{3,}|\*{3,})\s*$/gm, '');
        t = t.replace(/\s+/g, ' ');
        return t.trim();
    }

    function _speechTextFromUserEl(el) {
        try {
            var clone = el.cloneNode(true);
            var junk = clone.querySelectorAll('.msg-user-copy,.msg-user-speak');
            for (var i = 0; i < junk.length; i++) junk[i].parentNode.removeChild(junk[i]);
            return (clone.textContent || '').replace(/\s+/g, ' ').trim();
        } catch (_) { return ''; }
    }

    function _speechTextFromAiEl(el) {
        var md = el && el._rawMarkdown ? String(el._rawMarkdown) : '';
        if (md) {
            var t = _mdToSpeech(md);
            if (t) return t;
        }
        try {
            var host = el._contentWrap || el;
            var clone = host.cloneNode(true);
            var junk = clone.querySelectorAll('.msg-ai-acts,.msg-ai-clock,.ai-acts-row,.ai-az-row,.ai-gen-mark,.msg-user-copy,.msg-user-speak,.msg-ai-speak');
            for (var i = 0; i < junk.length; i++) junk[i].parentNode.removeChild(junk[i]);
            return (clone.textContent || '').replace(/\s+/g, ' ').trim();
        } catch (_) { return ''; }
    }

    // ── 语种提示（只当壳层 langRuns 判不出时的兵底：纯数字/标点、拉丁短句）→ 用户界面语言 ──
    function _uiLang() {
        try {
            var pw = window.parent && window.parent !== window ? window.parent : null;
            if (pw && pw.i18n && typeof pw.i18n.getLang === 'function') return String(pw.i18n.getLang() || '');
        } catch (_) { }
        try {
            var p2 = window.parent && window.parent.document;
            if (p2 && p2.documentElement && p2.documentElement.lang) return String(p2.documentElement.lang);
        } catch (_) { }
        return '';
    }

    // ── 分块：首块 ≤60 字（尽快出声）；其后每块字数按**实测合成速度**自适应 ──
    // 预取只提前一块 → 下一块的合成必须能塞进当前这块的播放时长，否则块间就是一段真静默。
    // 墙钟 wall / 音频 dur → 下一块 ≤ 本块字数 × dur/wall（过原点的线性近似偏保守）。
    var FIRST_MAX = 60, MAX_CHARS = 240, MIN_CHARS = 20;

    function _cutAt(s, limit) {
        var hi = Math.min(limit, s.length);
        var lo = Math.max(1, Math.floor(limit * 0.5));
        var i, c;
        for (i = hi; i > lo; i--) {
            c = s.charAt(i - 1);
            if ('。！？；!?;'.indexOf(c) >= 0) return i;
            if (c === '.' && (i >= s.length || /\s/.test(s.charAt(i)))) return i;
        }
        for (i = hi; i > lo; i--) {
            c = s.charAt(i - 1);
            if (c === '，' || c === ',' || c === '、' || c === ' ') return i;
        }
        return hi;
    }

    function _takeChunk(rest, limit) {
        var s = String(rest || '').replace(/^\s+/, '');
        if (!s) return null;
        if (s.length <= limit) return { chunk: s.replace(/\s+$/, ''), rest: '' };
        var cut = _cutAt(s, limit);
        return { chunk: s.slice(0, cut).replace(/\s+$/, ''), rest: s.slice(cut).replace(/^\s+/, '') };
    }

    function _nextLimit(chars, durMs, wallMs) {
        if (!(chars > 0) || !(durMs > 0) || !(wallMs > 0)) return MAX_CHARS;
        if (wallMs / durMs >= 0.9) return MAX_CHARS;   // 追不上实时：块开大（少起进程），停顿不可避免
        var f = durMs / wallMs * 0.9;                  // 0.9 = 吸拖调度/网络抖动
        return Math.max(MIN_CHARS, Math.min(MAX_CHARS, Math.round(chars * f)));
    }

    // ── 按钮 ──
    function _titleText() {
        return typeof _i === 'function' ? _i('qqq.say.read', '朗读') : '朗读';
    }

    function _mkBtn(cls) {
        var btn = document.createElement('span');
        btn.className = cls;
        btn.innerHTML = '<span class="qqi qqi-act-speak"></span>';
        btn.title = _titleText();
        btn.setAttribute('data-i18n-title', 'qqq.say.read');
        btn.onclick = function (e) { e.stopPropagation(); _onClick(btn); };
        return btn;
    }

    function _btnOf(el) { return el && el.querySelector ? el.querySelector('.msg-user-speak,.msg-ai-speak') : null; }

    function _markOn(el, on) {
        var b = _btnOf(el);
        if (!b) return;
        b.classList.toggle('sp-on', !!on);
        var q = b.firstChild;
        if (q && q.classList) {
            q.classList.toggle('qqi-act-speak', !on);
            q.classList.toggle('qqi-act-speak-on', !!on);
        }
        if (!on) { b.classList.remove('sp-load'); b.title = _titleText(); b.style.removeProperty('--sp-p'); }
    }

    function _markLoad(btn, on) {
        if (!btn) return;
        btn.classList.toggle('sp-load', !!on);
        if (!on) { btn.title = _titleText(); btn.style.removeProperty('--sp-p'); }
    }

    // ── 语速条（只在朗读进行中露出） ──
    var _bar = null;
    function _barEl() {
        if (_bar) return _bar;
        _bar = document.createElement('div');
        _bar.id = 'speak-bar';
        _bar.innerHTML =
            '<button type="button" data-k="down" title="-">\u2212</button>' +
            '<span class="sp-rate" data-k="rate"></span>' +
            '<button type="button" data-k="up" title="+">+</button>' +
            '<button type="button" data-k="stop" title="\u505c\u6b62">\u25a0</button>' +
            '<span class="sp-msg"></span>';
        _bar.addEventListener('click', function (e) {
            var t = e.target && e.target.closest ? e.target.closest('[data-k]') : null;
            if (!t) return;
            var k = t.getAttribute('data-k');
            if (k === 'down') _setSpeed(S.speed - 0.1);
            else if (k === 'up') _setSpeed(S.speed + 0.1);
            else if (k === 'rate') _setSpeed(1);
            else if (k === 'stop') _stop();
        });
        document.body.appendChild(_bar);
        return _bar;
    }

    function _setSpeed(v) {
        v = Math.round(Math.max(0.5, Math.min(3, v)) * 10) / 10;
        if (v === S.speed) return;
        S.speed = v;
        S.prefetch = null;   // 下一块起用新语速（已合成好的那一块照常播完）
        try { localStorage.setItem('qqq.speak.rate', String(v)); } catch (_) { }
        var r = _bar && _bar.querySelector('.sp-rate');
        if (r) r.textContent = v.toFixed(1) + '\u00d7';
    }

    function _barShow(on) {
        var b = _barEl();
        b.classList.toggle('show', !!on);
        if (on) {
            var r = b.querySelector('.sp-rate');
            if (r) r.textContent = S.speed.toFixed(1) + '\u00d7';
            var m = b.querySelector('.sp-msg');
            if (m) { m.textContent = ''; m.classList.remove('err'); }
            _barTimer && clearTimeout(_barTimer);
        }
    }

    var _barTimer = null;
    function _notice(msg, isErr) {
        var b = _barEl();
        b.classList.add('show');
        var m = b.querySelector('.sp-msg');
        if (m) { m.textContent = msg || ''; m.classList.toggle('err', !!isErr); }
        _barTimer && clearTimeout(_barTimer);
        _barTimer = setTimeout(function () {
            if (!S.el) b.classList.remove('show');
            if (m) m.textContent = '';
        }, 5000);
    }

    // ── 与壳层通信 ──
    function _bind() {
        if (S.bound) return;
        var br = _br();
        if (!br) return;
        S.bound = true;
        try {
            if (br.audio && br.audio.onEvent) {
                br.audio.onEvent(function (evt) {
                    if (!evt) return;
                    if (evt.event === 'speech_done') {
                        var r = S.waiters[evt.seq];
                        if (r) { delete S.waiters[evt.seq]; try { r({ ok: true }); } catch (_) { } }
                    } else if (evt.event === 'speech_error') {
                        var f = S.waiters[evt.seq];
                        if (f) { delete S.waiters[evt.seq]; try { f({ ok: false, error: evt.error || 'audio_error' }); } catch (_) { } }
                    }
                });
            }
        } catch (_) { }
        try {
            if (br.tts && br.tts.onEvent) {
                br.tts.onEvent(function (evt) {
                    if (!evt || evt.type !== 'progress') return;
                    if (evt.bg) return;   // 后台静默升级不占按钮与条子
                    S.loadPct = evt.total ? Math.min(100, Math.round(evt.got / evt.total * 100)) : 0;
                    if (S.loadBtn) {
                        S.loadBtn.style.setProperty('--sp-p', S.loadPct + '%');
                        S.loadBtn.title = '\u6b63\u5728\u51c6\u5907\u8bed\u97f3 ' + S.loadPct + '%';
                    }
                    if (evt.phase === 'voice') _notice('\u6b63\u5728\u51c6\u5907\u8bed\u97f3 ' + S.loadPct + '%', false);
                });
            }
        } catch (_) { }
    }

    async function _synthChunk(text, btn) {
        var br = _br();
        if (!br || !br.tts) return { ok: false, code: 'no_bridge' };
        var hint = _uiLang();
        var res = await br.tts.synth({ text: text, lang: hint, speed: S.speed });
        if (res && res.ok) return res;
        if (res && (res.code === 'need_voice' || res.code === 'need_engine')) {
            S.loadBtn = btn;
            if (btn) btn.classList.add('sp-load');
            try {
                // 按整段文字备包（中英混排 → 两个声音包都备）
                var prep = await br.tts.prepare({ text: text, lang: hint });
                if (!prep || !prep.ok) {
                    if (prep && prep.code === 'unsupported_lang') return { ok: false, code: 'unsupported_lang', lang: prep.lang };
                    return { ok: false, code: 'prepare_failed', detail: prep && prep.error };
                }
                var r2 = await br.tts.synth({ text: text, lang: hint, speed: S.speed });
                if (r2 && r2.ok) r2._dl = true;   // 含下载的墙钟不代表合成速度，不据此调速
                return r2;
            } finally {
                if (btn) btn.classList.remove('sp-load');
                S.loadBtn = null;
            }
        }
        return res || { ok: false, code: 'unknown' };
    }

    var _ERR_TEXT = {
        unsupported_lang: '\u6682\u65f6\u4e0d\u652f\u6301\u8fd9\u79cd\u8bed\u8a00',
        prepare_failed: '\u8bed\u97f3\u8d44\u6e90\u4e0b\u8f7d\u5931\u8d25\uff0c\u8bf7\u7a0d\u540e\u518d\u8bd5',
        synth_failed: '\u8bed\u97f3\u5408\u6210\u5931\u8d25\uff0c\u8bf7\u7a0d\u540e\u518d\u8bd5',
        no_bridge: '\u5f53\u524d\u73af\u5883\u4e0d\u652f\u6301\u6717\u8bfb',
    };

    // 合成一块 + 记墙钟（合成速度是分块大小的依据）
    function _timedSynth(chunk, btn) {
        var t0 = Date.now();
        return Promise.resolve()
            .then(function () { return _synthChunk(chunk, btn); })
            .then(function (r) { return { res: r, wall: Date.now() - t0 }; },
                function (e) { return { res: { ok: false, code: 'exception', error: String((e && e.message) || e) }, wall: Date.now() - t0 }; });
    }

    // ── 主流程 ──
    async function _run(tok) {
        while (tok === S.token) {
            var chunk, rest, out;
            if (S.prefetch) {
                var pf = S.prefetch;
                S.prefetch = null;
                chunk = pf.chunk;
                rest = pf.rest;
                out = await pf.p;
            } else {
                var tk = _takeChunk(S.rest, S.limit);
                if (!tk) break;
                chunk = tk.chunk;
                rest = tk.rest;
                out = await _timedSynth(chunk, _btnOf(S.el));
            }
            if (tok !== S.token) return;
            var res = out && out.res;
            if (!res || !res.ok) {
                _fail(_ERR_TEXT[res && res.code] || ('\u6717\u8bfb\u5931\u8d25\uff1a' + ((res && (res.error || res.code)) || 'unknown')));
                return;
            }
            S.rest = rest || '';
            if (S.rest && !res._dl) S.limit = _nextLimit(chunk.length, res.durMs, out.wall);
            if (S.rest) {
                var nx = _takeChunk(S.rest, S.limit);
                if (nx && nx.chunk) {
                    S.prefetch = { chunk: nx.chunk, rest: nx.rest, p: _timedSynth(nx.chunk, _btnOf(S.el)) };
                    try { S.prefetch.p.catch(function () { }); } catch (_) { }
                }
            }
            var seq = ++S.seq;
            var wait = new Promise(function (resolve) {
                S.waiters[seq] = resolve;
                setTimeout(function () {
                    var r = S.waiters[seq];
                    if (r) { delete S.waiters[seq]; try { r({ ok: false, error: 'no_audio' }); } catch (_) { } }
                }, (res.durMs || 0) + 6000);
            });
            var inv;
            try {
                inv = await _br().audio.invoke('speak', { path: res.wav, volume: SPEAK_VOLUME, seq: seq });
            } catch (e) {
                delete S.waiters[seq];
                _fail('\u64ad\u653e\u5931\u8d25\uff1a' + String((e && e.message) || e));
                return;
            }
            if (inv && inv.ok === false) {
                delete S.waiters[seq];
                _fail('\u64ad\u653e\u5931\u8d25\uff1a' + String(inv.error || 'unknown'));
                return;
            }
            var end = await wait;
            if (tok !== S.token) return;
            if (end && end.ok === false) {
                _fail(end.error === 'no_audio'
                    ? '\u6ca1\u6709\u58f0\u97f3\u8f93\u51fa\uff08\u97f3\u9891\u8bbe\u5907\u4e0d\u53ef\u7528\uff09'
                    : ('\u64ad\u653e\u5931\u8d25\uff1a' + end.error));
                return;
            }
        }
        if (tok === S.token) _finish();
    }

    function _start(el, text) {
        _bind();
        if (!String(text || '').trim()) return;
        S.token++;
        S.el = el;
        S.rest = String(text);
        S.limit = FIRST_MAX;
        S.prefetch = null;
        S.waiters = {};
        _markOn(el, true);
        _barShow(true);
        _run(S.token);
    }

    function _finish() {
        var el = S.el;
        S.token++;
        S.el = null;
        S.rest = '';
        S.prefetch = null;
        S.waiters = {};
        if (el) _markOn(el, false);
        _barShow(false);
    }

    // 失败终态：按钮复位 + 条子上留话（静默失败 = 事故，必须上屏）
    function _fail(msg) {
        var el = S.el;
        S.token++;
        S.el = null;
        S.rest = '';
        S.prefetch = null;
        S.waiters = {};
        if (el) _markOn(el, false);
        _notice(msg, true);
    }

    function _stop() {
        if (!S.el) { _barShow(false); return; }
        var el = S.el;
        S.token++;
        S.el = null;
        S.rest = '';
        S.prefetch = null;
        S.waiters = {};
        _markOn(el, false);
        _barShow(false);
        try { var br = _br(); if (br && br.audio) br.audio.invoke('speak_stop', {}); } catch (_) { }
    }

    function _onClick(btn) {
        var el = btn.closest ? btn.closest('.msg') : null;
        if (!el) return;
        if (S.el === el) { _stop(); return; }
        var text = el.classList.contains('msg-user') ? _speechTextFromUserEl(el) : _speechTextFromAiEl(el);
        if (!text) return;
        _start(el, text);
    }

    // ── 对外挂载点（panel-render.js 调用） ──
    window._addSpeakBtnToUserMsg = function (el) {
        try {
            if (el.querySelector(':scope > .msg-user-speak')) return;
            var btn = _mkBtn('msg-user-speak');
            var copy = el.querySelector(':scope > .msg-user-copy');
            if (copy && copy.parentNode) copy.parentNode.insertBefore(btn, copy.nextSibling);
            else if (el.firstChild) el.insertBefore(btn, el.firstChild);
            else el.appendChild(btn);
        } catch (_) { }
    };

    window._mkAiSpeakBtn = function (el) {
        var btn = _mkBtn('msg-ai-speak');
        return btn;
    };

    window.qqqSpeak = {
        toggle: function (el) { var b = _btnOf(el); if (b) _onClick(b); },
        stop: _stop,
        speed: function (v) { if (v === undefined) return S.speed; _setSpeed(v); },
        _takeChunk: _takeChunk,
        _nextLimit: _nextLimit,
        _uiLang: _uiLang,
    };
})();
