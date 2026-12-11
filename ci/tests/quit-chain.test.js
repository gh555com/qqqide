// ci/tests/quit-chain.test.js — 退出链（before-quit 清理链）结构守卫
//
// 为什么要这组守卫（2026-12-10 事故，有日志实证）：
//   退出发起者有两个 —— 托盘的 _afterLastMainClosed()（最后一个主窗 closed 时）
//   与 Electron 的 window-all-closed。旧实现用 `_flushedOnce` 让**第二次** before-quit
//   直接 return（不 preventDefault）→ 进程在链中的某个 await 上被当场杀掉：
//     · 12-09 15:57 起，用 ✕ 关最后一窗的每次退出，日志里只剩 `[window-all-closed] FIRED`，
//       `[shutdown] saved N open window(s)` 与 `[auto-version]` 一次都没再出现；
//     · 12-09 14:54 及更早（由 quitAllApp 发起、无第二发起者）两者都在。
//   用户可见症状 = 「按一遍 Q，版本号不再递增」。
// 定式（禁回潮）：
//   ① 链在跑时任何再次 before-quit 都必须 preventDefault —— 清理链结构上不可被截断；
//   ② 版本递增必须在链首（任何 await 之前），否则一旦被打断就静默丢失；
//   ③ 链挂住必须有看门狗强退 + 如实日志（禁静默卡死）；
//   ④ 能走到 will-quit = 链没跑完 = bug，必须留痕。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const shutdownSrc = () => read('shell/shutdown.ts');

// 去掉行注释：注释里会出现 `await` 这类词，扫描前必须清掉，否则判据会误报
const stripComments = (s) => s.replace(/\/\/[^\n]*/g, '');

// 取出 before-quit 处理器体（从 app.on('before-quit' 到对应的 `});`），已去注释
function beforeQuitBody(src) {
    const i = src.indexOf("app.on('before-quit'");
    assert.ok(i > 0, "shutdown.ts 必须有 before-quit 处理器");
    const rest = src.slice(i);
    const end = rest.indexOf('\n    });');
    assert.ok(end > 0, 'before-quit 处理器必须能被解析出来');
    return stripComments(rest.slice(0, end));
}

test('① 退出链不可被第二个发起者截断（禁回 _flushedOnce 语义）', () => {
    const body = beforeQuitBody(shutdownSrc());
    assert.ok(!/_flushedOnce\s*=\s*true/.test(body), '禁回 _flushedOnce：它让第二次 quit 放行 → 截断清理链');
    assert.ok(/if \(_chainState === 'running'\) \{ return; \}/.test(body),
        "链在跑时必须 `if (_chainState === 'running') { return; }`（此时已先 preventDefault）");
    const iPrevent = body.indexOf('event.preventDefault()');
    const iRunning = body.indexOf("if (_chainState === 'running')");
    assert.ok(iPrevent > 0 && iRunning > iPrevent,
        '顺序铁律：先 preventDefault，再判 running —— 反了就等于放行第二次 quit');
});

test('② 版本递增在链首：任何 await 之前（否则链被截断就静默丢失）', () => {
    const body = beforeQuitBody(shutdownSrc());
    const iBump = body.indexOf('autoIncrementVersion(portableRoot)');
    assert.ok(iBump > 0, 'before-quit 必须调用 autoIncrementVersion');
    const iAwait = body.indexOf('await ');
    assert.ok(iAwait < 0 || iBump < iAwait,
        'autoIncrementVersion 必须排在第一个 await 之前（这是 2026-12-10 事故的定式）');
    // 全文件只许一处调用：双调 = 一次退出跳两级版本
    const all = shutdownSrc().match(/autoIncrementVersion\(portableRoot\)/g) || [];
    assert.equal(all.length, 1, 'autoIncrementVersion 只许调用一次（禁在链尾再补一次）');
});

test('③ 链挂住也必须退：看门狗 + 步骤名（禁静默卡死）', () => {
    const src = shutdownSrc();
    assert.ok(/const CHAIN_TIMEOUT_MS = \d+;/.test(src), '必须有 CHAIN_TIMEOUT_MS（链超时强退）');
    assert.ok(/_chainStep = '0:auto-version'/.test(src), '链首步骤必须有名字（看门狗日志要能指认卡在哪）');
    assert.ok(/'7:final-flush'/.test(src), '链尾步骤必须有名字');
    const wd = /setTimeout\(\(\) => \{[\s\S]*?CHAIN_TIMEOUT_MS\)/.exec(src);
    assert.ok(wd && /app\.exit\(0\)/.test(wd[0]), '看门狗到点必须真的强退（app.exit(0)）');
    assert.ok(/graceful chain TIMEOUT at step/.test(src), '看门狗必须如实上屏（禁静默）');
});

test('④ will-quit 绊线：链没跑完必须留痕（禁静默）', () => {
    const src = shutdownSrc();
    assert.ok(/app\.on\('will-quit'/.test(src), '必须有 will-quit 绊线');
    assert.ok(/_chainState !== 'done'/.test(src), '绊线判据 = chainState 不是 done');
    assert.ok(/\[shutdown\] will-quit with chain=/.test(src), '绊线必须打印链状态与步骤');
    assert.ok(/\[shutdown\] graceful chain complete in/.test(src), '链正常收尾必须有完成日志（含耗时）');
});

test('⑤ 两个发起者都保留：托盘 last-main-closed 与 window-all-closed（靠状态机收口，不靠谁先谁赢）', () => {
    const tray = read('shell/tray.ts');
    assert.ok(/_afterLastMainClosed/.test(tray), '托盘必须保留 last-main-closed 发起（否则浮层窗会把退出拦住）');
    const src = shutdownSrc();
    assert.ok(/app\.on\('window-all-closed'/.test(src), 'window-all-closed 发起者必须保留');
    const wac = /app\.on\('window-all-closed', \(\) => \{[\s\S]*?\n    \}\);/.exec(src);
    assert.ok(wac && /app\.quit\(\)/.test(wac[0]), 'window-all-closed 仍要 app.quit()（由状态机挡住截断）');
});
