// ci/tests/desktop-shortcut.test.js — 桌面快捷方式所有权机器（shell/desktop-shortcut.ts）回归守卫。
// 语义：桌面上"属于 qd"的 .lnk 恒 ≤1（on = 恰好 1 / off = 0），判据是内容不是名字；
//   删只进回收站；开关真值在 OS 账本（跨绿色包一致）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sc = require(path.join(__dirname, '.build', 'desktop-shortcut.cjs'));
const IS_WIN = process.platform === 'win32';

function tmpDir(tag) {
    const d = path.join(os.tmpdir(), 'qd-sc-' + tag + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7));
    fs.mkdirSync(d, { recursive: true });
    return d;
}

function lnk(dir, name, target, args) {
    return { file: path.join(dir, name), name, target, args: args || '' };
}

// ── 分类（R3：内容判据）────────────────────────────────────────────────────
test('shortcut: 内容判据（qqqide.exe / joker.exe / 包内路径 = 我方；其余不碰）', () => {
    const f = sc.isQdLnk;
    assert.strictEqual(f(lnk('C:\\d', 'a.lnk', 'E:\\s\\w\\qqqide-win-x64\\qqqide.exe')), true);
    assert.strictEqual(f(lnk('C:\\d', 'a.lnk', 'E:\\s\\w\\qqqide-win-x64\\gh555.com\\joker.exe')), true, '包内 joker 也是启动器');
    assert.strictEqual(f(lnk('C:\\d', 'a.lnk', 'E:\\x\\gh555.com\\anything.exe')), true, '落在 gh555.com 包内 = 我方');
    assert.strictEqual(f(lnk('C:\\d', 'a.lnk', 'E:\\s\\w\\QQQIDE-WIN-X64\\QQQIDE.EXE')), true, '大小写不敏感');
    assert.strictEqual(f(lnk('C:\\d', 'a.lnk', 'E:\\s\\w\\qqqide-win-x64\\qqqide.exe/')), true, '尾分隔符不该影响判定');
    assert.strictEqual(f(lnk('C:\\d', 'qqqide.lnk', 'E:\\r\\every\\every64.exe')), false, '名字像 ≠ 是我方（目标不是启动器）');
    assert.strictEqual(f(lnk('C:\\d', 'a.lnk', 'C:\\Windows\\explorer.exe')), false);
    assert.strictEqual(f(lnk('C:\\d', 'a.lnk', '')), false, '空目标不认（残片/坏链不当我方）');
    assert.strictEqual(f(null), false);
});

// ── 计划（R4：列 → 分类 → 定保留 → 回收其余）─────────────────────────────
test('shortcut: 三份残骸收敛成一份（真值桌面留下，C 盘留底与公共桌面收走）', () => {
    const primary = 'D:\\Users\\q\\Desktop';       // 桌面被搬到 D 盘
    const homeDesk = 'C:\\Users\\q\\Desktop';      // 旧版本留的底
    const pub = 'C:\\Users\\Public\\Desktop';
    const entries = [
        lnk(primary, 'qqqide.lnk', 'E:\\s\\w\\qqqide-win-x64\\qqqide.exe'),
        lnk(homeDesk, 'qqqide.lnk', 'E:\\s\\w\\qqqide-win-x64\\qqqide.exe'),
        lnk(pub, 'qqqide.exe.lnk', 'E:\\s\\w\\qqqide-win-x64\\qqqide.exe'),
        lnk(primary, 'q.lnk', 'E:\\r'),                                     // 用户自己的，不碰
        lnk(pub, '微信.lnk', 'F:\\Program Files\\Weixin\\Weixin.exe')
    ];
    const p = sc.planShortcuts({ roots: [primary, pub], scanDirs: [primary, pub, homeDesk], entries, desired: true });
    assert.strictEqual(p.action, 'update');
    assert.strictEqual(p.keep, path.join(primary, 'qqqide.lnk'), '留在真值桌面且用规范名');
    assert.deepStrictEqual(p.recycle.sort(), [
        path.join(homeDesk, 'qqqide.lnk'),
        path.join(pub, 'qqqide.exe.lnk')
    ].sort(), '其余属于 qd 的一律收走；用户自己的 .lnk 一个不动');
});

