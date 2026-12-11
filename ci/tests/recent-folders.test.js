// ci/tests/recent-folders.test.js — 「最近文件夹」单一真源守卫（静态卫生）
// 契约（改任一条即返工）：
//   ① 存储键（local recent_folders / OS recentFolders / 两侧墓碑）只在 core/recent-folders.js 出现
//      —— 两个消费面（AI 视口「+」下拉 / qd 菜单开新窗口下拉）不得再有第二套读-改-写。
//   ② 行渲染唯一实现 = 模块 buildRow；删除钮恒在行尾（× 在右），与 search 记忆下拉的左位区分。
//   ③ 删除必须写墓碑，且合并恒过滤墓碑 —— 否则并集兜底会把删掉的条目复活。
//   ④ 删除钮 mousedown 断流（不选中该条、不抢焦点、不触发打开）。
//   ⑤ 菜单行不得用 emoji 当文件夹图标（手绘 SVG 唯一）。
//   ⑥ search 记忆下拉是另一个域（左位 .hx），不得被本域改写。
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('node:assert');
const { test } = require('node:test');

const vm = require('vm');
const { JSDOM } = require('jsdom');

const APP = path.join(__dirname, '..', '..', 'server-app');
const read = (p) => fs.readFileSync(path.join(APP, p), 'utf8');

const MOD = read('core/recent-folders.js');
const VIEW = read('core/ai-viewport.js');
const MENU = read('core/shell-menu.js');
const CSS = read('core/shell-main.css');
const INDEX = read('index.html');
const SEARCH = read('goods/search/search-ui.html');

