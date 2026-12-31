// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// quest-store.js — 多任务持久化
//
// 真理层级：
//   ① all.json（楼层目录文件）— 唯一真理源，包含 conversation/houses 全量
//      写路径: _qqq/quests/q{n}.*/f{n}.*/all.json   via  bridge.fs.write（底层 _atomicWrite）
//      路径由 ID 前缀解析（startsWith），标题任意改不影响读写
//      文件名恒定 all.json，楼层编号仅在目录名中 → 目录改名时无需同步改文件
//   ② quest.sq3（SQLite）— 轻量索引 + quest 元数据，不存 conversation
//      写路径: qgs.project(dbPath, 'qqq.ai', {v:2, form:'doc'})
//
// 铁律：
//   ① all.json 是唯一真理源，quest.sq3 只存轻量索引 (~200 bytes/floor)
//   ② quest/floor ID 由 atomicIncr 原子分配，零竞态，绝不回退
//   ③ 楼层数据增量保存 — 每完成一个 House 立即写 all.json + sq3 索引
//   ④ 计数器自愈 — setup 时从 all.json 文件重建索引
//   ⑤ quest 目录名含标题（q{n}.{title}），方便人类阅读；改名不影响数据
//   ⑥ 双向对账 — 启动时磁盘 ↔ sq3 索引同步（发现新目录 + 清除幽灵条目）
//      幽灵条目只在「扫盘可信」时才清：quests/ 根 strict 探针两次说不在 = 可信；
//      「目录在而扫空」= 扫描不可信 → 本轮不清（否则一次坏扫盘会抹掉真索引）
//   ⑦ 彻底删除 — deleteQuest 同时清理 sq3 条目 + 文件系统目录
//   ⑧ 路径缓存预热 — rebuildIndexFromFiles / _syncIndexFromFs 扫描时填充缓存
//   ⑨ 元数据自愈 — sq3 缺失时从 all.json 重建 totalCostGe / floorTimings
//   ⑩ 重复编号修复 — repairDuplicateIds() 扫描并重命名同编号 quest/floor 目录
//      楼层改名时 all.json 无需同步改名，零重命名失败风险
//   ⑪ 楼层落盘唯一入口 — materializeFloor()：编号分配 + 独占建目录 + 高水位落号一步完成。
//      编号基线 = max(floor_counter, floor_hwm, 磁盘最大号) + 1；floor_hwm 只增不减
//      （上层目录被删/归档/云同步抖动 → 编号绝不回落二次分配）。
//      目录名生成唯一入口 = makeName()；路径只能 resolveFloorDir 解析，禁「再推导」目录名。
//   ⑫ 写盘目录复核 — all.json 写入前必 stat 确认楼层目录仍在且号段匹配
//      （ipc fs.write 底层 recursive mkdir 会自动复活被删/改名的目录 = 幽灵目录重复占号）
//
// ★ 中心大脑架构（2026-06-21）：
//   parent.__qqq_questIndex = []  — 同窗口三面板共享唯一 quest 索引数组
//   主面板（panelId=1）扫盘一次 → 写入共享索引 → 广播
//   侧面板直接读 parent.__qqq_questIndex，零拷贝、零延迟、零不一致
//   跨窗口通过 IPC sync 广播 quest-created/deleted/renamed 保持同步
//
// 存储结构:
//   Filesystem (真理源):
//    _qqq/quests/q{n}.{title}/f{n}.{question}//
//       all.json            ← 楼层全量（conversation + houses）★ 文件名恒定
//       img_*.png           ← 图片
//       all.txt             ← 纯导出快照，绝不回读
//
//   quest.sq3 (轻量索引):
//     index              → [{ id, numericId, title, createdAt, lastActiveAt }]
//     active             → 'qN'
//     quest.{id}         → { ctx, totalCostGe, floorTimings, serverDrift, rulesVersion, floors[] }
//     floor.{id}.{n}     → { _fDir, question, costWge, createdAt, savedAt }
//     quest_id_counter   → 原子自增 quest 编号
//     floor_counter.{id} → 原子自增 floor 编号（每 quest 独立）
// ============================================================================

