// ci/tests/tray-window-controls.test.js — 「收进托盘」域的接线守卫（静态源级）
//
// 语义（用户定案，禁回潮）：
//   · 标题栏第 4 钮 ● = 收进托盘（唯一入口）；✕ 永远是「真关闭」（托盘不再接管 close）。
//   · 托盘图标按需在场：只有托盘里真有窗口才出现；全部在屏幕上时托盘区零痕迹。
//   · 悬停列表只列「放进托盘的那些窗口」，每行尾有 ×：点行 = 亮窗；点 × = 先亮出来再走同一条关闭确认链。
//   · 没有任何设置项——少一道选择题。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('① 标题栏：● 恒在「最大化」与「关闭」之间（顺序即语义）', () => {
    const html = read('server-app/index.html');
    const iMax = html.indexOf('id="qqq-wc-max"');
    const iTray = html.indexOf('id="qqq-wc-tray"');
    const iClose = html.indexOf('id="qqq-wc-close"');
    assert.ok(iMax > 0 && iClose > 0 && iTray > 0, '三个钮都必须存在');
    assert.ok(iTray > iMax && iClose > iTray, '顺序必须是 最大化 → 收进托盘 → 关闭');
    assert.ok(/data-i18n-title="shell\.window\.toTray"/.test(html), '● 钮必须挂 shell.window.toTray 提示键');
});

test('② 关闭 = 永远是关闭：close 链里不得再出现托盘接管', () => {
    const wm = read('shell/window-manager.ts');
    assert.ok(!/trayHandleClose/.test(wm), 'window-manager 不得再调用 trayHandleClose（✕ 只做真关闭）');
    assert.ok(/promptCloseConfirm\(win\)/.test(wm), 'close 处理器必须走 promptCloseConfirm（唯一关闭请求入口）');
    const tray = read('shell/tray.ts');
    assert.ok(!/export function trayHandleClose/.test(tray), '托盘域不得再导出 close 接管函数');
    assert.ok(!/_enabled/.test(tray), '托盘不得再有开关状态（无设置项 = 无 _enabled 分支）');
});

test('③ 确认框文案分两种：还有别的主窗 = 关闭此窗口；最后一个窗 = 退出', () => {
    const wm = read('shell/window-manager.ts');
    assert.ok(/qqqide:confirm-close',\s*\{\s*last:\s*last\s*\}/.test(wm), '主进程必须把 { last } 随确认请求一起发');
    const shell = read('server-app/core/shell.js');
    assert.ok(/shell\.close\.confirm/.test(shell) && /shell\.close\.ok/.test(shell), '渲染层必须用「关闭此窗口」这套键');
    assert.ok(/shell\.exit\.confirm/.test(shell) && /shell\.exit\.ok/.test(shell), '最后一个窗仍用「退出」这套键');
});

test('④ 收进托盘唯一入口：● → IPC → sendWindowToTray', () => {
    const pre = read('shell/preload.ts');
    assert.ok(/toTray:\s*\(\)\s*=>\s*ipcRenderer\.invoke\('qqqide:window:to-tray'\)/.test(pre), 'preload 必须暴露 toTray');
    assert.ok(/traySupported/.test(pre), 'preload 必须暴露 traySupported（平台门）');
    const ipc = read('shell/ipc-misc.ts');
    assert.ok(/qqqide:window:to-tray/.test(ipc) && /sendWindowToTray\(win\)/.test(ipc), 'IPC 必须直连 sendWindowToTray');
    const tray = read('shell/tray.ts');
    assert.ok(/export function sendWindowToTray/.test(tray), '托盘域必须导出 sendWindowToTray');
    const shell = read('server-app/core/shell.js');
    assert.ok(/bridge\.window\.toTray\(\)/.test(shell), '● 钮必须调 bridge.window.toTray');
    assert.ok(/traySupported/.test(shell), '不支持托盘的平台（mac/linux）必须不渲染该钮');
});

test('⑤ 托盘图标按需在场：在场条件只有「有托盘窗」，与任何开关无关', () => {
    const tray = read('shell/tray.ts');
    const fn = /function _syncPresence\(\)[\s\S]*?\n\}/.exec(tray);
    assert.ok(fn, '必须保留 _syncPresence');
    assert.ok(/const need = _hidden\.size > 0;/.test(fn[0]), '在场条件恒为 _hidden.size > 0（没有窗口在里面就永不显示）');
    assert.ok(!/_enabled/.test(fn[0]), '_syncPresence 不得看开关（开关已删）');
});