test('recent-folders ①：存储键与墓碑只属唯一模块（禁第二套读-改-写）', () => {
    for (const [name, src] of [['ai-viewport.js', VIEW], ['shell-menu.js', MENU]]) {
        assert.ok(!/['"]recent_folders['"]/.test(src), name + ' 不得直接读写 local recent_folders');
        assert.ok(!/['"]recentFolders['"]/.test(src), name + ' 不得直接读写 OS recentFolders');
        assert.ok(!/recent_folders_removed|recentFoldersRemoved/.test(src), name + ' 墓碑键只属模块');
        assert.ok(!/_mergeRecentsWithOs|_mergeRecentList3|_loadMenuRecentFolders\s*\(\s*\)/.test(src), name + ' 旧并集实现不得回潮');
    }
    assert.ok(/var LOCAL_KEY = 'recent_folders'/.test(MOD), '模块必须是 local key 的唯一持有者');
    assert.ok(/var OS_KEY = 'recentFolders'/.test(MOD), '模块必须是 OS key 的唯一持有者');
    assert.ok(/LOCAL_TOMB_KEY = 'recent_folders_removed'/.test(MOD) && /OS_TOMB_KEY = 'recentFoldersRemoved'/.test(MOD),
        '墓碑两个键必须在模块内');
});

test('recent-folders ②：行渲染唯一实现，删除钮在行尾（× 在右）', () => {
    assert.ok(VIEW.indexOf('r.buildRow(') > 0, 'AI 视口下拉必须用模块 buildRow');
    assert.ok(MENU.indexOf('r.buildRow(') > 0, '菜单下拉必须用模块 buildRow');
    for (const [name, src] of [['ai-viewport.js', VIEW], ['shell-menu.js', MENU]]) {
        assert.ok(src.indexOf("classList.add('rf-del')") < 0 && src.indexOf('rf-del') < 0,
            name + ' 不得自造删除钮（唯一实现 = 模块）');
    }
    // 行结构顺序：图标 → 名字 → 路径 → 删除钮（appendChild 次序即视觉次序）
    const iName = MOD.indexOf('row.appendChild(nameSpan)');
    const iPath = MOD.indexOf('row.appendChild(pathSpan)');
    const iDel = MOD.indexOf("row.appendChild(del)");
    assert.ok(iName > 0 && iPath > iName && iDel > iPath, '删除钮必须追加在路径之后（行尾/右侧）');
    assert.ok(/row\.appendChild\(del\)/.test(MOD), '删除钮必须挂到行上');
});

test('recent-folders ③：删除写墓碑 + 合并恒过滤（删除不复活）', () => {
    assert.ok(/if \(_tomb\[p\]\) return;/.test(MOD), '合并必须过滤墓碑');
    assert.ok(/_persist\(\{ tombAdd: \[p\] \}\)/.test(MOD), 'remove 必须写墓碑');
    assert.ok(/_persist\(\{ tombClear: \[p\] \}\)/.test(MOD), 'bump 必须清墓碑（重新添加 = 撤销删除）');
    assert.ok(/arr\.push\(\{ path: k, at: tomb\[k\] \|\| 0 \}\)/.test(MOD), '墓碑必须落盘为 [{path,at}]');
    assert.ok(/_readTombs\(\)/.test(MOD) && /_writeLocal\(LOCAL_TOMB_KEY/.test(MOD) && /_writeOs\(OS_TOMB_KEY/.test(MOD),
        '墓碑必须双写两侧（跨窗口/跨实例生效）');
});

test('recent-folders ④：删除钮 mousedown 断流（不选中/不开搜/不抢焦点）', () => {
    const i = MOD.indexOf('del.addEventListener(');
    assert.ok(i > 0, '删除钮必须有显式事件绑定');
    const block = MOD.slice(i, i + 700);
    assert.ok(block.indexOf('mousedown') > 0 && block.indexOf('stopPropagation') > 0, 'mousedown 必须 stopPropagation');
    assert.ok(block.indexOf('preventDefault') > 0, 'mousedown 必须 preventDefault（焦点留原处）');
});

test('recent-folders ⑤：菜单行不得用 emoji 图标', () => {
    assert.ok(MENU.indexOf('\uD83D\uDCC1') < 0, 'shell-menu.js 不得用 📁 emoji 当文件夹图标');
    assert.ok(/window\.qqqIcons\.el\('folder-r'/.test(MOD), '文件夹图标必须走 qqq-icons 手绘（folder-r）');
    assert.ok(/window\.qqqIcons\.el\('close'\)/.test(MOD), '删除钮图标必须走 qqq-icons 手绘（close）');
});

test('recent-folders ⑥：search 记忆下拉是另一域（左位 .hx 不被改写）', () => {
    assert.ok(SEARCH.indexOf('qqqRecentFolders') < 0, 'search-ui.html 不得接入本模块（域边界）');
    assert.ok(SEARCH.indexOf('rf-del') < 0, 'search-ui.html 不得用行尾删除钮类名');
    assert.ok(/\.hdd \.hx\{/.test(SEARCH), 'search 记忆下拉的左位删除钮必须保持原样');
});

test('recent-folders ⑦：样式（直角块/无底色/cursor 不改）+ 加载顺序', () => {
    assert.ok(/\.rf-del \{/.test(CSS), 'shell-main.css 必须有 .rf-del 规则');
    const iRule = CSS.indexOf('.rf-row:hover .rf-del:hover');
    assert.ok(iRule > 0 && /var\(--red\)/.test(CSS.slice(iRule, iRule + 60)), '红必须压过行悬停提亮');
    const block = CSS.slice(CSS.indexOf('.rf-del {'), CSS.indexOf('.rf-del {') + 400);
    assert.ok(block.indexOf('cursor') < 0, '.rf-del 不得改 cursor（全局铁律）');
    const iMod = INDEX.indexOf('core/recent-folders.js');
    const iView = INDEX.indexOf('core/ai-viewport.js');
    const iMenu = INDEX.indexOf('core/shell-menu.js');
    assert.ok(iMod > 0 && iView > iMod && iMenu > iMod, 'recent-folders.js 必须先于两个消费面加载');
});

test('recent-folders ⑧：模块导出面完整（缺一个 = 消费面静默死）', () => {
    for (const k of ['ensure', 'refresh', 'list', 'bump', 'remove', 'flush', 'onChange', 'buildRow']) {
        assert.ok(new RegExp('\\b' + k + ': ' + k + '\\b').test(MOD), '模块必须导出 ' + k);
    }
    assert.ok(/onChange\(_scheduleRecentRepaint\)/.test(VIEW), 'AI 视口必须订阅模块广播（删一条就地重绘）');
    assert.ok(/onChange\(function \(\) \{ _paintMenuRecent\(\); \}\)/.test(MENU), '菜单必须订阅模块广播');
});

// ═══ 行为层（jsdom + 假桥）：删除不复活 / 重加能活 / 多实例合并不丢 = 本域命门 ═══
function _fakeBridge() {
    const local = Object.create(null);
    const os = Object.create(null);
    const cp = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
    const state = {
        register: async () => true,
        get: async (ns, key) => cp(local[ns + '\u0000' + key] === undefined ? null : local[ns + '\u0000' + key]),
        set: async (ns, key, v) => { local[ns + '\u0000' + key] = cp(v); return true; },
        setNow: async (ns, key, v) => { local[ns + '\u0000' + key] = cp(v); return true; },
        del: async (ns, key) => { delete local[ns + '\u0000' + key]; return true; },
        onChange: () => () => { },
    };
    const wsState = {
        get: async (k) => cp(os[k] === undefined ? null : os[k]),
        set: async (k, v) => { os[k] = cp(v); return true; },
        del: async (k) => { delete os[k]; return true; },
        onChanged: () => () => { },
    };
    return { state, wsState, _local: local, _os: os };
}

function _loadModule() {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://qqq.test/', runScripts: 'outside-only' });
    const br = _fakeBridge();
    dom.window.qqqideBridge = br;
    vm.runInContext(MOD, dom.getInternalVMContext());
    return { dom, br, M: dom.window.qqqRecentFolders };
}

const _paths = (list) => list.map((x) => x.path).join('|');

test('recent-folders ⑨：删除写墓碑；旧实例/旧副本的整表写回不得让它复活', async () => {
    const { br, M } = _loadModule();
    await M.ensure();
    await M.bump('E:\\a\\proj1');
    assert.strictEqual(_paths(M.list()), 'E:/a/proj1', 'bump 后应在列表（路径已归一）');
    assert.ok(Array.isArray(br._local['qqqide\u0000recent_folders']), 'local 已双写');
    assert.ok(Array.isArray(br._os['recentFolders']), 'OS 已双写');

    const res = await M.remove('E:/a/proj1');
    assert.strictEqual(res.ok, true, '删除必须成功落盘');
    assert.strictEqual(M.list().length, 0, '删除后内存列表清空');
    assert.deepStrictEqual((br._local['qqqide\u0000recent_folders_removed'] || []).map((t) => t.path), ['E:/a/proj1'], 'local 墓碑已写');
    assert.deepStrictEqual((br._os['recentFoldersRemoved'] || []).map((t) => t.path), ['E:/a/proj1'], 'OS 墓碑已写');

    // 旧实例（内存里还留着它）整表写回两侧——并集兜底的典型路径
    br._os['recentFolders'] = [{ path: 'E:/a/proj1', name: 'proj1', atime: 1 }];
    br._local['qqqide\u0000recent_folders'] = [{ path: 'E:/a/proj1', name: 'proj1', atime: 1 }];
    await M.refresh();
    assert.strictEqual(M.list().length, 0, '墓碑必须过滤掉旧写回（否则删了又回来）');

    // 重新添加 = 撤销删除（墓碑清除，条目回来）
    await M.bump('E:/a/proj1');
    assert.strictEqual(_paths(M.list()), 'E:/a/proj1', '重新添加必须能复活（而非被墓碑拦住）');
    assert.deepStrictEqual(br._local['qqqide\u0000recent_folders_removed'] || [], [], 'bump 必须清掉该路径墓碑');
    assert.deepStrictEqual(br._os['recentFoldersRemoved'] || [], [], 'OS 侧墓碑同步清除');
});

test('recent-folders ⑩：多实例合并（local ∪ OS，atime 降序）+ 垃圾路径拒收 + 上限', async () => {
    const { br, M } = _loadModule();
    await M.ensure();
    br._os['recentFolders'] = [{ path: 'E:/os-only', name: 'os-only', atime: 500 }];
    await M.bump('E:/newer');
    const list = M.list();
    assert.strictEqual(list[0].path, 'E:/newer', '最新 bump 必须排第一');
    assert.ok(list.some((x) => x.path === 'E:/os-only'), 'OS 独有条目必须并入（另一实例写的不能丢）');

    const before = M.list().length;
    await M.bump('E:/x/_qqq/alphal');
    await M.bump('E:/x/_qqqvault');
    assert.strictEqual(M.list().length, before, '垃圾路径（quest 目录/粘贴目录）不得入历史');
});

test('recent-folders ⑪：行尾部 × 命中后只删这一条（不触发打开、不冒泡）', async () => {
    const { dom, M } = _loadModule();
    await M.ensure();
    await M.bump('E:/p/one');
    await M.bump('E:/p/two');
    const entry = M.list().find((x) => x.path === 'E:/p/one');
    let picked = 0;
    let removed = null;
    const row = M.buildRow(entry, { onRemove: (e) => { removed = e.path; } });
    row.addEventListener('mousedown', () => { picked++; });
    const del = row.querySelector('.rf-del');
    assert.ok(del, '每行必须有行尾删除钮');
    assert.strictEqual(row.lastElementChild, del, '删除钮必须是行内最后一个子节点（视觉在最右）');

    del.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    assert.strictEqual(picked, 0, '点 × 不得触发「打开该条」（mousedown 必须断流）');
    del.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
    assert.strictEqual(removed, 'E:/p/one', '点 × 必须把该条交给 onRemove');
    assert.strictEqual(M.list().length, 2, '行内回调只负责上报（存储写入由消费面调 remove）');
});
