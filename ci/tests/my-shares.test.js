// ci/tests/my-shares.test.js — 「我的分享」统一清单结构守卫（2026-12-18 q449）。
// 守的是什么（每条都对应一次「看起来能用、其实是另一套东西」的退化）：
//   ① 唯一入口 = 菜单行2 ★ 右侧那枚**无文字**图标钮；★ 旁边不许挤进第二颗文字按钮。
//   ② 唯一清单：AI 分享面板的第二页签「我的分享」必须已经拆掉（renderMine / shareOpenMine / data-tab="mine" 零残留）。
//   ③ 两张卡片 = 两个标签页；默认对话分享；对话为空而页面有内容 → 落页面（不让人落在一张空表上）。
//   ④ 两域两接口（/share/mine + /deploy/mine）+ 写路径恒走 www（禁 apex：边缘 Worker 写路径 15s 硬上限）。
//   ⑤ 动作映射：两个域共用一条销毁动作 + 一个词：**删除**（/share/delete · /deploy/delete）——
//      立即下线 + 字节真删 + 行消失（无墓碑）；禁再出现「撤销」第二套词或 purge 开关；
//      续期对全部有期限档露出（含免费 30 天档）；二段确认；部分失败（purged:false）必须如实上屏。
//      ★ 旧守卫写的是「续期只对付费档露出」，那是对服务端规则的误读（服务端只拒请求 0 费档）。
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
    assert.ok(MY.indexOf("'/share/extend'") > 0 && MY.indexOf("'/share/delete'") > 0,
        '对话分享动作必须直连服务端接口（续期 + 删除）');
    assert.ok(MY.indexOf("'/deploy/delete'") > 0, '页面发布同一套删除：/deploy/delete');
    assert.ok(MY.indexOf("'/share/revoke'") < 0 && MY.indexOf("'/deploy/revoke'") < 0, '禁残留 revoke 端点（词与接口统一为 delete）');
    assert.ok(MY.indexOf('purge: true') < 0, '禁再传 purge 开关（删除只有一个语义）');
    assert.ok(MY.indexOf("_i('ai.share.remove', '删除')") > 0 && MY.indexOf('mys.confirmRevoke') < 0,
        '两域共用同一个动作词与确认词（删除）——禁再出现第二套「撤销」文案');
    assert.ok(MY.indexOf("'https://gh555.com") < 0, '禁出现 apex 宿主（写路径恒走 www）');
});

test('我的分享：动作 = 单出口（删除）+ 续费只认服务端报价；二段确认；不写墓碑', () => {
    // 续费钮只在服务端报价 it.renew 存在时出现（在架且非永久）；到期 / 已删 / 永久一律没有这个钮
    assert.ok(/if \(isChat && it\.renew\) out\.push\(_renewCtl\(it\)\)/.test(MY), '续费钮只认服务端报价 it.renew');
    const actsFn = MY.slice(MY.indexOf('function _acts('), MY.indexOf('function _row('));
    assert.ok(actsFn.indexOf('tier') < 0, '续费入口禁再自己判档位（价格 / 可选项全由服务端 it.renew 给）');
    assert.ok(MY.indexOf("tier !== 'trial'") < 0, '免费档不可续的判定只归服务端（客户端不得照抄一份）');
    assert.ok(MY.indexOf('data-armed') > 0 && MY.indexOf('CONFIRM_MS = 3000') > 0, '删除必须二段确认（3 秒回落）');
    assert.ok(MY.indexOf("mys.purging") > 0 && MY.indexOf("mys.purgePending") > 0,
        '行还在 = 还没删净（待清理），部分失败（purged:false）必须如实上屏，禁谎报已删净');
    assert.ok(MY.indexOf('localStorage') < 0 && MY.indexOf('qgs.') < 0, '清单禁落本地（到期即真删 = 隐私承诺，不留墓碑）');
    assert.ok(MY.indexOf('created_at') > 0 && MY.indexOf('_dead(it) ? dead : live') > 0, '在架在前、已失效沉底');
    assert.ok(MY.indexOf('if (window.top !== window) return;') > 0, '只在主窗口存在（AI 面板里不长这扇门）');
    assert.ok(MY.indexOf('.innerHTML') < 0, '只用 createElement + textContent 建 DOM（标题不可注入）');
});