test('⑥ 悬停列表只列托盘窗，且每行尾有 ×（点 × = 亮出来 + 同一条关闭确认链）', () => {
    const tray = read('shell/tray.ts');
    const fn = /function _showPopup\(\)[\s\S]*?\n\}/.exec(tray);
    assert.ok(fn, '必须保留 _showPopup');
    assert.ok(/const wins = _trayWindows\(\);/.test(fn[0]), '浮层行集必须来自 _trayWindows()（只列托盘窗）');
    assert.ok(/data-x="/.test(fn[0]), '每行必须有行尾 ×（data-x 行号）');
    assert.ok(/qqqide:tray-popup:kill/.test(tray), '× 必须有独立回执通道（否则会被当成「点了这一行」）');
    const kill = /ipcMain\.on\('qqqide:tray-popup:kill'[\s\S]*?\n    \}\);/.exec(tray);
    assert.ok(kill, 'kill 回执必须注册');
    assert.ok(/revealWindow\(w\)/.test(kill[0]) && /onRequestClose\(w\)/.test(kill[0]),
        '× 必须先亮出来（否则确认框画在看不见的窗上）再走 onRequestClose');
    const pre = read('shell/tray-popup-preload.ts');
    assert.ok(/kill:\s*\(i: number\)/.test(pre), '浮层桥必须暴露 kill');
});

test('⑦ 设置里没有「关闭按钮 = 收进托盘」这一项（少一道选择题）', () => {
    const st = read('server-app/core/settings.js');
    assert.ok(!/window\.closeToTray/.test(st), 'settings.js 不得残留 closeToTray 定义/镜像/写入漏斗');
    // ★ 整项删除必须零残留：删定义却留调用 = 面板 init 直接 ReferenceError（实锤过）
    assert.ok(!/_ctSync|_ctChk|_ctSupported|_ctWrap|_CT_KEY/.test(st),
        'settings.js 不得残留 _ct* 助手/常量（删设置项必须连调用一起拆）');
    const zh = JSON.parse(read('server-app/locales/zh.json'));
    assert.strictEqual(zh.settings.closeToTray, undefined, 'zh.json 不得残留 settings.closeToTray');
    assert.strictEqual(typeof zh.shell.window.toTray, 'string', 'zh.json 必须有 shell.window.toTray');
});

test('⑦b settings.js 无悬空引用（no-undef：被删函数残留的调用必须为零）', () => {
    let eslintBin = '';
    try { eslintBin = require.resolve('eslint/bin/eslint.js'); } catch (_) { return; }   // 无 eslint 时跳过（advisory）
    const { execFileSync } = require('child_process');
    let out = '';
    try {
        out = execFileSync(process.execPath, [
            eslintBin, '--no-eslintrc', '--env', 'browser,es2022',
            '--parser-options', 'ecmaVersion:2022',
            '--rule', '{"no-undef":"error"}', '--format', 'json',
            path.join(ROOT, 'server-app/core/settings.js'),
        ], { cwd: ROOT, encoding: 'utf8' });
    } catch (e) {
        out = (e && e.stdout) ? String(e.stdout) : '';
    }
    let res = [];
    try { res = JSON.parse(out); } catch (_) { return; }                                  // 解析不了 = 跳过
    // 跨文件全局（<script> 载入）：只此一个例外，新增必须在这里显式列名
    const ALLOW = new Set(['EflowCore']);
    const dead = [];
    for (const f of res) {
        for (const m of f.messages || []) {
            const mm = /'([^']+)' is not defined/.exec(m.message || '');
            if (mm && !ALLOW.has(mm[1])) { dead.push(mm[1] + '@' + m.line); }
        }
    }
    assert.deepStrictEqual(dead, [], 'settings.js 存在未定义的标识符引用：' + dead.join(', '));
});

