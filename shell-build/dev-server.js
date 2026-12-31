// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// dev-server.js - local static server for server-app/
//
//   serves:  http://127.0.0.1:8080/qqqide/...    -> ../server-app/...
//   health:  http://127.0.0.1:8080/qqqide/health -> 200 "ok"
//
// Designed so that the electron shell's DEFAULT_REMOTE_URL
// (http://127.0.0.1:8080/qqqide/) works without any config edit.
//
// Usage:
//   node shell-build/dev-server.js              (port 8080)
//   node shell-build/dev-server.js --port=9090
//   PORT=9090 node shell-build/dev-server.js
// ============================================================================

const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');
const cp = require('child_process');

const args = process.argv.slice(2);
const getArg = name => {
    const a = args.find(s => s.startsWith('--' + name + '='));
    return a ? a.slice(name.length + 3) : null;
};

const PORT = parseInt(getArg('port') || process.env.PORT || '8080', 10);
const HOST = getArg('host') || process.env.HOST || '127.0.0.1';
const ROOT = path.resolve(__dirname, '..', 'server-app');
const SHELL_OUT = path.resolve(__dirname, '..', 'shell-out');
const MOUNT = '/qqqide';

// ── dev-only: 状态区活动 UI 现场预览（改 Go 后刷新即可见，不用部署）──────────
// 开发态客户端（core/activity-strip.js 的 _dev 判定）走同源 /api/qqqide/activity；
// 这里拿 gaea 仓库的 Go 源码现场拼 UI：go run ./cmd/uipreview → PreviewActivityUI（不连库）。
// 生产包不含本文件（package.json build.files 无 shell-build/），线上零影响。
const GAEA_DIR = process.env.QQQ_GAEA_DIR || path.resolve(__dirname, '..', '..', 'gaea');
const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8' };
const ACTIVITY_NOOP = JSON.stringify({ ok: true, ui: { toast: {
    s: { zh: '开发预览：动作接口不生效', en: 'Dev preview: actions do not apply' }, type: 'info' } } });

let _goExe = '';
function findGoExe() {
    if (_goExe) { return _goExe; }
    const cands = [process.env.QQQ_GO_EXE, 'E:/s/d/go/bin/go.exe', 'C:/Program Files/Go/bin/go.exe', '/usr/local/go/bin/go'];
    for (const c of cands) {
        try { if (c && fs.existsSync(c)) { _goExe = c; return _goExe; } } catch (_) { }
    }
    _goExe = 'go';   // PATH 兜底；找不到由 execFile 回调如实报错
    return _goExe;
}

// gaea 源码指纹 = internal/ 与 cmd/uipreview/ 下 .go 的最大 mtime（变了才重跑 go run）
let _goStamp = { at: 0, max: 0 };
function gaeaGoStamp() {
    if (Date.now() - _goStamp.at < 1500) { return _goStamp.max; }
    let max = 0;
    const walk = (dir) => {
        let ents;
        try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
        for (const e of ents) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) { if (e.name[0] !== '.' && e.name !== 'node_modules') { walk(p); } }
            else if (e.name.endsWith('.go')) {
                try { const m = fs.statSync(p).mtimeMs; if (m > max) { max = m; } } catch (_) { }
            }
        }
    };
    walk(path.join(GAEA_DIR, 'internal'));
    walk(path.join(GAEA_DIR, 'cmd', 'uipreview'));
    _goStamp = { at: Date.now(), max: max };
    return max;
}

const _actPreview = { key: '', body: '' };
function activityPreview(q, res) {
    const lang = String(q.lang || 'zh').slice(0, 16);
    const tz = parseInt(q.tz, 10) || 480;
    const scenario = String(q.scenario || process.env.QQQ_ACT_SCENARIO || 'reached').slice(0, 16);
    const key = [gaeaGoStamp(), lang, tz, scenario].join('|');
    if (_actPreview.key === key) { return send(res, 200, JSON_HEADERS, _actPreview.body); }
    if (!fs.existsSync(path.join(GAEA_DIR, 'cmd', 'uipreview', 'main.go'))) {
        console.error('[dev][activity] 找不到 ' + path.join(GAEA_DIR, 'cmd', 'uipreview') + '（设 QQQ_GAEA_DIR 指向 gaea 仓库）');
        return send(res, 200, JSON_HEADERS, JSON.stringify({ ok: false, error: 'gaea repo not found' }));
    }
    cp.execFile(findGoExe(), ['run', './cmd/uipreview', '-lang', lang, '-scenario', scenario, '-tz', String(tz)],
        { cwd: GAEA_DIR, timeout: 120000, maxBuffer: 16 << 20, windowsHide: true, encoding: 'utf8' },
        (err, stdout, stderr) => {
            if (err) {
                console.error('[dev][activity] go run 失败: ' + String((stderr || err.message || err) || '').slice(0, 500));
                return send(res, 200, JSON_HEADERS, JSON.stringify({ ok: false, error: 'uipreview failed' }));
            }
            const body = String(stdout || '').trim();
            _actPreview.key = key;
            _actPreview.body = body;
            send(res, 200, JSON_HEADERS, body);
        });
}

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
    '.map': 'application/json; charset=utf-8',
    '.wasm': 'application/wasm',
    '.txt': 'text/plain; charset=utf-8',
};

