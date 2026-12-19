// ci/tests/my-shares.test.js — 「我的分享」统一清单结构守卫（2026-12-18 q449）。
// 守的是什么（每条都对应一次「看起来能用、其实是另一套东西」的退化）：
//   ① 唯一入口 = 菜单行2 ★ 右侧那枚**无文字**图标钮；★ 旁边不许挤进第二颗文字按钮。
//   ② 唯一清单：AI 分享面板的第二页签「我的分享」必须已经拆掉（renderMine / shareOpenMine / data-tab="mine" 零残留）。
//   ③ 两张卡片 = 两个标签页；默认对话分享；对话为空而页面有内容 → 落页面（不让人落在一张空表上）。
//   ④ 两域两接口（/share/mine + /deploy/mine）+ 写路径恒走 www（禁 apex：边缘 Worker 写路径 15s 硬上限）。
//   ⑤ 动作映射：续期只对付费有期限档露出；页面撤销 = purge（连行一起删）；撤销/删除走二段确认。
//   ⑥ 不写墓碑：清单只读服务端两个 mine 接口——禁把条目存到本地（到期即真删是隐私承诺）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const MY = read('server-app/core/my-shares.js');
const HOST = read('server-app/core/gaea-host.js');
const FIT = read('server-app/core/shell-menu-fit.js');
const SHARE_PANEL = read('server-app/ai-panel/panel-share.js');
const SHARE_MACHINE = read('server-app/ai-panel/share-machine.js');
const ICONS = read('server-app/core/qqq-icons.js');
const CSS = read('server-app/core/shell-base.css');
const INDEX = read('server-app/index.html');
const SW = read('server-app/service-worker.js');
const ZH = JSON.parse(read('server-app/locales/zh.json'));

test('我的分享：入口在 ★ 右侧、无文字、只画手绘实心分享图形', () => {
    assert.ok(HOST.indexOf('function _renderMySharesButton()') > 0, 'gaea-host 必须有 _renderMySharesButton');
    assert.ok(HOST.indexOf('_renderFavButton();\n\n    // ★ 我的分享') > 0, '我的分享按钮必须紧跟 ★ 之后挂载');
    assert.ok(HOST.indexOf('qqqIcons.cls(\'act-share-on\')') > 0, '图标只认 qqq-icons 的 act-share-on（唯一真源）');
    const fn = HOST.slice(HOST.indexOf('function _renderMySharesButton()'), HOST.indexOf('function _renderMySharesButton()') + 900);
    assert.ok(fn.indexOf('textContent =') < 0, '按钮禁写任何文字（只画图形）');
    assert.ok(HOST.indexOf("_i('ai.share.tabMine'") > 0, 'tooltip 复用「我的分享」词条（与面板标题同源）');
    assert.ok(ICONS.indexOf("'act-share-on'") > 0, '图标库必须有实心版 act-share-on');
    const shape = ICONS.slice(ICONS.indexOf("'act-share-on'"), ICONS.indexOf("'act-share-on'") + 400);
    assert.strictEqual((shape.match(/<circle[^>]*fill="#000"/g) || []).length, 3, '三个节点必须实心（与 ★ 同字重）');
    assert.ok(HOST.indexOf('window.qqqMyShares.open()') > 0, '点击必须落到唯一清单入口 qqqMyShares.open');
});

test('我的分享：唯一清单 —— 分享面板里的第二页签「我的分享」已拆干净', () => {
    assert.ok(SHARE_PANEL.indexOf('renderMine') < 0, 'panel-share 禁残留 renderMine');
    assert.ok(SHARE_PANEL.indexOf('shareOpenMine') < 0, 'panel-share 禁残留 shareOpenMine');
    assert.ok(SHARE_PANEL.indexOf('data-tab="mine"') < 0, 'panel-share 禁残留「我的分享」页签');
    assert.ok(SHARE_MACHINE.indexOf('/share/extend') < 0, 'share-machine 不再背管理动作（续期/撤销/删除只归 my-shares）');
    assert.ok(SHARE_MACHINE.indexOf("mine: function ()") > 0, 'share-machine 必须保留 mine（生成失败对账靠它）');
    assert.ok(MY.indexOf("'/share/mine'") > 0, 'my-shares 必须直连 /share/mine');
});

test('我的分享：两张卡片 = 两个标签页；默认对话分享；对话空而页面有内容 → 落页面', () => {
    assert.ok(MY.indexOf("TAB_CHAT = 'chat'") > 0 && MY.indexOf("TAB_PAGE = 'page'") > 0, '必须恰有两个标签页');
    assert.ok(MY.indexOf("var _tab = TAB_CHAT;") > 0, '默认标签必须是对话分享');
    assert.ok(/if \(!chat\.length && page\.length\) _tab = TAB_PAGE;/.test(MY), '对话空而页面有内容 → 落到页面');
    assert.ok(MY.indexOf("mys.tabChat") > 0 && MY.indexOf("mys.tabPage") > 0, '两张卡片的文案键');
    assert.ok(MY.indexOf('_tab = TAB_CHAT;\n    _q = \'\';') > 0, '每次打开回到默认（对话分享 + 空搜索）');
});