test('我的分享：续费线 = 两步成交（一个「续费」钮 → 两根导线 → 1 年 / 永久 → 直接成交）', () => {
    // ① 平时只有一个「续费」钮：不带价格（误点不花钱），点开才展开
    assert.ok(MY.indexOf("_i('mys.renew', '续费')") > 0, '收起态就是一枚「续费」钮（二字，无价）');
    assert.ok(MY.indexOf('function _renewCtl') > 0 && MY.indexOf('function _renewFork') > 0, '展开态 = 导线叉（唯一实现）');
    // ② 两根导线 + 两个商品钮（1 年 / 永久），价格只读服务端报价
    assert.ok(MY.indexOf("holder.appendChild(_renewFork(it") > 0, '点「续费」展开导线叉，不直接发请求');
    assert.ok(MY.indexOf("mys.renewYear") > 0 && MY.indexOf("mys.renewForever") > 0, '两个商品：1 年 / 永久');
    assert.ok(/rn\.year_ge/.test(MY) && /rn\.forever_ge/.test(MY), '两档价格只认服务端报价（year_ge / forever_ge）');
    assert.ok(MY.indexOf('1 ge') < 0 && MY.indexOf('2 ge') < 0, '客户端禁写死价格（服务端 shareTiers 是唯一真理源）');
    // ③ 永久被体积闸挡住时：置灰 + 说清原因（不是静默消失）
    assert.ok(MY.indexOf('mys.renewForeverBlocked') > 0 && MY.indexOf("ai.share.foreverTooBig") > 0, '永久不可用时如实置灰并说明原因');
    assert.ok(MY.indexOf('qqq-mys-opt') > 0 && MY.indexOf("' off'") > 0, '不可用档 = .off 置灰');
    // ④ 直接成交（无再确认）：点商品钮 → _payExtend → /share/extend；不再走 _confirm
    assert.ok(MY.indexOf('function _payExtend') > 0 && MY.indexOf("'/share/extend'") > 0, '点商品钮直接成交');
    const fork = MY.slice(MY.indexOf('function _renewFork'), MY.indexOf('function _opt'));
    assert.ok(fork.indexOf('_confirm') < 0, '续费无再确认（选档那一步本身就是确认）');
    // ⑤ 防双击 / 防重扣：一次只许一笔在途 + cid 幂等（同一次重试复用）
    assert.ok(MY.indexOf('if (_paying) return;') > 0, '在途锁：一次只允许一笔续费（防双击两次扣费）');
    assert.ok(MY.indexOf("cid: cid") > 0 && MY.indexOf('_cidFor(') > 0, '续费请求带 cid（服务端幂等键）');
    assert.ok(MY.indexOf('_lockOpts(optsEl, true)') > 0, '在途期间选项钮置灰（无法再点）');
    // ⑥ 失败不谎报：402/4xx 各说实话，网络层/5xx 保留 cid（再点同档 = 同一笔）
    assert.ok(MY.indexOf("mys.renewExpired") > 0 && MY.indexOf("mys.renewGone") > 0, '到期 / 已删各有诚实提示');
    assert.ok(MY.indexOf('_payCid = null;') > 0, '明确定案（成功/4xx）后 cid 作废；下次点击 = 新的一笔');
});