test('shortcut: 同一个桌面里多个变体名 → 只留规范名', () => {
    const primary = 'D:\\Desktop';
    const entries = [
        lnk(primary, 'qd.lnk', 'E:\\pkg\\qqqide.exe'),
        lnk(primary, 'qqqide.lnk', 'E:\\pkg\\qqqide.exe'),
        lnk(primary, 'qd (qqqide).lnk', 'E:\\pkg\\joker.exe')
    ];
    const p = sc.planShortcuts({ roots: [primary], scanDirs: [primary], entries, desired: true });
    assert.strictEqual(p.keep, path.join(primary, 'qqqide.lnk'));
    assert.strictEqual(p.recycle.length, 2);
});

test('shortcut: 主根没有、副根有一份 → 主根重建并把副根那份收走（收敛回主根）', () => {
    const primary = 'D:\\Desktop';
    const pub = 'C:\\Users\\Public\\Desktop';
    const entries = [lnk(pub, 'qqqide.lnk', 'E:\\pkg\\qqqide.exe')];
    const p = sc.planShortcuts({ roots: [primary, pub], scanDirs: [primary, pub], entries, desired: true });
    assert.strictEqual(p.action, 'create');
    assert.strictEqual(p.keep, path.join(primary, 'qqqide.lnk'));
    assert.deepStrictEqual(p.recycle, [path.join(pub, 'qqqide.lnk')]);
});

test('shortcut: 同名位置被别人占着 → 换名，绝不覆盖用户文件', () => {
    const dir = tmpDir('occupied');
    try {
        const foreign = path.join(dir, 'qqqide.lnk');
        fs.writeFileSync(foreign, 'x');   // 名字对，目标不是我们的
        const entries = [{ file: foreign, name: 'qqqide.lnk', target: 'C:\\Windows\\explorer.exe', args: '' }];
        const p = sc.planShortcuts({ roots: [dir], scanDirs: [dir], entries, desired: true });
        assert.strictEqual(p.action, 'create');
        assert.strictEqual(path.basename(p.keep), 'qd.lnk', '规范名被占 → 退到下一个名字');
        assert.deepStrictEqual(p.recycle, [], '别人的文件一个不动');
    } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
    }
});

test('shortcut: 全部候选名都被别人占着 → 如实报冲突（禁瞎写）', () => {
    const primary = 'D:\\Desktop';
    const occupied = ['qqqide.lnk', 'qd.lnk', 'qd (qqqide).lnk', 'qqqide.lnk.lnk']
        .map(n => lnk(primary, n, 'C:\\Windows\\explorer.exe'));
    // 真盘上并不存在这些文件时 existsSync 恒 false → 用临时目录造一遍
    const dir = tmpDir('conflict');
    try {
        occupied.forEach(e => fs.writeFileSync(path.join(dir, e.name), 'x'));
        const entries = occupied.map(e => ({ file: path.join(dir, e.name), name: e.name, target: e.target, args: '' }));
        const p = sc.planShortcuts({ roots: [dir], scanDirs: [dir], entries, desired: true });
        assert.strictEqual(p.action, 'conflict');
        assert.strictEqual(p.keep, '');
        assert.match(p.reason, /name-conflict/);
    } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
    }
});