test('⑧ 托盘建不起来 = 当场不藏（亮回 + 如实上屏），禁静默失联', () => {
    const tray = read('shell/tray.ts');
    assert.ok(/function _rollbackHidden\(\)/.test(tray), '必须保留回滚逻辑');
    assert.ok(/qqqide:tray:failed/.test(tray), '回滚必须全窗广播（渲染层如实上屏）');
    assert.ok(/if \(!_trayOk\) \{ return \{ ok: false/.test(tray), 'sendWindowToTray 必须把真实结果回给调用方');
});

test('⑨ 几何落盘与选窗：最小化态取 getNormalBounds；投递优先可见窗', () => {
    const wm = read('shell/window-manager.ts');
    assert.ok(/win\.isMinimized\(\) \? win\.getNormalBounds\(\) : win\.getBounds\(\)/.test(wm),
        '关闭落盘几何必须避开最小化态的 -32000 伪矩形');
    // ★ 快照是另一条写盘路径（退出整组 / 新窗存活快照 / 崩溃快照）——同一条伪矩形规约
    const snap = /function _snapshotOf\(win: BrowserWindow, folder: string\)[\s\S]*?\n\}/.exec(wm);
    assert.ok(snap, '必须保留 _snapshotOf');
    assert.ok(/win\.isMinimized\(\) \? win\.getNormalBounds\(\) : win\.getBounds\(\)/.test(snap[0]),
        '_snapshotOf 必须对最小化（托盘）窗取 getNormalBounds（否则恢复集写入屏幕外坐标）');
    const ph = read('shell/player-host.ts');
    assert.ok(/isWindowHiddenInTray\(w\)/.test(ph), 'pickMainWindow 必须排除托盘窗（对话框不能落在看不见的窗上）');
});

test('⑪ 唤醒唯一入口：任何把托盘窗弄回屏幕的路径都必须走 revealWindow', () => {
    const sq = read('shell/squad-manager.ts');
    assert.ok(/isWindowHiddenInTray\(win\)\)\s*\{\s*return revealWindow\(win\)/.test(sq),
        '编队热键召回托盘窗必须交 revealWindow（禁 broker 侧外部 ShowWindow）');
    const ph = read('shell/player-host.ts');
    const fn = /function _focusMainWindow\(win: BrowserWindow\): void \{[\s\S]*?\n\}/.exec(ph);
    assert.ok(fn, '必须保留 _focusMainWindow');
    assert.ok(/revealWindow\(win\);\s*return;/.test(fn[0]),
        '文件关联/Roam 投递的聚焦对隐窗必须委派 revealWindow（第二套 restore+show 会绕开钳屏/撤 skipTaskbar/解节流/亮后自检）');
});

test('⑫ 无死路径残留：不挂 tooltip / 不用 hide() / 退出意图能放行 close / 唤回谓词唯一', () => {
    const tray = read('shell/tray.ts');
    // Windows 上悬停浮层就是列表本体，其他平台压根不出图标 → tooltip 机器 100% 死代码（建了就渗）
    assert.ok(!/setToolTip|_refreshMenu|_scheduleMenu|main\.tray\.tooltip/.test(tray),
        '托盘不得再有 tooltip 刷新机器（Windows 无 tooltip、非 win32 无图标）');
    // 收进托盘禁用 hide()：外部激活会造出「能看不能点」的假死窗；非 win32 分支已删
    assert.ok(!/\bwin\.hide\(\)/.test(tray), '收进托盘禁用 hide()（非 win32 不提供该功能，不得留分支）');
    assert.ok(/export function isAppQuitting/.test(tray), '退出意图必须可查询（关机/注销要放行 close）');
    assert.ok(/export function hasVisibleMainWindow/.test(tray), '唤回谓词必须有唯一实现（禁各写一份 isVisible+托盘判定）');
    const wm = read('shell/window-manager.ts');
    const close = /win\.on\('close',[\s\S]*?\n    \}\);/.exec(wm);
    assert.ok(close, '必须保留 close 处理器');
    assert.ok(/isAppQuitting\(\)/.test(close[0]), 'close 必须放行退出意图（否则系统关机会被确认框卡住）');
    const main = read('shell/main.ts');
    assert.ok(!/\.some\(\(w\) => !w\.isDestroyed\(\) && w\.isVisible\(\) && !isWindowHiddenInTray\(w\)\)/.test(main),
        '不得再手写唤回谓词（必须调 hasVisibleMainWindow）');
    for (const f of fs.readdirSync(path.join(ROOT, 'server-app/locales'))) {
        if (!f.endsWith('.json')) continue;
        assert.ok(!/"tooltip"\s*:/.test(read('server-app/locales/' + f)), 'locales 不得残留 main.tray.tooltip：' + f);
    }
});