test('我的分享：续费线样式（导线叉几何是定值）与 i18n 齐全', () => {
    assert.ok(CSS.indexOf('.qqq-mys-wire') > 0 && CSS.indexOf('.qqq-mys-opts') > 0 && CSS.indexOf('.qqq-mys-opt') > 0, '导线叉样式唯一源 = shell-base.css');
    assert.ok(/\.qqq-mys-wire \{[^}]*height: 56px/.test(CSS) && /\.qqq-mys-opt \{[^}]*height: 26px/.test(CSS),
        '几何定值：选项 26px / 间距 4px ⇒ 导线竖段恒从两钮中心（13 / 43）起止');
    assert.ok(CSS.indexOf('.qqq-mys-opt::before') > 0, '每个选项自带横向导线短枝（与竖段接上）');
    assert.ok(CSS.indexOf('.qqq-mys-fork.one') > 0, '单选项时取消竖段（只剩直通线）');
    assert.ok(CSS.indexOf('--border-strong') > 0, '导线用中性分隔线色（不加新色）');
    assert.ok(CSS.indexOf('--mys-chat') < 0 && CSS.indexOf('--mys-page') < 0, '系列淡色已废（只留选中 / 未选中两档配色）');
    for (const k of ['renew', 'renewYear', 'renewForever', 'renewForeverBlocked', 'renewed', 'renewUpgraded', 'renewExpired', 'renewGone']) {
        assert.strictEqual(typeof ZH.mys[k], 'string', 'mys.' + k + ' 必须在 zh.json');
    }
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

test('我的分享：无标题；底部标签栏移植网站钱袋卡片（选中档向上凸入 · 只有选中/未选中两档配色）', () => {
    // ① 左上角「我的分享」标题整块拆除（无可见标题，aria-label 兜无障碍）
    assert.ok(MY.indexOf('qqq-mys-title') < 0 && MY.indexOf('_ov._title') < 0, '面板标题已删（禁回潮）');
    assert.ok(CSS.indexOf('.qqq-mys-title') < 0 && CSS.indexOf('.qqq-mys-head') < 0, '标题 / 头部样式已删（禁回潮）');
    assert.ok(MY.indexOf("_ov._panel.setAttribute('aria-label'") > 0, '无可见标题时用 aria-label 兜住无障碍');
    // ② 标签栏贴面板底边（DOM 顺序：搜索 → 列表 → 标签栏）——禁再挂回头部块
    assert.ok(MY.indexOf('head.appendChild(tabs)') < 0 && MY.indexOf('panel.appendChild(head)') < 0, '不得再出现头部容器');
    const iTabs = MY.indexOf('panel.appendChild(tabs)');
    const iSearch = MY.indexOf('panel.appendChild(search)');
    const iList = MY.indexOf('panel.appendChild(listEl)');
    assert.ok(iTabs > 0 && iSearch > 0 && iList > iSearch && iTabs > iList, 'DOM 顺序必须是 搜索 → 列表 → 标签栏（栏贴底边）');
    // ③ 移植网站钱袋卡片（swww-tip.js tab rail）：未选中 = 栅栏底色 + 顶线；选中 = 面板同色 + 去顶线 + 金色底边条
    const tabs = CSS.slice(CSS.indexOf('.qqq-mys-tabs {'), CSS.indexOf('.qqq-mys-card {'));
    assert.ok(/display:\s*flex/.test(tabs) && /background:\s*var\(--card-bg\)/.test(tabs), '标签栏 = 底部栅栏（底色 --card-bg）');
    assert.ok(/border-radius:\s*0 0 9px 9px/.test(tabs), '圆角贴面板底（下圆上直）');
    const card = CSS.slice(CSS.indexOf('.qqq-mys-card {'), CSS.indexOf('.qqq-mys-card.on {'));
    assert.ok(/border-top:\s*1px solid var\(--border-color\)/.test(card) && /background:\s*var\(--card-bg\)/.test(card),
        '未选中 = 栅栏底色 + 顶部细线');
    const on = CSS.slice(CSS.indexOf('.qqq-mys-card.on {'), CSS.indexOf('.qqq-mys-card-name {'));
    assert.ok(/border-top:\s*none/.test(on), '选中档去掉顶线（与内容区连成一片）');
    assert.ok(/background:\s*var\(--background-color\)/.test(on), '选中档底色 = 内容面板底色 ⇒ 下往上凸入');
    assert.ok(/border-bottom-color:\s*var\(--yellow\)/.test(on), '选中档底边金色指示条（同网站钱袋卡片）');
    // ④ 系列淡色整体拆除（只有选中 / 未选中两档；主题机零 --mys-* 残留）
    assert.ok(CSS.indexOf('.qqq-mys-card[data-tab="chat"]') < 0 && CSS.indexOf('.qqq-mys-card[data-tab="page"]') < 0,
        '两系列配色规则已删（禁回潮）');
    assert.ok(MY.indexOf('b.dataset.tab = d[0]') > 0, '两张卡片仍带 data-tab（身份标识，不承载配色）');
    const THEME = read('server-app/core/qqqide-theme.js');
    assert.ok(THEME.indexOf('--mys-chat') < 0 && THEME.indexOf('--mys-page') < 0, '主题机禁残留 --mys-chat-* / --mys-page-*');
});