test('shortcut: 关掉开关 = 期望 0（把我们建的收走，用户自己的不动）', () => {
    const primary = 'D:\\Desktop';
    const pub = 'C:\\Users\\Public\\Desktop';
    const entries = [
        lnk(primary, 'qqqide.lnk', 'E:\\pkg\\qqqide.exe'),
        lnk(pub, 'qqqide.lnk', 'E:\\pkg\\qqqide.exe'),
        lnk(primary, 'q.lnk', 'E:\\r')
    ];
    const p = sc.planShortcuts({ roots: [primary, pub], scanDirs: [primary, pub], entries, desired: false });
    assert.strictEqual(p.action, 'remove');
    assert.strictEqual(p.keep, '');
    assert.deepStrictEqual(p.recycle.sort(), [path.join(primary, 'qqqide.lnk'), path.join(pub, 'qqqide.lnk')].sort());
});

test('shortcut: 死链（目标已不存在）同样算我方 → 收走', () => {
    const primary = 'D:\\Desktop';
    const entries = [lnk(primary, 'qqqide.lnk', 'F:\\old-pack\\qqqide.exe')];
    const p = sc.planShortcuts({ roots: [primary], scanDirs: [primary], entries, desired: true });
    assert.strictEqual(p.action, 'update', '保留这一份并重写目标（旧包被删也不留死图标）');
    assert.strictEqual(p.keep, path.join(primary, 'qqqide.lnk'));
});

test('shortcut: 对账面以外的 .lnk 不作为我方处理（目录归属先于内容）', () => {
    const primary = 'D:\\Desktop';
    const elsewhere = 'E:\\随便一个目录';
    const entries = [
        lnk(primary, 'qqqide.lnk', 'E:\\pkg\\qqqide.exe'),
        lnk(elsewhere, 'qqqide.lnk', 'E:\\pkg\\qqqide.exe')
    ];
    const p = sc.planShortcuts({ roots: [primary], scanDirs: [primary], entries, desired: true });
    assert.strictEqual(p.recycle.length, 0, '不在桌面对账面上的文件不归本机器管');
});

// ── 目录身份 ──────────────────────────────────────────────────────────────
test('shortcut: 目录身份归一（大小写 / 尾分隔符 / 相对写法 = 同一根）', () => {
    const a = sc.dirKey('D:\\Users\\q\\Desktop');
    assert.strictEqual(sc.dirKey('d:\\users\\q\\desktop'), a);
    assert.strictEqual(sc.dirKey('D:\\Users\\q\\Desktop\\'), a);
    assert.notStrictEqual(sc.dirKey('D:\\Users\\q\\Desktop2'), a, '前缀相同 ≠ 同一目录');
    assert.strictEqual(sc.dedupeDirs(['D:\\a', 'd:\\A\\', 'D:\\b']).length, 2);
});

// ── 启动器定位 ────────────────────────────────────────────────────────────
test('shortcut: qdExeInfo（打包态 root = <包根>/gh555.com）', (t) => {
    const pkg = tmpDir('pkg');
    t.after(() => { try { fs.rmSync(pkg, { recursive: true, force: true }); } catch { /* 忽略 */ } });
    const data = path.join(pkg, 'gh555.com');
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(pkg, 'qqqide.exe'), 'x');
    fs.writeFileSync(path.join(data, 'joker.exe'), 'x');
    const info = sc.qdExeInfo(data);
    assert.ok(info, '必须找到包根启动器');
    assert.strictEqual(path.resolve(info.target).toLowerCase(), path.resolve(path.join(pkg, 'qqqide.exe')).toLowerCase());
    assert.strictEqual(path.resolve(info.workDir).toLowerCase(), path.resolve(pkg).toLowerCase());
    assert.match(info.icon, /joker\.exe,0$/, '图标优先用包内 joker.exe');
    const bare = tmpDir('bare');   // 没有任何 qqqide.exe 的目录
    t.after(() => { try { fs.rmSync(bare, { recursive: true, force: true }); } catch { /* 忽略 */ } });
    assert.strictEqual(sc.qdExeInfo(path.join(bare, 'gh555.com')), null, '没有 qqqide.exe → null（不假装成功）');
});