test('⑬ 标题栏三钮定稿：□ 直角 12×9 / ● 5×5 / ✕ 10×9 像素画（禁回字形、禁回描边、禁回圆角）', () => {
    const html = read('server-app/index.html');

    // ✕：像素画（10×9，1×1 块，crispEdges，中心 2px）
    const m = /<button[^>]*id="qqq-wc-close"[^>]*>([\s\S]*?)<\/button>/.exec(html);
    assert.ok(m, '必须能找到关闭钮');
    const inner = m[1];
    assert.ok(/<svg[^>]*class="qqq-wc-cross"/.test(inner), '✕ 必须是矢量 SVG（字形在高对比度模式下无灰度抗锯齿 → 又瘦又硬）');
    assert.ok(!/&#x2715;|✕/.test(inner), '✕ 不得再用字体字形');
    assert.ok(/width="10"\s+height="9"/.test(inner), '✕ 外框必须是 10×9（左右大于上下 1px = 用户定的「横过来」；9 宽中心只能 3px）');
    assert.ok(/shape-rendering="crispEdges"/.test(inner), '✕ 必须 crispEdges（半像素错位会把 1px 块糊成 2px）');
    assert.ok(!/stroke-width/.test(inner), '✕ 禁用描边（粗细由 1×1 像素块决定；描边会把 18 墨迹像素胀成 30+）');
    const crossPath = /<path[^>]*d="([^"]+)"/.exec(inner);
    assert.ok(crossPath, '✕ 必须有 path');
    const tiles = crossPath[1].match(/M\d+ \d+h1v1h-1z/g) || [];
    assert.equal(tiles.length, 18, '✕ 必须是 18 个 1×1 像素块（与旧字形同重量）');
    assert.ok(/M4 4h1v1h-1zM5 4h1v1h-1z/.test(crossPath[1]), '✕ 中心行必须是恰好 2px（M4 4 / M5 4）');

    // □：双尖角（左下 L + 右上 L）实心像素块，**外框恒 12×9**
    const sq = /<svg[^>]*class="qqq-wc-square"[^>]*>([\s\S]*?)<\/svg>/.exec(html);
    assert.ok(sq, '必须能找到最大化钮图形');
    assert.ok(/width="12"\s+height="9"/.test(sq[0]), '外框必须是 12×9（用户：绘制外边框尺寸一模一样）');
    assert.ok(/viewBox="0 0 12 9"/.test(sq[0]), 'viewBox 必须 0 0 12 9');
    assert.ok(/shape-rendering="crispEdges"/.test(sq[0]), '必须 crispEdges（1×1 块不能有半覆盖灰边）');
    assert.ok(!/stroke/.test(sq[1]), '禁用 stroke：实测开放路径的 90° 描边拐角会漏半个像素（灰边），只有实心像素块灰边归零');
    assert.ok(!/rx=/.test(sq[1]), '禁圆角（用户原话：不要圆角矩形）');
    const sqPath = /<path[^>]*d="([^"]+)"/.exec(sq[1]);
    assert.ok(sqPath, '必须有 path');
    assert.equal(sqPath[1].trim(), 'M0 5h1v4h-1zM0 8h6v1h-6zM6 0h6v1h-6zM11 0h1v4h-1z',
        '图形必须是「左下 L + 右上 L」，横臂 6 / 竖臂 4（外框 12×9、18 墨迹像素，与 ✕ 同重量）');
    // 不变量：四根实心条合起来必须撑满 12×9（防止将来改臂长时把外框缩小）
    const bars = [...sqPath[1].matchAll(/M(\d+) (\d+)h(\d+)v(\d+)h-\3z/g)].map((m) => ({
        x: +m[1], y: +m[2], w: +m[3], h: +m[4],
    }));
    assert.equal(bars.length, 4, '必须是 4 根 1px 实心条（左下竖、左下横、右上横、右上竖）');
    assert.ok(bars.every((b) => b.w === 1 || b.h === 1), '每根实心条必须是 1px 粗（不能变胖）');
    assert.equal(Math.min(...bars.map((b) => b.x)), 0, '墨迹左缘必须是 0（外框不缩）');
    assert.equal(Math.min(...bars.map((b) => b.y)), 0, '墨迹上缘必须是 0（外框不缩）');
    assert.equal(Math.max(...bars.map((b) => b.x + b.w)), 12, '墨迹右缘必须是 12（外框 12 宽）');
    assert.equal(Math.max(...bars.map((b) => b.y + b.h)), 9, '墨迹下缘必须是 9（外框 9 高）');
    const hbars = bars.filter((b) => b.h === 1);
    const vbars = bars.filter((b) => b.w === 1);
    assert.equal(hbars.length, 2, '横条必须恰好 2 段（上边只留右侧、下边只留左侧）');
    assert.equal(vbars.length, 2, '竖条必须恰好 2 段（左边只留下侧、右边只留上侧）');
    assert.equal(hbars.filter((b) => b.y === 0).length, 1, '上边只许留一段（右上尖角）');
    assert.equal(hbars.filter((b) => b.y + b.h === 9).length, 1, '下边只许留一段（左下尖角）');
    assert.equal(vbars.filter((b) => b.x === 0).length, 1, '左边只许留一段（左下尖角）');
    assert.equal(vbars.filter((b) => b.x + b.w === 12).length, 1, '右边只许留一段（右上尖角）');

    // ●：5×5
    const dot = /<svg[^>]*class="qqq-wc-dot"[^>]*>/.exec(html);
    assert.ok(dot, '必须能找到托盘点');
    assert.ok(/width="5"\s+height="5"/.test(dot[0]), '● 必须是 5×5（7×7 用户实判太大；6/8 偶数会差半像素）');

    const css = read('server-app/core/shell-base.css');
    const blk = /\.qqq-wc-cross\s*\{([\s\S]*?)\}/.exec(css);
    assert.ok(blk, '必须保留 .qqq-wc-cross 规则');
    assert.ok(/display:\s*block/.test(blk[1]), '.qqq-wc-cross 必须 display:block');
    assert.ok(/margin-top:\s*1px/.test(blk[1]), '✕ 必须 margin-top:1px（flex 居中 30−9=21 → 10.5 落半像素）');

    // ●：落点校正（2026-12-10 定稿 = 比 □ / ✕ 低 1px，用户要求「绘制往下移 1px」）
    const dotBlk = /\.qqq-wc-dot\s*\{([\s\S]*?)\}/.exec(css);
    assert.ok(dotBlk, '必须保留 .qqq-wc-dot 规则');
    assert.ok(/display:\s*block/.test(dotBlk[1]), '.qqq-wc-dot 必须 display:block');
    assert.ok(/margin-top:\s*2px/.test(dotBlk[1]),
        '● 必须 margin-top:2px（= 实测墨迹 y[14..18]；改回 1px = 回到 y[13..17]，与用户定稿不符）');
    assert.ok(!/transform/.test(dotBlk[1]),
        '● 禁再叠 transform：实测 margin-top:2px 与 margin-top:1px+translateY(1px) 逐像素完全相同，多一层是无意义复杂度');
});