var QuestStore = (function () {
    'use strict';

    var NS = 'qqq.ai';
    var INDEX_KEY = 'index';
    var ACTIVE_KEY = 'active';
    var QUEST_NS = 'quest';
    var FLOOR_NS = 'floor';

    var _qgs = null;
    var _rootDir = null;

    // ═══════════════════════════════════════════════════════════════
    // Bridge — 懒初始化 qgs handle，_rootDir 必须在 setProjectRoot 后可用
    // ═══════════════════════════════════════════════════════════════

    function _bridge() {
        if (_qgs) return _qgs;
        if (!_rootDir) {
            return null;
        }
        var dbPath = _rootDir + '/_qqq/alphal/quest.sq3';
        // 主窗口 parent.qgs 暴露 project() 工厂
        if (window.parent && window.parent.qgs && typeof window.parent.qgs.project === 'function') {
            _qgs = window.parent.qgs.project(dbPath, NS, { v: 2, form: 'doc' });
        } else if (window.qgs && typeof window.qgs.project === 'function') {
            _qgs = window.qgs.project(dbPath, NS, { v: 2, form: 'doc' });
        }
        if (_qgs) {
            // [silent] bridge OK
        } else {
            console.warn('[quest-store] bridge FAIL: no qgs.project API');
        }
        return _qgs;
    }

    // ═══════════════════════════════════════════════════════════════
    // ★ 目录编号解析唯一入口（quest / floor）
    //   标题为空时（纯图片消息 / 标题被消毒成空）_makeName 返回裸 "qN" / "fN"（无点）。
    //   编号仲裁、读写路径解析、重复修复、启动对账**全部**经这里取号——禁在别处重写这条正则：
    //   漏一处该目录对那处即隐形（编号回落 → 同号二次分配 → 新楼层盖进旧楼层 DOM，
    //   且 all.json 被「完结密封」挡住永不落盘）。
    // ═══════════════════════════════════════════════════════════════
    var _RE_QUEST_DIR = /^q(\d+)(?:\.|$)/;
    var _RE_FLOOR_DIR = /^f(\d+)(?:\.|$)/;
    function _questNumOfDir(name) {
        var m = _RE_QUEST_DIR.exec(String(name || ''));
        return m ? parseInt(m[1], 10) : 0;
    }
    function _floorNumOfDir(name) {
        var m = _RE_FLOOR_DIR.exec(String(name || ''));
        return m ? parseInt(m[1], 10) : 0;
    }
    // 目录名标题段（裸 "f7" / "q49" → ''）
    function _nameTitle(name) {
        var s = String(name || '');
        var i = s.indexOf('.');
        return i > 0 ? s.slice(i + 1) : '';
    }
    // match 形状数组（[全文, 编号, 标题]），供既有 m[1]/m[2] 读法零改动复用
    function _questDirInfo(name) {
        var s = String(name || '');
        var n = _questNumOfDir(s);
        return n > 0 ? [s, String(n), _nameTitle(s)] : null;
    }
    function _floorDirInfo(name) {
        var s = String(name || '');
        var n = _floorNumOfDir(s);
        return n > 0 ? [s, String(n), _nameTitle(s)] : null;
    }

    // ═══════════════════════════════════════════════════════════════
    // ★ 目录名生成唯一入口（makeName）
    //   标题为空（纯图片消息 / 标题被消毒成空）→ 裸 "qN" / "fN"，与 _questNumOfDir/_floorNumOfDir 配套。
    //   消毒规则只准存在这一份：任何"再来一次"的副本都会造出同号第二个目录（→ 盖楼 / 读空）。
    // ═══════════════════════════════════════════════════════════════
    function _makeName(prefix, num, text) {
        var MAX_BYTES = 100;
        if (!text) return prefix + num;
        var bytes = new TextEncoder().encode(text);
        var end = Math.min(MAX_BYTES, bytes.length);
        while (end > 0 && (bytes[end] & 0xC0) === 0x80) { end--; }
        var sanitized = new TextDecoder().decode(bytes.slice(0, end))
            .replace(/[\x00-\x1f\x7f-\x9f]/g, '')
            .replace(/[\\\/:*?"<>|]/g, '_')
            .replace(/[\u200B-\u200D\uFEFF\u200E\u200F]/gu, '')
            .replace(/\s+/g, ' ')
            .trim();
        sanitized = sanitized.replace(/^\.+/, '').replace(/\.+$/, '');
        var RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/;
        if (RESERVED.test(sanitized.toUpperCase()) || RESERVED.test(sanitized.toUpperCase().replace(/\..*/, ''))) {
            sanitized = '_' + sanitized;
        }
        if (!sanitized) return prefix + num;
        return prefix + num + '.' + sanitized;
    }

    // ═══════════════════════════════════════════════════════════════
    // 底层原子读写 — 所有操作经过这里
    // ═══════════════════════════════════════════════════════════════

    async function _get(key) {
        var b = _bridge();
        if (!b) return null;
        try {
            var v = await b.get(key);
            return v;
        } catch (e) {
            console.error('[quest-store] _get(' + key + ') ERROR:', e && e.message);
            return null;
        }
    }

    async function _setNow(key, value) {
        var b = _bridge();
        if (!b) return;
        try {
            await b.setNow(key, value);
        } catch (e) {
            console.error('[quest-store] _setNow(' + key + ') ERROR:', e && e.message);
        }
    }

    // ═══════════════════════════════════════════════════════════════
    // ★ 中心大脑：共享 quest 索引（同窗口三面板读同一引用，零拷贝）★
    // ═══════════════════════════════════════════════════════════════

    // ★ 索引归属比较（路径归一 + Windows 大小写不敏感变体）
    function _sameRoot(a, b) {
        if (!a || !b) return false;
        var x = String(a).replace(/\\/g, '/').replace(/\/$/, '');
        var y = String(b).replace(/\\/g, '/').replace(/\/$/, '');
        return x.toLowerCase() === y.toLowerCase();
    }

    function _idx() {
        try {
            if (parent && Array.isArray(parent.__qqq_questIndex)) {
                // ★ 索引项目归属（唯一判定点在 setProjectRoot 与这里）：共享数组住在顶层 window，
                //   换主文件夹只重载面板 iframe（顶层不重载）→ 旧项目残留数组会冒充本项目索引：
                //   任务列表串项目、create() 与陌生编号连撞 5 次恒抛 cannot allocate free quest id、
                //   写盘时把旧项目整份索引灌进本项目 quest.sq3。无归属戳的旧数组一律不可用。
                if (_rootDir && !_sameRoot(parent.__qqq_questIndexRoot, _rootDir)) return null;
                return parent.__qqq_questIndex;
            }
        } catch (_) { }
        return null;
    }

    // ═══════════════════════════════════════════════════════════
    // ★ 新条目寄存（q519 实锤）：create() 把新 quest 推进共享索引后，落盘若被瞬时锁挡下（EPERM），
    //   任何一次兄弟面板触发的 invalidateIndex（quest-created / quest-renamed 广播）都会用 sq3
    //   旧副本**整体覆盖**共享数组 → 新 quest 当场从索引消失（卡片/楼层/磁盘目录全在，
    //   只有任务列表与 q2 豆腐块当它不存在）。
    //   对策：作废旧数组前先寄存，重建时把「刚建出来（10 分钟内）」且缺项的条目并回去。
    //   删除不受影响（删除走显式 splice + deleteQuest，旧数组里本来就没它）；
    //   窗口外的旧条目一律不并（宁可缺也不造幽灵条目，幽灵由扫盘对账处理）。
    // ═══════════════════════════════════════════════════════════
    var _CARRY_TTL_MS = 10 * 60 * 1000;
    function _stashIndexForCarry() {
        try {
            if (!parent || !Array.isArray(parent.__qqq_questIndex) || !parent.__qqq_questIndex.length) return;
            var now = Date.now();
            var prev = parent.__qqq_questIndexCarry;
            var arr = parent.__qqq_questIndex.slice();
            // ★ 叠加寄存：短时间连续两次失效（自己的 + 兄弟面板的）不得把上一次的寄存件覆盖掉
            if (prev && Array.isArray(prev.arr) && _sameRoot(prev.root, _rootDir) && prev.at && (now - prev.at) <= _CARRY_TTL_MS) {
                var have = {};
                for (var i = 0; i < arr.length; i++) { if (arr[i] && arr[i].id) have[arr[i].id] = 1; }
                for (var j = 0; j < prev.arr.length; j++) {
                    var e = prev.arr[j];
                    if (e && e.id && !have[e.id]) { arr.push(e); have[e.id] = 1; }
                }
            }
            parent.__qqq_questIndexCarry = { arr: arr, root: _rootDir || null, at: now };
        } catch (_) { }
    }
    // 把寄存的「刚建出来的」条目并回 arr（原地）。返回并入条数。
    function _carryIndexInto(arr) {
        if (!Array.isArray(arr)) return 0;
        try {
            var c = parent && parent.__qqq_questIndexCarry;
            if (!c || !Array.isArray(c.arr) || !_sameRoot(c.root, _rootDir)) return 0;
            var now = Date.now();
            if (!c.at || (now - c.at) > _CARRY_TTL_MS) { parent.__qqq_questIndexCarry = null; return 0; }
            var have = {};
            for (var i = 0; i < arr.length; i++) { if (arr[i] && arr[i].id) have[arr[i].id] = 1; }
            var n = 0;
            for (var j = 0; j < c.arr.length; j++) {
                var e = c.arr[j];
                if (!e || !e.id || have[e.id]) continue;
                if (!e.createdAt || (now - e.createdAt) > _CARRY_TTL_MS) continue;   // 只救刚建出来的
                arr.push(e); have[e.id] = 1; n++;
            }
            if (n) console.warn('[quest-store] index carry-over: restored ' + n + ' freshly created quest(s) dropped by a stale reload');
            return n;
        } catch (_) { return 0; }
    }

    function _setIdx(arr) {
        try {
            // ★ null 始终允许（invalidateIndex 清空用）；
            //   数组仅在共享索引为空时写入（第一写者胜，防侧面板覆盖主面板结果）
            if (arr === null) _stashIndexForCarry();
            if (arr === null || !parent.__qqq_questIndex || parent.__qqq_questIndex.length === 0) {
                parent.__qqq_questIndex = arr;
                parent.__qqq_questIndexRoot = _rootDir || null;   // ★ 归属戳随数组同生
                return true;
            }
            return false;
        } catch (_) { return false; }
    }

    // ═══════════════════════════════════════════════════════════════
    // 构造函数
    // ═══════════════════════════════════════════════════════════════

    function QuestStore() {
        this._onChangeCbs = [];
    }

    // ★ 目录名生成唯一入口（面板一律调它）
    QuestStore.prototype.makeName = function (prefix, num, text) {
        return _makeName(prefix, num, text);
    };

    QuestStore.prototype.setProjectRoot = function (rootDir) {
        if (rootDir && typeof rootDir === 'string') {
            var _newRoot = rootDir.replace(/\\/g, '/').replace(/\/$/, '');
            // ★ 换根即弃旧索引：本窗口共享数组属于上一个项目 → 必须先作废（_idx 的归属闸同判），
            //   否则重载后的面板直接 early-return 到旧数组，磁盘对账（_syncIndexFromFs）永远不跑
            try {
                if (parent && parent.__qqq_questIndex && !_sameRoot(parent.__qqq_questIndexRoot, _newRoot)) {
                    console.warn('[quest-store] setProjectRoot: dropping shared index of ' + (parent.__qqq_questIndexRoot || '(unknown)') + ' (' + parent.__qqq_questIndex.length + ' entries) for root ' + _newRoot);
                    parent.__qqq_questIndex = null;
                    parent.__qqq_questIndexRoot = null;
                    parent.__qqq_questIndexCarry = null;   // ★ 换项目 = 寄存件作废（跨项目并条目 = 串项目）
                }
            } catch (_) { }
            _rootDir = _newRoot;
            _qgs = null;
            _questDirCache = {};
            _floorDirCache = {};
            _floorManifest = {};
            // [silent] setProjectRoot
        } else if (rootDir === null) {
            // ★ workspace 拆卸时清空（共享索引一并作废：它属于已拆掉的那个项目）
            try {
                if (parent) { parent.__qqq_questIndex = null; parent.__qqq_questIndexRoot = null; parent.__qqq_questIndexCarry = null; }
            } catch (_) { }
            _rootDir = null;
            _qgs = null;
            _questDirCache = {};
            _floorDirCache = {};
            _floorManifest = {};
        }
    };

    QuestStore.prototype.getProjectRoot = function () {
        return _rootDir;
    };

    // ★ 外部失效索引（跨面板同步后强制重载）
    //   同窗口：共享索引已被发送方原地修改，reload 产生短暂空窗但 sq3 数据一致
    //   跨窗口：sq3 已被另一窗口更新，必须从 sq3 重载到共享索引
    //   返回 Promise：确保调用方 await 后共享索引确已从 sq3 重载
    QuestStore.prototype.invalidateIndex = function () {
        // ★ 清空共享索引 → 下次 list() 触发 _ensureIndex 从 sq3 重新加载
        _setIdx(null);
        var _pending = _indexLoadPromise;
        _indexLoadPromise = null;
        if (_pending) {
            return _pending.then(function () { });
        }
        return Promise.resolve();
    };
    // 返回 true 表示有项目绑定，false 表示无（上层可据此拒绝操作）
    // 项目守卫：设置后，无 _rootDir 时所有写入操作在 _bridge() 层自动阻断
    QuestStore.prototype.requireProjectForWrites = function (val) {
        // 标记已调用；实际守卫在 _bridge() → null 阻断
        if (val) {
            // [silent] requireProjectForWrites
        }
    };

    QuestStore.prototype.hasProjectRoot = function () {
        return !!_rootDir;
    };

    // ═══════════════════════════════════════════════════════════════
    // 跨窗口通知
    // ═══════════════════════════════════════════════════════════════

    QuestStore.prototype.onChange = function (cb) {
        this._onChangeCbs.push(cb);
    };

    // ★ workspace 切换时清空所有回调
    QuestStore.prototype.clearOnChange = function () {
        this._onChangeCbs = [];
    };

    // ═══════════════════════════════════════════════════════════════
    // ★ 用户改名意图（活过索引重载）—— q490 实锤：IDE 里改任务名「改了没反应」
    //   索引 blob 是 pendingRename 的唯一落盘载体。那一次写盘没落地（EPERM / 桥调用失败 /
    //   旧副本回写），标记就跟着一起没了；此后任何一次索引重载（跨面板 quest-renamed 广播
    //   → invalidateIndex、切项目、恢复）都会在 _syncIndexFromFs 里把 title 直接对齐到
    //   磁盘旧目录名（惰性改名还没跑），用户刚改的名字当场被打回，且零日志零提示。
    //   意图必须活在索引之外：parent 级（同窗口三面板共享）、重载时优先于磁盘旧名。
    //   失效条件 = 磁盘名追上（lazyRenameScan 成功）/ 用户再改一次（覆盖）/ 过期 24h。
    // ═══════════════════════════════════════════════════════════════
    var _INTENT_TTL_MS = 24 * 60 * 60 * 1000;
    function _intentBox() {
        try {
            if (!parent) return null;
            if (!parent.__qqq_renameIntent) parent.__qqq_renameIntent = {};
            return parent.__qqq_renameIntent;
        } catch (_) { return null; }
    }
    function _intentSet(id, title) {
        var box = _intentBox();
        if (!box || !id || !title) return;
        box[id] = { title: String(title), at: Date.now() };
    }
    function _intentGet(id) {
        var box = _intentBox();
        if (!box || !id) return null;
        var it = box[id];
        if (!it || typeof it.title !== 'string' || !it.title) return null;
        if (!it.at || (Date.now() - it.at) > _INTENT_TTL_MS) { delete box[id]; return null; }
        return it;
    }
    function _intentClear(id) {
        var box = _intentBox();
        if (box && id && box[id]) delete box[id];
    }
    // ★ 写后自证：索引 blob 里这条标题是否真的进去了（禁假成功）
    async function _indexTitlePersisted(id, title) {
        var raw = await _get(INDEX_KEY);
        if (!Array.isArray(raw)) return false;
        for (var i = 0; i < raw.length; i++) {
            if (raw[i] && raw[i].id === id) {
                return raw[i].title === title && raw[i].pendingRename === true;
            }
        }
        return false;
    }

    function _notify(store, type, questId, extra) {
        if (!store._onChangeCbs.length) return;
        var payload = { type: type, questId: questId };
        if (extra) Object.assign(payload, extra);
        for (var i = 0; i < store._onChangeCbs.length; i++) {
            try { store._onChangeCbs[i](payload); } catch (_) { }
        }
    }

    // ═══════════════════════════════════════════════════════════════
    // Index — quest 列表（唯一入口，懒加载 + 自愈）
    // ★ 中心大脑：parent.__qqq_questIndex 是唯一真理源
    // ═══════════════════════════════════════════════════════════════

    // ★ 并发锁：三面板同时启动时只做一次 fs.list，后续面板等同一 Promise
    var _indexLoadPromise = null;
    // ★ 主面板判定（?panel=1 或无参数=中面板），仅中面板执行磁盘扫描
    var _isMainPanel = (function () {
        try {
            var m = location.search.match(/panel=(\d)/);
            return !m || parseInt(m[1], 10) === 1;
        } catch (_) { return true; }
    })();

    QuestStore.prototype._ensureIndex = async function () {
        // ★ 中心大脑：若共享索引已存在且非空 → 直接返回（已加载）
        var shared = _idx();
        if (shared && shared.length > 0) return;

        if (!_isMainPanel) {
            // ★ 侧面板：等主面板完成加载（轮询 parent.__qqq_questIndex）
            //   绝不写共享索引（防止覆盖主面板的 _syncIndexFromFs 结果）
            for (var attempt = 0; attempt < 80; attempt++) {
                shared = _idx();
                if (shared && shared.length > 0) return;
                if (parent && parent.__qqq_questIndexLoading) {
                    await new Promise(function (r) { setTimeout(r, 100); });
                    continue;
                }
                await new Promise(function (r) { setTimeout(r, 100); });
            }
            // ★ 超时（8s）：主面板未响应 → 自己读 sq3 应急（不写共享索引）
            var raw = await _get(INDEX_KEY);
            if (raw && Array.isArray(raw) && raw.length > 0) {
                _carryIndexInto(raw);   // ★ 刚建出来的条目并回（见 _carryIndexInto），防应急重建也把它冲掉
                _setIdx(raw);
            }
            return;
        }

        // ★ 主面板：唯一扫盘者。用 _indexLoadPromise 串行化（模块级锁，防主面板重复加载）
        if (_indexLoadPromise) return _indexLoadPromise;
        // ★ 同步设标记+空占位（必须在 await 前，防侧面板读到 undefined/null）
        if (parent) { parent.__qqq_questIndexLoading = true; _setIdx([]); }
        _indexLoadPromise = (async () => {
            try {
                var raw = await _get(INDEX_KEY);
                var idx = (raw && Array.isArray(raw)) ? raw.slice() : [];
                // ★ 原地替换占位数组内容（保留引用，侧面板可见）
                var cur = _idx();
                if (cur) {
                    cur.length = 0;
                    for (var ci = 0; ci < idx.length; ci++) { cur.push(idx[ci]); }
                } else {
                    _setIdx(idx);
                }
                // ★ 寄存条目并回（见 _carryIndexInto）+ 当场落盘：不落盘的话下一次旧副本回写又把它冲掉
                if (_carryIndexInto(_idx()) > 0) await _saveIndex();
                await _healIndex();
                await this._syncIndexFromFs();
                // ★ 加固（2026-06-25）：最终保险 — 确保 counter ≥ 索引最大 ID
                //   _syncIndexFromFs 只对 "新发现" 的 quest 更新 counter，
                //   若所有 quest 均在索引中则跳过 → counter 可能长期偏低而不被发现
                _healCounterFromIndex();
                // ★ 根因修复（2026-08-08）：floor_counter 启动对账
                //   计数器仅作建议值，磁盘是最终仲裁者 — 每 quest 扫盘取最大楼层号，
                //   counter < max+1 时提升（q147 事故：counter 与磁盘脱节 → 分配已存在编号）
                await _healFloorCounters(this);
            } catch (e) {
                console.warn('[quest-store] _ensureIndex failed:', e && e.message);
                if (!_idx()) _setIdx([]);
            } finally {
                _indexLoadPromise = null;
                if (parent) parent.__qqq_questIndexLoading = false;
            }
        })();
        return _indexLoadPromise;
    };

    // ★ 计数器自愈：若 quest_id_counter 未初始化，从 index 推最大 ID 种子
    async function _healIndex() {
        var b = _bridge();
        if (!b) return;
        try {
            var cur = await b.get('quest_id_counter');
            if (!cur || !(typeof cur === 'number' && cur > 0)) {
                var idx = _idx() || [];
                var maxN = 0;
                for (var i = 0; i < idx.length; i++) {
                    var n = idx[i].numericId || 0;
                    if (n > maxN) maxN = n;
                }
                if (maxN > 0) {
                    await b.setNow('quest_id_counter', maxN);
                    // [silent] seeded quest_id_counter
                }
            }
        } catch (e) {
            console.warn('[quest-store] _healIndex seed failed:', e && e.message);
        }
    }

    // ★ 根因修复（2026-08-08）：floor_counter 启动对账（仅主面板，一次扫盘）
    //   磁盘最大楼层号 + 1 为下限；防计数器长期脱节（repair 改名 / 手动复制 quest 目录）
    //   顺带检测 floor 同号多目录 → 触发 repairDuplicateIds 收敛脏数据（断链修复：
    //   此前仅 quest 级重复才触发 repair，floor 级重复永远残留）
    async function _healFloorCounters(store) {
        var b = _bridge();
        if (!b || !_rootDir || !_isMainPanel) return;
        var bf = _bridgeFs();
        if (!bf) return;
        var idx = _idx() || [];
        var _floorDupQuestIds = [];
        for (var i = 0; i < idx.length; i++) {
            var e = idx[i];
            try {
                var qDirName = _questDirCache[e.id] || await _resolveQuestDirName(e.id);
                if (!qDirName) continue;
                //   strict：列目录真失败（权限/占用/杀软）必须招错，禁把「列不出来」当成「零楼层目录」
                var entries = await _safeList(_rootDir + '/_qqq/quests/' + qDirName, true);
                var maxN = 0;
                var _seenNums = {};
                for (var j = 0; j < entries.length; j++) {
                    var m = _floorDirInfo(entries[j].name);
                    if (m) {
                        var n = parseInt(m[1], 10);
                        if (n > maxN) maxN = n;
                        if (_seenNums[n] && _floorDupQuestIds.indexOf(e.id) < 0) _floorDupQuestIds.push(e.id);
                        _seenNums[n] = true;
                    }
                }
                if (maxN <= 0) {
                    // ★ 空 quest 壳自愈（2026-08-09）：有目录但零 f{n} 楼层目录且 mtime 超 30 分钟 → 归档 .trash
                    //   来源：草稿晋升 mkdir 后崩溃/强杀（楼层目录都未建成）/ 空壳楼层全部归档后的二次收敛
                    //   30 分钟阈值：建楼中楼层目录必已存在（mkdir 先于发送），零 f 目录 ≠ 活跃建楼
                    // ★ 复核闸（2026-10-14）：单次列表禁作「空壳」唯一证据（扫盘瞬时坏结果会把真 quest 归档走）——
                    //   复扫一次：复扫失败或见到 f{n} 目录 → 本轮跳过归档（下轮扫盘再收敛）
                    var _recheck = null;
                    try { _recheck = await _safeList(_rootDir + '/_qqq/quests/' + qDirName, true); } catch (_) { _recheck = null; }
                    if (!_recheck) {
                        console.warn('[quest-store] _healFloorCounters: recheck scan failed — empty-shell archive skipped for ' + e.id);
                        continue;
                    }
                    var _sawF = false;
                    for (var _rj = 0; _rj < _recheck.length; _rj++) {
                        if (_floorNumOfDir(_recheck[_rj].name) > 0) { _sawF = true; break; }   // ★ 认裸 f{n} 目录（旧 /^f\d+\./ 对裸名隐形）
                    }
                    if (_sawF) {
                        console.warn('[quest-store] _healFloorCounters: empty-shell archive skipped for ' + e.id + ' (floor dirs seen on recheck)');
                        try { if (window.__crashNet) window.__crashNet.throttled('qidx-archive-skip', 30000, { kind: 'qidx-anomaly', what: 'archive-skip:' + e.id }); } catch (_) { }
                        continue;
                    }
                    try {
                        var _stQz = await bf.stat(_rootDir + '/_qqq/quests/' + qDirName);
                        if (_stQz && _stQz.mtimeMs && (Date.now() - _stQz.mtimeMs) > 30 * 60 * 1000) {
                            var _trashQBase = _rootDir + '/_qqq/quests/.trash/';
                            await bf.mkdir(_trashQBase);
                            try {
                                await bf.rename(_rootDir + '/_qqq/quests/' + qDirName, _trashQBase + qDirName);
                                console.log('[quest-store] _healFloorCounters: archived empty quest dir ' + qDirName + ' to .trash');
                                // ★ 2026-08-10: 归档后立即从索引移除（防幽灵 quest：UI 仍显示空白 q177 →
                                //   发消息 → _ensureQuestDir 重建同名目录 → 空壳复活，旧数据永久困在 .trash）
                                try {
                                    var _archIdx = _idx() || [];
                                    for (var _axi = 0; _axi < _archIdx.length; _axi++) {
                                        if (_archIdx[_axi].id === e.id) {
                                            _archIdx.splice(_axi, 1);
                                            break;
                                        }
                                    }
                                    var _archQ = await b.get(QUEST_NS + '.' + e.id);
                                    if (_archQ && _archQ.floors) {
                                        for (var _axfi = 0; _axfi < _archQ.floors.length; _axfi++) {
                                            await b.del(FLOOR_NS + '.' + e.id + '.' + _archQ.floors[_axfi].n);
                                        }
                                    }
                                    await b.del(QUEST_NS + '.' + e.id);
                                    _invalidatePathCache(e.id);
                                    await _saveIndex();
                                    if (store) _notify(store, 'quest-deleted', e.id);
                                } catch (_eAx) { }
                                i--;  // ★ 索引已 splice 当前项 → 回退游标防跳项
                            } catch (_eQr) { }
                        }
                    } catch (_eQz) { }
                    continue;
                }
                var key = 'floor_counter.' + e.id;
                var cur = await b.get(key);
                if (typeof cur !== 'number' || isNaN(cur)) cur = 0;  // ★ 键缺失也 seed（sq3 重建/清理竞态后 counter 丢失 → 首号撞磁盘）
                // ★ 2026-08-16: 语义统一为「已分配最大号」（与 commitFloorNum/nextFloorNum seed 一致）。
                //   旧实现写 maxN+1（下一个号语义）→ nextFloorNum 再 +1 → 每次 heal 后下一次发送跳号
                //   （q197 事故：f1 后 heal → 第二条消息变 f3，f2 蒸发；f3 后 heal → 第三条变 f5，f4 蒸发）
                if (maxN > cur) {
                    await b.setNow(key, maxN);
                    console.log('[quest-store] _healFloorCounters: ' + key + ' ' + (cur || 0) + ' → ' + maxN);
                }
                // ★ 高水位（floor_hwm）同步只增：编号基包含它 → 顶层目录被删/归档也不回落
                var _hkey = 'floor_hwm.' + e.id;
                var _hcur = await b.get(_hkey);
                if (typeof _hcur !== 'number' || isNaN(_hcur) || maxN > _hcur) {
                    var _hseed = Math.max(maxN, (typeof cur === 'number' && !isNaN(cur)) ? cur : 0);
                    if (_hseed > 0) {
                        await b.setNow(_hkey, _hseed);
                        console.log('[quest-store] _healFloorCounters: ' + _hkey + ' ' + (typeof _hcur === 'number' ? _hcur : '?') + ' → ' + _hseed);
                    }
                }
            } catch (_) { }
        }
        // ★ floor 同号多目录（历史碰撞残留）→ 触发 repair 改名合并（读路径有 all.json 优先兜底，
        //   但重复目录应被收敛，而非永远残留占号）
        if (_floorDupQuestIds.length && store) {
            console.warn('[quest-store] _healFloorCounters: floor dup in ' + _floorDupQuestIds.join(', ') + ' — triggering repairDuplicateIds');
            setTimeout(function () {
                store.repairDuplicateIds().catch(function (_e) { console.warn('[quest-store] floor-dup auto-repair failed:', _e && _e.message); });
            }, 2000);
        }
    }

    // ★ 加固（2026-06-25）：确保 quest_id_counter ≥ 索引中最大 ID
    //   _syncIndexFromFs 的 counter 更新只覆盖 "新发现" 的 quest，
    //   若所有 quest 均已在索引中则跳过 — counter 长期偏低时不会被发现
    async function _healCounterFromIndex() {
        var b = _bridge();
        if (!b) return;
        var idx = _idx() || [];
        var maxN = 0;
        for (var i = 0; i < idx.length; i++) {
            var n = idx[i].numericId || 0;
            if (n > maxN) maxN = n;
        }
        if (maxN <= 0) return;
        try {
            var cur = await b.get('quest_id_counter');
            if (!cur || !(typeof cur === 'number' && cur >= maxN)) {
                await b.setNow('quest_id_counter', maxN);
                console.log('[quest-store] _healCounterFromIndex: fixed quest_id_counter ' + (cur || '?') + ' → ' + maxN);
            }
        } catch (e) {
            console.warn('[quest-store] _healCounterFromIndex failed:', e && e.message);
        }
    }

    // ★ 双向对账：磁盘 ↔ sq3 索引
    //   ① 磁盘有、索引无 → 自动发现（备份还原 / 手动复制 quest 目录）
    //   ② 索引有、磁盘无 → 自动清除（手动删文件夹）
    //   ③ 同编号多目录 → 警告 + 仅保留一条（其余需手动 repairDuplicateIds）
    var _syncLock = null;  // ★ 防并发（_ensureIndex 与手动调用未可同时跑）
    QuestStore.prototype._syncIndexFromFs = async function () {
        if (_syncLock) return _syncLock;
        _syncLock = (async () => {
            try {
                var bf = _bridgeFs();
                if (!bf || !_rootDir) return;

                // 扫描磁盘 → diskList（按 ID 分组，检测重复）
                var diskById = {};   // qId → [{ name, title, numericId }]
                try {
                    var list = await _safeList(_rootDir + '/_qqq/quests');
                    for (var i = 0; i < list.length; i++) {
                        if (!list[i].isDir) continue;
                        var m = _questDirInfo(list[i].name);
                        if (m) {
                            var did = 'q' + m[1];
                            if (!diskById[did]) diskById[did] = [];
                            diskById[did].push({ name: list[i].name, title: m[2], numericId: parseInt(m[1], 10) });
                        }
                    }
                } catch (_) { return; }

                // 检测同编号多目录
                var dupIds = [];
                var diskIds = Object.keys(diskById);
                for (var di = 0; di < diskIds.length; di++) {
                    if (diskById[diskIds[di]].length > 1) {
                        dupIds.push(diskIds[di]);
                    }
                }
                if (dupIds.length) {
                    console.error('[quest-store] ⚠️ DUPLICATE QUEST IDS DETECTED: ' + dupIds.join(', ') + ' — auto-repairing via repairDuplicateIds()');
                    for (var zi = 0; zi < dupIds.length; zi++) {
                        var zid = dupIds[zi];
                        var names = diskById[zid].map(function (d) { return d.name; });
                        console.error('[quest-store]   ' + zid + ' → ' + names.join(' | '));
                    }
                    // ★ 加固（2026-06-25）：检测到碰撞 → 立即自动修复，不再仅打日志
                    //   延迟 2s 执行（fire-and-forget），不阻塞启动流程
                    // ★ 调度去重（2026-08-09）：boot 期多面板/多调用点会重复检测同一碰撞 →
                    //   只调度一次，其余跳过（否则每次启动刷一串 fixed=0 的重复修复日志）
                    var _repairScheduled = false;
                    try { _repairScheduled = !!(parent && parent.__qqq_repairScheduled); } catch (_) { }
                    if (!_repairScheduled) {
                        try { if (parent) parent.__qqq_repairScheduled = true; } catch (_) { }
                        var _store = this;
                        setTimeout(function () { _store.repairDuplicateIds().catch(function (_e) { console.warn('[quest-store] auto-repair failed:', _e && _e.message); }); }, 2000);
                    } else {
                        console.log('[quest-store] duplicate repair already scheduled, skip');
                    }
                }

                // 索引 → idxMap（id → entry）
                var idx = _idx() || [];
                var idxMap = {};
                for (var j = 0; j < idx.length; j++) {
                    idxMap[idx[j].id] = idx[j];
                }

                // ① 减法：索引有、磁盘无 → 踢出
                // ★ 30s 宽限期：questStore.create() 先写索引，_ensureQuestDir() 后建目录，
                //   这中间若 _syncIndexFromFs 运行会误删刚创建但目录未建的 quest
                // ★ 信任闸（2026-10-14）：单次磁盘列表禁作「判死」唯一证据——扫盘可能给瞬时坏结果
                //   （壳层 fs.list 出错恒回空数组、无错误信号；空/缺项列表会把真 quest 误判已删，
                //   索引里减掉它们 → 各面板豆腐块闪「新 quest」，下一轮扫盘才发现又加回）。
                //   闸门：候选先 stat 复核目录名（在场=不踢）→ 再对整目录二次复扫，两扫都缺才踢出
                //   （并照旧清理 sq3 数据）；空列表而索引有超龄条目时，只有 quests/ 根 strict 探针
                //   两次都说「不存在」才当可信空扫描（见下方两义分流），探不清/目录仍在 = 本轮不做减法
                var stale = [];
                var _rootGoneIds = {};   // ★ 目录级消失（quests/ 根不在）→ 只拆索引，保留 sq3 行
                var _now = Date.now();
                var _suspects = [];
                for (var k = 0; k < idx.length; k++) {
                    if (!diskById[idx[k].id]) {
                        var _age = _now - (idx[k].createdAt || 0);
                        if (_age < 30000) continue;  // ★ 30s 内新建 → 暂不踢，等目录落地
                        _suspects.push(idx[k].id);
                    }
                }
                if (_suspects.length) {
                    if (!diskIds.length) {
                        // ★ 空扫描两义分流：空列表可能是 ①扫盘瞬时坏结果 ②quests/ 目录整个不在了。
                        //   旧实现把两者当同一件事（一律放弃裁剪）→ 目录级丢失后索引永不收敛：
                        //   任务列表恒挂着打开全空白的幽灵任务（列表非空、点进去没内容 = 明显 bug）。
                        //   唯一客观区分 = quests/ 根 strict 探针：两次都说「不在」→ 空扫描可信，照常裁剪；
                        //   探不清 / 目录仍在 → 维持旧保护（宁可留幽灵，不可误删活索引）。
                        var _qsState = await _probeQuestsRoot();
                        if (_qsState === 'missing' || _qsState === 'notdir') {
                            console.warn('[quest-store] _syncIndexFromFs: quests/ root is ' + (_qsState === 'missing' ? 'MISSING' : 'NOT A DIR') + ' — pruning ' + _suspects.length + ' orphan entr(ies) (disk provably absent)');
                            try { if (window.__crashNet) window.__crashNet.throttled('qidx-quests-root-gone', 60000, { kind: 'qidx-anomaly', what: 'quests-root-' + _qsState, n: _suspects.length }); } catch (_) { }
                            // ★ 只拆索引、保留 sq3 里的 quest/floor 行：目录级消失多为外部删/未完成还原，
                            //   目录哪天拷回来，编号与元数据（totalCostGe/serverDrift/floors）原地接上（零损失恢复）；
                            //   留在 sq3 的孤儿行无害（不参与任何读路径，编号由 counter/hwm 单调占位，不会二次分配）
                            for (var sxs = 0; sxs < _suspects.length; sxs++) {
                                stale.push(_suspects[sxs]);
                                _rootGoneIds[_suspects[sxs]] = true;
                            }
                        } else {
                            console.warn('[quest-store] _syncIndexFromFs: disk scan returned EMPTY while index holds ' + _suspects.length + ' aged entr(ies) — prune aborted (suspect transient scan result)');
                            try { if (window.__crashNet) window.__crashNet.throttled('qidx-scan-empty', 30000, { kind: 'qidx-anomaly', what: 'empty-scan-prune-aborted', n: _suspects.length }); } catch (_) { }
                        }
                    } else {
                        // 复核一：stat 索引记录的目录名 —— 目录仍在 = 一次坏结果，绝不踢
                        var _miss = [];
                        for (var sx0 = 0; sx0 < _suspects.length; sx0++) {
                            var _dn = (idxMap[_suspects[sx0]] && idxMap[_suspects[sx0]].dirName) || _questDirCache[_suspects[sx0]] || '';
                            var _alive = false;
                            if (_dn) {
                                try { var _stx = await bf.stat(_rootDir + '/_qqq/quests/' + _dn); _alive = !!_stx; } catch (_) { }
                            }
                            if (!_alive) _miss.push(_suspects[sx0]);
                        }
                        // 复核二：整目录二次复扫（与首扫取交集 —— 两扫都缺才算真删）
                        if (_miss.length) {
                            await new Promise(function (r) { setTimeout(r, 120); });
                            var _disk2 = null;
                            try {
                                var _list2 = await _safeList(_rootDir + '/_qqq/quests');
                                _disk2 = {};
                                for (var l2 = 0; l2 < _list2.length; l2++) {
                                    if (!_list2[l2].isDir) continue;
                                    var _m2 = _questDirInfo(_list2[l2].name);
                                    if (_m2) _disk2['q' + _m2[1]] = true;
                                }
                            } catch (_) { _disk2 = null; }
                            if (!_disk2) {
                                console.warn('[quest-store] _syncIndexFromFs: recheck scan failed — prune deferred for ' + _miss.length + ' entr(ies)');
                            } else {
                                var _kept = 0;
                                for (var sx1 = 0; sx1 < _miss.length; sx1++) {
                                    if (_disk2[_miss[sx1]]) _kept++; else stale.push(_miss[sx1]);
                                }
                                if (_kept) {
                                    console.warn('[quest-store] _syncIndexFromFs: kept ' + _kept + ' entr(ies) missing from first scan (present on recheck)');
                                    try { if (window.__crashNet) window.__crashNet.throttled('qidx-recheck-kept', 30000, { kind: 'qidx-anomaly', what: 'recheck-kept', kept: _kept }); } catch (_) { }
                                }
                            }
                        }
                    }
                }

                // ★ 减法落地（两路共用：复扫判决 + quests 根缺失判决）
                if (stale.length) {
                    var _staleSet = {};
                    for (var sx2 = 0; sx2 < stale.length; sx2++) {
                        _staleSet[stale[sx2]] = true;
                        _invalidatePathCache(stale[sx2]);
                    }
                    for (var kx2 = idx.length - 1; kx2 >= 0; kx2--) {
                        if (_staleSet[idx[kx2].id]) idx.splice(kx2, 1);
                    }
                }

                // ② 加法：磁盘有、索引无 → 发现（取第一个，重复的不重复加）
                var added = [];
                for (var ai = 0; ai < diskIds.length; ai++) {
                    var aid = diskIds[ai];
                    if (!idxMap[aid]) {
                        var d = diskById[aid][0];  // 取第一个
                        idx.push({
                            id: aid,
                            numericId: d.numericId,
                            title: d.title,
                            dirName: d.name,         // ★ 存完整目录名
                            createdAt: Date.now(),
                            lastActiveAt: Date.now()
                        });
                        added.push(aid);
                        // ★ 预热缓存（仅第一个，重复的需 repairDuplicateIds 修复）
                        _questDirCache[aid] = d.name;
                    }
                }

                // ★ 更新已有条目的 dirName + title + 同步缓存（防同编号多目录 prefix scan 误匹配）
                var _dirNamesUpdated = false;
                for (var ui = 0; ui < idx.length; ui++) {
                    var ue = idx[ui];
                    if (ue.id && diskById[ue.id] && diskById[ue.id].length >= 1) {
                        var diskName = diskById[ue.id][0].name;
                        // ★ 改名后 dirName 需同步磁盘真相（否则 _resolveQuestDirName 返回旧目录名 → bf.list 空）
                        if (ue.dirName !== diskName) {
                            if (ue.dirName) { console.log('[quest-store] _syncIndexFromFs: dirName updated for ' + ue.id + ' "' + ue.dirName + '" → "' + diskName + '"'); }
                            ue.dirName = diskName;
                            _dirNamesUpdated = true;
                        }
                        // ★ 磁盘 title 真理（2026-08-09 根因修复）：非用户重命名（pendingRename）时
                        //   title 与磁盘对齐。防 stale title（repair/备份还原残留）驱动 lazyRenameScan
                        //   把磁盘目录名改回去 → 与 repairDuplicateIds 互搏、每次启动 churn（q168/q171 事故实锤）
                        // ★ 用户改名意图优先于一切磁盘对齐（重载/广播/备份还原都得让它）——
                        //   索引 blob 丢了 pendingRename 时（写盘未落地），标题不得被旧目录名打回（q490 实锤）。
                        //   ★ 判定与磁盘旧名是否相同无关：丢失现场里 DB 标题跟磁盘旧名一模一样。
                        var _ri = _intentGet(ue.id);
                        if (_ri && ue.title !== _ri.title) {
                            ue.title = _ri.title;
                            ue.pendingRename = true;   // 标记补回：lazyRenameScan 仍会去改磁盘名
                            _dirNamesUpdated = true;
                            console.warn('[quest-store] _syncIndexFromFs: restore rename intent ' + ue.id + ' → "' + _ri.title + '" (disk dir still "' + diskById[ue.id][0].name + '")');
                        } else if (!ue.pendingRename && ue.titleTouchedAt && (Date.now() - ue.titleTouchedAt) < _INTENT_TTL_MS && ue.title !== diskById[ue.id][0].title) {
                            // ★ 持久化意图优先于磁盘对齐（q490 二次实锤）：标记被旧副本/写盘失败冲掉，
                            //   但索引里留着「用户刚改过名」的时间戳 → 视同改名意图：标题保留 + 标记补回。
                            //   与「备份还原残留的 stale title」区别在于：titleTouchedAt 只由 rename() 写，
                            //   磁盘/repair 路径造不出来 ⇒ 不会把 q168/q171 那种改名 churn 放回来。
                            ue.pendingRename = true;
                            _dirNamesUpdated = true;
                            console.warn('[quest-store] _syncIndexFromFs: restore persisted rename intent ' + ue.id + ' → "' + ue.title + '" (pendingRename was lost)');
                        } else if (!ue.pendingRename && ue.title !== diskById[ue.id][0].title) {
                            // ★ 磁盘 title 真理（2026-08-09 根因修复）：非用户重命名（pendingRename）时
                            //   title 与磁盘对齐。防 stale title（repair/备份还原残留）驱动 lazyRenameScan
                            //   把磁盘目录名改回去 → 与 repairDuplicateIds 互搏、每次启动 churn（q168/q171 实锤）
                            ue.title = diskById[ue.id][0].title;
                            _dirNamesUpdated = true;
                            console.warn('[quest-store] _syncIndexFromFs: title aligned to disk dir ' + ue.id + ' → "' + ue.title + '"');
                        }
                        // ★ 缓存必须与索引一致（否则 _resolveQuestDirName prefix scan 可能返回错误目录）
                        if (_questDirCache[ue.id] !== diskName) _questDirCache[ue.id] = diskName;
                    }
                }

                if (!stale.length && !added.length && !_dirNamesUpdated) return;

                // 清理 sq3 中已删除 quest 的数据
                var b = _bridge();
                for (var si = 0; si < stale.length; si++) {
                    var sid = stale[si];
                    if (_rootGoneIds[sid]) continue;   // ★ 目录级消失：索引已拆，数据留着等目录拷回
                    try {
                        var qData = await _get(QUEST_NS + '.' + sid);
                        var floors = (qData && qData.floors) || [];
                        for (var fi = 0; fi < floors.length; fi++) {
                            await b.del(FLOOR_NS + '.' + sid + '.' + floors[fi].n);
                        }
                        await b.del(QUEST_NS + '.' + sid);
                    } catch (_) { }
                }
                // ★ 种子计数器
                if (added.length && b) {
                    var maxAdded = 0;
                    for (var abi = 0; abi < added.length; abi++) {
                        var n = diskById[added[abi]][0].numericId;
                        if (n > maxAdded) maxAdded = n;
                    }
                    if (maxAdded > 0) {
                        try {
                            var cur = await b.get('quest_id_counter');
                            if (!cur || cur < maxAdded) await b.setNow('quest_id_counter', maxAdded);
                        } catch (_) { }
                    }
                }
                await _saveIndexReconciled();
                // ★ 广播发现/移除的 quest，让侧面板同步更新
                for (var _ai = 0; _ai < added.length; _ai++) { _notify(this, 'quest-created', added[_ai]); }
                for (var _si = 0; _si < stale.length; _si++) { _notify(this, 'quest-deleted', stale[_si]); }
                if (added.length) console.log('[quest-store] _syncIndexFromFs: discovered ' + added.length + ' new quest(s) from filesystem');
                if (stale.length) {
                    var _nGone = 0;
                    for (var _gi = 0; _gi < stale.length; _gi++) { if (_rootGoneIds[stale[_gi]]) _nGone++; }
                    console.log('[quest-store] _syncIndexFromFs: removed ' + stale.length + ' stale quest(s) from index'
                        + (_nGone ? (' (' + _nGone + ' = quests/ root gone → sq3 rows kept for restore)') : ''));
                }
            } finally {
                _syncLock = null;
            }
        })();
        return _syncLock;
    };

    // ★ 修复同编号重复 quest：扫描磁盘，将多余目录重命名到新 ID
    //   例：q8.你好 / q8.系统 → 保留 index 中已有条目对应的目录，其余分配 q120, q121...
    var _repairLock = null;
    QuestStore.prototype.repairDuplicateIds = async function () {
        if (_repairLock) { console.warn('[quest-store] repairDuplicateIds: already running'); return _repairLock; }
        _repairLock = (async () => {
            try {
                // ★ 跨实例互斥（2026-08-09 根因修复）：三面板各持独立 questStore，per-instance 锁
                //   防不住并发改名。与 lazyRenameScan 共用 parent 级 __qqq_dirRenameLock，
                //   杜绝 repair 与 lazyRename 互搏（q168/q171 事故：一个改走、一个改回，每次启动 churn）
                var _pl = null; try { _pl = parent; } catch (_) { }
                if (_pl && _pl.__qqq_dirRenameLock) {
                    console.warn('[quest-store] repairDuplicateIds: rename lock held, skip (other scan running)');
                    return;
                }
                try { if (_pl) _pl.__qqq_dirRenameLock = true; } catch (_) { }
                if (!_rootDir) { console.warn('[quest-store] repairDuplicateIds: no project root'); return; }
                var bf = _bridgeFs();
                if (!bf) { console.warn('[quest-store] repairDuplicateIds: no bridgeFs'); return; }
                var b = _bridge();
                if (!b) { console.warn('[quest-store] repairDuplicateIds: no bridge'); return; }

                // 扫描磁盘，按 ID 分组
                var diskById = {};
                try {
                    var list = await _safeList(_rootDir + '/_qqq/quests');
                    for (var i = 0; i < list.length; i++) {
                        if (!list[i].isDir) continue;
                        var m = _questDirInfo(list[i].name);
                        if (m) {
                            var did = 'q' + m[1];
                            if (!diskById[did]) diskById[did] = [];
                            diskById[did].push({ name: list[i].name, title: m[2], numericId: parseInt(m[1], 10) });
                        }
                    }
                } catch (_) { console.warn('[quest-store] repairDuplicateIds: list failed'); return; }

                var fixed = 0, failed = 0;
                var diskIds = Object.keys(diskById);
                var curCounter = 0;
                try { curCounter = await b.get('quest_id_counter') || 0; } catch (_) { }

                var idx = _idx() || [];
                for (var di = 0; di < diskIds.length; di++) {
                    var did = diskIds[di];
                    var entries = diskById[did];
                    if (entries.length <= 1) continue;

                    console.warn('[quest-store] repairDuplicateIds: fixing ' + did + ' (' + entries.length + ' duplicates)');

                    // 查找 index 中已有该 ID 的条目 → 其 dirName 仅作平局偏好
                    var idxPref = null;
                    for (var ei = 0; ei < idx.length; ei++) {
                        if (idx[ei].id === did && idx[ei].dirName) {
                            idxPref = idx[ei].dirName;
                            break;
                        }
                    }
                    // ★ 有数据者优先（2026-08-09 根因修复）：保留 all.json 楼层最多的目录，
                    //   与 floor 级 repair 同规则。旧逻辑保留 idx.dirName → 可能保留空壳、
                    //   把真数据目录改名到新 ID（q168 事故：真数据被改名 q172、空壳留 q168 →
                    //   运行中会话继续写空壳 → f28 写盘失败残留 tmp）
                    var keepName = null, bestCount = -1;
                    for (var bi = 0; bi < entries.length; bi++) {
                        var _cnt = 0;
                        try { _cnt = await _questDirDataCount(bf, _rootDir + '/_qqq/quests/' + entries[bi].name + '/'); } catch (_) { }
                        if (_cnt > bestCount) { bestCount = _cnt; keepName = entries[bi].name; }
                        else if (_cnt === bestCount && entries[bi].name === idxPref) { keepName = entries[bi].name; }
                    }
                    // 全空壳 → 退回 idx 偏好 / 第一个（不删数据，占新号继续存活）
                    if (!keepName) keepName = idxPref || entries[0].name;

                    for (var zi = 0; zi < entries.length; zi++) {
                        if (entries[zi].name === keepName) continue;  // 跳过保留的

                        // 分配新 ID
                        curCounter++;
                        var newId = 'q' + curCounter;
                        var oldName = entries[zi].name;
                        var newName = _makeName('q', curCounter, entries[zi].title);   // ★ 目录名唯一入口（空标题→裸名）
                        var oldPath = _rootDir + '/_qqq/quests/' + oldName;
                        var newPath = _rootDir + '/_qqq/quests/' + newName;

                        try {
                            await bf.rename(oldPath, newPath);
                            // 添加到 index
                            idx.push({
                                id: newId,
                                numericId: curCounter,
                                title: entries[zi].title,
                                dirName: newName,
                                createdAt: Date.now(),
                                lastActiveAt: Date.now()
                            });
                            // 更新缓存
                            _invalidatePathCache(did);
                            _questDirCache[newId] = newName;
                            fixed++;
                            console.log('[quest-store] repairDuplicateIds: renamed ' + oldName + ' → ' + newName);
                        } catch (e) {
                            failed++;
                            console.error('[quest-store] repairDuplicateIds: FAIL rename ' + oldName + ' → ' + newName + ': ' + (e && e.message));
                        }
                    }

                    // ★ 保留目录与索引对齐（2026-08-09 根因修复）：idx.dirName/title 必须指向
                    //   真实保留目录，否则 _resolveQuestDirName / 后续 sync 会把空壳当真理
                    //   （q168 事故第二环节：保留目录名与 sq3 记录脱节 → 会话写进空壳）
                    for (var _ki = 0; _ki < idx.length; _ki++) {
                        if (idx[_ki].id === did) {
                            var _keptTitle = keepName.replace(/^q\d+\./, '');
                            if (!idx[_ki].pendingRename) idx[_ki].title = _keptTitle;
                            idx[_ki].dirName = keepName;
                            _questDirCache[did] = keepName;
                            break;
                        }
                    }
                }

                // 更新计数器
                if (curCounter > 0) {
                    try { await b.setNow('quest_id_counter', curCounter); } catch (_) { }
                }
                await _saveIndex();
                console.log('[quest-store] repairDuplicateIds: fixed=' + fixed + ' failed=' + failed);

                // ★ 同时修复楼层重复（同一 quest 内多个 f{n}.* 目录）
                var floorFixed = 0, floorFailed = 0;
                var questsWithFloorFix = {};  // ★ 追踪哪些 quest 改了楼层（后续清 sq3 强制重建）
                // 重新扫描（quest 目录可能已改名）
                var allDiskDirs = {};
                try {
                    var list2 = await _safeList(_rootDir + '/_qqq/quests');
                    for (var li = 0; li < list2.length; li++) {
                        if (list2[li].isDir) {
                            var m2 = _questDirInfo(list2[li].name);
                            if (m2) allDiskDirs['q' + m2[1]] = list2[li].name;
                        }
                    }
                } catch (_) { }

                for (var flQi = 0; flQi < idx.length; flQi++) {
                    var flQe = idx[flQi];
                    var flDirName = flQe.dirName || allDiskDirs[flQe.id];
                    if (!flDirName) continue;

                    var flQDirPath = _rootDir + '/_qqq/quests/' + flDirName;
                    var floorByName = {};
                    try {
                        var flList = await bf.list(flQDirPath);
                        for (var fli = 0; fli < flList.length; fli++) {
                            if (flList[fli].isDir) {
                                var flm = _floorDirInfo(flList[fli].name);
                                if (flm) {
                                    var flNum = parseInt(flm[1], 10);
                                    if (!floorByName[flNum]) floorByName[flNum] = [];
                                    floorByName[flNum].push(flList[fli].name);
                                }
                            }
                        }
                    } catch (_) { continue; }

                    var flNums = Object.keys(floorByName);
                    // ★ 跨重复组共享递增状态（2026-08-08 F14 修复）：
                    //   旧逻辑在每个重复组内重新从磁盘最大号算 → 多组重复全部映射到同一新号
                    //   （q81 f97/f98 → 全 f101；q147 f96/f97/f98/f99 → 全 f109 → 新重复目录事故）。
                    //   现在：questMaxFn 先扫全组找最大号，之后每次改名递增，跨组永不撞。
                    var questMaxFn = 0;
                    for (var flni = 0; flni < flNums.length; flni++) {
                        var fn = parseInt(flNums[flni]);
                        if (fn > questMaxFn) questMaxFn = fn;
                    }
                    for (var flni = 0; flni < flNums.length; flni++) {
                        var fn = parseInt(flNums[flni]);
                        var fEntries = floorByName[fn];
                        if (fEntries.length <= 1) continue;

                        console.warn('[quest-store] repairDuplicateIds: floor dup in ' + flQe.id + ' f' + fn + ' (' + fEntries.length + ' duplicates)');
                        // ★ 保留有 all.json 的目录（与 _resolveFloorDir 读路径同规则）：
                        //   否则可能保留孤儿（只有 all.txt）→ 真数据被改名 → sq3 重建后 f{n} 读空 → 索引循环
                        var keepF = null;
                        for (var fki = 0; fki < fEntries.length; fki++) {
                            var _keepHasJson = await _dirHasAllJson(bf, flQDirPath + '/' + fEntries[fki] + '/');
                            if (_keepHasJson) { keepF = fEntries[fki]; break; }
                        }
                        if (!keepF) keepF = fEntries[0];  // 全孤儿 → 保留第一个（不删数据，占新号继续存活）
                        // ★ 从跨组共享状态取号（不再每组建独立 maxFn）
                        var maxFn = Math.max(questMaxFn, fn);
                        for (var fzi = 0; fzi < fEntries.length; fzi++) {
                            if (fEntries[fzi] === keepF) continue;  // ★ 跳过保留目录
                            maxFn++;
                            var oldFName = fEntries[fzi];
                            // 提取原标题（f{n}.{title}）
                            var oldFTitle = _nameTitle(oldFName);
                            var newFName = _makeName('f', maxFn, oldFTitle);   // ★ 目录名唯一入口
                            var oldFPath = flQDirPath + '/' + oldFName;
                            var newFPath = flQDirPath + '/' + newFName;
                            try {
                                await bf.rename(oldFPath, newFPath);
                                // all.json 文件名恒定，目录改名即可，无需额外操作
                                // 清除该 quest 的楼层缓存
                                _invalidatePathCache(flQe.id);
                                floorFixed++;
                                questsWithFloorFix[flQe.id] = true;  // ★ 标记需清 sq3
                                questMaxFn = maxFn;  // ★ 跨组共享：本次分配的新号成为后续分配的下界（F14）
                                console.log('[quest-store] repairDuplicateIds: floor renamed ' + oldFName + ' → ' + newFName + ' (quest=' + flQe.id + ')');
                            } catch (e) {
                                floorFailed++;
                                console.error('[quest-store] repairDuplicateIds: FAIL floor rename ' + oldFName + ': ' + (e && e.message));
                            }
                        }
                    }
                }

                if (floorFixed > 0) console.log('[quest-store] repairDuplicateIds: floorFixed=' + floorFixed + ' floorFailed=' + floorFailed);

                // ★ 同步 floor_counter：楼层改名后计数器可能低于磁盘最大编号
                //   （q147 事故根因链：repair 改名 f97→f98 后 counter 停在 97 → 下次建楼又分配 97 → 碰撞）
                //   改完立即把 counter 提升到 max(磁盘最大号)+1，从源头消除下一次碰撞。
                var _fcKeys = Object.keys(questsWithFloorFix);
                var _fcBridge = _bridge();
                for (var _fci = 0; _fci < _fcKeys.length; _fci++) {
                    var _fcQid = _fcKeys[_fci];
                    try {
                        var _fcDirName = await _resolveQuestDirName(_fcQid);
                        if (!_fcDirName) continue;
                        var _fcList = await _safeList(_rootDir + '/_qqq/quests/' + _fcDirName);
                        var _fcMax = 0;
                        for (var _fei = 0; _fei < _fcList.length; _fei++) {
                            var _fem = _floorDirInfo(_fcList[_fei].name);
                            if (_fem) {
                                var _fnv = parseInt(_fem[1], 10);
                                if (_fnv > _fcMax) _fcMax = _fnv;
                            }
                        }
                        if (_fcMax > 0) {
                            var _fcCur = (await _fcBridge.get('floor_counter.' + _fcQid)) || 0;
                            // ★ 同 _healFloorCounters 语义统一（已分配最大号）
                            if (typeof _fcCur === 'number' && _fcMax > _fcCur) {
                                await _fcBridge.setNow('floor_counter.' + _fcQid, _fcMax);
                                console.log('[quest-store] repairDuplicateIds: floor_counter.' + _fcQid + ' synced ' + _fcCur + ' → ' + _fcMax);
                            }
                            // ★ 高水位同步只增（改名后旧号已废，基线必须上提）
                            var _fcHkey = 'floor_hwm.' + _fcQid;
                            var _fcH = (await _fcBridge.get(_fcHkey)) || 0;
                            if (typeof _fcH === 'number' && _fcMax > _fcH) await _fcBridge.setNow(_fcHkey, _fcMax);
                        }
                    } catch (_) { }
                }

                // ★ 清空楼层修过的 quest 的 sq3 数据（旧 floor 编号已失效 → 下次 loadAllFloors 自动重建）
                var sq3Cleaned = 0;
                var b2 = _bridge();
                var qfKeys = Object.keys(questsWithFloorFix);
                for (var qfi = 0; qfi < qfKeys.length; qfi++) {
                    var qid = qfKeys[qfi];
                    try {
                        var oldFloors = await _get(QUEST_NS + '.' + qid);
                        if (oldFloors && oldFloors.floors) {
                            for (var ofi = 0; ofi < oldFloors.floors.length; ofi++) {
                                await b2.del(FLOOR_NS + '.' + qid + '.' + oldFloors.floors[ofi].n);
                            }
                        }
                        await b2.del(QUEST_NS + '.' + qid);
                        sq3Cleaned++;
                    } catch (_) { }
                }
                if (sq3Cleaned > 0) console.log('[quest-store] repairDuplicateIds: sq3Cleaned=' + sq3Cleaned + ' quests (will rebuild from filesystem)');

                return { fixed: fixed, failed: failed, floorFixed: floorFixed, floorFailed: floorFailed };
            } finally {
                _repairLock = null;
                try { if (parent) { parent.__qqq_dirRenameLock = false; parent.__qqq_repairScheduled = false; } } catch (_) { }
            }
        })();
        return _repairLock;
    };

    // ★ 对账结果强制落盘（2026-12-04）：_syncIndexFromFs 的结果——包括「裁到空」——必须写进 sq3。
    //   _saveIndex 的占位窗口防呆（重载期空占位不写）不适用于这里：那几行的防的是
    //   「尚未与磁盘对账就拿着空占位落盘」，而对账产出本身已是磁盘真相。
    //   若不落盘：幽灵条目会每次启动重跑一次裁剪（内存干净、sq3 仍脏），
    //   且侧面板 8s 超时兜底会直接从 sq3 读回脏索引 → 列表再次幽灵化。
    async function _saveIndexReconciled() {
        var idx = _idx();
        if (!idx) return;
        await _setNow(INDEX_KEY, idx);
    }

    async function _saveIndex() {
        var idx = _idx();
        if (!idx) return;
        // ★ 占位窗口防呆（2026-10-14）：跨面板重载期共享索引是空占位（__qqq_questIndexLoading=true）——
        //   此刻写盘会把空数组覆盖进 sq3（后续扫盘虽能重建，但中途一切读者踏空）
        if (idx.length === 0 && parent && parent.__qqq_questIndexLoading) return;
        await _setNow(INDEX_KEY, idx);
    }

    // ═══════════════════════════════════════════════════════════════
    // Quest CRUD
    // ═══════════════════════════════════════════════════════════════

    // create(title) → id='qN'，N 由 SQLite atomicIncr 原子分配，零竞态
    // ★ 加固（2026-06-25）：创建前检查磁盘+索引是否有重复 → 发现碰撞则愈合计数器后重分配
    QuestStore.prototype.create = async function (title) {
        await this._ensureIndex();
        var b = _bridge();
        if (!b) throw new Error('quest-store: no bridge');
        var bf = _bridgeFs();
        // ★ 共享索引引用禁早捕（2026-10-14）：跨面板重载会整体替换共享数组——
        //   编号校验与 push 一律在使用前取最新引用（早捕引用可能已脱离共享 → 写入静默丢失）

        // ★ 磁盘去重守卫：atomicIncr 只保证 sq3 内原子，不保证与磁盘一致
        //   若 counter 偏低（sq3 损坏/手动操作），可能分配已存在的编号 → 必须先验
        var maxRetries = 5;
        var numericId, id, now;
        var _idAllocated = false;
        for (var retry = 0; retry < maxRetries; retry++) {
            numericId = await b.atomicIncr('quest_id_counter');
            id = 'q' + numericId;
            // 检查索引中是否已有此 ID
            var idxDup = false;
            var idx = _idx();   // ★ 取最新共享引用（防早捕）
            if (idx) {
                for (var di = 0; di < idx.length; di++) {
                    if (idx[di].id === id) { idxDup = true; break; }
                }
            }
            if (idxDup) {
                console.warn('[quest-store] create: index already has ' + id + ', retrying (attempt ' + (retry + 1) + '/' + maxRetries + ')');
                continue;
            }
            // 检查磁盘上是否已有此编号目录
            var diskDup = false;
            if (bf && _rootDir) {
                try {
                    var diskList = await _safeList(_rootDir + '/_qqq/quests');
                    for (var ddi = 0; ddi < diskList.length; ddi++) {
                        // ★ 按编号比对（裸 "q49" 目录与 "q49.标题" 同等认定）——旧 indexOf('q49.') 对裸目录隐形 →
                        //   重新发出同号 → 新 quest 的楼层直接落进旧目录（整 quest 合并）
                        if (diskList[ddi].isDir && _questNumOfDir(diskList[ddi].name) === numericId) {
                            diskDup = true;
                            console.warn('[quest-store] create: disk already has ' + id + ' (' + diskList[ddi].name + '), retrying (attempt ' + (retry + 1) + '/' + maxRetries + ')');
                            break;
                        }
                    }
                } catch (_) { /* disk check failed → proceed anyway (worse case: _findQuestDirByPrefix catches it later) */ }
            }
            if (!diskDup) { _idAllocated = true; break; }  // ★ 干净 ID，退出循环
        }
        // ★ 与 nextFloorNum 同策略：拿不到干净 ID 就抛错，绝不用冲突 ID 建 quest
        if (!_idAllocated) throw new Error('quest-store: cannot allocate free quest id after ' + maxRetries + ' attempts');

        now = Date.now();
        var entry = {
            id: id,
            numericId: numericId,
            title: title || '',
            dirName: '',  // ★ 首次 writeFloorFile 时填充
            createdAt: now,
            lastActiveAt: now
        };
        var idxCur = _idx();   // ★ 写前取最新共享引用（防早捕引用已脱离共享）
        if (idxCur) idxCur.push(entry);
        await _saveIndex();

        // 初始化 quest 元数据（含空的 floors 数组）
        await _setNow(QUEST_NS + '.' + id, {
            ctx: { narrative: '', facts: [], treasures: [], totalFloors: 0 },
            totalCostGe: 0,
            floorTimings: [],
            serverDrift: 0,
            rulesVersion: '',
            floors: [],
            createdAt: now,
            savedAt: now
        });

        _notify(this, 'quest-created', id);
        return id;
    };

    QuestStore.prototype.rename = async function (id, title, numericId) {
        await this._ensureIndex();
        var idx = _idx();
        var entry = null;
        if (idx) {
            for (var i = 0; i < idx.length; i++) {
                if (idx[i].id === id) { entry = idx[i]; break; }
            }
        }
        if (entry) {
            // ★ 幂等闸（q490 二次实锤）：标题相同 **且** 标记已在索引里 = 真无事可做。
            //   标题相同但 pendingRename 不在 ≠ 已落盘——界面层可能已把共享条目的 title 先改脏
            //   （豆腐块旧实现直接赋值 _tofuEntry.title），早退 = 名字只活在内存，重启就打回。
            if (entry.title === title && entry.pendingRename === true) return true;
            entry.title = title;
            // ★ 意图时间戳随索引落盘：pendingRename 被旧副本/写盘失败冲掉时，重载仍能凭它认出
            //   「这是用户刚改的名」，不再依赖内存意图（重启即失）。
            entry.titleTouchedAt = Date.now();
            // ★ 用户显式重命名（2026-08-09）：打 pendingRename 标记 —— lazyRenameScan 仅对带标记的
            //   quest 执行磁盘改名；其余一切情况磁盘目录名为唯一真理（防 stale title 驱动改名 churn）
            entry.pendingRename = true;
            if (typeof numericId === 'number') entry.numericId = numericId;
            // ★ 意图先记账（内存，早于写盘）：这次写盘万一没落地，重载时靠它把标题钉住
            _intentSet(id, title);
            await _saveIndex();
            var _persisted = await _indexTitlePersisted(id, title);
            if (!_persisted) {
                // 重试一次：写盘失败多为瞬时锁（EPERM/EBUSY）
                await _saveIndex();
                _persisted = await _indexTitlePersisted(id, title);
            }
            if (!_persisted) {
                // 禁假成功：如实上报（调用方负责让用户看见）—— 内存标题保留（意图在，重载不回退）
                console.error('[quest-store] rename NOT persisted: ' + id + ' → "' + title + '"');
                _scheduleRenameRetry(this, id, title);
                _notify(this, 'quest-rename-unsaved', id, { title: title });
                return false;
            }
            // ★ 标题变了 → 目录名变了 → 失效路径缓存，下次走 list 重新解析
            _invalidatePathCache(id);
            _notify(this, 'quest-renamed', id, { title: title });
            return true;
        }
        return false;
    };

    // ★ 改名写盘未落地 → 3s 后补写一次（瞬时锁通常已释放）。只补一次，不循环。
    function _scheduleRenameRetry(store, id, title) {
        try {
            setTimeout(function () {
                (async function () {
                    try {
                        var box = _intentBox();
                        if (box && box[id] && box[id].title !== title) return;   // 期间又改了名 → 让新那次负责
                        await _saveIndex();
                        if (await _indexTitlePersisted(id, title)) {
                            console.log('[quest-store] rename retry OK: ' + id + ' → "' + title + '"');
                            _invalidatePathCache(id);
                            _notify(store, 'quest-renamed', id, { title: title });
                        } else {
                            console.warn('[quest-store] rename retry still NOT persisted: ' + id);
                        }
                    } catch (_) { /* 静默留给下一次写盘 */ }
                })();
            }, 3000);
        } catch (_) { }
    }

    QuestStore.prototype.deleteQuest = async function (id) {
        await this._ensureIndex();
        var idx = _idx() || [];
        var filtered = idx.filter(function (s) { return s.id !== id; });
        // ★ 直接从共享数组移除（保持引用不变，splice-based 替换）
        idx.length = 0;
        for (var fi = 0; fi < filtered.length; fi++) { idx.push(filtered[fi]); }
        await _saveIndex();
        // 删除 quest 元数据和所有 floor 数据
        var b = _bridge();
        var floors = [];
        if (b && b.del) {
            var qData = await _get(QUEST_NS + '.' + id);
            floors = (qData && qData.floors) || [];
            for (var fi2 = 0; fi2 < floors.length; fi2++) {
                await b.del(FLOOR_NS + '.' + id + '.' + floors[fi2].n);
            }
            await b.del(QUEST_NS + '.' + id);
        }
        // ★ 删除文件系统目录（彻底清理硬盘空间）
        if (_rootDir) {
            var qDirName = await _resolveQuestDirName(id);
            if (qDirName) {
                var bf = _bridgeFs();
                if (bf) {
                    try {
                        var qDirPath = _rootDir + '/_qqq/quests/' + qDirName;
                        await bf.remove(qDirPath);
                    } catch (_) { /* remove 可能不支持递归，忽略 */ }
                }
            }
        }
        _invalidatePathCache(id);
        _notify(this, 'quest-deleted', id);
    };

    QuestStore.prototype.touch = async function (id) {
        await this._ensureIndex();
        var idx = _idx();
        if (!idx) return;
        for (var i = 0; i < idx.length; i++) {
            if (idx[i].id === id) {
                idx[i].lastActiveAt = Date.now();
                await _saveIndex();
                return;
            }
        }
    };

    QuestStore.prototype.list = async function () {
        await this._ensureIndex();
        var idx = _idx() || [];
        return idx.slice().sort(function (a, b) {
            var ta = a.lastActiveAt || 0;
            var tb = b.lastActiveAt || 0;
            if (ta !== tb) return tb - ta;
            var na = a.numericId || 0;
            var nb = b.numericId || 0;
            return nb - na;
        });
    };

    // ═══════════════════════════════════════════════════════════════
    // Active quest
    // ═══════════════════════════════════════════════════════════════

    QuestStore.prototype.getActiveId = async function () {
        await this._ensureIndex();
        return await _get(ACTIVE_KEY) || '';
    };

    QuestStore.prototype.setActiveId = async function (id) {
        await _setNow(ACTIVE_KEY, id);
    };

    // ═══════════════════════════════════════════════════════════════
    // Quest 元数据 — save/load（不含 floor 数据）
    // ═══════════════════════════════════════════════════════════════

    QuestStore.prototype.save = async function (id, data) {
        data.savedAt = Date.now();
        // floors 列表 + totalFloors 由 saveFloor 管理，save 不覆盖（取最大值）
        var existing = await _get(QUEST_NS + '.' + id);
        if (!existing) existing = {};
        if (existing.floors && !data.floors) {
            data.floors = existing.floors;
        }
        await _setNow(QUEST_NS + '.' + id, data);
        var _fnForNotify = data.currentFloorNum || undefined;
        _notify(this, 'quest-saved', id, { floorNum: _fnForNotify });
    };

    QuestStore.prototype.load = async function (id) {
        return await _get(QUEST_NS + '.' + id);
    };

    // ═══════════════════════════════════════════════════════════════
    // Floor 存储 — 真理源: all.json (ID 前缀解析); 索引: sq3 轻量
    // _fDir 存 sq3 仅作兜底缓存，主路径由 _resolveFloorDir 动态解析
    // ═══════════════════════════════════════════════════════════════

    // ★ 获取 bridge.fs handle（用于 all.json 读写）
    function _bridgeFs() {
        return (window.parent && window.parent.qqqideBridge && window.parent.qqqideBridge.fs) || null;
    }

    // ★ 模块级 fs.list 互斥锁：Windows 上 readdir 底层仍是 FindFirstFile，并发会冲突
    var _fsListLock = null;
    //   strict=true → 非 ENOENT 的真失败（权限/占用/杀软）如实抛出，空数组只代表「确实空 / 不存在」
    //   —— 这是「空扫描可信与否」唯一可用的区分信号（默认档吞错回空数组，两者永远无法区分）
    async function _safeList(dirPath, strict) {
        while (_fsListLock) { await _fsListLock; }
        _fsListLock = (async () => {
            try {
                var bf = _bridgeFs();
                if (!bf) return [];
                return await bf.list(dirPath, strict ? { strict: true } : undefined);
            } finally {
                _fsListLock = null;
            }
        })();
        return _fsListLock;
    }

    // ═══════════════════════════════════════════════════════════
    // ID 前缀路径解析 — q{n}. / f{n}. 模糊匹配，标题随意改
    // ═══════════════════════════════════════════════════════════

    var _questDirCache = {};   // questId → 目录名 (e.g. "q1.标题")
    var _floorDirCache = {}; //   questId+'\x00'+floorNum → 完整路径 (e.g. "_qqq/quests/q1.新标题/f3.新问题/")

    // ★ 楼层目录清单（每 quest 一次 list，全链共享的唯一一致性所有者）
    //   { dirs: { n: { name, path, alts } }, maxNum, scannedAt, qDirName }
    //   alts 非空 = 同号多目录（历史残留），解析时才按 all.json→mtime 裁决（常规路径零额外 IO）
    var _floorManifest = {};
    var _mfInflight = {};
    var MF_MAX_QUESTS = 24;   // LRU 上限（三个面板各一份；只在做过楼层的 quest 上产生条目）

    function _invalidatePathCache(questId) {
        delete _questDirCache[questId];
        delete _floorManifest[questId];
        var prefix = questId + '\x00';
        Object.keys(_floorDirCache).forEach(function (k) {
            if (k.indexOf(prefix) === 0) delete _floorDirCache[k];
        });
    }

    // ★ 单楼层缓存失效（写盘复核失败时用）：清单标记陈旧 → 下次解析强制重扫
    function _invalidateFloorEntry(questId, floorNum) {
        delete _floorDirCache[questId + '\x00' + floorNum];
        var mf = _floorManifest[questId];
        if (mf && mf.dirs) {
            delete mf.dirs[floorNum];
            mf.scannedAt = 0;
        }
    }

    function _mfEvict() {
        var keys = Object.keys(_floorManifest);
        if (keys.length <= MF_MAX_QUESTS) return;
        keys.sort(function (a, b) {
            return ((_floorManifest[a] && _floorManifest[a].scannedAt) || 0) - ((_floorManifest[b] && _floorManifest[b].scannedAt) || 0);
        });
        for (var i = 0; i < keys.length - MF_MAX_QUESTS; i++) delete _floorManifest[keys[i]];
    }

    // 扫一次 quest 目录 → 清单；force=false 且已有清单 → 直接返回
    async function _mfEnsure(questId, force) {
        var cur = _floorManifest[questId];
        if (cur && !force) return cur;
        if (_mfInflight[questId]) return await _mfInflight[questId];
        var job = (async () => {
            var prev = _floorManifest[questId] || null;
            if (prev && !force) return prev;
            var qDirName = await _resolveQuestDirName(questId);
            if (!qDirName) return null;                       // quest 目录还不存在（新 quest 首层）
            if (!_rootDir) return prev;
            var qDirPath = _rootDir + '/_qqq/quests/' + qDirName;
            var list = null;
            try { list = await _safeList(qDirPath); } catch (_) { list = null; }
            if (!list) return prev;
            // ★ 壳层 fs.list 出错恒返空数组（无错误信号）→ 空结果而旧清单有楼层 = 坏扫描，保留旧清单
            if (!list.length && prev && prev.maxNum > 0) return prev;
            var dirs = {};
            var maxNum = 0;
            for (var i = 0; i < list.length; i++) {
                if (!list[i].isDir) continue;
                var n = _floorNumOfDir(list[i].name);
                if (!n) continue;
                var e = dirs[n];
                if (!e) {
                    dirs[n] = { name: list[i].name, path: qDirPath + '/' + list[i].name + '/', alts: null };
                } else {
                    if (!e.alts) e.alts = [e.name];
                    e.alts.push(list[i].name);
                }
                if (n > maxNum) maxNum = n;
            }
            var mf = { dirs: dirs, maxNum: maxNum, scannedAt: Date.now(), qDirName: qDirName };
            _floorManifest[questId] = mf;
            _mfEvict();
            return mf;
        })();
        _mfInflight[questId] = job;
        try { return await job; } finally { delete _mfInflight[questId]; }
    }

    // 同号多目录裁决（与历史读路径同规则：有 all.json 优先 → mtime 最新）
    async function _pickFloorAlt(questId, floorNum, entry) {
        var bf = _bridgeFs();
        var qDirName = (_floorManifest[questId] && _floorManifest[questId].qDirName) || '';
        if (!bf || !qDirName) return entry.path;
        var qDirPath = _rootDir + '/_qqq/quests/' + qDirName + '/';
        var best = null;
        for (var i = 0; i < entry.alts.length; i++) {
            var cand = qDirPath + entry.alts[i] + '/';
            var hasJson = false, mt = 0;
            try { hasJson = await _dirHasAllJson(bf, cand); } catch (_) { }
            try { var st = await bf.stat(cand); mt = (st && st.mtimeMs) || 0; } catch (_) { }
            if (!best) { best = { path: cand, hasJson: hasJson, mt: mt }; continue; }
            if (hasJson && !best.hasJson) { best = { path: cand, hasJson: hasJson, mt: mt }; continue; }
            if (hasJson === best.hasJson && mt > best.mt) { best = { path: cand, hasJson: hasJson, mt: mt }; }
        }
        console.warn('[quest-store] _resolveFloorDir: DUPLICATE floor dir f' + floorNum + ' in ' + qDirName + ' (' + entry.alts.join(' | ') + ') → kept ' + (best ? best.path : '?'));
        return best ? best.path : entry.path;
    }

    // ★ quests/ 目录扫描（带可信标记）：空结果的判决只看「列目录这次调用本身成不成功」。
    //   ① 列目录成功（strict）→ 空就是真空（全新项目 / 用户清空过任务）→ 可信
    //   ② 列目录真失败 → 独立 strict 探针兜底：根确实不在/不是目录 → 可信；根在/探不清 → 不可信
    //      （不可信 = 禁凭它新建 q{n} 目录：扫不出目录名时盲建 = 同号第二个 q{n}，楼层分裂两处）
    //   ★ 禁再用「根在不在」反推可信：旧版把「根在 + 空列表」判成扫描不可信，于是**一个合法的
    //     空 quests/ 目录**（外部拷来的项目骨架 / 早期失败残留 / 用户手工清空）会让新建任务
    //     永久卡死在 “scan unreliable — refuse to create dir”，空白项目第一次发送就废。
    //     空目录不是坏扫描——只有「列不出来」才是。
    async function _scanQuestDirList() {
        var list = null, _listFailed = false;
        for (var t = 0; t < 3; t++) {
            try {
                list = await _safeList(_rootDir + '/_qqq/quests', true) || [];
                _listFailed = false;
                if (list.length) return { list: list, trusted: true };
            } catch (_) { list = null; _listFailed = true; }
            if (t < 2) await new Promise(function (r) { setTimeout(r, 60); });
        }
        if (!_listFailed) {
            // 列目录「成功但空」→ 要一条对照：已知非空目录（项目根 / _qqq）也列得出东西，
            //   才证明「列目录」这功能真在跑；空目录才是真空。老壳层/权限问题下两处都空 → 分不清。
            if (await _listProbeWorks()) return { list: [], trusted: true };
            console.warn('[quest-store] quests/ is empty AND control listing is empty too — cannot tell 真空 from 列不出来');
        }
        var _qs = await _probeQuestsRoot();
        var _ok = (_qs === 'missing' || _qs === 'notdir');
        if (!_ok) console.warn('[quest-store] quests/ listing unreliable and root is ' + _qs + ' — scan treated as UNRELIABLE');
        return { list: [], trusted: _ok };
    }

    // ★ 列目录对照探针：项目根 / _qqq 任一处列得出东西 = 列目录功能在跑（与 quests/ 空结果无关）
    async function _listProbeWorks() {
        var ctl = [_rootDir, _rootDir + '/_qqq'];
        for (var i = 0; i < ctl.length; i++) {
            try { var l = await _safeList(ctl[i]); if (l && l.length) return true; } catch (_) { }
        }
        return false;
    }

    // ★ quests/ 根三态探针（空扫描判决的唯一客观依据）：
    //   'missing' = strict stat 返回 null（= ENOENT：目录确实不在）｜'notdir' = 该路径已不是目录
    //   'present' = 目录在（此时空列表 = 扫描不可信，禁据此判死索引）
    //   'unknown' = 探不清（strict 抛非 ENOENT 错误 / 无 fs 桥）→ 一律按「不可信」处理
    //   两次探针（间隔 150ms）须给出同一结论才算数——与「两扫都缺」同性质。
    async function _probeQuestsRoot() {
        var bf = _bridgeFs();
        if (!bf || !_rootDir) return 'unknown';
        var _first = await _probeQuestsRootOnce(bf);
        if (_first !== 'missing' && _first !== 'notdir') return _first;
        await new Promise(function (r) { setTimeout(r, 150); });
        var _second = await _probeQuestsRootOnce(bf);
        return (_second === _first) ? _first : 'unknown';
    }
    async function _probeQuestsRootOnce(bf) {
        var st = null;
        try { st = await bf.stat(_rootDir + '/_qqq/quests', { strict: true }); } catch (_) { return 'unknown'; }
        if (!st) return 'missing';
        return (st.isDir === false) ? 'notdir' : 'present';
    }

    // ★ 解析 quest 目录名 — 永远从磁盘编号匹配（sq3 的 dirName 只是给 UI 看的摘要，不参与路径解析）
    async function _resolveQuestDirName(questId, _dirName) {
        // ★ 调用方显式传入已验证的 dirName → 直接信任（如 deleteQuest）
        if (_dirName) {
            _questDirCache[questId] = _dirName;
            return _dirName;
        }

        // ★ 磁盘编号前缀扫描（唯一真理源）
        if (!_rootDir) return null;
        var bf = _bridgeFs();
        if (!bf) return null;
        // ★ 缓存快路径（stat 验证存在）：命中省下一次 quests 目录全量 list（486 项 × stat）。
        //   目录被外部改名/删除 → stat 失败 → 掉出缓存重扫（与旧行为同结果，路径更短）。
        var _cached = _questDirCache[questId];
        if (_cached) {
            var _cst = null;
            try { _cst = await bf.stat(_rootDir + '/_qqq/quests/' + _cached); } catch (_) { _cst = null; }
            if (_cst && _cst.isDir !== false) return _cached;
            delete _questDirCache[questId];
        }
        var _scan = await _scanQuestDirList();
        var list = _scan.list || [];
        for (var i = 0; i < list.length; i++) {
            if (list[i].isDir && (list[i].name === questId || list[i].name.indexOf(questId + '.') === 0)) {
                _questDirCache[questId] = list[i].name;
                return list[i].name;
            }
        }
        return null;
    }

    // ★ 判断目录是否存在 all.json（孤儿目录判定：只残留 all.txt 的目录不参与楼层解析）
    async function _dirHasAllJson(bf, dirPath) {
        try {
            var entries = await bf.list(dirPath);
            for (var i = 0; i < entries.length; i++) {
                if (entries[i].name === 'all.json') return true;
            }
        } catch (_) { }
        return false;
    }

    // ★ quest 目录有效数据楼层数（2026-08-09）：统计含 all.json 的 f{n}.* 子目录数
    //   —— quest 级 repair 的「有数据者优先」保留判定依据（与 floor 级同规则）
    async function _questDirDataCount(bf, dirPath) {
        var n = 0;
        try {
            var list = await bf.list(dirPath);
            for (var i = 0; i < list.length; i++) {
                if (list[i].isDir && _floorNumOfDir(list[i].name) > 0) {
                    if (await _dirHasAllJson(bf, dirPath + list[i].name + '/')) n++;
                }
            }
        } catch (_) { }
        return n;
    }

    // 解析 floor 目录完整路径 — 唯一入口（清单命中 = 0 IO；未命中才 list 一次）
    //   force=true：强制重扫清单（新增楼层后的写盘复核、跨面板新建场景兜底）
    async function _resolveFloorDir(questId, floorNum, force) {
        var cacheKey = questId + '\x00' + floorNum;
        if (!force && _floorDirCache[cacheKey]) return _floorDirCache[cacheKey];
        var mf = await _mfEnsure(questId, !!force);
        if (!mf) return null;
        var e = mf.dirs[floorNum];
        if (!e && !force && (Date.now() - (mf.scannedAt || 0)) > 1500) {
            // 清单可能早于该楼层落盘（跨面板/外部建目录）→ 陈旧即重扫一次
            mf = await _mfEnsure(questId, true);
            e = mf && mf.dirs[floorNum];
        }
        if (!e) return null;
        var path = (e.alts && e.alts.length) ? await _pickFloorAlt(questId, floorNum, e) : e.path;
        _floorDirCache[cacheKey] = path;
        return path;
    }

    // ★ 读取 all.json（真理源）
    //   quiet=true（loadAllFloors 批量路径）→ 失败静默，由调用方汇总打印一次
    async function _readFloorFile(questId, floorNum, quiet) {
        if (!_rootDir) { if (!quiet) console.warn('[quest-store] _readFloorFile FAIL: no _rootDir for ' + questId + '.' + floorNum); return null; }
        try {
            var bf = _bridgeFs();
            if (!bf) { if (!quiet) console.warn('[quest-store] _readFloorFile FAIL: no bridgeFs for ' + questId + '.' + floorNum); return null; }
            var fDir = await _resolveFloorDir(questId, floorNum);
            if (!fDir) { if (!quiet) console.warn('[quest-store] _readFloorFile FAIL: _resolveFloorDir null for ' + questId + '.' + floorNum + ' (dir missing or cache miss)'); return null; }
            var raw = await bf.read(fDir + 'all.json');
            if (!raw) { if (!quiet) console.warn('[quest-store] _readFloorFile FAIL: bf.read null for ' + questId + '.' + floorNum + ' path=' + fDir + 'all.json'); return null; }
            if (typeof raw !== 'string') { if (!quiet) console.warn('[quest-store] _readFloorFile FAIL: raw not string for ' + questId + '.' + floorNum + ' type=' + typeof raw); return null; }
            return JSON.parse(raw);
        } catch (_e) {
            if (!quiet) console.warn('[quest-store] _readFloorFile FAIL: exception for ' + questId + '.' + floorNum + ' — ' + (_e && _e.message));
            return null;
        }
    }

    // ★ 楼层号列表汇总打印（降噪：N 条逐行日志 → 1 行，前 12 个 + 总数）
    function _fmtNums(arr) {
        if (!arr || !arr.length) return '';
        var head = arr.slice(0, 12).join(',');
        return arr.length > 12 ? head + ' …(+' + (arr.length - 12) + ')' : head;
    }

    // ★ 楼层目录存活判定 — 路径末尾必须是 f{floorNum}（裸名/带标题均算），且目录真在磁盘上
    async function _floorDirAlive(bf, questId, floorNum, fDir) {
        if (!bf || !fDir) return false;
        var segs = String(fDir).replace(/\\/g, '/').split('/').filter(function (s) { return !!s; });
        var leaf = segs.length ? segs[segs.length - 1] : '';
        if (_floorNumOfDir(leaf) !== floorNum) return false;
        var st = null;
        try { st = await bf.stat(fDir); } catch (_) { st = null; }
        return !!(st && st.isDir !== false);
    }

    // ★ 写入 all.json（真理源）— 串行锁防 auto-save/onDone 并发 → tmp→rename 竞态残留
    var _floorWriteLocks = {};  // 本实例兜底锁（parent 不可用时降级）
    // ★ tmp 残留清扫台账（每楼层每会话只扫一次）：残留来自上次崩溃，本次 tmp 由写入路径自清
    var _tmpCleaned = {};
    // ★ 2026-08-10: 跨实例写锁 — 三面板 auto-save 遍历共享 agentPool（建楼 agent stopState='sending'
    //   三面板均可见）→ 同楼层 3 路并发 _doWriteFloorFile → 双 tmp + rename EPERM → tmp 残留（q172/f34 9 个实锤）。
    //   锁提升到 parent 级（同窗口三 iframe 共享同一 map），同一楼层写入真串行。
    function _floorWriteLockMap() {
        try {
            if (parent && !parent.__qqq_floorWriteLocks) parent.__qqq_floorWriteLocks = {};
            if (parent && parent.__qqq_floorWriteLocks) return parent.__qqq_floorWriteLocks;
        } catch (_) { }
        return _floorWriteLocks;
    }
    async function _writeFloorFile(questId, floorNum, floorData) {
        if (!_rootDir) return false;
        var key = questId + '.' + floorNum;
        var locks = _floorWriteLockMap();
        // 串行化：同一楼层的 auto-save + onDone + 三面板 auto-save 并发 → 同一链排队，杜绝双 tmp 残留
        // _doWriteFloorFile 全路径 catch 永不 reject → 单参数 then 即可
        var chain = (locks[key] || Promise.resolve()).then(function () {
            return _doWriteFloorFile(questId, floorNum, floorData);
        });
        locks[key] = chain;
        // 完成后释放槽位（防长链堆积；已有新调用链入时不删）
        chain.then(function () { if (locks[key] === chain) delete locks[key]; }).catch(function () { });
        // 写完后异步清扫（每楼层每会话只扫一次——存量残留清完即止，避免每次 auto-save 多一次 list）
        chain.then(function () {
            if (_tmpCleaned[key]) return;
            _tmpCleaned[key] = 1;
            var fDir = _floorDirCache && _floorDirCache[questId + '\x00' + floorNum];
            if (fDir) _cleanTmpInDir(fDir, _bridgeFs());
        }).catch(function () { });
        return chain;
    }
    async function _doWriteFloorFile(questId, floorNum, floorData) {
        if (!_rootDir) return false;
        try {
            var bf = _bridgeFs();
            if (!bf) return false;
            // ★ 精确路径优先：本楼层创建者记录的 _fDir（防同号多目录历史残留时模糊匹配写错位置）
            var fDir = null;
            if (floorData && typeof floorData._fDir === 'string' && floorData._fDir) {
                var _baseDir = floorData._fDir.replace(/\\/g, '/').replace(/\/$/, '') + '/';
                // ★ 跨项目写保护（2026-08-08）：_fDir 必须位于当前项目 quests 根下，
                //   否则回退 _resolveFloorDir — 防面板启动竞态绑错项目时把楼层写进别的项目
                var _qRoot = _rootDir + '/_qqq/quests/';
                if (_baseDir.indexOf(_qRoot) === 0 && new RegExp('(^|/)f' + floorNum + '(\\.|/)').test(_baseDir)) {
                    // ★ 2026-08-10: quest 目录段校验 — lazyRenameScan 改目录名后 all.json 内嵌 _fDir
                    //   仍指向旧目录名 → 若直写，ipc write 自动 mkdir 重建幽灵目录 → 改名战争复发（q174 事故）。
                    //   仅当 _fDir 的 quest 目录段 == 当前磁盘目录名时信任，否则回退动态解析。
                    var _curQDir = await _resolveQuestDirName(questId);
                    var _qSeg = _baseDir.slice(_qRoot.length).split('/')[0] || '';
                    if (_curQDir && _qSeg === _curQDir) {
                        fDir = _baseDir;
                    } else {
                        console.warn('[quest-store] _doWriteFloorFile: stale _fDir (q=' + questId + ' f=' + floorNum + ') "' + _qSeg + '" → resolve current "' + (_curQDir || '?') + '"');
                    }
                }
            }
            // ★ 目录复核（唯一防线）：ipc fs.write 底层 recursive mkdir 会自动复活
            //   被删/被改名的目录 → 幽灵目录重复占号。已拿到的路径先验存，失配则失效重解析。
            var _dirOk = false;
            if (fDir) {
                _dirOk = await _floorDirAlive(bf, questId, floorNum, fDir);
                if (!_dirOk) {
                    console.warn('[quest-store] _doWriteFloorFile: floor dir gone/renamed (q=' + questId + ' f=' + floorNum + ') "' + fDir + '" → invalidate & re-resolve');
                    _invalidateFloorEntry(questId, floorNum);
                    fDir = null;
                }
            }
            if (!fDir) fDir = await _resolveFloorDir(questId, floorNum);
            if (!fDir) fDir = await _resolveFloorDir(questId, floorNum, true);   // 清单陈旧兜底：强制重扫一次
            if (!fDir) {
                console.warn('[quest-store] _doWriteFloorFile: no floor dir on disk for ' + questId + '.' + floorNum + ' — write refused (禁 mkdir 复活幽灵目录)');
                return false;
            }
            if (!_dirOk && !(await _floorDirAlive(bf, questId, floorNum, fDir))) {
                console.warn('[quest-store] _doWriteFloorFile: refused stale dir ' + fDir + ' (q=' + questId + ' f=' + floorNum + ')');
                return false;
            }
            _floorDirCache = _floorDirCache || {};
            // ★ 写入即缓存（键 = _resolveFloorDir 同键 \x00）→ 后续读回同一目录（防同号双目录时读回旧目录）
            _floorDirCache[questId + '\x00' + floorNum] = fDir;
            // ★ 原子写入: tmp → rename，防断电/崩溃导致 all.json 半写损坏（§33）
            var dest = fDir + 'all.json';
            var tmp = dest + '.tmp.' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
            var _payloadStr = JSON.stringify(floorData, null, 2);
            try {
                await bf.write(tmp, _payloadStr);
            } catch (_wErr) {
                // ★ 2026-08-10: 首写失败也清 tmp（残留黑洞之一）
                try { await bf.remove(tmp); } catch (_) { }
                throw _wErr;
            }
            try {
                await bf.rename(tmp, dest);
            } catch (_renErr) {
                // ★ 铁律 8.2 降级：rename 失败（目标被占用/杀软/跨卷）→ 复制替换，绝不丢数据
                //   bf.write 底层即原子写（tmp+rename），直接覆盖 dest 兜底
                console.warn('[quest-store] rename FAIL (q=' + questId + ' f=' + floorNum + '), fallback copy: ' + (_renErr && _renErr.message));
                try {
                    await bf.write(dest, _payloadStr);
                } finally {
                    // ★ 2026-08-10: 清理本次遗留 tmp（旧实现 rename 失败后 tmp 永留 → f34 9 个残留的根因）
                    try { await bf.remove(tmp); } catch (_) { }
                }
            }
            return true;
        } catch (_e) {
            console.warn('[quest-store] _writeFloorFile FAIL:', _e && _e.message);
            return false;
        }
    }

    // ★ 清扫单个楼层目录中的 all.json.tmp.* 残留（fire-and-forget）
    async function _cleanTmpInDir(fDir, bf) {
        try {
            var entries = await bf.list(fDir);
            if (!entries || !entries.length) return;
            for (var i = 0; i < entries.length; i++) {
                // ★ bf.list 返回 {name,isDir,...} 对象数组（原对对象调 indexOf → TypeError → 清扫从未生效）
                if (entries[i] && entries[i].name && entries[i].name.indexOf('all.json.tmp.') === 0) {
                    try { await bf.remove(fDir + '/' + entries[i].name); } catch (_) { }
                }
            }
        } catch (_) { /* best-effort */ }
    }

    // ★ 编号基线唯一算法（只读探号，零写入）
    //   基线 = max(floor_counter, floor_hwm, 磁盘最大号) + 1；候选号再跳过清单已占号。
    //   铁律：floor_hwm 只增不减——顶层目录被删/归档/云同步抖动都绝不回落（回落 = 同号二次分配）。
    async function _floorBaseNum(questId) {
        var b = _bridge();
        if (!b) throw new Error('quest-store: no bridge');
        var _ck = 'floor_counter.' + questId;
        var _hk = 'floor_hwm.' + questId;
        var counter = 0, hwm = 0;
        try { var v1 = await b.get(_ck); if (typeof v1 === 'number' && !isNaN(v1) && v1 > 0) counter = v1; } catch (_) { }
        try { var v2 = await b.get(_hk); if (typeof v2 === 'number' && !isNaN(v2) && v2 > 0) hwm = v2; } catch (_) { }
        var mf = await _mfEnsure(questId, false);
        var diskMax = (mf && mf.maxNum) ? mf.maxNum : 0;
        // 首次见到该 quest 的 hwm → 以当前磁盘最大号为种子（此后只增不减）
        if (!(hwm > 0)) {
            hwm = Math.max(counter, diskMax);
            if (hwm > 0) { try { await b.setNow(_hk, hwm); } catch (_) { } }
        }
        return Math.max(counter, hwm, diskMax);
    }

    // 探测下一个 floor 号（只读，零写入）——探号与落盘别离，真落盘走 materializeFloor
    QuestStore.prototype.nextFloorNum = async function (questId) {
        var base = await _floorBaseNum(questId);
        var mf = _floorManifest[questId] || null;
        var n = base + 1;
        if (mf) {
            var guard = 0;
            while (mf.dirs[n] && guard++ < 2000) n++;
        }
        return n;
    };

    // ★ 磁盘最大楼层号（只读，零写入，一次目录 list）——显示层「陈旧卡对账」的唯一数据源
    //   为什么需要：卡片池的卡一旦加载过就不再回盘（card.totalFloors===0 才加载），
    //   别的面板/窗口后来建的楼层在本面板的旧卡里永远不可见（磁盘 all.json 完好）。
    //   这里只回答「磁盘上现在最大到第几层」，不做任何读写副作用（不落 hwm、不建目录）。
    //   force 重扫：清单缓存不过期，靠它才能看见跨面板新增的目录。
    QuestStore.prototype.peekFloorMax = async function (questId) {
        try {
            var mf = await _mfEnsure(questId, true);
            return (mf && mf.maxNum) ? mf.maxNum : 0;
        } catch (_) { return 0; }
    };

    // ★ 落号（单调 max 语义）：counter + floor_hwm 同步只增不减
    QuestStore.prototype.commitFloorNum = async function (questId, n) {
        if (!(n > 0)) return;
        var b = _bridge();
        if (!b) return;
        var _ck = 'floor_counter.' + questId;
        var _hk = 'floor_hwm.' + questId;
        try {
            var _cur = await b.get(_ck);
            if (typeof _cur !== 'number' || isNaN(_cur) || _cur < n) await b.setNow(_ck, n);
        } catch (_) { }
        try {
            var _hw = await b.get(_hk);
            if (typeof _hw !== 'number' || isNaN(_hw) || _hw < n) await b.setNow(_hk, n);
        } catch (_) { }
    };

    // ★ 楼层目录名预期（新 quest 首层：目录还不存在，按索引里的编号+标题推）
    //   铁律：只在「扫描可信地证明目录不存在」时才允许推名新建——扫描不可信恒抛错，
    //   绝不盲建（盲建 = 同号第二个 quest 目录 → 楼层分裂落进两处）。
    async function _questDirNameForCreate(questId) {
        var n = await _resolveQuestDirName(questId);
        if (n) return n;
        var _scan = await _scanQuestDirList();
        if (!_scan.trusted) throw new Error('quest-store: quests scan unreliable — refuse to create dir for ' + questId + ' (无法列出 _qqq/quests 目录内容)');
        var idx = _idx() || [];
        for (var i = 0; i < idx.length; i++) {
            if (idx[i].id !== questId) continue;
            var num = idx[i].numericId || parseInt(String(questId).replace(/^q/, ''), 10) || 0;
            if (num > 0) return _makeName('q', num, (idx[i].title && idx[i].title !== 'New Chat') ? idx[i].title : '');
        }
        var num2 = parseInt(String(questId).replace(/^q/, ''), 10) || 0;
        return num2 > 0 ? _makeName('q', num2, '') : null;
    }

    var _mfWarnedNoExclusive = false;

    // ★ 楼层落盘唯一入口（编号分配 + 独占建目录 + 高水位落号，一步完成）
    //   ① 建目录前强制刷新清单（编号占用判定必须基于磁盘现状）
    //   ② 独占建目录（fs:mkdirExclusive；EEXIST = 号/名被占 → 记入清单继续下一个号），
    //      绝不「recursive mkdir + 吞错」把新楼写进已有目录（盖楼事故根因）。
    //   ③ 成功才落号（counter/hwm）→ 物化失败号不前进，无「号蒸发」。
    //   返回 { floorNum, fName, fDir, qDir, qDirName }
    QuestStore.prototype.materializeFloor = async function (questId, questionText, opts) {
        opts = opts || {};
        if (!_rootDir) throw new Error('quest-store: no project root');
        var bf = _bridgeFs();
        if (!bf) throw new Error('quest-store: no fs bridge');
        var mf = await _mfEnsure(questId, true);
        var qDirName = (mf && mf.qDirName) || await _questDirNameForCreate(questId);
        if (!qDirName) throw new Error('quest-store: cannot resolve quest dir for ' + questId);
        var qDir = _rootDir + '/_qqq/quests/' + qDirName;
        if (!mf) {
            try { await bf.mkdir(qDir); } catch (_) { }
            _questDirCache[questId] = qDirName;
            mf = await _mfEnsure(questId, true);
        }
        var useExclusive = (typeof bf.mkdirExclusive === 'function');
        if (!useExclusive && !_mfWarnedNoExclusive) {
            _mfWarnedNoExclusive = true;
            console.warn('[quest-store] fs.mkdirExclusive missing (old shell) — materializeFloor falls back to stat+mkdir');
        }
        for (var attempt = 0; attempt < 1000; attempt++) {
            var n = await this.nextFloorNum(questId);
            var fName = _makeName('f', n, questionText || '');
            var fDir = qDir + '/' + fName + '/';
            var okNew = false, failCode = '';
            if (useExclusive) {
                var r = null;
                try { r = await bf.mkdirExclusive(fDir); } catch (e) { r = { ok: false, code: (e && e.message) || 'EFAIL' }; }
                okNew = !!(r && r.ok);
                failCode = (r && r.code) || '';
                if (!okNew && failCode !== 'EEXIST') {
                    // 父目录（quest 目录）被外部删除/移动 → 重建一次再重试（不静默放弃，也不无限重试）
                    if (failCode === 'ENOENT' && attempt < 2) {
                        try { await bf.mkdir(qDir); } catch (_) { }
                        continue;
                    }
                    throw new Error('quest-store: mkdir failed for ' + fDir + ' (' + failCode + ')');
                }
            } else {
                var _st = null;
                try { _st = await bf.stat(fDir); } catch (_) { _st = null; }
                if (!_st) {
                    try { await bf.mkdir(fDir); okNew = true; } catch (_) { okNew = false; }
                }
            }
            if (!okNew) {
                // 号/名已被占（清单没看到的目录）→ 记入清单→下一轮自动跳过该号
                var mf2 = await _mfEnsure(questId, true);
                if (mf2 && !mf2.dirs[n]) {
                    mf2.dirs[n] = { name: fName, path: fDir, alts: null };
                    if (n > mf2.maxNum) mf2.maxNum = n;
                }
                console.warn('[quest-store] materializeFloor: f' + n + ' name taken (' + (failCode || 'exists') + ') → next number');
                continue;
            }
            var _mfNow = _floorManifest[questId];
            if (_mfNow) {
                _mfNow.dirs[n] = { name: fName, path: fDir, alts: null };
                if (n > _mfNow.maxNum) _mfNow.maxNum = n;
                _mfNow.scannedAt = Date.now();
            }
            _floorDirCache[questId + '\x00' + n] = fDir;
            _questDirCache[questId] = qDirName;
            try { await this.commitFloorNum(questId, n); } catch (_) { }
            return { floorNum: n, fName: fName, fDir: fDir, qDir: qDir + '/', qDirName: qDirName };
        }
        throw new Error('quest-store: cannot materialize floor dir for ' + questId + ' after 1000 attempts');
    };

    // 保存楼层 — all.json 真理源 + sq3 轻量索引
    QuestStore.prototype.saveFloor = async function (questId, floorNum, floorData) {
        floorData.savedAt = Date.now();

        // ★ 天罗地网: 保存上报 (throttled — 死前最后在保存哪层)
        try { if (window.__crashNet) window.__crashNet.throttled('save', 2000, { kind: 'save', q: questId, f: floorNum }); } catch (_) { }

        // 1) ★ 写 all.json（真理源）— 串行锁防 auto-save/onDone 并发 tmp→rename 竞态
        //    返回 false = 磁盘楼层目录已不存在 / 拒写 → 如实回给调用方（禁静默当成功）
        var _writeOk = false;
        try { _writeOk = (await _writeFloorFile(questId, floorNum, floorData)) !== false; } catch (_wErr0) { _writeOk = false; }

        // 2) 解析当前路径写入 sq3 轻量索引（quest 元数据 + 快速查找）
        // ★ 2026-08-10: 始终动态解析 — 改名后 all.json 内嵌 _fDir 过期 → sq3 索引必须同步磁盘真理
        //   （防幽灵目录引用残留；_doWriteFloorFile 已缓存正确路径 → 常规路径零额外 IO）
        var _fDir = '';
        var _fDirResolved = '';
        try {
            var resolved = await _resolveFloorDir(questId, floorNum);
            if (resolved) { _fDir = resolved; _fDirResolved = resolved; }
        } catch (_) { }
        if (!_fDir) _fDir = floorData._fDir || '';
        // ★ 拒写且磁盘无目录 → 不写幽灵索引（否则 sq3 记一楼层、磁盘永远读不回 = 重启后静默消失）
        //   注意：判定必须看「解析结果」而非 floorData._fDir 回退值（回退值就是那个已消失的旧路径）
        if (!_writeOk && !_fDirResolved) {
            console.warn('[quest-store] saveFloor refused (no floor dir on disk) ' + questId + '.' + floorNum + ' — index untouched');
            _notify(this, 'floor-save-refused', questId, { floorNum: floorNum });
            return false;
        }
        // ★ 索引条目存 dirName（精确匹配，防同编号多目录）
        var idx = _idx();
        if (_fDir && idx) {
            for (var di = 0; di < idx.length; di++) {
                if (idx[di].id === questId && !idx[di].dirName) {
                    var parts = _fDir.replace(/\\/g, '/').split('/');
                    for (var pi = parts.length - 1; pi >= 0; pi--) {
                        if (parts[pi] && /^q\d+\./.test(parts[pi])) {
                            idx[di].dirName = parts[pi];
                            break;
                        }
                    }
                    break;
                }
            }
        }

        // 3) sq3 轻量索引（含预渲染字段：house_count / room_count，不包括 conversation/houses/ai_html）
        var lightRecord = {
            _fDir: _fDir,
            question: floorData.question || '',
            house_count: floorData.house_count != null ? floorData.house_count : 0,
            room_count: floorData.room_count != null ? floorData.room_count : 0,
            costWge: floorData.costWge || 0,
            createdAt: floorData.createdAt,
            savedAt: floorData.savedAt
        };
        await _setNow(FLOOR_NS + '.' + questId + '.' + floorNum, lightRecord);

        // 4) 更新 quest.floors[] 列表
        var qData = await _get(QUEST_NS + '.' + questId) || {};
        var floors = qData.floors || [];
        var found = false;
        for (var i = 0; i < floors.length; i++) {
            if (floors[i].n === floorNum) {
                floors[i].savedAt = floorData.savedAt;
                floors[i]._fDir = _fDir;
                found = true;
                break;
            }
        }
        if (!found) {
            floors.push({ n: floorNum, savedAt: floorData.savedAt, _fDir: _fDir });
            floors.sort(function (a, b) { return a.n - b.n; });
        }
        qData.floors = floors;
        qData.savedAt = Date.now();
        await _setNow(QUEST_NS + '.' + questId, qData);

        _notify(this, 'floor-saved', questId, { floorNum: floorNum });
        return _writeOk;
    };

    // 加载单层楼 — 全部来自 all.json（唯一真理源）
    QuestStore.prototype.loadFloor = async function (questId, floorNum, quiet) {
        return await _readFloorFile(questId, floorNum, quiet);
    };

    // ★ 动态解析 floor 目录完整路径（防 _fDir 过期导致图片 404）
    //   暴露私有函数 _resolveFloorDir 给 card-pool.js 等外部模块
    QuestStore.prototype.resolveFloorDir = async function (questId, floorNum, force) {
        return await _resolveFloorDir(questId, floorNum, force);
    };

    // ★ 解析 quest 目录完整路径（ctx.json 持久化用）
    QuestStore.prototype.resolveQuestDir = async function (questId) {
        var qDirName = await _resolveQuestDirName(questId);
        if (!qDirName) return null;
        return _rootDir + '/_qqq/quests/' + qDirName + '/';
    };

    // ★ 从已加载的 all.json 数据重建 sq3 quest 元数据（备份还原 / 改名编号后自愈）
    //   仅重建可计算字段，serverDrift/rulesVersion 保活或设默认值
    async function _rebuildQuestMetaFromFloors(questId, floors) {
        if (!floors || !floors.length) return;
        var totalCostGe = 0, floorTimings = [], totalFloors = 0;
        var oldestTs = Infinity, newestTs = 0;

        for (var i = 0; i < floors.length; i++) {
            var f = floors[i].data || floors[i];
            if (!f) continue;
            totalCostGe += f.costWge || 0;
            if (f.clockTiming) floorTimings.push({ floorIndex: floors[i].floorNum, networkMs: f.clockTiming.networkMs || 0, aiMs: f.clockTiming.aiMs || 0, floorStartPerf: f.clockTiming.floorStartPerf || 0, floorStartServerMs: f.clockTiming.floorStartServerMs || 0 });
            if (f.createdAt && f.createdAt < oldestTs) oldestTs = f.createdAt;
            if (f.savedAt && f.savedAt > newestTs) newestTs = f.savedAt;
            totalFloors++;
        }

        var existing = await _get(QUEST_NS + '.' + questId) || {};
        // ★ 重建 floors 列表（供后续 loadAllFloors 快速查，省文件系统扫描）
        var rebuiltFloors = [];
        for (var fi = 0; fi < floors.length; fi++) {
            rebuiltFloors.push({ n: floors[fi].floorNum, savedAt: floors[fi].data ? floors[fi].data.savedAt : Date.now(), _fDir: '' });
        }
        var qData = {
            totalCostGe: totalCostGe,
            floorTimings: floorTimings,
            serverDrift: existing.serverDrift || 0,       // ★ 保活；全新 quest 默认 0
            rulesVersion: existing.rulesVersion || '',     // ★ 保活；全新 quest 默认 ''
            floors: rebuiltFloors,                         // ★ 同步 floors 列表
            createdAt: oldestTs < Infinity ? oldestTs : (existing.createdAt || Date.now()),
            savedAt: newestTs > 0 ? newestTs : Date.now()
        };
        await _setNow(QUEST_NS + '.' + questId, qData);
        console.log('[quest-store] _rebuildQuestMeta: rebuilt quest.' + questId + ' from ' + totalFloors + ' floors (totalCostGe=' + totalCostGe + ')');
    }

    // 加载全部楼层 — 并行读取，N 层楼 = 1 个 await（而非 N 个排队）
    //   sq3 缺失时自动从 all.json 重建 quest 元数据（totalCostGe / floorTimings）
    QuestStore.prototype.loadAllFloors = async function (questId) {
        var qData = await _get(QUEST_NS + '.' + questId);
        var floorList = (qData && qData.floors) || [];
        var floorListFromFs = false;  // ★ 是否从文件系统兜底扫描（sq3 缺失或有新增楼层）

        // ★ 始终与文件系统对账：发现 sq3 未索引的楼层时自动补入（治 P9 跨 quest 切换时建楼丢失）
        if (_rootDir) {
            var qDirName2 = await _resolveQuestDirName(questId);
            if (qDirName2) {
                var bf2 = _bridgeFs();
                if (bf2) {
                    try {
                        var _fsEntries = await bf2.list(_rootDir + '/_qqq/quests/' + qDirName2);
                        var _sq3Set = {};
                        for (var _si = 0; _si < floorList.length; _si++) { _sq3Set[floorList[_si].n] = true; }
                        var _added = false;
                        // ★ 降噪（2026-08-08）：孤儿/新发现楼层逐行打印 → 各汇总 1 行
                        var _orphanNums = [], _trashedNums = [], _discoveredNums = [];
                        for (var _ei = 0; _ei < _fsEntries.length; _ei++) {
                            if (_fsEntries[_ei].isDir) {
                                var _fm = _floorDirInfo(_fsEntries[_ei].name);
                                if (_fm) {
                                    var _fn = parseInt(_fm[1], 10);
                                    if (!_sq3Set[_fn]) {
                                        // ★ 2026-08-07: 无 all.json 的孤儿目录不收录（如 f66 只残留 all.txt）
                                        //   否则每次扫描重新发现 → 永久警告循环（sq3 条目已被清理后仍被 FS 扫描捞回）
                                        try {
                                            var _cand = await bf2.list(_rootDir + '/_qqq/quests/' + qDirName2 + '/' + _fsEntries[_ei].name);
                                            var _hasAll = false;
                                            for (var _ci = 0; _ci < _cand.length; _ci++) {
                                                if (_cand[_ci].name === 'all.json') { _hasAll = true; break; }
                                            }
                                            if (!_hasAll) {
                                                // ★ 空壳自愈（2026-08-09）：无 all.json 且目录 mtime 超 30 分钟 → 移入 .trash 归档
                                                //   根治"空目录永久残留"——此前只 skip 不清理，用户永远看到乱目录
                                                //   30 分钟阈值防误删正在建楼的楼层（mkdir 后 all.json 未落盘的窗口期）
                                                //   ★ 2026-08-09 加固：仅归档"真空壳"（空目录 / 仅 all.json.tmp.* 残留）；
                                                //     含 all.txt / snapshot_*.json / img_*.png 等数据文件的目录只跳过不归档（快照/母本不可误伤）
                                                var _hasDataFile = false;
                                                for (var _ci2 = 0; _ci2 < _cand.length; _ci2++) {
                                                    if (!_cand[_ci2].isDir && _cand[_ci2].name.indexOf('all.json.tmp.') !== 0) { _hasDataFile = true; break; }
                                                }
                                                if (!_hasDataFile) {
                                                    try {
                                                        var _stOrph = await bf2.stat(_rootDir + '/_qqq/quests/' + qDirName2 + '/' + _fsEntries[_ei].name);
                                                        var _orphAgeMs = Date.now() - ((_stOrph && _stOrph.mtimeMs) ? _stOrph.mtimeMs : 0);
                                                        if (_orphAgeMs > 30 * 60 * 1000) {
                                                            var _trashBase = _rootDir + '/_qqq/quests/.trash/' + qDirName2;
                                                            await bf2.mkdir(_trashBase);
                                                            try {
                                                                await bf2.rename(_rootDir + '/_qqq/quests/' + qDirName2 + '/' + _fsEntries[_ei].name, _trashBase + '/' + _fsEntries[_ei].name);
                                                                _trashedNums.push(_fn);
                                                            } catch (_e2) { }
                                                        }
                                                    } catch (_e3) { }
                                                }
                                                _orphanNums.push(_fn); continue;
                                            }
                                        } catch (_) { continue; }
                                        floorList.push({ n: _fn });
                                        _sq3Set[_fn] = true;
                                        _discoveredNums.push(_fn);
                                        _added = true;
                                    }
                                }
                            }
                        }
                        if (_trashedNums.length) {
                            console.log('[quest-store] loadAllFloors: archived ' + _trashedNums.length + ' stale empty floor dir(s) to .trash (q' + questId + '): ' + _fmtNums(_trashedNums));
                        }
                        if (_orphanNums.length) {
                            console.log('[quest-store] loadAllFloors: skip ' + _orphanNums.length + ' orphan floor dir(s) (no all.json) in q' + questId + ': ' + _fmtNums(_orphanNums));
                        }
                        if (_discoveredNums.length) {
                            console.log('[quest-store] loadAllFloors: discovered ' + _discoveredNums.length + ' unindexed floor(s) from filesystem (q' + questId + '): ' + _fmtNums(_discoveredNums));
                        }
                        if (_added) {
                            floorList.sort(function (a, b) { return a.n - b.n; });
                            floorListFromFs = true;
                        }
                    } catch (_) { }
                }
            }
        }

        if (!floorList.length) return [];

        // ★ 并行加载所有楼层（N 层 = 1 个 await，而非 N 个串行排队）
        var self = this;
        var results = await Promise.all(floorList.map(function (f) {
            return self.loadFloor(questId, f.n, true).then(function (data) {
                return { floorNum: f.n, data: data };
            }).catch(function () {
                return { floorNum: f.n, data: null };
            });
        }));

        var floors = [];
        var missingFloorNums = [];
        for (var i = 0; i < results.length; i++) {
            if (results[i].data) {
                floors.push(results[i]);
            } else {
                missingFloorNums.push(results[i].floorNum);
            }
        }

        // ★ repair 并发竞态自愈（2026-08-08）：repairDuplicateIds 改名瞬间（f110→f114 等）
        //   loadAllFloors 并行读旧路径 → 瞬时 FAIL。等 repair 完成后清缓存重试一次，
        //   避免 70+ 条 FAIL + 两次 _rebuildQuestMeta（27 层 → 106 层）的噪音风暴。
        if (missingFloorNums.length && _repairLock) {
            try { await _repairLock; } catch (_) { }
            var _retryList = [];
            for (var ri = 0; ri < missingFloorNums.length; ri++) {
                delete _floorDirCache[questId + '\x00' + missingFloorNums[ri]];
                _retryList.push({ floorNum: missingFloorNums[ri] });
            }
            var _retryResults = await Promise.all(_retryList.map(function (f) {
                return self.loadFloor(questId, f.floorNum, true).then(function (data) {
                    return { floorNum: f.floorNum, data: data };
                }).catch(function () {
                    return { floorNum: f.floorNum, data: null };
                });
            }));
            var _stillMissing = [];
            for (var ri2 = 0; ri2 < _retryResults.length; ri2++) {
                if (_retryResults[ri2].data) floors.push(_retryResults[ri2]);
                else _stillMissing.push(_retryResults[ri2].floorNum);
            }
            missingFloorNums = _stillMissing;
        }

        // ★ 汇总打印（降噪：N 条逐行 warn → 1 行）
        if (missingFloorNums.length) {
            console.warn('[quest-store] loadAllFloors: ' + missingFloorNums.length + ' floor(s) listed but data missing in q' + questId + ': ' + _fmtNums(missingFloorNums) + ' — sq3 entries cleaned');
        }

        // ★ 幽灵零房死楼自愈（2026-12-31 · q297 f151 实锤）
        //   指纹（全中才动手）：末层 0 房 + floorFatal；前一层有房、非 fatal，且前一层 savedAt 比末层新。
        //   来由：恢复楼（新楼层）0 房失败后，0-house 重试的 forceFloorNum 打到了上一栋旧楼层（origin）
        //   → 旧楼层被整层重跑、savedAt 变新；恢复楼这层从此无人再写，只剩恢复文案 + 一行错误。
        //   后果：任何面板 restore 都以「末层 fatal」把整个任务判死胡同 —— 已完成的旧楼后凭空冒出红框
        //   「继续任务」（用户读作「成果凭空没了」）。
        //   处置：整目录归档 .trash（可还原，不硬删）+ 摘掉 sq3 楼层记录 / floors[] / floorTimings 那条；
        //   floor_hwm 不动（楼号永不复用）。只认末层：历史中间层的同型残骸不翻旧账。
        try {
            if (floors.length >= 2 && qData) {
                var _ghSorted = floors.slice().sort(function (a, b) { return (a.floorNum || 0) - (b.floorNum || 0); });
                var _gh = _ghSorted[_ghSorted.length - 1];
                var _ghPrev = _ghSorted[_ghSorted.length - 2];
                var _ghD = _gh.data || {};
                var _ghP = _ghPrev.data || {};
                if (_ghD.floorFatal && !(_ghD.houses && _ghD.houses.length)
                    && _ghP.houses && _ghP.houses.length && !_ghP.floorFatal
                    && (_ghP.savedAt || 0) > (_ghD.savedAt || 0)
                    && _gh.floorNum > _ghPrev.floorNum) {
                    var _ghNum = _gh.floorNum;
                    var _ghDir = await _resolveFloorDir(questId, _ghNum);
                    var _ghQName = await _resolveQuestDirName(questId);
                    var _ghBfs = _bridgeFs();
                    var _ghLeaf = _ghDir ? String(_ghDir).replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() : '';
                    var _ghMoved = false;
                    if (_ghBfs && _ghDir && _ghLeaf && _ghQName) {
                        var _ghTrash = _rootDir + '/_qqq/quests/.trash/' + _ghQName;
                        try {
                            await _ghBfs.mkdir(_ghTrash);
                            await _ghBfs.rename(String(_ghDir).replace(/\/+$/, ''), _ghTrash + '/' + _ghLeaf);
                            _ghMoved = true;
                        } catch (_ghMvErr) { _ghMoved = false; }
                    }
                    if (_ghMoved) {
                        var _ghB = _bridge();
                        if (_ghB) { try { await _ghB.del(FLOOR_NS + '.' + questId + '.' + _ghNum); } catch (_) { } }
                        qData.floors = (qData.floors || []).filter(function (x) { return x.n !== _ghNum; });
                        if (qData.floorTimings) qData.floorTimings = qData.floorTimings.filter(function (t) { return t.floorIndex !== _ghNum; });
                        await _setNow(QUEST_NS + '.' + questId, qData);
                        floors = floors.filter(function (f) { return f.floorNum !== _ghNum; });
                        _invalidateFloorEntry(questId, _ghNum);
                        console.log('[quest-store] loadAllFloors: archived ghost 0-house fatal floor f' + _ghNum + ' (q' + questId + ') — prev f' + _ghPrev.floorNum + ' was re-saved later → .trash');
                        try { if (window.__crashNet) window.__crashNet.log({ kind: 'ghost-floor-archived', q: questId, f: _ghNum }); } catch (_) { }
                    }
                }
            }
        } catch (_ghErr) { /* 自愈失败不影响读取 */ }

        // ★ 清理失败的楼层 sq3 条目 + 重建 quest 元数据（仅包含成功加载的楼层）
        if (missingFloorNums.length) {
            var b2 = _bridge();
            if (b2) {
                for (var mi = 0; mi < missingFloorNums.length; mi++) {
                    try { await b2.del(FLOOR_NS + '.' + questId + '.' + missingFloorNums[mi]); } catch (_) { }
                }
            }
            await _rebuildQuestMetaFromFloors(questId, floors);
        } else if (floorListFromFs || !qData) {
            // ★ sq3 缺失时从 all.json 重建 quest 元数据（改名编号/备份还原 零损失）
            await _rebuildQuestMetaFromFloors(questId, floors);
        }

        return floors;
    };

    // ★ 从文件系统扫描 all.json 重建 sq3 索引（sq3 损坏时自愈）
    QuestStore.prototype.rebuildIndexFromFiles = async function () {
        var _bfs = _bridgeFs();
        if (!_bfs || !_rootDir) {
            console.warn('[quest-store] rebuildIndexFromFiles: no bridge');
            return;
        }
        var questsDir = _rootDir + '/_qqq/quests';
        var questList = null;
        try {
            questList = await _bfs.list(questsDir);
        } catch (_e) {
            console.warn('[quest-store] rebuildIndexFromFiles: cannot list quests dir');
            return;
        }
        if (!questList || !questList.length) return;

        var newIndex = [];
        var _b = _bridge();
        var nextNumeric = 0;

        for (var qi = 0; qi < questList.length; qi++) {
            var qEntry = questList[qi];
            if (!qEntry.isDir) continue;
            // 目录名格式: q{n}.{title}
            var m = _questDirInfo(qEntry.name);
            if (!m) continue;
            var qNum = parseInt(m[1], 10);
            var qTitle = m[2];
            var qId = 'q' + qNum;
            if (qNum > nextNumeric) nextNumeric = qNum;

            newIndex.push({
                id: qId,
                numericId: qNum,
                title: qTitle,
                dirName: qEntry.name,  // ★ 完整目录名（精确匹配用）
                createdAt: Date.now(),
                lastActiveAt: Date.now()
            });

            // ★ 预填充 questDir 缓存（后续 _resolveQuestDirName 零 IO）
            _questDirCache[qId] = qEntry.name;

            // 扫描 quest 目录下的 floor 目录
            var qDirPath = questsDir + '/' + qEntry.name;
            var floorEntries = null;
            try {
                floorEntries = await _bfs.list(qDirPath);
            } catch (_e) { continue; }
            if (!floorEntries) continue;

            var floors = [];
            for (var fi = 0; fi < floorEntries.length; fi++) {
                var fEntry = floorEntries[fi];
                if (!fEntry.isDir) continue;
                // 目录名格式: f{n}.{question}
                var fm = _floorDirInfo(fEntry.name);
                if (!fm) continue;
                var fNum = parseInt(fm[1], 10);
                var fDir = qDirPath + '/' + fEntry.name + '/';

                // ★ 预填充 floorDir 缓存（后续 _resolveFloorDir 零 IO）
                _floorDirCache[qId + '\x00' + fNum] = fDir;

                // 读 all.json 提取轻量信息
                var fileData = await _readFloorFile(qId, fNum);
                var lightRecord = {
                    _fDir: fDir,
                    question: fileData ? (fileData.question || '') : '',
                    costWge: fileData ? (fileData.costWge || 0) : 0,
                    createdAt: fileData ? fileData.createdAt : Date.now(),
                    savedAt: fileData ? fileData.savedAt : Date.now()
                };
                await _setNow(FLOOR_NS + '.' + qId + '.' + fNum, lightRecord);

                floors.push({ n: fNum, savedAt: lightRecord.savedAt, _fDir: fDir });
            }
            floors.sort(function (a, b) { return a.n - b.n; });

            var ctx = { narrative: '', facts: [], treasures: [], totalFloors: floors.length };
            await _setNow(QUEST_NS + '.' + qId, {
                ctx: ctx,
                totalCostGe: 0,
                floorTimings: [],
                serverDrift: 0,
                rulesVersion: '',
                floors: floors,
                createdAt: Date.now(),
                savedAt: Date.now()
            });
        }

        // 写入重建的 index + 种子计数器
        _setIdx(newIndex);
        await _setNow(INDEX_KEY, newIndex);
        if (_b && nextNumeric > 0) {
            try { await _b.setNow('quest_id_counter', nextNumeric); } catch (_e) { }
        }
        console.log('[quest-store] rebuildIndexFromFiles: rebuilt ' + newIndex.length + ' quest(s) from filesystem');
    };

    // ═══════════════════════════════════════════════════════════════
    // ★ 懒惰重命名扫描（B+ 方案）— 仅中面板执行，只在启动/关闭时运行
    //   只修不删，修不了就放弃。跳过正在建楼的 quest。
    // ═══════════════════════════════════════════════════════════════


    // ── 扫描所有 quest，修正目录名与 DB title 不一致 ──
    // 返回值: { fixed, failed, skipped, collisions }
    QuestStore.prototype.lazyRenameScan = async function () {
        var result = { fixed: 0, failed: 0, skipped: 0, collisions: 0 };

        // ★ 仅中面板执行
        if (!_isMainPanel) return result;
        // ★ 防重入
        try {
            if (parent && parent.__qqq_renameScanDone) return result;
            if (parent && parent.__qqq_renameScanInProgress) return result;
            // ★ 跨实例互斥（2026-08-09）：repairDuplicateIds 在跑时绝不改名（共用 parent 级锁）
            if (parent && parent.__qqq_dirRenameLock) return result;
        } catch (_) { return result; }

        try { if (parent) { parent.__qqq_renameScanInProgress = true; parent.__qqq_dirRenameLock = true; } } catch (_) { }

        try {
            var bf = _bridgeFs();
            if (!bf || !_rootDir) return result;

            var questsDir = _rootDir + '/_qqq/quests/';
            var idx = _idx();
            if (!idx || !idx.length) return result;

            // ★ 获取正在建楼的 quest（跳过，防文件锁争用）
            var running = [];
            try { if (parent && parent.__qqq_getRunningQuests) running = parent.__qqq_getRunningQuests() || []; } catch (_) { }

            var diskList = [];
            try {
                var list = await bf.list(questsDir);
                for (var li = 0; li < list.length; li++) {
                    if (list[li].isDir) diskList.push(list[li].name);
                }
            } catch (_) { return result; }

            for (var i = 0; i < idx.length; i++) {
                var e = idx[i];

                // ★ 跳过正在建楼的 quest
                if (running.indexOf(e.id) >= 0) { result.skipped++; continue; }

                // ★ 跳过无 numericId 或草稿
                if (!e.numericId || e.numericId <= 0) { result.skipped++; continue; }

                // ★ 30s 宽限期：刚创建的 quest 可能 DB 已写但目录未建
                if (e.createdAt && (Date.now() - e.createdAt) < 30000) { result.skipped++; continue; }

                // ★ 按前缀匹配磁盘实际目录
                var currentName = null;
                var matches = [];
                for (var di = 0; di < diskList.length; di++) {
                    if (diskList[di] === e.id || diskList[di].startsWith(e.id + '.')) {
                        matches.push(diskList[di]);
                    }
                }

                // ── COLLISION 检测：同前缀多目录 ──
                if (matches.length > 1) {
                    console.warn('[quest-store] lazyRenameScan COLLISION: ' + e.id + ' → ' + matches.join(', '));
                    result.collisions++;
                    // 保留与 DB title 最匹配的，或 floor 最多的，或第一个（按数量）
                    // 此时不自动删，只记日志，让 repairDuplicateIds 处理
                    result.skipped++;
                    continue;
                }

                // ★ 仅用户显式重命名（pendingRename）才改磁盘名（2026-08-09 根因修复）：
                //   磁盘目录名其余情况一律为唯一真理 —— 防 stale title（repair/备份还原残留）
                //   驱动改名 → 与 repairDuplicateIds 互搏（q168/q171 事故：改走又改回，每次启动 churn）
                // ★ 意图补位：索引丢了 pendingRename，但本会话用户确实改过名 → 照样改磁盘
                if (!e.pendingRename) {
                    var _li = _intentGet(e.id);
                    if (!_li) continue;
                    e.title = _li.title;
                    e.pendingRename = true;
                }

                if (matches.length === 1) currentName = matches[0];
                if (!currentName) { result.skipped++; continue; }

                var expectedName = _makeName('q', e.numericId, e.title || '');
                if (currentName === expectedName) continue;  // 一致，无需改

                // ★ 尝试重命名
                var targetExists = false;
                try { targetExists = !!(await bf.stat(questsDir + expectedName)); } catch (_) { }
                if (targetExists) {
                    // 目标名已被占用（可能手动创建的）→ 放弃
                    console.warn('[quest-store] lazyRenameScan: target exists, skip rename', currentName, '→', expectedName);
                    result.failed++;
                    continue;
                }

                try {
                    await bf.rename(questsDir + currentName, questsDir + expectedName);
                    console.log('[quest-store] lazyRenameScan: renamed', currentName, '→', expectedName);
                    // ★ 同步缓存 + 清除 pendingRename + 持久化（原实现仅改内存，sq3 dirName 一直 stale）
                    // ★ 2026-08-10: 先失效楼层路径缓存（旧路径含旧 quest 目录名 → 不失效则读写仍命中旧目录 → 幽灵目录重建），再写新缓存
                    _invalidatePathCache(e.id);
                    _questDirCache[e.id] = expectedName;
                    if (e.dirName) e.dirName = expectedName;
                    e.pendingRename = false;
                    e.titleTouchedAt = 0;   // 磁盘名追上了 → 意图退休（时间戳一并清零）
                    _intentClear(e.id);   // 磁盘名追上了 → 意图退休
                    await _saveIndex();
                    result.fixed++;
                } catch (err) {
                    console.warn('[quest-store] lazyRenameScan: FAIL rename', currentName, '→', expectedName, (err && err.message) || err);
                    result.failed++;
                }
            }
        } finally {
            try {
                if (parent) {
                    parent.__qqq_renameScanInProgress = false;
                    parent.__qqq_renameScanDone = true;
                    parent.__qqq_renameScanResult = result;
                    parent.__qqq_dirRenameLock = false;
                }
            } catch (_) { }
        }
        return result;
    };

    return QuestStore;

})();