test('我的分享：两域两接口，写路径恒走 www（禁 apex 边缘超时）', () => {
    assert.ok(MY.indexOf("var API = 'https://www.gh555.com/api'") > 0, 'API 宿主恒 www');
    assert.ok(MY.indexOf("'https://www.gh555.com'") > 0, '链接宿主恒 www');
    assert.ok(MY.indexOf("_one('/share/mine')") > 0, '必须拉对话分享清单');
    assert.ok(MY.indexOf("_one('/deploy/mine')") > 0, '必须拉页面发布清单');
    assert.ok(MY.indexOf("'/share/extend'") > 0 && MY.indexOf("'/share/revoke'") > 0 && MY.indexOf("'/share/delete'") > 0,
        '对话分享三条动作必须直连服务端接口');
    assert.ok(MY.indexOf("_call('/deploy/revoke', { id: it.id, purge: true }") > 0,
        '页面撤销必须 purge（连行一起删 = 这一域唯一的删除语义）');
    assert.ok(MY.indexOf("'https://gh555.com") < 0, '禁出现 apex 宿主（写路径恒走 www）');
});

test('我的分享：动作按档位露出；撤销/删除二段确认；不写墓碑', () => {
    assert.ok(/it\.tier !== 'trial' && it\.tier !== 'forever'/.test(MY), '续期只对「付费 + 有期限」档露出（免费档服务端 409）');
    assert.ok(MY.indexOf('data-armed') > 0 && MY.indexOf('CONFIRM_MS = 3000') > 0, '撤销/删除必须二段确认（3 秒回落）');
    assert.ok(MY.indexOf('localStorage') < 0 && MY.indexOf('qgs.') < 0, '清单禁落本地（到期即真删 = 隐私承诺，不留墓碑）');
    assert.ok(MY.indexOf('created_at') > 0 && MY.indexOf('_dead(it) ? dead : live') > 0, '在架在前、已失效沉底');
    assert.ok(MY.indexOf('if (window.top !== window) return;') > 0, '只在主窗口存在（AI 面板里不长这扇门）');
    assert.ok(MY.indexOf('.innerHTML') < 0, '只用 createElement + textContent 建 DOM（标题不可注入）');
});

test('我的分享：样式与收纳登记齐全（统一块 / 预缓存 / 菜单收纳 / i18n）', () => {
    assert.ok(CSS.indexOf('.qqq-mys-panel') > 0 && CSS.indexOf('.qqq-mys-card') > 0, '样式唯一源 = shell-base.css（.qqq-mys-*）');
    assert.ok(CSS.indexOf('.qqq-mys-panel::-webkit-scrollbar') > 0, '必须挂「内嵌弹窗统一滚动条」块');
    assert.ok(CSS.indexOf('.qqq-mys-panel::selection') > 0, '必须挂统一拖选块');
    assert.ok(CSS.indexOf('html[data-theme="dark"] .qqq-mys-panel') > 0, '暗主题必须挂统一鎏金渐变环块');
    assert.ok(INDEX.indexOf('core/my-shares.js') > 0, 'index.html 必须挂载该模块');
    assert.ok(SW.indexOf("'./core/my-shares.js'") > 0, 'SW 预缓存必须登记（否则首启跑旧码）');
    assert.ok(FIT.indexOf("'mys'") > 0, '菜单行2 收纳机器 ORDER 必须含 mys（不占豁免位）');
    assert.ok(HOST.indexOf("btn.dataset.gaeaId = 'mys'") > 0, '按钮必须带 data-gaea-id=mys（收纳机器按它认件）');
    assert.ok(FIT.indexOf('getAttribute(\'title\')') > 0, '无文字按钮在 ⋯ 下拉里取 tooltip 当行标签（禁显示裸 key）');
    // i18n：本模块引用的每个键都在 zh.json（禁裸 key 上屏）
    const used = new Set();
    const re = /_i\('([a-zA-Z0-9_.]+)'/g;
    let m;
    while ((m = re.exec(MY))) used.add(m[1]);
    assert.ok(used.size > 12, 'my-shares 必须有成规模的词条引用');
    const missing = [];
    used.forEach((k) => {
        let cur = ZH;
        k.split('.').forEach((seg) => { cur = cur && cur[seg]; });
        if (typeof cur !== 'string') missing.push(k);
    });
    assert.deepStrictEqual(missing, [], '缺译：' + missing.join(','));
});