test('⑭ 性能：50ms 光标采样不跑窗口巡检；图标矩形空结果也走 TTL 缓存', () => {
    const tray = read('shell/tray.ts');
    const tick = /function _hoverTick\(\)[\s\S]*?\n\}/.exec(tray);
    assert.ok(tick, '必须保留 _hoverTick');
    assert.ok(!/_absorbRestored\(\)/.test(tick[0]), '50ms 采样里不得再塞 _absorbRestored（降频到独立 1s 定时器）');
    assert.ok(/setInterval\(_absorbRestored, ABSORB_POLL_MS\)/.test(tray), '外部还原巡检必须有独立 1s 节拍（show/restore 之外的兜底）');
    const raw = /function _trayRaw\(\)[\s\S]*?\n\}/.exec(tray);
    assert.ok(raw, '必须保留 _trayRaw');
    assert.ok(/if \(now - _rectAt < RECT_TTL_MS\) \{ return _rectCache \|\| _lastRect; \}/.test(raw[0]),
        'getBounds 空结果必须进负缓存（否则取不到矩形时每 50ms 一次 Shell_NotifyIconGetRect）');
});

test('⑩ 渲染进程真卡死时才强拆（活着就继续等用户点）', () => {
    const wm = read('shell/window-manager.ts');
    assert.ok(/function _armCloseHeal\(/.test(wm), '必须有关闭确认失联兜底');
    assert.ok(/function _rendererAlive\(/.test(wm), '强拆前必须探活（活着 = 用户还没点，绝不自作主张关窗）');
    const fn = /function _armCloseHeal\(win: BrowserWindow\): void \{[\s\S]*?\n\}/.exec(wm);
    assert.ok(fn && /if \(alive\) \{/.test(fn[0]), '探活成功必须保留弹框继续等');
});

test('⑮ 弹框一消失就 disarm：取消钮不得把 MouseEvent 当 force（q572 回车关窗事故）', () => {
    const shell = read('server-app/core/shell.js');
    // 取消钮直接挂 hideCloseConfirm = 把 click 的事件对象当 force 传（真值）→ 跳过 closeConfirmDismissed
    // → 主进程 __qqqConfirmArmed 残留 → 之后任意回车（改名输入框）直接关窗
    assert.ok(!/addEventListener\('click',\s*hideCloseConfirm\)/.test(shell),
        '取消钮必须包一层函数：直接挂 hideCloseConfirm 会把 MouseEvent 当 force');
    const fn = /function hideCloseConfirm\(force\) \{[\s\S]*?\n\}/.exec(shell);
    assert.ok(fn, '必须保留 hideCloseConfirm');
    assert.ok(/force === true/.test(fn[0]), 'force 只认真正的 true（事件对象/truthy 一律不算）');
    assert.ok(/closeConfirmDismissed/.test(fn[0]), 'hideCloseConfirm 必须通知主进程解除键盘武装');
    assert.ok(!/if \(!force\) \{[\s\S]*closeConfirmDismissed/.test(fn[0]),
        'disarm 不得藏在 if (!force) 里（force 路径（托盘收起）同样必须解除武装）');
    const wm = read('shell/window-manager.ts');
    assert.ok(/did-start-navigation'[\s\S]*__qqqConfirmArmed = false/.test(wm),
        '外壳文档整页换页（硬刷新/崩溃重载）必须同步解除键盘武装');
});