// ── OS 账本（R6：跨绿色包/跨实例同一份真值）──────────────────────────────
test('shortcut: 账本未写过 = null；写入后各包读到同一个值', () => {
    const dir = tmpDir('ledger');
    try {
        assert.strictEqual(sc.readShortcutLedger(dir).enabled, null, '没写过必须如实报 null（不许猜 true）');
        assert.strictEqual(sc.writeShortcutLedger({ enabled: false, by: 'E:\\a\\gh555.com' }, dir), true);
        const a = sc.readShortcutLedger(dir);
        assert.strictEqual(a.enabled, false);
        assert.ok(a.at > 0, '必须记写入时刻');
        assert.strictEqual(sc.writeShortcutLedger({ enabled: true }, dir), true);
        assert.strictEqual(sc.readShortcutLedger(dir).enabled, true, '后写的赢（同一份账本）');
        assert.strictEqual(sc.ledgerFile(dir), path.join(dir, 'desktop-shortcut.json'));
    } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
    }
});

// ── 真机：建 / 列 / 回收（全部在临时目录里，绝不碰真桌面）──────────────
test('shortcut: 单次 PS 建两个 .lnk → 枚举能读出目标', { skip: !IS_WIN }, (t) => {
    const dir = tmpDir('mk');
    t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ } });
    const sub = path.join(dir, "it's qqqide");   // 含单引号 = PS 转义回归
    fs.mkdirSync(sub, { recursive: true });
    const exe = path.join(sub, 'qqqide.exe');
    fs.writeFileSync(exe, 'x');
    const r = sc.createShortcuts([
        { lnk: path.join(dir, 'qqqide.lnk'), target: exe, workDir: sub, icon: exe + ',0', desc: 'qd (qqqide)' },
        { lnk: path.join(dir, 'Everything.lnk'), target: exe, workDir: sub, icon: exe + ',0', desc: 'Everything' }
    ]);
    assert.strictEqual(r.ok, true, '建 .lnk 失败：' + (r.error || ''));
    assert.strictEqual(r.made.length, 2);
    const entries = sc.listShortcuts([dir]);
    assert.strictEqual(entries.length, 2, '枚举必须读到两个：' + JSON.stringify(entries));
    const q = entries.filter(e => e.name === 'qqqide.lnk')[0];
    assert.ok(q, '必须读到 qqqide.lnk');
    // ★ 比身份不比字面：TEMP 可能是 8.3 短名（run~1），而 WScript 回读的是长名——
    //   同一个文件两种写法，用模块自己的 dirKey（realpath + 大小写归一）比。
    assert.strictEqual(sc.dirKey(q.target), sc.dirKey(exe), '目标必须回读准确（短名/联接/大小写都归一）');
    assert.strictEqual(entries.filter(sc.isQdLnk).length, 2, '两个都指向启动器类目标 → 都算我方');
});

test('shortcut: 回收只进回收站（文件从原地消失，非硬删）', { skip: !IS_WIN }, (t) => {
    const dir = tmpDir('recycle');
    t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ } });
    const exe = path.join(dir, 't.exe');
    fs.writeFileSync(exe, 'x');
    const lnkPath = path.join(dir, 'qqqide.lnk');
    sc.createShortcuts([{ lnk: lnkPath, target: exe, workDir: dir, icon: exe + ',0', desc: 'x' }]);
    assert.ok(fs.existsSync(lnkPath));
    const r = sc.recycleFiles([lnkPath]);
    assert.strictEqual(r.ok, true, '回收失败：' + JSON.stringify(r.failed));
    assert.deepStrictEqual(r.done, [lnkPath]);
    assert.strictEqual(fs.existsSync(lnkPath), false, '原地必须消失');
    // 不存在的文件 → 视为已处理（幂等，不报假失败）
    const again = sc.recycleFiles([lnkPath]);
    assert.strictEqual(again.ok, true);
});

test('shortcut: 空清单不跑 PS、不报错（幂等）', () => {
    assert.deepStrictEqual(sc.listShortcuts([]), []);
    assert.strictEqual(sc.recycleFiles([]).ok, true);
});