function send(res, status, headers, body) {
    res.writeHead(status, {
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        'Pragma': 'no-cache',
        ...headers,
    });
    if (body) { res.end(body); } else { res.end(); }
}

function serveFile(res, filePath, onNotFound) {
    fs.stat(filePath, (err, st) => {
        if (err || !st.isFile()) {
            if (onNotFound) { onNotFound(); return; }
            return send(res, 404, { 'Content-Type': 'text/plain' }, 'not found: ' + filePath);
        }
        const ext = path.extname(filePath).toLowerCase();
        const type = MIME[ext] || 'application/octet-stream';
        res.writeHead(200, {
            'Content-Type': type,
            'Content-Length': st.size,
            'Cache-Control': 'no-store, no-cache, must-revalidate',
            'Last-Modified': st.mtime.toUTCString(),
        });
        fs.createReadStream(filePath).pipe(res);
    });
}

const server = http.createServer((req, res) => {
    const parsed = url.parse(req.url);
    const reqPath = decodeURIComponent(parsed.pathname || '/');

    // Logging
    console.log(`[dev] ${req.method} ${reqPath}`);

    // dev-only: 活动条预览（GET 用本地 Go 源码拼 UI；动作接口只回一条提示 toast，不生效）
    if (reqPath === '/api/qqqide/activity') {
        if (req.method === 'GET') { return activityPreview(url.parse(req.url, true).query, res); }
        return send(res, 200, JSON_HEADERS, ACTIVITY_NOOP);
    }
    if (reqPath === '/api/qqqide/activity/act') {
        return send(res, 200, JSON_HEADERS, ACTIVITY_NOOP);
    }

    // Mount root: redirect / to /qqqide/
    if (reqPath === '/' || reqPath === '') {
        return send(res, 302, { Location: MOUNT + '/' });
    }

    // Redirect /qqqide (no trailing slash) → /qqqide/ so relative URLs resolve correctly
    if (reqPath === MOUNT) {
        return send(res, 301, { Location: MOUNT + '/' });
    }

    // Health endpoint (consumed by shell main.ts healthCheck())
    if (reqPath === MOUNT + '/health' || reqPath === MOUNT + '/health/') {
        return send(res, 200, { 'Content-Type': 'text/plain; charset=utf-8' }, 'ok');
    }

    // Mount handling
    if (!reqPath.startsWith(MOUNT)) {
        return send(res, 404, { 'Content-Type': 'text/plain' }, 'unknown mount: ' + reqPath);
    }
    let rel = reqPath.slice(MOUNT.length);
    if (rel === '' || rel === '/') { rel = '/index.html'; }

    // Directory-style request -> index.html
    if (rel.endsWith('/')) { rel += 'index.html'; }

    // Path traversal guard
    const resolved = path.normalize(path.join(ROOT, rel));
    if (!resolved.startsWith(ROOT)) {
        return send(res, 403, { 'Content-Type': 'text/plain' }, 'forbidden');
    }

    serveFile(res, resolved, function() {
      // Fallback: .map files may live in shell-out/ (e.g. preload.js.map)
      if (rel.endsWith('.map')) {
        var fallback = path.normalize(path.join(SHELL_OUT, rel));
        if (fallback.startsWith(SHELL_OUT)) {
          serveFile(res, fallback);
          return;
        }
      }
      send(res, 404, { 'Content-Type': 'text/plain' }, 'not found');
    });
});

server.on('error', err => {
    if (err.code === 'EADDRINUSE') {
        console.error(`[dev] port ${PORT} busy. set --port=NNN or kill the holder.`);
    } else {
        console.error('[dev] server error:', err);
    }
    process.exit(1);
});

server.listen(PORT, HOST, () => {
    console.log('============================================================');
    console.log(`[dev] serving ${ROOT}`);
    console.log(`[dev] http://${HOST}:${PORT}${MOUNT}/`);
    console.log(`[dev] health: http://${HOST}:${PORT}${MOUNT}/health`);
    console.log('[dev] edit server-app/* and refresh the window (Ctrl+R).');
    console.log('[dev] activity preview: /api/qqqide/activity → go run ./cmd/uipreview in ' + GAEA_DIR);
    console.log('============================================================');
});
