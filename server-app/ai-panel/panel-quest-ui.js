// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

'use strict';
// \u2550\u2550\u2550 panel-quest-ui.js \u2550\u2550\u2550
// Quest UI: switchQuest, CRUD, cost/balance, ctx button, guide button, queue system

// ═══ quest 提示（唯一实现）——两种形态，形态判据是纯函数（零 IO / 不看楼层数 / 不看卡池） ═══
//   switch：真实任务 → 真实任务。上=当前任务名（压暗）· 中缝=金色向下箭头+示活点 · 下=目标任务名
//   recall：启动恢复 / 从 ~New quest~ 空草稿切出（这两种情况根本没有「上一个任务」）。
//           完整文案 = [q{n}] 目标任务名 + ● 召回中
//   判据 _swHintMode(fromId,toId) 全枚举：无 toId → 不提示；
//           无 fromId / from 是草稿 / from==to → recall；其余 → switch
//   · 禁拿楼层数当「空任务」判据：卡池 LRU 驱逐后 totalFloors 恒 0，会把 100 层的任务误判成空任务
//   · 延迟 180ms 露面——数据已驻留的快切（<180ms 完成）零闪烁；大型任务（数百层加载 + 重建 DOM）立等可见
//   · 零性能开销：静态 DOM 预置（index.html）+ 纯 opacity 动画（合成层不触发布局）；形态只切 class
//   · 身份从共享索引 parent.__qqq_questIndex 同步零 IO 取；索引未注水时编号从 id 形态推（q123 → 123）
//   · 生命周期 = 蒙板期：switchQuest（arm 于蒙板亮起 / hide 于蒙板熄灭与早退路径）+
//     initQuests 启动恢复（arm 于恢复开始 / finally 全路径收口）；归属令牌互斥——禁第二套提示
var _swHintTimer = null;
var _swHintToken = 0;  // ★ 归属令牌：后 arm 者接管——带票 hide 只收自己那一份（启动恢复 vs 手动切换互不踩）
var _swHintState = null;   // ★ 当前提示身份快照 {mode,fromId,toId,fromInfo,toInfo}——arm 时整份替换，禁逐字段改写
// ── 形态判据（纯函数：只认 id 形态）——判据里出现磁盘/楼层数/卡池的那天，这套提示就开始说假话 ──
function _swHintMode(fromId, toId) {
    if (!toId) return 'none';
    if (!fromId) return 'recall';
    if (typeof _isDraft === 'function' && _isDraft(fromId)) return 'recall';
    if (String(fromId) === String(toId)) return 'recall';
    return 'switch';
}

// ── 编号：索引 numericId 合法才采信，否则从 id 形态推（q123 → 123）；两路都取不到 = 0（该段不显）──
function _swHintNum(qid, info) {
    var n = (info && typeof info.numericId === 'number') ? info.numericId : 0;
    if (!(n > 0)) {
        var m = /^q(\d+)$/.exec(String(qid == null ? '' : qid));
        n = m ? parseInt(m[1], 10) : 0;
    }
    return n > 0 ? n : 0;
}

// ── 共享索引同步命中（未注水 / 索引脏 → null，交给异步回填补名）──
function _swHintIndexHit(qid) {
    if (!qid) return null;
    try {
        var arr = parent && parent.__qqq_questIndex;
        if (!Array.isArray(arr)) return null;
        for (var i = 0; i < arr.length; i++) {
            if (arr[i] && arr[i].id === qid) return arr[i];
        }
    } catch (e) { console.warn('[switch-hint] index lookup skipped:', e && e.message); }
    return null;
}

// ── 单行填充：编号（推不出则藏）+ 标题（空则藏）；两者皆无 → 整行折叠 ──
//    禁留空行：空行 + 箭头 = 比不提示更坏（看着像坏了，其实什么也没说）
function _swHintRowFill(rowEl, qid, info) {
    if (!rowEl) return;
    var qEl = rowEl.querySelector('.sw-hint-q');
    var tEl = rowEl.querySelector('.sw-hint-t');
    var num = _swHintNum(qid, info);
    var title = (info && info.title) ? String(info.title) : '';
    if (qEl) { qEl.textContent = num ? ('q' + num) : ''; qEl.style.display = num ? '' : 'none'; }
    if (tEl) { tEl.textContent = title; tEl.style.display = title ? '' : 'none'; }
    rowEl.classList.toggle('is-empty', !num && !title);
}

// ── 唯一绘制入口：显隐只由 class 决定（mode-switch / mode-recall / is-empty）+ 三处文字 ──
function _swHintPaint() {
    var el = document.getElementById('qqq-switch-hint');
    var st = _swHintState;
    if (!el || !st) return;
    el.classList.toggle('mode-switch', st.mode === 'switch');
    el.classList.toggle('mode-recall', st.mode === 'recall');
    _swHintRowFill(el.querySelector('.sw-hint-to'), st.toId, st.toInfo);
    var fRow = el.querySelector('.sw-hint-from');
    _swHintRowFill(fRow, st.fromId, st.fromInfo);
    if (fRow && st.mode === 'switch') {
        // 同名折叠：两个重名任务并排 = 纯噪音（尾行才是要去的地方）
        var ft = (st.fromInfo && st.fromInfo.title) ? String(st.fromInfo.title) : '';
        var tt = (st.toInfo && st.toInfo.title) ? String(st.toInfo.title) : '';
        if (ft && ft === tt) fRow.classList.add('is-empty');
    }
    var sRow = el.querySelector('.sw-hint-s');
    if (sRow) {
        var sText = (st.mode === 'recall') ? _qq('ai.switchRestore', '召回中') : '';
        var sEl = sRow.querySelector('.sw-hint-stext');
        if (sEl) sEl.textContent = sText;
        sRow.classList.toggle('is-empty', !sText);
    }
}
// ── 起提示（唯一入口）。toId = 目标任务；fromId = 此刻面板上的任务（缺省 null = 无处可来，即启动恢复）──
function _swHintArm(toId, fromId) {
    var el = document.getElementById('qqq-switch-hint');
    var tok = ++_swHintToken;   // ★ 先抬令牌：更早的定时器与异步回填当场作废
    if (!el) return tok;
    var mode = _swHintMode(fromId, toId);
    if (mode === 'none') { _swHintState = null; _swHintHide(tok); return tok; }
    _swHintState = {
        mode: mode,
        fromId: (mode === 'switch') ? fromId : null,
        toId: toId,
        fromInfo: (mode === 'switch') ? _swHintIndexHit(fromId) : null,
        toInfo: _swHintIndexHit(toId)
    };
    el.classList.remove('on');   // 同一元素复用：先收（禁上一次的 on 残留）
    _swHintPaint();
    var _needTitle = !_swHintState.toInfo || (mode === 'switch' && !_swHintState.fromInfo);
    if (_needTitle && typeof questStore !== 'undefined' && questStore && typeof questStore.list === 'function') {
        // 共享索引未命中 → 异步补名（回执 = 令牌仍属本次，防切走/重开后串名）
        try {
            questStore.list().then(function (list) {
                if (tok !== _swHintToken || !_swHintState) return;
                var hit = function (qid) {
                    if (!qid) return null;
                    for (var j = 0; list && j < list.length; j++) {
                        if (list[j] && list[j].id === qid) return list[j];
                    }
                    return null;
                };
                _swHintState = {
                    mode: _swHintState.mode, fromId: _swHintState.fromId, toId: _swHintState.toId,
                    fromInfo: _swHintState.fromInfo || hit(_swHintState.fromId),
                    toInfo: _swHintState.toInfo || hit(_swHintState.toId)
                };
                _swHintPaint();
            }).catch(function (e) { console.warn('[switch-hint] title backfill failed:', e && e.message); });
        } catch (e) { console.warn('[switch-hint] title backfill skipped:', e && e.message); }
    }
    clearTimeout(_swHintTimer);
    _swHintTimer = setTimeout(function () {
        _swHintTimer = null;
        if (tok !== _swHintToken) return;   // 已被接管/收口 → 不再露面
        el.classList.add('on');
    }, 180);
    return tok;
}
function _swHintHide(tok) {
    // 带票：已被更新者接管 → 不动（后发操作拥有提示权）；无参：强制收（切换早退 / 收尾）
    if (tok != null && tok !== _swHintToken) return;
    _swHintToken++;
    if (_swHintTimer) { clearTimeout(_swHintTimer); _swHintTimer = null; }
    _swHintState = null;
    var el = document.getElementById('qqq-switch-hint');
    if (el) el.classList.remove('on');
}

// ═══ 切换看门狗：切换是唯一「全屏遮罩 + 静默吞点击」的窗口 ═══
//   症状形态（q508 17:11 实锤）：遮罩在场时发送钮的点击被 `if (_switching) return` 吞掉、
//   Enter 被闸门静默拒绕、Stop 也进不来。只要 switchQuest 里任何一个 await 永不结算，
//   用户就既发不出也停不了，只能重启窗口——而这恰恰是遮罩最不该拥有的能力。
//   出口：超过 SWITCH_STALE_MS 仍未收尾 → 撤遮罩 + 解锁 + 如实提示（禁静默冻结）。
//   代价诚实：极端并发下可能有两个切换同时跑（后者赢），但“两个切换抢一下”远轻于“整窗死住”。
var SWITCH_STALE_MS = 15000;
var _switchSince = 0;
function _switchWatchdog() {
    if (typeof _switching === 'undefined' || !_switching) { _switchSince = 0; return; }
    if (!_switchSince) { _switchSince = Date.now(); return; }
    var _el = Date.now() - _switchSince;
    if (_el < SWITCH_STALE_MS) return;
    _switching = false;
    _switchSince = 0;
    try { var _ov = document.getElementById('qqq-switch-overlay'); if (_ov) _ov.classList.remove('show'); } catch (_) { }
    try { if ($messages) $messages.classList.remove('qqq-switching'); } catch (_) { }
    try {
        var _ag = (typeof _panelAgent === 'function') ? _panelAgent() : null;
        if (_ag && typeof _ag._writeFileLog === 'function') {
            _ag._writeFileLog('⚑ SWITCH-STALE released after ' + Math.round(_el / 1000) + 's active=' + (typeof questActiveId !== 'undefined' ? questActiveId : '?'));
        }
    } catch (_) { }
    try {
        if (window.parent && window.parent.qqqideQoast) {
            window.parent.qqqideQoast.show((typeof _qq === 'function') ? _qq('ai.switchStale', '任务切换超时，已恢复可用（如界面异常请再点一次任务）') : '任务切换超时，已恢复可用（如界面异常请再点一次任务）', { type: 'warning', duration: 6000 });
        }
    } catch (_) { }
}

async function switchQuest(id) {
    if (id === questActiveId) return;
    if (_switching) return;
    _switching = true;
    _switchSince = Date.now();
    // ★ 全屏蒙板 + dim：阻绝一切鼠标操作，键盘由 _switching 守卫拦截
    var _overlay = document.getElementById('qqq-switch-overlay');
    if (_overlay) _overlay.classList.add('show');
    if ($messages) $messages.classList.add('qqq-switching');
    // ★ 切换提示：from = 此刻面板上的任务（真身还没被换掉），形态由 _swHintMode 判
    //   （草稿 / 无来源 → recall 形态；真实任务之间 → switch 形态：上旧名·中箭头·下新名）
    var _fromQuestId = questActiveId;
    var _hintTok = _swHintArm(id, _fromQuestId);   // 蒙板期延迟露面（快切零闪烁）
    // ★ 硬限制：没收到 house 1 不准切任务（防原 floor 中断出红字"未收到 AI 回复"）
    //   ★ agent pool 直取，不经 _activeAgent（_activeAgent 可能被异步换掉导致误判）
    //   ★ _houseIndex 是 agent-loop 原生计数器：floor 始=0，每间 house 完成 +=1，永不清零
    var _curAg = parent && parent.__qqq_agentPool && parent.__qqq_agentPool[questActiveId];
    if (_curAg && _curAg._stopState === 'sending') {
        var _noHouse1 = _curAg._deferRenderUntilHouse1 || (_curAg._houseIndex == null || _curAg._houseIndex <= 0);
        if (_noHouse1) {
            _switching = false;
            _swHintHide(_hintTok);   // 带票收口：不误杀后发提示
            if (_overlay) _overlay.classList.remove('show');
            if ($messages) $messages.classList.remove('qqq-switching');
            try {
                if (parent && parent.qqqideQoast) parent.qqqideQoast.show(
                    _qq('ai.waitSwitch', '当前任务 AI 尚未回复，请稍后再切换'),
                    { type: 'warning', duration: 4000 }
                );
            } catch (_) { }
            return;
        }
    }
    try {
        // ═══ 展示归属检查（展示板：一板一槽，不可能残留僵尸条目） ═══
        var _syncOwnerPanel = _parentGetQuestShownOwner(id);
        if (_syncOwnerPanel !== undefined && _syncOwnerPanel !== _panelId) {
            _setPanelFocus(false);
            if (_syncOwnerPanel === 0 || _syncOwnerPanel === 2) {
                try { parent.postMessage({ type: 'qqq-open-wing', panel: _syncOwnerPanel }, '*'); } catch (_) { }
            }
            try {
                if (parent && parent.qqqideQoast) parent.qqqideQoast.show(
                    _qq(_syncOwnerPanel === 0 ? 'ai.questOpenLeft' : _syncOwnerPanel === 2 ? 'ai.questOpenRight' : 'ai.questOpenMid',
                        _syncOwnerPanel === 0 ? '📌 该 Quest 已在左面板打开，已自动跳转' : _syncOwnerPanel === 2 ? '📌 该 Quest 已在右面板打开，已自动跳转' : '📌 该 Quest 已在中间面板打开，已自动跳转'),
                    { type: 'info', duration: 3000 }
                );
            } catch (_) { }
            _switching = false;
            return;
        }
        // ★ 保存旧 quest UI 状态 + 释放所有权
        if (questActiveId) {
            saveQuestUIState(questActiveId);
            // ★ 仅在建楼中的 agent 才有未保存数据需刷盘；idle agent 的数据已在 onDone 时写入
            // ★ 治根：0 houses 时不落盘（无有效数据。agent 后台继续运行，完结后自然保存）
            if (_activeAgent && _activeAgent._stopState === 'sending' && _activeAgent._houses && _activeAgent._houses.length > 0) {
                // ★ 目标 quest 以 agent 自身为准（面板全局指针在后台任务并行时不可信）
                await _saveAgentQuestData(_activeAgent._questId || questActiveId, _activeAgent, _activeAgent._currentFloorNum, { skipDomFlush: true });
            }
            // ★ 释放旧 quest 所有权（流式 buffer 状态已通过 _a4BuildCompleteFloorPayload 落盘，跨面板迁移安全）
            if (!_isDraft(questActiveId)) {
                _parentReleaseQuest(questActiveId);
                _broadcast('owner-released', questActiveId);
            }
        }

        // ═══ Card Pool 切换（纯 CSS 显隐，零 DOM 销毁） ═══
        // ★ A1+C1: 共享 agent 状态决定 card 处理策略
        //   sending + 本面板 aiDiv 活 → 保留实时 DOM（不丢流式内容）
        //   sending + 无活 aiDiv（其他面板发起）→ 清空从磁盘重载
        //   非 sending（已完成/已停止）→ 清空从磁盘重载最新数据
        var _sharedAg = parent.__qqq_agentPool && parent.__qqq_agentPool[id];
        if (_sharedAg && _sharedAg._stopState === 'sending') {
            var _card = cardPool._cards[id];
            if (_card && _card._contentWrap) {
                var _hasLiveAi = _card.buildingFloor !== null && _card.floorDOM[_card.buildingFloor] && _card.floorDOM[_card.buildingFloor].aiEl;
                if (!_hasLiveAi) {
                    _card._contentWrap.innerHTML = '';
                    _card.floorDOM = {};
                    _card.totalFloors = 0;
                    _card.floors = [];
                    _card._floorMetaMap = {};
                    _card._keepFloors = {};
                    _card._floorNodes = {};
                }
            }
        } else {
            var _card2 = cardPool._cards[id];
            // ★ 治根：fatal 楼层保留卡片（含 error 态 DOM），仅清非 fatal 的僵尸 buildingFloor
            //   ★ 清卡前先补落盘（2026-12-09）：清卡 = 丢弃本面板的楼层 DOM，随后 _loadCardData 只认
            //     all.json —— 这一层若还没落过盘（headless 终结 / 0-house 切走 / 末次保存被静默吞掉），
            //     清完就永久隐形（磁盘只剩 all.txt，列表/索引/恢复全看不见 = 用户说的「切回来楼层没了」）。
            //     只在「僵尸标记确实指向本 agent 当前楼层」时补写 —— 陈旧 buildingFloor 绝不拿来写盘。
            //     _sharedAg 可能为空（本窗口还没为这个 quest 建过 agent）→ 取 _floorFatal 必须带空值保护。
            if (_card2 && _card2.buildingFloor !== null && !(_sharedAg && _sharedAg._floorFatal)) {
                try {
                    var _zombieFn = _card2.buildingFloor;
                    if (_sharedAg && _sharedAg._currentFloorNum === _zombieFn && typeof _saveAgentQuestData === 'function') {
                        await _saveAgentQuestData(id, _sharedAg, _zombieFn);
                    }
                } catch (_zf) { }
                _card2._contentWrap.innerHTML = '';
                _card2.floorDOM = {};
                _card2.totalFloors = 0;
                _card2.floors = [];
                _card2._floorMetaMap = {};
                _card2._keepFloors = {};
                _card2._floorNodes = {};
            }
        }
        // ★ 必须先设 questActiveId 再 switchTo：switchTo 内二次守卫用 questActiveId 检测
        //   卸载竞态（questActiveId !== questId 则保持隐藏）；若仍为旧 quest 会被误判
        //   → card 永不 display:block → 面板空白（仅发消息时 startBuildingFloor 强制显示）
        questActiveId = id;

        await cardPool.switchTo(id);
        // 原子写面板 resume JSON（bridge.fs.write → 主进程 tmp+rename，零踩踏）
        _persistPanelResume(id);

        // ★ 重排序：记录 quest 最后点击时间，使最近活跃 quest 浮顶
        questStore.touch(id);

        // ★ 声明所有权（台账）+ 展示板（本面板此刻展示 = id）；quest.sq3 不再参与
        _parentClaimQuest(id);
        _parentSetQuestShown(id);
        _broadcast('owner-claimed', id);

        // \u2550\u2550\u2550 \u4ea4\u6362 active agent \u2550\u2550\u2550
        _activeAgent = _getOrCreateAgent(id);

        // \u2550\u2550\u2550 \u6062\u590d agent \u72b6\u6001\uff08conversation + metadata\uff09 \u2550\u2550\u2550
        await _restoreAgentFromStore(id, _activeAgent);

        // ★ 无条件恢复 _activeAiDiv 绑定（不区分 building/stopped）
        var card = cardPool.getCard(id);
        if (card) {
            if (card.buildingFloor !== null) {
                var bDOM = card.floorDOM[card.buildingFloor];
                if (bDOM && bDOM.aiEl) {
                    _activeAgent._activeAiDiv = bDOM.aiEl;
                }
            } else {
                // 已停止的 quest：找到最后一个有 aiEl 的楼层
                var _floorNums = Object.keys(card.floorDOM || {}).map(Number).sort(function (a, b) { return b - a; });
                for (var _fi = 0; _fi < _floorNums.length; _fi++) {
                    var _fDom = card.floorDOM[_floorNums[_fi]];
                    if (_fDom && _fDom.aiEl) {
                        _activeAgent._activeAiDiv = _fDom.aiEl;
                        // ★ 防御：切回已停止 quest 时，确保时钟 timer 已清除（防僵尸 timer 继续走字）
                        if (_activeAgent._floorTimerId) {
                            clearInterval(_activeAgent._floorTimerId);
                            _activeAgent._floorTimerId = null;
                        }
                        break;
                    }
                }
            }
        }

        // ★ 切换到 quest 时不再尝试实时修复磁盘目录名
        //   B+ 方案：懒惰重命名扫描只在启动/关闭时由中面板执行

        // ★ V14: 数据驱动重建红框（_renderAllErrorBoxes 从 _questErrorState 全量渲染）
        if (_activeAgent && _activeAgent._questErrorState && typeof _renderAllErrorBoxes === 'function') {
            _renderAllErrorBoxes(_activeAgent);
        }
        // ★ 兜底: fatal 楼层即使 error log 为空，只要有 floorDOM 就渲染红框
        if (_activeAgent && _activeAgent._floorFatal) {
            var _fn3 = _activeAgent._currentFloorNum;
            if (_fn3 > 0) {
                var _card3 = cardPool && cardPool.getActive();
                if (_card3 && _card3.floorDOM && _card3.floorDOM[_fn3] && _card3.floorDOM[_fn3].aiEl) {
                    if (typeof _renderQuestErrorBox === 'function') _renderQuestErrorBox(_activeAgent, _card3.floorDOM[_fn3].aiEl, _fn3);
                }
            }
        }

        await restoreQuestUIState(id);
        renderQueueStrip();
        updateCostDisplay();
        updateCtxBtn();
        await renderTabs();
        _scrollToBottomDeferred(true);
    } finally {
        _switching = false;
        _switchSince = 0;
        _swHintHide(_hintTok);   // 带票收口：只收本次那一条（启动恢复/后发切换的提示不受牵连）
        var _overlay = document.getElementById('qqq-switch-overlay');
        if (_overlay) _overlay.classList.remove('show');
        if ($messages) $messages.classList.remove('qqq-switching');
        setStreaming(!!(_activeAgent && _activeAgent._streaming));  // ★ 切 quest 后按实际 agent 状态刷新按钮（不是无条件 false）
        // ★ 切换后同步电子钟状态
        if (typeof _updateQuestClock === 'function') _updateQuestClock();
        // ★ 空白面板任务卡重判（切回草稿 / 切到有楼层任务——change 信号可能早已在蒙板期发过）
        try { if (window.qqqTaskPane) window.qqqTaskPane.refresh(); } catch (_) { }
    }
    // ★ 2026-10-14：切回收尾补偿点（队列=用户财产）——目标 quest 空闲且队列有残留（历史漏排/异常中断
    //   留下的待命项）时立即接续。条件与 finally 排水同规：空闲 + 链条真空 + 未暂停 + 非 fatal；
    //   位于切换收尾之后（切换进行期间恒不排水——_triggerQueueSend 内 _switching 门不变）。
    try {
        var _cuAg = _activeAgent;
        if (_cuAg && _cuAg._queue && _cuAg._queue.length > 0 && !_cuAg._queuePaused
            && _cuAg._stopState !== 'fatal' && _queueDrainIdle() && !streaming && !_sending) {
            _triggerQueueSend(id, _cuAg);
        }
    } catch (_) { }
}

// ── 生成 quest/floor 文件夹名：q{n}.{安全化文本} 或 f{n}.{安全化文本} ──
// ★ 唯一入口 = quest-store 的 makeName（本文件不再持有消毒规则的副本：
//   两套同构实现只要差一个字符（比如换行是删还是换空格）就会造出同号第二个目录）。
function _makeName(prefix, num, text) {
    return questStore.makeName(prefix, num, text);
}

// \u2500\u2500 \u521b\u5efa quest \u6587\u4ef6\u5939\uff08\u542b\u5d4c\u5957 floor \u76ee\u5f55\uff09\u2500\u2500
// \u2605 \u9632 TOCTOU \u5206\u88c2\uff1a\u4e0d\u4fe1\u4efb\u4f20\u5165\u7684 qName\uff0c\u6309\u524d\u7f00\u91cd\u67e5\u78c1\u76d8\u5b9e\u9645\u76ee\u5f55\u540d
async function _ensureQuestDir(root, qName) {
    var bridge = window.parent && window.parent.qqqideBridge;
    if (!bridge || !bridge.fs) return;
    // \u4ece qName \u63d0\u53d6 questId\uff08\u5982 "q48.xxx" \u2192 "q48"\uff09\uff0c\u6309\u524d\u7f00\u91cd\u67e5\u5b9e\u9645\u76ee\u5f55
    var questId = qName.split('.')[0];
    if (questId) {
        var actualName = await _findQuestDirByPrefix(root, questId);
        if (actualName) qName = actualName;
    }
    var qDir = root + '/_qqq/quests/' + qName;
    // ★ 一次递归建全路径（ipc fs:mkdir 本就是 recursive）——旧实现逐段拼：`E:` → mkdir('E:') 落到盘符根
    //   → EPERM（每次新建 quest 必报一条），还白烧 N 次 IPC
    try { await bridge.fs.mkdir(qDir); } catch (_) { }
    return { qDir: qDir };
}

// ── 按 q{n}. 前缀搜索已有 quest 目录（只匹配编号，不依赖标题）──
// ── 遇碰撞（同前缀多目录）打 warn，始终返回第一个 ──
// ★ 加固（2026-06-25）：I/O 错误不再静默吞 → 3x 重试，全失败则抛异常
//   避免静默返回 null → 上游误认为目录不存在 → 创建重复目录（§漏洞①）
async function _findQuestDirByPrefix(root, questId) {
    var bridge = window.parent && window.parent.qqqideBridge;
    if (!bridge || !bridge.fs) return null;
    var questsDir = root + '/_qqq/quests/';;
    var lastErr = null;
    for (var attempt = 0; attempt < 3; attempt++) {
        try {
            var entries = await bridge.fs.list(questsDir);
            var matches = [];
            for (var ei = 0; ei < entries.length; ei++) {
                if (entries[ei].isDir && (entries[ei].name === questId || entries[ei].name.startsWith(questId + '.'))) {
                    matches.push(entries[ei].name);
                }
            }
            if (matches.length > 1) {
                console.warn('[quest-dir] COLLISION: prefix ' + questId + ' has ' + matches.length + ' dirs:', matches.join(', '));
                console.warn('[quest-dir]   → using ' + matches[0]);
            }
            return matches[0] || null;  // ★ null = 真无目录（list 成功但无匹配）
        } catch (e) {
            lastErr = e;
            if (attempt < 2) {
                console.warn('[quest-dir] _findQuestDirByPrefix I/O error (attempt ' + (attempt + 1) + '/3):', e && e.message);
                await new Promise(function (r) { setTimeout(r, 200); });
            }
        }
    }
    // ★ 3 次全失败 → 抛异常，未可静默返回 null（否则上游误以为目录不存在 → 创建重复目录）
    console.error('[quest-dir] _findQuestDirByPrefix FAILED after 3 attempts for ' + questId + ':', lastErr && lastErr.message);
    throw new Error('_findQuestDirByPrefix: I/O error after 3 retries — ' + (lastErr && lastErr.message));
}

// ── 索引缺项时的磁盘兜底：从 quest 目录名取真实编号 + 标题 ──
// ★ q519 实锤：重试用尽仍缺项 = 索引被兄弟面板的整份回写覆盖掉了（quest.sq3 的 index 只到 q518，
//   而 questActiveId=q519 的卡片/楼层/磁盘目录全都正常）。此时豆腐块停在「~ New quest ~」= 假话。
//   磁盘目录名是真理 → 解析出来直接渲染；索引恢复后下一次事件自然校正回索引真值（同源，不会来回跳）。
//   15s 缓存：索引坏着的时候 updateQuestTofu 会被反复调用，禁每拍扫目录。
var _tofuDiskFix = null;
async function _tofuResolveFromDisk(qid) {
    var now = Date.now();
    if (_tofuDiskFix && _tofuDiskFix.qid === qid && (now - _tofuDiskFix.at) < 15000) return _tofuDiskFix;
    var num = parseInt(String(qid).replace(/^q/, ''), 10) || 0;
    if (!num) return null;
    var title = '';
    try {
        var root = (typeof questStore !== 'undefined' && questStore.getProjectRoot) ? questStore.getProjectRoot() : null;
        if (root) {
            var dirName = await _findQuestDirByPrefix(root, qid);
            if (dirName) {
                var dot = dirName.indexOf('.');
                title = dot >= 0 ? dirName.slice(dot + 1) : '';
            }
        }
    } catch (_) { }
    _tofuDiskFix = { qid: qid, num: num, title: title, at: now };
    return _tofuDiskFix;
}

async function createNewQuest() {
    if (_switching) return;  // ★ quest 切换中
    // ★ 硬限制：同 switchQuest，没收到 house 1 不准新建任务（防原 floor 中断）
    if (!_isDraft(questActiveId)) {
        var _curAg2 = parent && parent.__qqq_agentPool && parent.__qqq_agentPool[questActiveId];
        if (_curAg2 && _curAg2._stopState === 'sending') {
            var _noHouse12 = _curAg2._deferRenderUntilHouse1 || (_curAg2._houseIndex == null || _curAg2._houseIndex <= 0);
            if (_noHouse12) {
                try {
                    if (parent && parent.qqqideQoast) parent.qqqideQoast.show(
                        _qq('ai.waitNew', '当前任务 AI 尚未回复，请稍后再新建'),
                        { type: 'warning', duration: 4000 }
                    );
                } catch (_) { }
                return;
            }
        }
    }
    saveQuestUIState(questActiveId);
    // ★ 先保存快照：建楼中 agent 的流式 buffer 落盘（跨面板迁移安全）
    if (!_isDraft(questActiveId) && _activeAgent && _activeAgent._stopState === 'sending') await saveQuestData();
    // ★ 此处禁停流：streaming 是 per-agent 代理，此刻面板真身仍指向旧 quest 的建楼 agent，
    //   停流 = 掐断正在建的楼。新建 quest 绝不停后台建楼；UI 流式状态由 _unloadQuest → setStreaming(false) 复位。
    if (questActiveId && !_isDraft(questActiveId)) {
        _parentReleaseQuest(questActiveId);
        _broadcast('owner-released', questActiveId);
    }
    if (questActiveId) {
        cardPool.removeCard(questActiveId);
    }
    _unloadQuest();
    await restoreQuestUIState(_draftId);  // ★ 恢复 ~New quest~ 草稿（_unloadQuest 清空 input 后立即还原）
}

function _unloadQuest() {
    var unloadId = questActiveId;
    _parentSetQuestShown(null);   // 展示板：本来面板回到草稿（无展示任务）
    if (unloadId && !_isDraft(unloadId)) { _parentReleaseQuest(unloadId); }
    if (unloadId && cardPool) {
        var oldCard = cardPool.getCard(unloadId);
        if (oldCard && oldCard.dom) {
            oldCard.dom.style.display = 'none';
        }
    }
    questActiveId = _draftId;
    _queueFallback = [];
    if (unloadId && parent.__qqq_agentPool && parent.__qqq_agentPool[unloadId]) {
        var _oldAg = parent.__qqq_agentPool[unloadId];
        // ★ 2026-10-03：不再清空 _queue——排队消息是 quest 自有财产（meta 持久化 + 切回
        //   _restoreAgentFromStore 从 meta 恢复 + renderQueueStrip 重绘）。切走即清 =
        //   未发出的排队消息静默蒸发（用户唯一副本）；排水待楼层完成/点击触发自然接续。
        // ★ V6 fix: 清理红框 DOM 引用防内存泄漏
        _oldAg._questErrorState = {};   // ★ 红框唯一存储（旧 @deprecated 表已删除）
    }
    if (_queueSaveTimer) { clearTimeout(_queueSaveTimer); _queueSaveTimer = null; }
    $input.value = '';
    $input._resetUndo();
    pendingImages = [];
    selectedTier = (typeof _getDefaultTier === 'function') ? _getDefaultTier() : 3;
    updateTierButtons(selectedTier);
    renderImageStrip();
    _activeAgent = null;
    // ★ 2026-10-03：队列条渲染挪到 _activeAgent 置空之后——队列不再随卸载清空后，
    //   在此前位置渲染会把旧 quest 的队列条画到草稿界面上（_queue 仍解析旧 agent）。
    //   置空后渲染 = 空 fallback → 隐藏（目标的队列由切回路径 renderQueueStrip 重绘）。
    renderQueueStrip();
    setStreaming(false);  // ★ 卸载 quest 后刷新按钮状态
    updateCostDisplay();
    updateCtxBtn();
    var children = $messages.children;
    for (var ci = children.length - 1; ci >= 0; ci--) {
        var child = children[ci];
        if (child.id === 'search-bar') continue;
        if (child.className && child.className.indexOf('card') === 0) continue;
        child.remove();
    }
    renderTabs();
    // ★ 回到空白草稿 → 重判任务卡可见性（卡已全部移除）
    try { if (window.qqqTaskPane) window.qqqTaskPane.refresh(); } catch (_) { }
    // ★ 可见内容换成草稿（旧卡已隐藏/驱逐）→ 小搜索重算
    try { if (typeof window._panelSearchRefresh === 'function') window._panelSearchRefresh(); } catch (_sr) { }
}

async function deleteQuest(id) {
    var quests = await questStore.list();
    if (quests.length <= 1) { await createNewQuest(); return; }
    await questStore.deleteQuest(id);
    delete questUIStates[id];
    // ★ 断电草稿通道：删除 quest 时清理高频草稿键
    if (typeof _clearDraftTextNow === 'function') _clearDraftTextNow(id);
    // ★ per-quest 等级偏好：删除 quest 时同步清理（null=删除语义，防幽灵键残留）
    try {
        if (typeof onlyStore !== 'undefined' && onlyStore.isInited()) {
            onlyStore.set('ai.questTier.' + id, null);
        }
    } catch (_) { }
    // ★ 豆沙包：删除 quest 时清理 draft flag
    if (parent && parent.__qqq_draftFlags && parent.__qqq_draftFlags[id]) {
        delete parent.__qqq_draftFlags[id];
        _broadcast('draft-changed', id);
    }
    _parentReleaseQuest(id);
    _broadcast('owner-released', id);
    if (parent.__qqq_agentPool && parent.__qqq_agentPool[id]) {
        try { parent.__qqq_agentPool[id].abort(); } catch (_) { }
        delete parent.__qqq_agentPool[id];
    }
    cardPool.removeCard(id);
    if (questActiveId === id) {
        // 删除的是当前活跃 quest → 切换到下一个
        quests = await questStore.list();
        questActiveId = quests[0].id;
        _persistPanelResume(questActiveId);
        _activeAgent = _getOrCreateAgent(questActiveId);
        await cardPool.switchTo(questActiveId);
        await _restoreAgentFromStore(questActiveId, _activeAgent);
        await restoreQuestUIState(questActiveId);
        _parentClaimQuest(questActiveId);
        _parentSetQuestShown(questActiveId);
        _broadcast('owner-claimed', questActiveId);
    }
    // 删除非活跃 quest → 保持当前视图不变，仅刷新下拉
    await renderTabs();
}

// ── 重命名 quest：只改 DB，不改磁盘目录名 ──
//   B+ 方案：磁盘目录名由 lazyRenameScan 在启动/关闭时懒惰修正
async function renameQuest(id, newTitle) {
    if (!id || !newTitle) return;
    var quests = await questStore.list();
    var entry = quests.find(function (q) { return q.id === id; });
    if (!entry) return;
    var oldTitle = entry.title;
    // ★ 标题相同 ≠ 已落盘（q490 二次实锤）：pendingRename 不在就说明索引里没有改名意图
    //   （界面层可能已把共享条目的 title 先改脏 / 那次写盘没落地）→ 仍要走 rename() 把标记补上。
    if (oldTitle === newTitle && entry.pendingRename === true) return true;
    // ★ 真值必须看返回值（禁假成功）：false = 索引写盘没落地（内存标题保留、意图已记，重载不回退）
    var _ok = await questStore.rename(id, newTitle, entry.numericId);
    if (_ok === false) {
        try { console.error('[quest-rename] not persisted:', id, newTitle); } catch (_) { }
        try {
            if (window.parent && window.parent.qqqideQoast) {
                window.parent.qqqideQoast.show(_qq('ai.pipeline.renameUnsaved', '改名未能写入磁盘（索引写盘失败）：名字已生效，但重启后可能恢复旧名——请稍后再改一次'), { type: 'warning', duration: 7000 });
            }
        } catch (_) { }
        try {
            if (window.__crashNet) window.__crashNet.log({ kind: 'rename-unsaved', q: id });
        } catch (_) { }
    } else if (typeof _rebuildSearchQuest === 'function') {
        // ★ 改名后重建 search_quest.txt（旧路径可能指向改名前的目录名）
        _rebuildSearchQuest(id).catch(function () { });
    }
    await renderTabs();
    return _ok;   // ★ 调用方（豆腐块）据此决定是否回滚显示
}

function updateCostDisplay() { }  // no-op — retained for backward compat with panel-quest.js

// ★ _estimateTokensFull 缓存变量
var _estCache = null;
var _ctxBreakdownData = null;
var _ctxBreakdownTimer = null;
var _ctxBreakdownVisible = false;

// ★ 2026-09-07 aq 楼层背包闭环（agent-loop/pipeline/card-pool 共享）:
//   __qqqCtxSampleK — 指定 agent 强算权威背包（displayTotal = 实报优先：有实报恒实报，无则本地估算；tokens÷1000，与 ctx 按钮同尺）。
//   ★ 2026-09-18 q279 统一 → q299 收官定案「实报优先」：实报 = 最近一次请求真实 token 数（计费同源）；本地估算仅无实报时兜底。
//   临时切换 _activeAgent + 清 _estCache 强制绕过缓存（压缩动画 q181 f77 同款模式），finally 保证还原。
function __qqqCtxSampleK(_ag) {
    var _sa = _activeAgent;
    var _rt = 0;
    try {
        if (!_ag) return 0;
        _activeAgent = _ag;
        _estCache = null;
        if (typeof _estimateTokensFull === 'function') _estimateTokensFull();
        if (_ctxBreakdownData) _rt = _ctxBreakdownData.displayTotal || 0;
    } catch (_e) { _rt = 0; }
    finally { _activeAgent = _sa; }
    return Math.round(_rt / 1000);
}
// __qqqAqLineText — aq 行文本统一生成器：开局权威值 startK（回落简化估算 est），
//   峰值 maxK 仅当大于开局才追加（0-house 失败/无增长楼层保持单值）。
function __qqqAqLineText(_ag) {
    try {
        if (!_ag) return '';
        var _sK = (_ag._aiBackpackStartK > 0) ? _ag._aiBackpackStartK : (_ag._aiBackpackEst || 0);
        var _mK = (_ag._aiBackpackMaxK > 0) ? _ag._aiBackpackMaxK : 0;
        var _t = (_ag._aiTierLabel || '') + ' · ' + (_ag._aiStartTime || '') + ' · ' + '\u2726' + (_sK || '?') + 'K';
        if (_mK > _sK) _t += ' ' + _mK + 'K';
        return _t;
    } catch (_e) { return ''; }
}

// ★ _estimateTokensFull — 穷举每一个会进入 API body 的字节，逐字符计量，chars÷2.5 得 token 估值（系数唯一真理源 ContentGateway.CHAR_PER_TOKEN）。
// ★ API prompt_tokens 是服务端返回的精确 token 数（权威），本地 sum 用于审计 / 发现漏 Grid。
// ★ 分类原则：按 API 看到的消息数组顺序 + 顶层 body 字段完整覆盖，零漏项。
function _estimateTokensFull() {
    var _ag = _activeAgent;
    if (!_ag) { console.warn("[ctx-est] _activeAgent is null"); _ctxBreakdownData = null; return 0; }
    var conv = _ag.conversation || [];
    if (!conv.length) { console.warn("[ctx-est] conversation EMPTY"); }
    var ctx = _ag._ctx || null;

    // ── cache ──
    var _msg0HashNow = (conv.length > 0 && typeof conv[0].content === "string") ? conv[0].content.slice(0, 80) + "|" + conv[0].content.slice(-80) : "";
    var _apiPrompt = _ag._lastApiPromptTokens || 0;
    var _apiCompletion = _ag._accumulatedCompletionTokens || 0;
    var _apiVerNow = _apiPrompt + "|" + _apiCompletion;
    var _ctxHashNow = ctx ? ((ctx.biscuitLines ? ctx.biscuitLines.length : 0) + "|0") : "";
    // ★ 快速 biscuit 内容指纹（首尾各 40 字符），用于检测阀值压缩等原地修改
    var _biscuitHashNow = '';
    for (var _bi = 0; _bi < conv.length; _bi++) {
        if (conv[_bi]._biscuit && typeof conv[_bi].content === 'string') {
            var _bc = conv[_bi].content; _biscuitHashNow = _bc.slice(0, 40) + '|' + _bc.slice(-40); break;
        }
    }
    // ★ 快速 fx 内容指纹（首尾各 40 字符）：fx 增量追加不改 convLen，必须入缓存 key 防 stale 命中
    var _factsHashNow = '';
    for (var _fxi = 0; _fxi < conv.length; _fxi++) {
        if (conv[_fxi]._facts && typeof conv[_fxi].content === 'string') {
            var _fxc = conv[_fxi].content; _factsHashNow = _fxc.slice(0, 40) + '|' + _fxc.slice(-40); break;
        }
    }
    if (typeof _estCache !== 'undefined' && _estCache && _estCache.convLen === conv.length && _estCache.ctxHash === _ctxHashNow && _estCache.apiVer === _apiVerNow && _estCache.msg0Hash === _msg0HashNow && _estCache.biscuitHash === _biscuitHashNow && _estCache.factsHash === _factsHashNow && _estCache.val > 0) {
        return _estCache.val;
    }

    var CPT = (typeof ContentGateway !== 'undefined' && ContentGateway.CHAR_PER_TOKEN) ? ContentGateway.CHAR_PER_TOKEN : 2.5;   // 系数唯一真理源 content-gateway.js
    var CTX_MAX = (typeof ContentGateway !== "undefined" && ContentGateway.CTX_MAX_TOKENS) ? ContentGateway.CTX_MAX_TOKENS : 1048565;
    function _tk(chars) { return Math.round(chars / CPT); }

    // ═══ 第一部分：messages 数组 ═══

    // ── 1. 服务端甲壳（动态：core/guard-meta.js 唯一入口，出厂快照兑底）──
    var guardChars = (typeof QQQGuardMeta !== 'undefined' && QQQGuardMeta.chars) ? QQQGuardMeta.chars() : 21354;
    var guardTok = _tk(guardChars);

    // ── 2. msg[0] — 客户端 persistent 系统消息 ──
    var visionChars = typeof window.qqqideVisionContext === "string" ? window.qqqideVisionContext.length : 0;
    var globalRulesChars = typeof window.qqqideRulesContent === "string" ? window.qqqideRulesContent.length : 0;
    var projectRulesChars = typeof window.qqqideProjectRulesContent === "string" ? window.qqqideProjectRulesContent.length : 0;
    var panelRoot = (typeof questStore !== "undefined" && questStore.getProjectRoot) ? questStore.getProjectRoot() : "";
    var reminderChars = 0;
    if (panelRoot) {
        panelRoot = panelRoot.replace(/\\/g, "/").replace(/\/$/, "");
        var _rText = "\n\n═══ DEFAULT WORKING DIRECTORY ═══\nMain project: " + panelRoot + "\nWhen the user does not specify a project, all file operations default to this directory.\n═══════════════════";
        reminderChars = _rText.length;
    }
    var msg0FromConv = (conv.length > 0 && conv[0]._persistent && typeof conv[0].content === "string") ? conv[0].content.length : 0;
    var msg0TotalChars = msg0FromConv > 0 ? msg0FromConv : (visionChars + globalRulesChars + projectRulesChars + reminderChars);
    var msg0Tok = _tk(msg0TotalChars);

    // ── 3. V12 压缩上下文（biscuit + DE，已在 conversation 中）──
    var biscuitChars = 0, biscuitFloorCount = (ctx && ctx.biscuitLines) ? ctx.biscuitLines.length : 0;
    var deChars = 0;  // V13: DE 概念消除
    var biscuitText = '';  // ★ 用于子统计解析（绝对包装盒/Q/A/温柔盒）

    // ── 4. conversation 遍历（non-persistent 消息）──
    var userCount = 0, userChars = 0;
    var aiCount = 0, aiContentChars = 0;
    var aiToolCallsCount = 0, aiToolCallsChars = 0;
    var aiReasonCount = 0, aiReasonChars = 0;   // ★ 2026-09-17: 思维链统计（reasoning_content 原样回传 → 实际进入请求体）
    var toolCount = 0, toolChars = 0;
    var factsCount = 0, factsChars = 0;   // ★ 2026-08-11: fx 消息级统计（唯一 fx 消息恒 1 条，供 msgCount/jsonOverhead）；显示用事实组数见 factsGroupCount（2026-09-16）
    var sysCount = 0, sysChars = 0;
    var errCount = 0, errChars = 0;
    for (var i = 0; i < conv.length; i++) {
        var m = conv[i];
        if (!m || m._persistent) continue;
        var cn = typeof m.content === "string" ? m.content.length : 0;
        if (m._biscuit) { biscuitChars += cn; biscuitText = m.content || ''; }
        else if (m._facts) { factsCount++; factsChars += cn; }   // ★ 2026-08-11: fx 独立统计
        // ★ V13: _deBlock 已消除，DE 融入 biscuit
        else if (m.role === "user") { userCount++; userChars += cn; }
        else if (m.role === "assistant") {
            // ★ 2026-08-12: 互斥分类——tool_calls 消息 content 非空（2026-08-11 起带正文）时
            //   旧逻辑会同时计入 AI tool_calls 与 AI text（else 挂在 _error 上未排除 tool_calls）→ 双计
            // ★ 2026-09-17: 零漏项补口——reasoning_content（thinking 模式原样回传）与 tool_calls 消息正文
            //   同样进入请求体，必须计入总量（旧实现两项全漏 → 显示低估；q293 f23 实测漏 ≈40K tokens）
            if (m._error) { errCount++; errChars += cn; }
            else {
                if (typeof m.reasoning_content === 'string' && m.reasoning_content.length > 0) { aiReasonCount++; aiReasonChars += m.reasoning_content.length; }
                if (m.tool_calls) {
                    aiToolCallsCount++;
                    try { aiToolCallsChars += JSON.stringify(m.tool_calls).length; } catch (_) { }
                    if (cn > 0) aiToolCallsChars += cn;   // tool_calls 消息正文（API 规范携带）
                }
                else if (cn > 0) { aiCount++; aiContentChars += cn; }
            }
        }
        else if (m.role === "tool") {
            toolCount++;
            toolChars += cn;
            if (typeof m.tool_call_id === "string") toolChars += m.tool_call_id.length;
            if (typeof m.name === "string") toolChars += m.name.length;
        }
        else if (m.role === "system") { sysCount++; sysChars += cn; }
    }
    // ★ 2026-09-16: 事实组数 = ctx.facts 条目数（历次提取批次数）——所有提取都增量追加进同一 fx 消息，
    //   消息数恒 1（旧显示用 factsCount → 永远「× 1」无信息量）；「组合了几组事实」真值 = ctx.facts.length，
    //   ctx 缺失回退消息数（宁缺勿假）。
    var factsGroupCount = (ctx && ctx.facts && ctx.facts.length) ? ctx.facts.length : factsCount;

    // ── 5. JSON 结构开销 ──
    // ★ 2026-08-11: msgCount 含 fx/biscuit（fx/biscuit 是 system 角色消息，确实进入 API body，
    //   且下方 jsonOverheadChars 已为它们各 +31——显示 N 必须与计算口径一致）
    var msgCount = userCount + aiCount + aiToolCallsCount + toolCount + sysCount + errCount + factsCount + (biscuitChars > 0 ? 1 : 0);
    var jsonOverheadChars = msgCount * 31;
    jsonOverheadChars += toolCount * 27;
    jsonOverheadChars += aiToolCallsCount * 16;
    jsonOverheadChars += 62;
    if (biscuitChars > 0) jsonOverheadChars += 31;
    if (factsChars > 0) jsonOverheadChars += 31;
    if (deChars > 0) jsonOverheadChars += 31;
    var jsonOverheadTok = _tk(jsonOverheadChars);

    // ── 5b. 压缩饼干子统计（绝对包装盒/Q/A/温柔盒）──
    var absToolCounts = {}, absToolSizes = {};  // {toolname: count, chars}
    var qBiscuitCount = 0, qBiscuitChars = 0;
    var aBiscuitCount = 0, aBiscuitChars = 0;
    var gentleBiscuitCount = 0, gentleBiscuitChars = 0;
    var ABS_TOOL_NAMES = ['run_command', 'generate_image', 'remove_background', 'analyze_image', 'get_vision_context'];
    if (biscuitText) {
        // 按楼层分割
        var floorParts = biscuitText.split(/\n(?==== F\d+ )/);
        for (var fi = 0; fi < floorParts.length; fi++) {
            var fp = floorParts[fi];
            // Q 段: 'Q: ' 到下一个 '\n[A →' 或 '\n╔K' 或 '\nA: ' 或 floor 尾
            var qIdx = fp.indexOf('\nQ: ');
            if (qIdx >= 0) {
                qIdx++; var qStart = qIdx;
                var afterQ = fp.slice(qStart + 3);
                var qEndMatch = afterQ.search(/\n(?:\[A \u2192|\u2554K|A: |$)/);
                var qEnd = qEndMatch >= 0 ? qStart + 3 + qEndMatch : fp.length;
                qBiscuitCount++; qBiscuitChars += qEnd - qStart;
            }
            // A 段: 最后一个 '\nA: ' 到 floor 尾
            var aIdx = fp.lastIndexOf('\nA: ');
            if (aIdx >= 0) { aBiscuitCount++; aBiscuitChars += fp.length - aIdx; }
            // 工具行: [A → xxx]（可含 + 合并行，拆分后按绝对工具归属）
            var toolRe = /\[A \u2192 ([a-zA-Z0-9_]+(?:\+[a-zA-Z0-9_]+)*)\]([^\n]*)/g;
            var tm;
            while ((tm = toolRe.exec(fp)) !== null) {
                var toolNames = tm[1].split('+');
                var absName = null;
                for (var ti = 0; ti < toolNames.length; ti++) {
                    if (ABS_TOOL_NAMES.indexOf(toolNames[ti]) >= 0) { absName = toolNames[ti]; break; }
                }
                var afterPos = tm.index + tm[0].length;
                // ★ 160 窗口：头行 ABS_HEAD_CAP=80，80 窗口在长头行边界漏判 ╔K
                var after160 = fp.slice(afterPos, afterPos + 160);
                var isAbs = after160.indexOf('\u2554K') >= 0;
                if (isAbs && absName) {
                    var boxStart = fp.indexOf('\u2554K', afterPos);
                    if (boxStart >= 0) {
                        var boxEnd = fp.indexOf('\n\u255a', boxStart);
                        if (boxEnd >= 0) {
                            var bodyStart = boxStart + 2;
                            if (fp.charAt(bodyStart) === '\n') bodyStart++;
                            var bodyLen = boxEnd - bodyStart;
                            if (!absToolCounts[absName]) { absToolCounts[absName] = 0; absToolSizes[absName] = 0; }
                            absToolCounts[absName]++;
                            // ★ 2026-08-17: 统计 = 头行（[A → tool] xxx）+ 体部（╔K...╚）——旧实现只计体部，
                            //   q158 实测缺口 23k tokens 大头 = 362 个 run_command 头行（15.5k tokens）
                            absToolSizes[absName] += bodyLen + tm[0].length;
                        }
                    }
                } else if (!isAbs) {
                    gentleBiscuitCount++;
                    var lineEnd = fp.indexOf('\n', afterPos);
                    if (lineEnd === -1) lineEnd = fp.length;
                    gentleBiscuitChars += lineEnd - tm.index;
                }
            }
        }
    }
    var absToolTok = {}; var absToolTotalTok = 0;
    var absToolTotalChars = 0;
    for (var tk in absToolCounts) { absToolTok[tk] = _tk(absToolSizes[tk]); absToolTotalTok += absToolTok[tk]; absToolTotalChars += absToolSizes[tk]; }
    // ★ 2026-08-17: 结构行 = 饼干总 − Σ子项（数学恒等：子项之和 === 饼干总量，闭环）
    var structureBiscuitChars = biscuitChars - absToolTotalChars - gentleBiscuitChars - qBiscuitChars - aBiscuitChars;
    if (structureBiscuitChars < 0) structureBiscuitChars = 0;
    var structureBiscuitTok = _tk(structureBiscuitChars);
    var qBiscuitTok = _tk(qBiscuitChars);
    var aBiscuitTok = _tk(aBiscuitChars);
    var gentleBiscuitTok = _tk(gentleBiscuitChars);

    // ═══ 第二部分：body 顶层字段 ═══

    // ── 6. 工具定义 ──
    var toolsChars = 0;
    try {
        var _tools = (typeof getTools === "function") ? getTools() : null;
        if (_tools && _tools.length) toolsChars = JSON.stringify(_tools).length;
    } catch (_) { }
    var toolsTok = _tk(toolsChars);

    // ── 7. body 常量字段 ──
    var bodyConstChars = 150;
    var bodyConstTok = _tk(bodyConstChars);

    // ═══ 求和 ═══
    var biscuitTok = _tk(biscuitChars);
    var factsTok = _tk(factsChars);   // ★ 2026-08-11: fx 独立 token 统计
    var deTok = _tk(deChars);
    var userTok = _tk(userChars);
    var aiTextTok = _tk(aiContentChars);
    var aiToolCallsTok = _tk(aiToolCallsChars);
    var aiReasonTok = _tk(aiReasonChars);
    var toolTok = _tk(toolChars);
    var sysTok = _tk(sysChars);
    var errTok = _tk(errChars);
    var localTotal = guardTok + msg0Tok + factsTok + biscuitTok + deTok + userTok + aiTextTok + aiToolCallsTok + aiReasonTok + toolTok + sysTok + errTok + jsonOverheadTok + toolsTok + bodyConstTok;

    // ═══ 构建行 ═══
    var rows = [];
    function _r(label, tok, indent, color) {
        rows.push({ label: label, tok: tok, indent: indent || 0, color: color || "#839496" });
    }
    _r("Server guard", guardTok, 0, "#6c71c4");
    // ★ 2026-08-11: Tools definition 移到 guard 之后——对齐 goods 管理页注入组（guard → toolsdef）
    if (toolsChars > 0) _r("Tools definition JSON", toolsTok, 0, "#b58900");
    if (msg0TotalChars > 0) {
        _r("Client rules & docs", msg0Tok, 0, "#268bd2");
        if (visionChars > 0) _r("  Vision Context", _tk(visionChars), 1, "#859900");
        if (globalRulesChars > 0) _r("  Global Rules", _tk(globalRulesChars), 1, "#6c71c4");
        if (projectRulesChars > 0) _r("  Project Rules", _tk(projectRulesChars), 1, "#b58900");
        if (reminderChars > 0) _r("  Reminder", _tk(reminderChars), 1, "#cb4b16");
    }
    // ★ 2026-08-11: fx 行插在 Client rules 之下、压缩饼干之上（背包容序 Z → fx → biscuit，与 goods 管理页一致）
    if (factsChars > 0) _r(_qq('ai.ctx.bdFacts', '压缩 · 事实 (fx) × {0}', { 0: factsGroupCount }), factsTok, 0, "#d33682");
    if (biscuitChars > 0) {
        _r(_qq('ai.ctx.bdBiscuit', '压缩饼干 × {0} floors', { 0: biscuitFloorCount }), biscuitTok, 0, "#859900");
        // ★ 绝对包装盒子统计（仅统计有数据的工具）
        for (var ati = 0; ati < ABS_TOOL_NAMES.length; ati++) {
            var atn = ABS_TOOL_NAMES[ati];
            if (absToolCounts[atn] && absToolCounts[atn] > 0) {
                _r("  \u2554K " + atn + " × " + absToolCounts[atn], absToolTok[atn], 1, "#cb4b16");
            }
        }
        // ★ Q / A / 温柔盒子统计
        if (qBiscuitCount > 0) _r("  Q × " + qBiscuitCount, qBiscuitTok, 1, "#268bd2");
        if (aBiscuitCount > 0) _r("  A × " + aBiscuitCount, aBiscuitTok, 1, "#2aa198");
        if (gentleBiscuitCount > 0) _r("  Gentle × " + gentleBiscuitCount, gentleBiscuitTok, 1, "#b58900");
        if (structureBiscuitChars > 0) _r("  " + _qq('ai.ctx.bdStructure', '结构行（=== F 分隔 / 时间戳 / [S] 等）'), structureBiscuitTok, 1, "#586e75");
    }

    if (userCount > 0) _r("User × " + userCount, userTok, 0, "#268bd2");
    if (aiCount > 0) _r("AI text × " + aiCount, aiTextTok, 0, "#2aa198");
    if (aiToolCallsCount > 0) _r("AI tool_calls × " + aiToolCallsCount, aiToolCallsTok, 0, "#d2991d");
    if (aiReasonCount > 0) _r("AI reasoning × " + aiReasonCount, aiReasonTok, 0, "#6c71c4");
    if (toolCount > 0) _r("Tool Results × " + toolCount, toolTok, 0, "#dc322f");
    // ★ 2026-08-11: fx/biscuit 已独立统计，裸 system 消息创建点为零 → 本行理论永不显示（防御保留）
    if (sysCount > 0) _r("System messages × " + sysCount, sysTok, 0, "#6c71c4");
    if (errCount > 0) _r("Error messages × " + errCount, errTok, 0, "#f85149");
    _r("JSON overhead (" + msgCount + " msgs)", jsonOverheadTok, 0, "#586e75");
    _r("Body fields (stream, max_tokens, …)", bodyConstTok, 0, "#586e75");
    // ★ 2026-09-18 q299 收官: 显示口径 = 实报优先——有服务端实报（= 最近一次请求真实 token 数，与 ge 计费最新房间同源）恒显实报，永不领先最近计费；
    //   无实报（新楼层 / 楼层折叠后 / 压缩切断后清零，清零点见 _lastApiPromptTokens 各守卫）回落本地估算。
    //   旧口径 max(本地估算, 实报) 在建楼中显示「下一请求预估」（领先最近计费 = 刚生成未发出的思维链/工具结果，实测 +40k/+86k）且两值轮替同屏 → 废除。
    var displayTotal = _apiPrompt > 0 ? _apiPrompt : localTotal;
    _r("Local sum", localTotal, 0, "#c9d1d9");
    if (_apiPrompt > 0) _r("API prompt_tokens", _apiPrompt, 0, "#3fb950");
    var _free = Math.max(0, CTX_MAX - displayTotal);
    _r("Free", _free, 0, "#859900");

    _ctxBreakdownData = { rows: rows, displayTotal: displayTotal, apiPrompt: _apiPrompt, localTotal: localTotal, accCompletion: _apiCompletion };
    _estCache = { val: displayTotal, convLen: conv.length, ctxHash: _ctxHashNow, apiVer: _apiVerNow, msg0Hash: _msg0HashNow, biscuitHash: _biscuitHashNow, factsHash: _factsHashNow };
    if (localTotal === 0) console.warn("[ctx-est] total=0 convLen=" + conv.length + " guard=" + guardChars + " msg0=" + msg0TotalChars + " biscuit=" + biscuitChars + " de=" + deChars + " user=" + userChars + " aiTxt=" + aiContentChars + " aiTC=" + aiToolCallsChars + " tool=" + toolChars + " sys=" + sysChars + " err=" + errChars + " jOver=" + jsonOverheadChars + " tools=" + toolsChars);
    return displayTotal;
}
var CTX_MAX_TOKENS = (typeof ContentGateway !== 'undefined' && ContentGateway.CTX_MAX_TOKENS) ? ContentGateway.CTX_MAX_TOKENS : 1048565;

// ═══ 浮动卡片防越界机器（2026-09-16，q299）═══
// 唯一入口 _placeFloatingCard(cardEl, anchorEl, {margin, gapY, offX, scrollEl})。
// 契约：卡片任何时刻四边距 ≥ margin、完全落于面板视口内——与锚点当前位置无关（按钮挪到哪都成立）。
//   ① 宽度先行：内层 wrap 的 max/min-width 按面板实时可用宽收紧（面板比理想宽更窄 → 收窄，标签省略号兜底）
//   ② 双轴钳制：右缘偏好 = 锚点右缘 + offX，底缘偏好 = 锚点顶 + gapY；任一侧越界 → 贴边修正
//   ③ 高度兜底：卡片高于面板 → max-height 压顶 + scrollEl 内部滚动
// 时序：内容渲染完成后调用（先量后位）；幂等可重入——锚点移动/面板缩放直接重跑即收敛。
function _placeFloatingCard(cardEl, anchorEl, opts) {
    if (!cardEl || !anchorEl) return;
    opts = opts || {};
    var margin = (opts.margin != null) ? opts.margin : 8;
    var gapY = (opts.gapY != null) ? opts.gapY : 10;
    var offX = (opts.offX != null) ? opts.offX : 18;
    var de = document.documentElement;
    var vw = (de && de.clientWidth) || window.innerWidth || 0;
    var vh = (de && de.clientHeight) || window.innerHeight || 0;
    var wrap = cardEl.firstElementChild;
    if (wrap) {
        if (!wrap._qqqBaseW) {
            var cs = getComputedStyle(wrap);
            var _bb = (cs.boxSizing === 'border-box');
            wrap._qqqBaseW = {
                min: parseFloat(cs.minWidth) || 0,
                max: parseFloat(cs.maxWidth) || 0,
                extraW: _bb ? 0 : (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0) + (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0),
                extraH: _bb ? 0 : (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0) + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0)
            };
        }
        var base = wrap._qqqBaseW;
        var availW = Math.max(80, vw - margin * 2) - base.extraW;
        wrap.style.maxWidth = Math.round(base.max > 0 ? Math.min(base.max, availW) : availW) + 'px';
        wrap.style.minWidth = Math.round(Math.min(base.min, availW)) + 'px';
    }
    // ③ 高度兜底：天然高度超面板 → 压顶 + 行区滚动（不超则清空内联值，幂等）
    if (wrap) {
        var maxTotalH = Math.max(80, vh - margin * 2);
        if (cardEl.getBoundingClientRect().height > maxTotalH) {
            wrap.style.maxHeight = Math.round(maxTotalH - wrap._qqqBaseW.extraH) + 'px';
            if (opts.scrollEl) { opts.scrollEl.style.overflowY = 'auto'; opts.scrollEl.style.minHeight = '0'; }
        } else {
            wrap.style.maxHeight = '';
            if (opts.scrollEl) { opts.scrollEl.style.overflowY = ''; opts.scrollEl.style.minHeight = ''; }
        }
    }
    // ② 先量后位 + 双轴钳制
    var cr = cardEl.getBoundingClientRect();
    var ar = anchorEl.getBoundingClientRect();
    var right = vw - (ar.right + offX);                            // 偏好：卡片右缘 = 锚点右缘 + offX
    var maxRight = vw - cr.width - margin;                         // 约束：卡片左缘 ≥ margin
    right = Math.max(margin, Math.min(right, Math.max(margin, maxRight)));
    var bottom = vh - ar.top + gapY;                               // 偏好：卡片底缘 = 锚点顶 + gapY
    var maxBottom = vh - cr.height - margin;                       // 约束：卡片顶缘 ≥ margin
    bottom = Math.max(margin, Math.min(bottom, Math.max(margin, maxBottom)));
    cardEl.style.right = right + 'px';
    cardEl.style.bottom = bottom + 'px';
}

function renderCtxBreakdown() {
    var bd = document.getElementById('ctx-breakdown');
    if (!bd) return;
    if (!_activeAgent || !_activeAgent.conversation) { bd.classList.remove('show'); return; }
    _estimateTokensFull();
    var data = _ctxBreakdownData;
    if (!data || !data.rows) { bd.classList.remove('show'); return; }
    var rowsEl = bd.querySelector('.ctx-bd-rows');
    var BX = 10000;
    var MAX_BLOCKS = 100;
    var html = '';
    // ★ 标记每组最后一个缩进行（用于树形连线）
    for (var i = 0; i < data.rows.length; i++) {
        var r = data.rows[i];
        r._isLastChild = false;
        if (r.indent > 0 && i + 1 < data.rows.length) {
            r._isLastChild = data.rows[i + 1].indent === 0;
        } else if (r.indent > 0 && i + 1 >= data.rows.length) {
            r._isLastChild = true;
        }
    }
    for (var i = 0; i < data.rows.length; i++) {
        var r = data.rows[i];
        if (r.tok <= 0) continue;
        var _isSum = r.label === 'Local sum' || r.label === 'API prompt_tokens';
        var _isFree = r.label === 'Free';
        var c = r.color || '#2aa198';
        var n = Math.min(MAX_BLOCKS, Math.max(0, Math.round(r.tok / BX)));
        var bar = '';
        if (n > 0) {
            bar = '<span class="ctx-bd-bar">';
            for (var b = 0; b < n; b++) bar += '<i style="background:' + c + '"></i>';
            bar += '</span>';
        }
        var valStr = r.tok >= 1000 ? Math.round(r.tok / 1000) + 'k' : String(r.tok);
        var padLeft = (r.indent || 0) * 14 + 'px';
        var labelHtml = _isSum ? '<b>' + r.label + '</b>' : (_isFree ? '<span style="color:#859900">' + r.label + '</span>' : r.label);
        // ★ 树形连线：缩进行加 ├ / └ 前缀
        if (r.indent > 0) {
            var treeChar = r._isLastChild ? '\u2514' : '\u251C';
            labelHtml = '<span class="ctx-bd-tree">' + treeChar + '</span>' + labelHtml;
        }
        html += '<div class="ctx-bd-row" style="padding-left:' + padLeft + '">' +
            bar +
            '<span class="ctx-bd-label" style="color:' + c + '">' + labelHtml + '</span>' +
            '<span class="ctx-bd-num" style="color:' + c + '">' + valStr + '</span></div>';
    }
    rowsEl.innerHTML = html;
    // ★ 2026-09-16 q299: 定位统一走防越界机器（先量后位 + 双轴钳制，按钮/面板怎么变都不越界）
    _placeFloatingCard(bd, $ctxBtn, { scrollEl: rowsEl });
}
function showCtxBreakdown() {
    if (!_ctxHasFloors()) return;   // ★ 空背包门槛：与按钮禁用同判（-- 状态无图解可看）
    clearTimeout(_ctxBreakdownTimer);
    _ctxBreakdownTimer = setTimeout(function () {
        var bd = document.getElementById('ctx-breakdown');
        if (bd) bd.classList.add('show');   // ★ 先显形再量体位（display:none 下 rect 全零，防越界机器必须先量后位）
        renderCtxBreakdown();
        if (bd) { _ctxBreakdownVisible = true; }
    }, 200);
}

function hideCtxBreakdown() {
    clearTimeout(_ctxBreakdownTimer);
    _ctxBreakdownVisible = false;
    var bd = document.getElementById('ctx-breakdown');
    if (bd) bd.classList.remove('show');
}

// ── 上下文按钮 ──
// ★ 空背包门槛（2026-09-30 用户定案）：至少一楼（活跃 quest + conversation 非空）才可用——
//   无楼层时按钮恒 -- 且禁用（空背包下管理面板内快照/管理/独立压缩全是空转），hover 图解/点击/管理三处同门槛。
function _ctxHasFloors() {
    return !!(_activeAgent && _activeAgent.conversation && _activeAgent.conversation.length > 0);
}

function updateCtxBtn() {
    var _hasFloors = _ctxHasFloors();
    $ctxBtn.disabled = !_hasFloors;
    if (!_hasFloors) {
        $ctxBtn.textContent = '--';
        $ctxBtn.style.setProperty('--ctx-pct', '0%');
        return;
    }
    var _ag = _activeAgent;
    var used = _estimateTokensFull();
    if (used === 0 && _ag.conversation && _ag.conversation.length) { console.warn('[ctx-btn] used=0 convLen=' + _ag.conversation.length + ' _floorId=' + (_ag._floorId || '?') + ' _stopState=' + (_ag._stopState || '?')); }
    var displayUsed = used;  // ★ 2026-09-18 q299 收官: used = 实报优先（有实报恒取实报=与 ge 计费同源，永不领先最近计费；无实报回落本地估算）；图解 Local sum / 压缩动画仍走 localTotal 口径
    var pct = Math.min(100, Math.round(displayUsed / CTX_MAX_TOKENS * 100));
    $ctxBtn.textContent = Math.round(displayUsed / 1000) + ' k';
    $ctxBtn.style.setProperty('--ctx-pct', pct + '%');
    // ★★ 强制刷新面板（house 级别同步）：检查面板 DOM 是否真正显示
    try {
        var bd = document.getElementById('ctx-breakdown');
        if (bd && bd.classList.contains('show')) renderCtxBreakdown();
    } catch (_) { }
}
$ctxBtn.onclick = function () {
    if (!_ctxHasFloors()) return;   // ★ 防御面：空背包不开面板（disabled 属性已挡原生点击）
    hideCtxBreakdown();
    document.getElementById('ctx-panel').style.display = 'flex';
    _ctxPerqRender();
};

// ═══ 独立滴压缩策略 — per-quest 覆盖（ctx.json compressLevel，2026-08-23）═══
// 勾选 → 显示三点拉杆（关闭/中等/全托管），仅对当前任务生效，立即生效；
// 取消 → 删除覆盖字段，立即回退全局设置，拉杆消失。
var _CTX_LEVELS = ['off', 'medium', 'full'];
var _CTX_LEVEL_LABELS = ['关闭', '中等', '全托管'];
var _CTX_LEVEL_KEYS = ['settings.compress.off', 'settings.compress.medium', 'settings.compress.full']; // ★ i18n：与设置面板同键同译
var _ctxPerqCheck = document.getElementById('ctx-perq-level');
var _ctxPerqSlider = document.getElementById('ctx-perq-slider');

function _ctxPerqCurrent() {
    var ag = _activeAgent;
    if (ag && ag._ctx && _CTX_LEVELS.indexOf(ag._ctx.compressLevel) >= 0) return ag._ctx.compressLevel;
    return null;
}

function _ctxPerqRender() {
    if (!_ctxPerqCheck || !_ctxPerqSlider) return;
    var _titleEl = document.getElementById('ctx-perq-title');
    if (_titleEl) _titleEl.textContent = _qq('ai.ctxPanel.perQuest', '独立滴压缩策略') + (questActiveId ? ' ' + _qq('ai.ctxPanel.perQuestFor', '对于 {0}', { 0: questActiveId }) : '');
    var ov = _ctxPerqCurrent();
    _ctxPerqCheck.checked = !!ov;
    _ctxPerqSlider.style.display = ov ? 'block' : 'none';
    if (!ov) return;
    var idx = _CTX_LEVELS.indexOf(ov);
    var label = document.getElementById('ctx-perq-label');
    if (label) label.textContent = _qq(_CTX_LEVEL_KEYS[idx], _CTX_LEVEL_LABELS[idx]);
    var fill = document.getElementById('ctx-perq-fill');
    if (fill) fill.style.width = (idx * 50) + '%';
    var dots = _ctxPerqSlider.querySelectorAll('.ctx-perq-dot');
    for (var i = 0; i < dots.length; i++) {
        var active = i <= idx;
        dots[i].style.borderColor = active ? 'var(--blue)' : 'var(--border-color,#555)';
        dots[i].style.background = active ? 'var(--blue)' : 'var(--card-bg,#fdf6e3)';
    }
}

function _ctxPerqPersist(level) {
    var ag = _activeAgent;
    if (!ag || !questActiveId) return;
    if (!ag._ctx) ag._ctx = {};
    if (level) {
        ag._ctx.compressLevel = level;
    } else {
        delete ag._ctx.compressLevel;
    }
    try { if (typeof _writeCtxJson === 'function') _writeCtxJson(questActiveId, ag._ctx).catch(function () { }); } catch (_) { }
}

// ★ 语言切换 → 压缩面板动态标签（级别名校 / 标题尾巴）重渲染
window.addEventListener('message', function (e) {
    if (e.data && e.data.type === 'qqq-lang-change') {
        try { _ctxPerqRender(); } catch (_) { }
    }
});

if (_ctxPerqCheck) {
    _ctxPerqCheck.addEventListener('change', function () {
        if (this.checked) {
            // 无覆盖 → 复制全局当前档作为初始独立值（立即生效）
            if (!_ctxPerqCurrent()) {
                var g = 'full';
                try {
                    if (parent.window.qqqSettings && parent.window.qqqSettings.get) {
                        var v = parent.window.qqqSettings.get('ai.compressLevel');
                        if (_CTX_LEVELS.indexOf(v) >= 0) g = v;
                    }
                } catch (_) { }
                _ctxPerqPersist(g);
            }
        } else {
            _ctxPerqPersist(null);
        }
        _ctxPerqRender();
    });
}

var _ctxPerqTrack = document.getElementById('ctx-perq-track');
if (_ctxPerqTrack) {
    _ctxPerqTrack.addEventListener('click', function (e) {
        var rect = this.getBoundingClientRect();
        var idx = Math.round(((e.clientX - rect.left) / rect.width) * 2);
        if (idx < 0) idx = 0;
        if (idx > 2) idx = 2;
        _ctxPerqPersist(_CTX_LEVELS[idx]);
        _ctxPerqRender();
    });
}
// ★ hover 显示上下文占用拆解面板
$ctxBtn.addEventListener('mouseenter', function () {
    showCtxBreakdown();
});
$ctxBtn.addEventListener('mouseleave', function () {
    hideCtxBreakdown();
});
// ★ 进入拆解面板自身时不关闭关闭
var _bdPanel = document.getElementById('ctx-breakdown');
if (_bdPanel) {
    _bdPanel.addEventListener('mouseenter', function () {
        clearTimeout(_ctxBreakdownTimer);
    });
    _bdPanel.addEventListener('mouseleave', function () {
        hideCtxBreakdown();
    });
}
// ★ 面板缩放 → 已显示的卡片重新量体钳制（防越界机器闭环，150ms 防抖）
var _ctxBdResizeTimer = null;
window.addEventListener('resize', function () {
    if (!_ctxBreakdownVisible) return;
    clearTimeout(_ctxBdResizeTimer);
    _ctxBdResizeTimer = setTimeout(function () {
        try { renderCtxBreakdown(); } catch (_) { }
    }, 150);
});

// ★★ 帮助按钮 — 跳转上下文背包文档（无 hover 提示，仅点击，URL 去 lang 参数支持 13 语言）
var _ctxHelpBtn = document.getElementById('ctx-help');
if (_ctxHelpBtn) {
    _ctxHelpBtn.onclick = function () {
        window.open('https://www.gh555.com/gaea/d/qqqide#docs/qqqide-backpack-basics', '_blank');
    };
}

// ★★ 管理按钮 — 打开上下文背包 X 区 gaea 标签（每 quest 独立标签）
var _ctxManageBtn = document.getElementById('ctx-manage');
if (_ctxManageBtn) {
    _ctxManageBtn.onclick = function () {
        document.getElementById('ctx-panel').style.display = 'none';
        try {
            var p = window.parent;
            if (!p) return;
            var qid = questActiveId || '';
            if (!qid || _isDraft(qid)) return;   // ★ 草稿（_draft_pN）无 quest 目录：绝不创建背包标签
            var panelId = (typeof _panelId !== 'undefined') ? _panelId : 1;
            var gaeaId = 'conv-' + qid;

            // 设置全局变量供 conv-ui.html 兜底读取
            p.__qqq_convQuestId = qid;
            p.__qqq_convPanelId = panelId;

            var qqTabs = p.qqqTabs;
            if (!qqTabs) return;

            var gaeaGrp = qqTabs.getGaeaGroup();

            // ① 已有同 quest 标签 → 激活 + 刷新
            if (gaeaGrp) {
                var existing = gaeaGrp.tabs.find(function (t) { return t.gaeaId === gaeaId; });
                if (existing) {
                    qqTabs.activateTab(gaeaGrp, existing.id);
                    // 向 iframe 发送刷新消息（pane 在主窗口 DOM 中）
                    var existingPane = p.document.querySelector('[data-tab-id="' + existing.id + '"]');
                    if (!existingPane && gaeaGrp && gaeaGrp.contentEl) existingPane = gaeaGrp.contentEl.querySelector('[data-tab-id="' + existing.id + '"]');
                    if (existingPane) {
                        var existingIframe = existingPane.querySelector('iframe');
                        if (existingIframe && existingIframe.contentWindow) {
                            existingIframe.contentWindow.postMessage({ type: 'qqq-conv-refresh', questId: qid, panelId: panelId }, '*');
                        }
                    }
                    return;
                }
            }

            // ② 新标签：创建 quest 专属背包标签（固定文本「qxxx 上下文背包」，2026-08-18 定案）
            var questLabel = qid + ' ' + _qq('ai.ctx.backpack', '上下文背包');
            var newTab = qqTabs.addGaeaTab(gaeaId, questLabel, function (pane, tab) {
                pane.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden;';
                var iframe = document.createElement('iframe');
                iframe.src = '/qqqide/goods/conv/conv-ui.html?quest=' + encodeURIComponent(qid) + '&panel=' + panelId;
                iframe.style.cssText = 'width:100%;height:100%;border:none;';
                iframe.setAttribute('frameborder', '0');
                pane.appendChild(iframe);
            }, { closable: true });

        } catch (e) { console.warn('[ctx-manage]', e); }
    };
}
// ═══ 快照 — 完整 conversation 打快照到 floor 文件夹 ═══
document.getElementById('ctx-snap').onclick = async function () {
    document.getElementById('ctx-panel').style.display = 'none';
    var _ag = _activeAgent;
    if (!_ag) return;
    if (!questActiveId || _isDraft(questActiveId)) return;

    try {
        var _root = questStore.getProjectRoot();
        if (!_root) return;
        var _questList = await questStore.list();
        var _qEntry = _questList.find(function (qx) { return qx.id === questActiveId; });
        if (!_qEntry) return;

        // ── 落点目录：全部由 store 解析（禁在此重推目录名 —— 推导与建楼不一致
        //     就会 mkdir 出同号第二个楼层目录，而快照文件又让它永不被空壳清算）──
        var _qDirPath = await questStore.resolveQuestDir(questActiveId);
        if (!_qDirPath) return;
        var _allFloors = await questStore.loadAllFloors(questActiveId);
        var _targetDir = _qDirPath;
        if (_allFloors && _allFloors.length > 0) {
            var _latestN = _allFloors[_allFloors.length - 1].floorNum;
            var _fDir = await questStore.resolveFloorDir(questActiveId, _latestN);
            if (_fDir) _targetDir = _fDir;
        }

        // ── 构建快照内容 ──
        var _now = new Date();
        var _ts = _fmtTime(_now).replace(' ', '_').replace(/:/g, '_');

        var _snap = {
            questId: questActiveId,
            snapshotTime: _now.toISOString(),
            conversation: _ag.conversation || [],
            ctx: _ag._ctx || {},
            totalCostGe: _ag.totalCostGe || 0,
            floorCount: _allFloors ? _allFloors.length : 0
        };

        // ── 原子写入（落点存在性复核：目录在解析后被删/改名 → 退回任务根，禁 mkdir 复活幽灵目录）──
        var _bridge = window.parent && window.parent.qqqideBridge;
        if (!_bridge || !_bridge.fs) return;
        var _stT = null;
        try { _stT = await _bridge.fs.stat(_targetDir); } catch (_) { _stT = null; }
        if (!_stT) {
            var _stQ = null;
            try { _stQ = await _bridge.fs.stat(_qDirPath); } catch (_) { _stQ = null; }
            if (!_stQ) throw new Error('quest dir missing: ' + _qDirPath);   // 如实报错（外层 catch → qoast）
            _targetDir = _qDirPath;
        }
        var _snapPath = _targetDir + 'snapshot_' + _ts + '.json';
        await _bridge.fs.write(_snapPath, JSON.stringify(_snap, null, 2));

        // ── Qoast ──
        var _iFn = typeof _i === 'function' ? _i : function (k, f) { return f; };
        if (window.parent && window.parent.qqqideQoast) {
            window.parent.qqqideQoast.show('📸 ' + _iFn('ai.ctx.snapOk', '快照已保存') + ': snapshot_' + _ts + '.json', { type: 'success', duration: 4000 });
        }
    } catch (e) {
        console.error('[snap]', e);
        var _iFn2 = typeof _i === 'function' ? _i : function (k, f) { return f; };
        if (window.parent && window.parent.qqqideQoast) {
            window.parent.qqqideQoast.show('📸 ' + _iFn2('ai.ctx.snapFail', '快照保存失败') + ': ' + (e.message || 'unknown'), { type: 'error', duration: 4000 });
        }
    }
};
// ═══ 阀值压缩已迁至 goods/conv 上下文背包页面（3 按钮体系） ═══
// 旧 ctx-valve 按钮已移除。自动阀值压缩仍保留在 agent-loop.js 建楼管线中。
document.querySelector('#ctx-panel .ctx-panel-overlay').onclick = function () {
    document.getElementById('ctx-panel').style.display = 'none';
};
document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
        var ctxPanel = document.getElementById('ctx-panel');
        if (ctxPanel && ctxPanel.style.display === 'flex') {
            ctxPanel.style.display = 'none';
            e.stopPropagation();
        }
    }
});

// ═══ goods/conv 压缩请求处理 — 3 按钮体系（absolut / edit only / only facts） ═══
// conv-ui.html 通过 postMessage 委托 AI 面板执行本地压缩操作并持久化 ctx.json
window.addEventListener('message', async function (e) {
    if (!e.data || e.data.type !== 'qqq-compress-req') return;
    var req = e.data;
    var ag = null;
    var _respond = function (payload) {
        try { if (e.source && e.source.postMessage) e.source.postMessage(payload, '*'); } catch (_) { }
    };
    // 查找 agent（优先 req.questId，兜底 questActiveId）
    var qid = req.questId || questActiveId;
    // ★ 2026-09-10 所有权守卫（撕裂修复）：压缩是破坏性操作（砍半饼干 + 写子弹 + floor-starting 动画 + 建楼），
    //   必须由 quest 当前持有面板执行；请求误投非持有面板时零副作用提前拒绝。
    //   （旧行为：先砍半+播动画，再在 _executeSend 所有权闸门被拦 → qoast/动画/「压缩失败」同屏撕裂，q209 实锤）
    try {
        var _reqOwner = _parentGetQuestShownOwner(qid);
        if (_reqOwner !== undefined && _reqOwner !== _panelId) {
            _respond({ type: 'qqq-compress-res', action: req.action, questId: qid, ok: false, error: _qq('ai.compressErr.notOwner', '该任务由其他面板持有，请在对应面板操作') });
            return;
        }
    } catch (_) { }
    var pool = window.parent && window.parent.__qqq_agentPool;
    if (pool && qid) {
        ag = pool[qid];
        if (!ag) {
            for (var k in pool) {
                if (pool[k]._questId === qid || pool[k].questId === qid) { ag = pool[k]; break; }
            }
        }
    }
    if (!ag) {
        _respond({ type: 'qqq-compress-res', action: req.action, questId: qid, ok: false, error: 'Agent not found' });
        return;
    }
    if (ag._stopState === 'sending') {
        _respond({ type: 'qqq-compress-res', action: req.action, questId: qid, ok: false, error: 'Agent is sending' });
        return;
    }

    try {

        var conv = ag.conversation;
        var beforeChars = 0, afterChars = 0;
        var found = false;
        // ★ 2026-08-17: 压缩动画 before/after = 整个上下文背包（与 ctx-breakdown Local sum 同口径）——
        //   旧实现传饼干 chars：用户看到 110k→11k 与右下角按钮（全背包）数字对不上，互相矛盾
        var _estBackpackChars = function (_ag) {
            try {
                var _sa = _activeAgent;
                _activeAgent = _ag;
                var _rt = 0;
                // ★ 2026-08-18 q181 f77 实锤：_estimateTokensFull 缓存 key 含 biscuit 首尾 40 chars + biscuitLines 条数 + apiVer，
                //   absolut/edit only 压缩恰好不改饼干首尾（=== F 头行 / A 行尾保留）+ 条数不变 + apiVer 清零在后 →
                //   缓存 key 全同 → after 命中旧缓存返回压缩前值 → 动画「182k→182k/100%」静止假象（真实收益 81k tokens）。
                //   强制绕过缓存，每次实时重算。
                _estCache = null;
                if (typeof _estimateTokensFull === 'function') _estimateTokensFull();
                if (_ctxBreakdownData) _rt = _ctxBreakdownData.localTotal;
                _activeAgent = _sa;
                return Math.round(_rt * 2.5);
            } catch (_e) { return 0; }
        };

        for (var i = 0; i < conv.length; i++) {
            var m = conv[i];
            if (m._biscuit && m.content) {
                if (!beforeChars) beforeChars = _estBackpackChars(ag);
                var text = m.content;

                // Step 1: absolut — 剥离 ╔K...╚ 体部
                if (req.action === 'absolut' || req.action === 'editonly' || req.action === 'onlyfacts') {
                    text = text.replace(/\n╔K\n[\s\S]*?\n╚(?=\n|$)/g, '\n');
                }

                // Step 2: edit only — 在前者基础上仅保留写工具头行
                if (req.action === 'editonly' || req.action === 'onlyfacts') {
                    var lines = text.split('\n');
                    var filtered = [];
                    var WRITE_TOOLS_RE = /\[A → (edit_file|write_file|create_file|delete_file|revert_file)\]/;
                    for (var li = 0; li < lines.length; li++) {
                        var line = lines[li];
                        var keep = false;
                        if (/^(Q:|A:|=== F|\[S\]|\s*$)/.test(line)) keep = true;
                        if (WRITE_TOOLS_RE.test(line)) keep = true;
                        if (keep) filtered.push(line);
                    }
                    text = filtered.join('\n');
                }

                // Step 3: only facts
                    if (req.action === 'onlyfacts') {
                    var _CPT_loc = (typeof ContentGateway !== 'undefined' && ContentGateway.CHAR_PER_TOKEN) ? ContentGateway.CHAR_PER_TOKEN : 2.5;
                    var _blocks = text.split(/\n(?==== F\d+ )/);
                    if (_blocks.length < 2) {
                        _respond({ type: 'qqq-compress-res', action: 'onlyfacts', questId: qid, ok: false, error: _qq('ai.compressErr.tooFew', '楼层数不足（需≥2）') });
                        return;
                    }
                    var _totalChars = 0;
                    var _blockChars = [];
                    for (var _bi = 0; _bi < _blocks.length; _bi++) {
                        var _bc = _blocks[_bi].length;
                        _blockChars.push(_bc);
                        _totalChars += _bc;
                    }
                    var _half = Math.floor(_totalChars / 2);
                    var _acc = 0;
                    var _splitIdx = 1;
                    for (var _bi2 = 0; _bi2 < _blocks.length; _bi2++) {
                        _acc += _blockChars[_bi2];
                        if (_acc >= _half) { _splitIdx = _bi2; break; }
                    }
                    if (_splitIdx < 1) _splitIdx = 1;
                    var _hText = _blocks.slice(0, _splitIdx).join('\n');
                    var _rText = _blocks.slice(_splitIdx).join('\n');
                    // ★ 2026-08-17 F51: 砍半前保存原饼干（建楼被拦截时恢复，防内存/磁盘分叉）
                    var _origBiscuit = m.content;
                    // ★ 捕获压缩前背包重量（aq 开局显示用）：guard + Z/biscuit/facts(压缩前) + 提示词 + tools + body
                    var _preBackpackK = 0;
                    try {
                        var _bpChars0 = (typeof QQQGuardMeta !== 'undefined' && QQQGuardMeta.chars) ? QQQGuardMeta.chars() : 21354;
                        var _convPre = ag.conversation || [];
                        for (var _cpi = 0; _cpi < _convPre.length; _cpi++) {
                            var _cmpPre = _convPre[_cpi];
                            if (_cmpPre._persistent || _cmpPre._biscuit || _cmpPre._facts) _bpChars0 += (_cmpPre.content || '').length;
                        }
                        _bpChars0 += 200; // 提示词（含 📎 引用）长度估算
                        try { if (window.parent && typeof window.parent.getTools === 'function') { var _tp2 = window.parent.getTools(); if (_tp2 && _tp2.length) _bpChars0 += JSON.stringify(_tp2).length; } } catch (_) {}
                        _bpChars0 += 250;
                        _preBackpackK = Math.round(_bpChars0 / _CPT_loc / 1000);
                    } catch (_) {}
                    // ★ 2026-08-23 用户定案：原料 = 大 Q + 大 A（editonly 过滤后骨架中 Q:/A: 行）≥ 64K tokens
                    //   才准许一次 tier-4 提取（三端口径统一：panel-quest-ui / compress-machine / conv-ui 同算法）。
                    //   数学：Q/A 占骨架 ~90%，Q/A ≥ 64K ⇒ 切半 hText ≈ 32K——与旧 32K 守卫触发时机等价，
                    //   但数字语义直白（全部历史问答量，非半块饼干）；在骨架上统计防 ╔K 体部假 Q: 行。
                    //   执行仍切半喂 hText（前半段）——64K 全喂浪费且贵，保留后半段给 AI 继续用。
                    var _qaChars = 0;
                    for (var _qai = 0; _qai < filtered.length; _qai++) {
                        if (/^(Q:|A:)/.test(filtered[_qai])) _qaChars += filtered[_qai].length;
                    }
                    if (Math.round(_qaChars / _CPT_loc) < 64000) {
                        _respond({ type: 'qqq-compress-res', action: 'onlyfacts', questId: qid, ok: false, error: _qq('ai.compressErr.small', '历史问答 < 64K tokens，无需提取 facts'), beforeChars: beforeChars, afterChars: beforeChars });
                        return;
                    }
                    var _bulletDir = '';
                    var _bulletPath = '';
                    try {
                        var _root2 = (typeof questStore !== 'undefined' && questStore.getProjectRoot) ? questStore.getProjectRoot() : null;
                        if (_root2) {
                            _bulletDir = _root2.replace(/\\/g, '/') + '/_qqq/bullet';
                            var _ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15);
                            _bulletPath = _bulletDir + '/bullet_' + _ts + '_' + (qid || 'q0') + '_fcts.txt';
                            var _bridge2 = window.parent && window.parent.qqqideBridge;
                            if (_bridge2 && _bridge2.fs) {
                                try { await _bridge2.fs.mkdir(_bulletDir); } catch (_) { }
                                await _bridge2.fs.write(_bulletPath, _hText);
                            }
                        }
                    } catch (_be) {
                        _respond({ type: 'qqq-compress-res', action: 'onlyfacts', questId: qid, ok: false, error: _qq('ai.compressErr.bullet', '子弹写入失败: {0}', { 0: (_be.message || 'unknown') }) });
                        return;
                    }
                    m.content = _rText;
                    afterChars = _estBackpackChars(ag);
                    found = true;
                    // ★ 2026-08-17 F51: ctx 空指针保护（_writeCtxJson 内部 ctx.lastCompressedFloor 对 null 抛 TypeError 被吞 → 磁盘永不更新）
                    if (!ag._ctx) ag._ctx = {};
                    // ★ 2026-08-17 修复（q158 f46 压缩白做实锤）：_parseBiscuitFromContent 是 agent-context.js
                    //   IIFE 内部函数，本文件作用域不可见 → typeof 恒 false → ctx.biscuitLines 从未更新为
                    //   压缩后饼干 → _writeCtxJson 写完整旧饼干 → 重启 restore 恢复完整饼干 → 压缩效果消失。
                    //   本地解析 _rText（与 agent-context 的 _parseBiscuitFromContent 同逻辑）。
                    if (ag._ctx) {
                        var _rParts = _rText.split(/\n(?==== F\d+ )/);
                        var _rLines = [];
                        for (var _rpi = 0; _rpi < _rParts.length; _rpi++) {
                            var _rpt = _rParts[_rpi].trim();
                            if (!_rpt) continue;
                            var _rfm = _rpt.match(/^=== F(\d+)/);
                            if (_rfm) _rLines.push({ n: parseInt(_rfm[1], 10), text: _rpt });
                        }
                        _rLines.sort(function (a, b) { return a.n - b.n; });
                        ag._ctx.biscuitLines = _rLines;
                        ag._ctx.lastCompressedFloor = ag._ctx.totalFloors || ag._ctx.biscuitLines.length || 0;
                        ag._ctx.narrative = 'biscuit:' + ag._ctx.biscuitLines.length;
                    }
                    if (typeof _writeCtxJson === 'function') {
                        _writeCtxJson(qid, ag._ctx).catch(function () { });
                    }
                    // ★ 立即刷新 ctx-btn（r 已替换背包变小）
                    ag._lastApiPromptTokens = 0;
                    ag._lastApiTotalTokens = 0;
                    ag._lastApiCompletionTokens = 0;
                    if (typeof _questMetaPatch === 'function') {
                        _questMetaPatch(qid, { lastApiPromptTokens: 0, lastApiTotalTokens: 0, lastApiCompletionTokens: 0 });
                    }
                    _respond({
                        type: 'qqq-compress-res', action: 'onlyfacts', questId: qid, ok: true,
                        beforeChars: beforeChars, afterChars: afterChars, status: 'floor-starting'
                    });
                    try {
                        // ★ 2026-09-26 删除「结束后回填编辑框」：提权楼层（compress）为机器类型，
                        //   _executeSend 的编辑框清理只针对 normal → 回填是死代码；而提取楼层可跑数十秒
                        //   → 期间用户新键入的草稿会在结束时被旧快照覆盖（且本流程可为非活跃 quest 触发）
                        var _bulletRef = 'Extract a list of key project facts from the conversation history below (aim for 30-40 facts, one per line starting with "- ", extract facts only — do not invent anything, reply directly without calling any tool):\n\n📎"' + _bulletPath + '"';
                        // ★ 2026-08-10 增量提取：已有 fx 清单 → 覆盖为增量提示词，只提取新增/变化
                        //   （q147 F96/F97 实锤：原料块零重叠但事实必然重复——A 行跨楼层复用 + AI 无 fx 视野）
                        var _fxRef = '';
                        try {
                            var _convFx = ag.conversation || [];
                            for (var _fxi2 = 0; _fxi2 < _convFx.length; _fxi2++) {
                                if (_convFx[_fxi2]._facts && _convFx[_fxi2].content) { _fxRef = _convFx[_fxi2].content; break; }
                            }
                        } catch (_) {}
                        if (_fxRef) {
                            _bulletRef = 'You are a project fact archivist.\x0a\x0a[EXISTING FACT LIST] (extracted in previous sessions; may contain historical duplicates — trust the content over the list):\x0a' + _fxRef + '\x0a\x0a[NEW CONVERSATION HISTORY] (source material to extract from):\x0a📎"' + _bulletPath + '"\x0a\x0aTask: Based on the EXISTING FACT LIST, extract ONLY facts that are NEW or CHANGED in the NEW CONVERSATION HISTORY.\x0a- One fact per line, starting with "- ", extract facts only — do not invent anything\x0a- NEVER repeat a fact that already exists in the list\x0a- If there are no new or changed facts, reply exactly "No new facts"\x0a- Reply directly without calling any tool';
                        }
                        if (typeof _buildSendIntent === 'function' && typeof _executeSend === 'function') {
                            var _intent = _buildSendIntent(qid, _bulletRef, { type: 'compress', compressFloor: true, tierIndex: 4, noTools: true, backpackEstK: _preBackpackK });
                            var _floorBefore = ag._currentFloorNum || 0;
                            // ★ 直调 _executeSend（非链路径）：压缩目标 quest 可能 ≠ 面板显示 quest——
                            //   任务目标由 _executeSend 内部局部指针持有，面板指针全程不动（无需收尾复位）
                            await _executeSend(_intent);
                            var _floorAfter = ag._currentFloorNum || 0;
                            if (_floorAfter <= _floorBefore) {
                                // ★ 2026-08-17 F51: 建楼未真正开始（闸门拦截）→ 恢复饼干原样 + 落盘 + 显式报错
                                //   （q154 事故实锤：子弹已写、饼干已砍半、楼层未建、qoast 假成功）
                                m.content = _origBiscuit;
                                // ★ 2026-08-17: 与压缩路径同修——_parseBiscuitFromContent 作用域不可见，本地解析
                                if (ag._ctx) {
                                    var _obParts = _origBiscuit.split(/\n(?==== F\d+ )/);
                                    var _obLines = [];
                                    for (var _obi = 0; _obi < _obParts.length; _obi++) {
                                        var _obpt = _obParts[_obi].trim();
                                        if (!_obpt) continue;
                                        var _obfm = _obpt.match(/^=== F(\d+)/);
                                        if (_obfm) _obLines.push({ n: parseInt(_obfm[1], 10), text: _obpt });
                                    }
                                    _obLines.sort(function (a, b) { return a.n - b.n; });
                                    ag._ctx.biscuitLines = _obLines;
                                    ag._ctx.lastCompressedFloor = ag._ctx.totalFloors || ag._ctx.biscuitLines.length || 0;
                                    ag._ctx.narrative = 'biscuit:' + ag._ctx.biscuitLines.length;
                                }
                                if (typeof _writeCtxJson === 'function') {
                                    _writeCtxJson(qid, ag._ctx).catch(function () { });
                                }
                                _respond({
                                    type: 'qqq-compress-res', action: 'onlyfacts', questId: qid, ok: false,
                                    error: _qq('ai.compressErr.blocked', '发送被拦截（当前有其他建楼任务或状态不允许），饼干已恢复，请稍后再试'),
                                    beforeChars: beforeChars, afterChars: beforeChars
                                });
                                return;
                            }
                        }
                        // ★ 2026-09-26：不回填编辑框（理由见上文）——仅回报成功
                        _respond({
                            type: 'qqq-compress-res', action: 'onlyfacts', questId: qid, ok: true,
                            beforeChars: beforeChars, afterChars: afterChars, status: 'done'
                        });
                    } catch (_ce) {
                        _respond({
                            type: 'qqq-compress-res', action: 'onlyfacts', questId: qid, ok: false,
                            error: _qq('ai.compressErr.facts', 'Facts 提取失败: {0}', { 0: (_ce.message || 'unknown') }), beforeChars: beforeChars, afterChars: afterChars
                        });
                    }
                    return;
                }

                // absolut / editonly: 无可压缩内容（收益 < 300 tokens = UI 显示阈值）→ 拒绝，不落盘不播动画
                //   （已压缩过一次后再点：absolut 无 ╔K 体部 / editonly 已是纯骨架 → 旧行为仍弹动画
                //    显示「重量减小至 100%」，逻辑漏洞，q178 f59）
                var _savedLen = (m.content || '').length;
                var _newLen = (text || '').length;
                if (_savedLen - _newLen < 750) {
                    _respond({ type: 'qqq-compress-res', action: req.action, questId: qid, ok: false, error: _qq('ai.compressErr.nothing', '已无可压缩内容（背包已是最精简状态）'), beforeChars: beforeChars, afterChars: beforeChars });
                    return;
                }
                // absolut / editonly: 直接应用结果
                m.content = text;
                afterChars = _estBackpackChars(ag);
                found = true;

                // ★ V19: 持久化 ctx.json — 始终执行，不依赖 ag._ctx 预初始化
                //   旧代码有两条隐蔽失败路径：① ag._ctx 为 null → 跳过 ② _writeCtxJson 静默 return false
                if (!ag._ctx) ag._ctx = {};
                // 优先用 _parseBiscuitFromContent，不可用时手动构建
                if (typeof _parseBiscuitFromContent === 'function') {
                    ag._ctx.biscuitLines = _parseBiscuitFromContent(text);
                } else {
                    // 兜底：按 === F 分段手动构建 biscuitLines
                    var _manualParts = text.split(/\n(?==== F\d+ )/);
                    var _manualLines = [];
                    for (var _mpi = 0; _mpi < _manualParts.length; _mpi++) {
                        var _mpt = _manualParts[_mpi].trim();
                        if (!_mpt) continue;
                        var _mfm = _mpt.match(/^=== F(\d+)/);
                        if (_mfm) _manualLines.push({ n: parseInt(_mfm[1], 10), text: _mpt });
                    }
                    _manualLines.sort(function(a,b) { return a.n - b.n; });
                    ag._ctx.biscuitLines = _manualLines;
                }
                ag._ctx.lastCompressedFloor = ag._ctx.totalFloors || ag._ctx.biscuitLines.length || 0;
                ag._ctx.narrative = 'biscuit:' + (ag._ctx.biscuitLines.length || 0);
                ag._ctx.totalFloors = ag._ctx.totalFloors || ag._ctx.biscuitLines.length || 0;

                // ★ 持久化：await 确保落盘，不火后不理
                if (typeof _writeCtxJson === 'function') {
                    try { await _writeCtxJson(qid, ag._ctx); } catch (_) { }
                }
                // ★ 立即刷新 ctx-btn（背包已变小）
                ag._lastApiPromptTokens = 0;
                ag._lastApiTotalTokens = 0;
                ag._lastApiCompletionTokens = 0;
                if (typeof updateCtxBtn === 'function') updateCtxBtn();
                // ★ 持久化 token 元数据到 quest.sq3（防重启恢复旧值→ctx-btn 显示僵尸数字）——合并式写盘
                if (typeof _questMetaPatch === 'function') {
                    _questMetaPatch(qid, { lastApiPromptTokens: 0, lastApiTotalTokens: 0, lastApiCompletionTokens: 0 });
                }
                break;
            }
        }

        if (req.action !== 'onlyfacts') {
            _respond({
                type: 'qqq-compress-res',
                action: req.action,
                questId: qid,
                ok: found,
                beforeChars: beforeChars,
                afterChars: afterChars,
                error: found ? null : 'No biscuit message found'
            });
        }

    } catch (_err) {
        _respond({ type: 'qqq-compress-res', action: req.action, questId: qid, ok: false, error: _qq('ai.compressErr.internal', '内部错误: {0}', { 0: (_err.message || 'unknown') }) });
    }
});

// \u2500\u2500 \u5f15\u5bfc\u6309\u94ae\uff1a\u6700\u5feb\u901f\u5ea6\u5c06\u7d27\u6025\u4fe1\u606f\u786c\u585e\u7ed9\u6b63\u5728\u5de5\u4f5c\u7684 AI\uff0c\u4e0d\u4e2d\u65ad\u697c\u5c42 \u2500\u2500
// ★ 引导准备期互斥（唯一在飞票）：视觉识别等待可达数分钟（轮询上限 120s × 2），这段窗口里
//   再点一次就是两份并发处理——后点的那条反而先注入 agent（_guideMessage 追加 → 用户原话
//   顺序反转；后点是修正意见时语义正好反了），两份还会互相改写 _aiDiv._guideMarker。
//   拒收时编辑条零消费（一个字都不清），用户自行再点。文本引导无 await，互斥不会误伤。
var _guidePreparing = false;

$guideBtn.onclick = async function () {
    // ═══ 铁律：仅建楼中可用（_sending||streaming），闲置时按钮灰色禁用由 updateGuideBtn 控制 ═══
    if (_switching) return;
    if (!(_sending || streaming)) return;
    // ★ 2026-09-30：粘贴/拖放处理中拦下（图尚未入条，此刻引导会漏图——与发送入口同规）
    if (_pasteInFlight > 0) { _limitQoast('paste-busy'); return; }
    if (_guidePreparing) { _limitQoast('guide-busy'); return; }
    _guidePreparing = true;
    try {
        await _runGuideClick();
    } catch (_gce) {
        console.warn('[guide]', _gce);
    } finally {
        _guidePreparing = false;
    }
};

async function _runGuideClick() {
    // ★ 目标 agent = 面板正在显示的那个任务（_activeAgent 只由 switchQuest / 草稿晋升改写，
    //   链任务运行期绝不劫持）→ 引导恒落在用户此刻眼睛看到的楼层上。
    var _gAg = (typeof _activeAgent !== 'undefined' && _activeAgent) ? _activeAgent
        : ((typeof _panelAgent === 'function') ? _panelAgent() : null);
    if (!_gAg) return;
    var _gFloorNum = _gAg._currentFloorNum;   // 本次引导归属楼层（识别回来后校验同一楼层）

    var text = getInputText().trim();
    if (!text && pendingImages.length === 0) return;

    // ★ 冻结图片副本，立即清空 UI
    var capturedImages = pendingImages.length > 0 ? pendingImages.map(function (img) {
        return { id: img.id, base64: img.base64, dataUrl: img.dataUrl };
    }) : [];
    pendingImages = [];
    renderImageStrip();

    $input.value = '';
    $input._resetUndo();
    $input.focus();
    // ★ 引导内容已进楼层 ≠ 草稿：两条草稿通道同批归零（否则重启把引导内容抓回编辑框）
    if (typeof _clearDraftTextNow === 'function') { try { _clearDraftTextNow(questActiveId); } catch (_) { } }
    if (typeof _clearDraftSnapshotNow === 'function') _clearDraftSnapshotNow(questActiveId);

    // ═══ ① 立即上屏（识别期空窗根治）═══
    //   反模式（已废）：await 完 _analyzeImages 才建块 —— 单张图「提交 + 流轮询」5~30s
    //   （轮询上限 120s × 2 次），这段时间编辑条已清空、楼层里零痕迹 → 用户无法分辨
    //   「已发出」与「卡死」。现在块 + 状态行在点击瞬间落楼层，识别完成只改块内那一行状态。
    //   ★ _guideMode（引导窗口丢弃流式残料）仍在注入时刻才置位：识别期间 AI 继续正常渲染，
    //     屏幕恒有进展，不会提前进入「假死」。
    var hasImages = capturedImages.length > 0;
    var visionText = '';
    var _gBlock = null, _gNote = null, _gMarker = null;
    var _gNoteTextOf = function () {
        if (!hasImages) return '';
        return visionText
            ? _qq('ai.guideImagesAnalyzed', '\ud83d\udcf7 {0} 张图片（已分析）', { 0: capturedImages.length })
            : _qq('ai.guideImagesPending', '\ud83d\udcf7 {0} 张图片（视觉分析未完成）', { 0: capturedImages.length });
    };
    var _mkGuideBlock = function (_noteText) {
        var _b = document.createElement('div');
        _b.className = 'msg-flow-guide-inject';
        _b.innerHTML = '<div class="msg-flow-guide-hdr"><span class="msg-flow-icon">\u26a1</span> ' + _qq('ai.guideInfo', '引导信息') + '</div><div class="msg-flow-guide-body">' + escHtml(text) + '</div>';
        if (hasImages) {
            _gNote = document.createElement('div');
            _gNote.style.cssText = 'margin-top:4px;font-size:10px;color:var(--text-secondary);';
            _gNote.textContent = _noteText;
            _b.appendChild(_gNote);
        } else {
            _gNote = null;
        }
        return _b;
    };
    var _mkGuideMarker = function () {
        var _m = document.createElement('div');
        _m.className = 'msg-flow-guide';
        _m.style.cssText = 'opacity:0.6;';
        return _m;
    };
    var _aiDiv = _gAg._activeAiDiv;
    // ★ 连发引导共用一块一行（运行期形状 = 终稿形状）：agent 侧把连发并成一条 [GUIDE]、只走一次
    //   确认，屏幕却各占一块 → 前一块永远「确认中…」而终稿重绘又合成一块（q577 f3 实况）。
    //   判据 = 上一条的 marker 还活着（未确认）；带图（行内小字按块记）或 marker 已释放 → 另起一块。
    var _prevMk = (_aiDiv && _aiDiv._guideMarker && _aiDiv._guideMarker.isConnected) ? _aiDiv._guideMarker : null;
    var _prevBlk = null, _prevBody = null;
    if (_prevMk && !hasImages) {
        var _pvb = _prevMk.previousElementSibling;
        if (_pvb && _pvb.classList && _pvb.classList.contains('msg-flow-guide-inject')) {
            _prevBody = _pvb.querySelector('.msg-flow-guide-body');
            if (_prevBody) _prevBlk = _pvb;
        }
    }
    if (_aiDiv && _aiDiv._contentWrap) {
        if (_prevBlk) {
            _prevBody.appendChild(document.createTextNode('\n\n' + text));
            _gBlock = _prevBlk;
            _gMarker = _prevMk;
            _gNote = null;   // 行内小字仍属上一条（真值未变）→ 本条不得改写它
        } else {
            _gBlock = _mkGuideBlock(hasImages ? _qq('ai.guideImagesAnalyzing', '\ud83d\udcf7 {0} 张图片（识别中…）', { 0: capturedImages.length }) : '');
            _aiDiv._contentWrap.appendChild(_gBlock);
            _gMarker = _mkGuideMarker();
            _aiDiv._contentWrap.appendChild(_gMarker);
        }
        _gMarker.innerHTML = '<span class="msg-flow-icon">\u23f3</span> ' + (hasImages ? _qq('ai.guideVisionBusy', '识别图片中…') : _qq('ai.guideConfirming', '确认中...'));
        _aiDiv._guideMarker = _gMarker;
        scrollToBottom(true);
    }

    // ═══ ② 异步视觉分析（块已在屏上：失败/中止只改状态行，界面零回退）═══
    if (capturedImages.length > 0) {
        var token = (_gAg && _gAg._token) || ((typeof getLoginToken === 'function') ? getLoginToken() : '');
        if (token) {
            try {
                var visionResults = await _gAg._analyzeImages(capturedImages, token, text);
                if (visionResults && visionResults.length > 0) {
                    var vparts = [];
                    for (var vi = 0; vi < visionResults.length; vi++) {
                        if (visionResults[vi].description) {
                            vparts.push('[\u56fe#' + visionResults[vi].id + ' \u89c6\u89c9\u5206\u6790]:\n' + visionResults[vi].description);
                        }
                    }
                    if (vparts.length > 0) {
                        visionText = '\n\n\u2501\u2501\u2501 GUIDE IMAGE ANALYSIS \u2501\u2501\u2501\n' + vparts.join('\n\n') + '\n\u2501\u2501\u2501 END GUIDE IMAGE ANALYSIS \u2501\u2501\u2501';
                    }
                }
            } catch (_ve) {
                console.warn('[guide-vision]', _ve);
            }
        }
    }

    // ★ 2026-09-30 引导视觉费即时归账：_visionCostWge 是「已发生未入账」暂存，正常排水只发生在
    //   下一次带图发送的 agent.send 内——引导不经该路径，滞留会错记到未来某层、或永不显示。
    //   服务端账本已按 floorId 归到当前在建楼层 → 客户端同步并入该楼层费用，展示与账本一致。
    try {
        if (_gAg && _gAg._visionCostWge > 0) {
            _gAg._floorCostWge = (_gAg._floorCostWge || 0) + _gAg._visionCostWge;
            _gAg._floorListWge = (_gAg._floorListWge || 0) + (_gAg._visionListWge || 0);
            if (_gAg._visionListMiss) _gAg._floorListMiss = true;
            _gAg._visionCostWge = 0;
            _gAg._visionListWge = 0;
            _gAg._visionListMiss = false;
        }
    } catch (_) { }

    var guideText = text + (visionText || '');

    // ═══ ③ 状态行定稿（已分析 / 未完成，如实标注；失败降级不再谎称已分析）═══
    if (_gNote && _gNote.isConnected) _gNote.textContent = _gNoteTextOf();

    // ═══ ④ 未送达统一收口（唯一实现，⑤ 拒收路径同用）═══
    //   块内状态行如实标「未送达」（禁「确认中...」永挂成假死观感）+ 解除引导渲染模式 +
    //   原文/图回填编辑条（① 必须还是同一任务的面板 ② 编辑条已有新输入 = 用户已在写别的 → 绝不覆盖）。
    var _closeUndelivered = function () {
        if (_gMarker && _gMarker.isConnected) {
            _gMarker.className = 'msg-flow-guide';
            _gMarker.style.cssText = 'opacity:0.6;';
            _gMarker.innerHTML = '<span class="msg-flow-icon">\u26a0\ufe0f</span> ' + _qq('ai.guideFloorEnded', '楼层已结束，本次引导未送达');
        }
        if (_aiDiv) { _aiDiv._guideMarker = null; _aiDiv._guideMode = false; _aiDiv._guideModeSince = 0; }
        try {
            if (questActiveId === _gAg._questId && !getInputText().trim()) {
                if (text) $input.value = text;
                if (capturedImages.length > 0 && pendingImages.length === 0) {
                    for (var _ri = 0; _ri < capturedImages.length && pendingImages.length < MAX_IMAGES; _ri++) {
                        pendingImages.push({ id: pendingImages.length + 1, base64: capturedImages[_ri].base64, dataUrl: capturedImages[_ri].dataUrl });
                    }
                    renderImageStrip();
                }
                $input._resetUndo();
                $input.focus();
                if (typeof _scheduleDraftSave === 'function') _scheduleDraftSave(true);
            }
        } catch (_ge) { }
        saveQuestData(_gAg, _gFloorNum).catch(function () { });
        updateQueueBtn();
    };

    // ═══ ④-b 楼层在识别期间已结束 → 如实收口，绝不把引导塞进已死楼层 ═══
    //   旧行为：块照建、_guidePending 挂起而无人消费 → 楼层里「确认中...」永久悬停，
    //   引导实际要等下一次发送才被顺带送达（静默错位、用户以为丢了）。
    //   “建楼中”三条件：仍在 sending / 未正常完结 / 仍是同一楼层（识别期楼层完结后用户又发了新楼：
    //   旧块在旧楼层、确认回合却会落到新楼层 —— 同属错位，一并按“已结束”处理）
    var _gLive = !!(_gAg && _gAg._stopState === 'sending' && !_gAg._floorCompletedCleanly
        && _gAg._currentFloorNum === _gFloorNum);
    if (!_gLive) {
        _closeUndelivered();
        return;
    }

    // ═══ ⑤ 注入（块若在识别期间被楼层重建摧毁 → 就地补建，与原实现等价）═══
    _aiDiv = _gAg._activeAiDiv || _aiDiv;
    if (_aiDiv && _aiDiv._contentWrap) {
        _gAg._streamBuf = '';
        _gAg._streamCodeFenceOpen = false;
        _aiDiv._dirty = false;
        _aiDiv._lastParaEl = null;
        _aiDiv._guideMode = true;
        _aiDiv._guideModeSince = Date.now();  // ★ 保险丝计时起点（agent-loop 渲染端超时兜底解除）
        if (!_gBlock || !_gBlock.isConnected) {
            _gBlock = _mkGuideBlock(_gNoteTextOf());
            _aiDiv._contentWrap.appendChild(_gBlock);
        }
        if (!_gMarker || !_gMarker.isConnected) {
            _gMarker = _mkGuideMarker();
            _aiDiv._contentWrap.appendChild(_gMarker);
        }
        _gMarker.innerHTML = '<span class="msg-flow-icon">\u23f3</span> ' + _qq('ai.guideConfirming', '确认中...');
        _aiDiv._guideMarker = _gMarker;
        scrollToBottom(true);
    }
    // ★ 闸门兜底：agent 层拒收（④ 判定与注入之间楼层收口）→ 绝不挂 pending，按未送达收口
    var _gInjected = false;
    try { _gInjected = _gAg.injectGuide(guideText); } catch (_gie) { _gInjected = false; }
    if (!_gInjected) {
        _closeUndelivered();
        return;
    }
    // ★ AI 交互遥测：中途引导注入成功（引导图片同样喂给了 AI，计入 img）
    try {
        if (typeof _aiVig === 'function') {
            var _gv = { guide: 1 };
            if (capturedImages.length > 0) _gv.img = capturedImages.length;
            _aiVig(_gv);
        }
    } catch (_) { }

    saveQuestData(_gAg, _gFloorNum).catch(function () { });
    updateQueueBtn();
}

// \u2500\u2500 \u6392\u961f\u7cfb\u7edf \u2500\u2500
// ★ _queueFallback / _queuePaused 等已在 panel-state.js 中前向声明
//   Object.defineProperty(window, '_queue', ...) 在 panel-state.js 已定义，此处仅做运行时可覆盖（configurable:true）

function _debounceSaveQueue() {
    if (_queueSaveTimer) clearTimeout(_queueSaveTimer);
    _queueSaveTimer = setTimeout(function () {
        _queueSaveTimer = null;
        saveQuestData().catch(function () { });
    }, 500);
}

// ★ 2026-10-03 排水竞态根治（q401 f1 实锤「点击排队 + 楼层恰完成 → 队列消息凭空消失」）：
//   楼层「逻辑完结」（onDone 置 _floorCompletedCleanly/_streaming=false）与其 finally 收尾排水之间
//   存在数秒窗口（save/rebuild/compress 等 await）。此窗口内点击排队 → 按钮立即排水 shift 队首；
//   随后该 finally 的 `agent._queueBusy=false`（无条件复位）+ 二次排水 → 第二条消息被静默搬进 sendChain
//   ——既不在队列条、也还没开建（要等前一条楼层跑完才轮到；前一条再遇 fatal 才被 requeue 救回）。
//   根治 = 点击类入口（排队按钮 / 暂停恢复）只在链条真空闲时排水；链条忙（本 quest 的 send run
//   仍在执行，含其 finally 收尾）→ 交给 finally 排水接续——一层楼完成恰一次排水，零双排水。
function _queueDrainIdle() {
    try { return !(typeof _sendActive === 'function' && _sendActive(questActiveId)); } catch (_) { return true; }
}

function _triggerQueueSend(_targetQuestId, _srcAgent) {
    // ★ 2026-10-03：quest 切换窗口禁排水——切换期间 questActiveId 已指向目标 quest 而 _activeAgent
    //   尚未换代（switchQuest 内 cardPool.switchTo 等 await 窗口），此时旧 quest 楼层 finally 排水会
    //   经 sendMessage 读到新 questActiveId → 队列消息被发进错误 quest。切换期间一律不排水（消息
    //   留在队列条可见，切换完成后在归属 quest 内由点击/楼层完成接续）。
    if (_switching) return;
    // ★ 2026-10-03 根治（q401 事故·跨 quest 发错目标 + 队列条画错任务）：显式目标 quest（楼层 finally
    //   排水传入运行任务的 qid——可能 ≠ 面板活跃 quest）+ 队列来源 agent。旧实现恒经 sendMessage
    //   （用面板 questActiveId）且无条件 renderQueueStrip → 后台任务排水会把消息发进本面板正在显示的
    //   错误 quest、把别的任务队列画进本面板。缺省（点击类入口）= 面板活跃 quest，行为不变。
    var _tq = (typeof _targetQuestId === 'string' && _targetQuestId) ? _targetQuestId : questActiveId;
    var _aq = _srcAgent || _panelAgent() || null;
    // ★ 排水锁恒按 quest 持有（agent._queueBusy）：旧实现一份面板全局锁，后台楼建楼期间恒 true
    //   → 前台排队按钮的立即排水被其他任务堵住数分钟（锁跟着任务走，不跟面板走）。
    if (_aq && _aq._queueBusy) return;
    var _isHome = (_tq === questActiveId);
    var _canRender = !!(_isHome && _aq && _activeAgent === _aq);
    var _q = (_aq && _aq._queue) ? _aq._queue : _queue;
    if (!_q || _q.length === 0) { if (_canRender) renderQueueStrip(); return; }
    var next = _q.shift();
    if (_canRender) renderQueueStrip();
    // ★ 2026-10-14：出队持久化恒走 meta 合并写（唯一入口 _questMetaPatch）——楼层刚完结时目标楼层已密封，
    //   _saveAgentQuestData 整函数早退（旧「后台精确写回」实际从未落盘）；队列恒显式携目标 quest。
    try {
        if (_aq && typeof _questMetaPatch === 'function') _questMetaPatch(_tq, { queue: _aq._queue || [] });
    } catch (_) { }
    if (_isHome) _debounceSaveQueue();
    // ★ 直通载荷（2026-08-20 定案）：队列消息不经过编辑框——直接构建 intent 发送。
    //   编辑框草稿（文字/图片）永不被触碰/覆盖 → 草稿保护机制整体废除，
    //   自动暂停唯一来源 = 人工点「暂停」按钮。
    if (_aq) _aq._queueBusy = true;
    var _sendOpts = {
        images: (next.images && next.images.length > 0)
            ? next.images.map(function (img) { return { id: img.id, base64: img.base64, dataUrl: img.dataUrl, fileName: img.fileName || '' }; })
            : null,
        tierIndex: (typeof next.selectedTier === 'number') ? next.selectedTier : selectedTier,
        fromQueue: true
    };
    if (_isHome) {
        sendMessage(next.text || '', _sendOpts);
    } else {
        // ★ 显式目标路径：不发进面板活跃 quest（sendMessage 恒用 questActiveId）——直接入链
        _enqueueSend(_tq, _buildSendIntent(_tq, next.text || '', _sendOpts));
    }
}

function renderQueueStrip() {
    $queueStrip.innerHTML = '';
    if (_queue.length === 0) { $queueStrip.style.display = 'none'; return; }
    $queueStrip.style.display = 'block';

    // ── 头部：队列计数 + 暂停/清空 ──
    var header = document.createElement('div');
    header.className = 'queue-header';
    var _i = window._i || function (k, f) { return f; };
    var countEl = document.createElement('span');
    countEl.className = 'queue-header-count';
    countEl.textContent = '📬 ' + _i('ai.queue.header', '队列') + ' (' + _queue.length + '/' + QUEUE_MAX + ')';
    header.appendChild(countEl);

    var spacer = document.createElement('span');
    spacer.style.cssText = 'flex:1';
    header.appendChild(spacer);

    var pauseBtn = document.createElement('button');
    pauseBtn.className = 'queue-header-btn';
    pauseBtn.textContent = _queuePaused ? ('▶ ' + _i('ai.queue.resume', '继续')) : ('⏸ ' + _i('ai.queue.pause', '暂停'));
    pauseBtn.title = _queuePaused ? _qq('ai.queue.resumeTip', '恢复自动发送') : _qq('ai.queue.pauseTip', '暂停自动发送');
    pauseBtn.setAttribute('data-i18n-title', _queuePaused ? 'ai.queue.resumeTip' : 'ai.queue.pauseTip');   // ★ 语言切换自动保鲜（属性随态换键）
    pauseBtn.onclick = function (e) {
        e.stopPropagation();
        if (_queuePaused) {
            // ★ 恢复（2026-08-20 修订）：只清暂停标志 + 立即排水；编辑框草稿原位保留——
            //   队列消息直通发送不触碰编辑框（旧「草稿随行入队」会把未完成文字发出去，已废除）
            _queuePaused = false;
            _queuePausedManual = false;
            renderQueueStrip();
            // ★ 2026-10-03：链条真空门——楼层 finally 收尾期间恢复排水会与前处双排水（详 _queueDrainIdle）
            if (_queue.length > 0 && _queueDrainIdle() && !streaming && !_sending) {
                _triggerQueueSend();
            }
        } else {
            // ★ 人工暂停（2026-08-20）：唯一置 _queuePausedManual 的入口，楼层完结绝不自动恢复
            _queuePaused = true;
            _queuePausedManual = true;
            renderQueueStrip();
        }
    };
    header.appendChild(pauseBtn);

    var clearBtn = document.createElement('button');
    clearBtn.className = 'queue-header-btn';
    clearBtn.textContent = _i('ai.queue.clear', '清空');
    clearBtn.title = _qq('ai.queue.clearTip', '清空所有排队消息');
    clearBtn.setAttribute('data-i18n-title', 'ai.queue.clearTip');   // ★ 语言切换自动保鲜
    clearBtn.onclick = function (e) {
        e.stopPropagation();
        _queue.length = 0;
        renderQueueStrip();
        _debounceSaveQueue();
    };
    header.appendChild(clearBtn);
    $queueStrip.appendChild(header);

    // ── 背包卡片 ──
    for (var i = 0; i < _queue.length; i++) {
        (function (q, idx) {
            var images = q.images || q.pendingImages || [];
            // ★ 2026-08-16: 纯图片背包预览占位（图片本身有 📷N 徽章，文本为空时不再空白）
            var preview = q.text
                ? (q.text.slice(0, 80) + (q.text.length > 80 ? '...' : ''))
                : _i('ai.queue.imageOnly', '（仅图片）');
            // ★ 三键档位（2026-09-16）：徽章恒显示三键数（1/2/3），旧存量 1..6 自动换算
            // ★ BYOK（2026-09-17）：按排队按钮那一刻的通道快照 q.byok=true → 徽章显 'Z'
            //   （与 selectedTier 同为入队快照，语义一致）；旧存量队列项无该字段 → 照旧 A 档位（零迁移）
            var tierLabel = q.byok
                ? 'Z'
                : ((typeof q.selectedTier === 'number') ? ('A' + ((typeof _tierUiOf === 'function') ? _tierUiOf(q.selectedTier) : q.selectedTier)) : '');

            var card = document.createElement('div');
            card.className = 'bk-card';

            // ── 行1：等级徽章 + 文本预览 + 图片计数 ──
            var row1 = document.createElement('div');
            row1.className = 'bk-row1';
            if (tierLabel) {
                var tierBadge = document.createElement('span');
                tierBadge.className = 'bk-tier';
                tierBadge.textContent = tierLabel;
                row1.appendChild(tierBadge);
            }
            var textSpan = document.createElement('span');
            textSpan.className = 'bk-text';
            textSpan.textContent = preview;
            row1.appendChild(textSpan);
            if (images.length > 0) {
                var imgCount = document.createElement('span');
                imgCount.className = 'bk-img-count';
                imgCount.textContent = '📷' + images.length;
                row1.appendChild(imgCount);
            }
            card.appendChild(row1);

            // ── 行2：图片缩略图（背包专有图片集）──
            if (images.length > 0) {
                var row2 = document.createElement('div');
                row2.className = 'bk-row2';
                for (var imi = 0; imi < images.length; imi++) {
                    var thumb = document.createElement('img');
                    thumb.className = 'bk-thumb';
                    thumb.src = images[imi].dataUrl || '';
                    thumb.title = _qq('ai.queue.imageN', '图片 #{0}', { 0: (images[imi].id || (imi + 1)) });
                    row2.appendChild(thumb);
                }
                card.appendChild(row2);
            }

            // ── 点击展开编辑 ──
            card.title = (typeof _i === 'function') ? _i('ai.queue.editTitle', '点击编辑或删除') : '点击编辑或删除';
            card.onclick = function () {
                if (card.classList.contains('bk-expanded')) return;
                card.classList.add('bk-expanded');
                var _i2 = window._i || function (k, f) { return f; };
                // ★ 快照原始文本，取消时还原
                var originalText = q.text;
                // 保留 row1/row2，追加编辑区
                var editArea = document.createElement('div');
                editArea.className = 'bk-edit';
                var ta = document.createElement('textarea');
                ta.className = 'bk-ta';
                ta.value = q.text;
                ta.spellcheck = false;
                ta.setAttribute('spellcheck', 'false');
                ta.setAttribute('autocomplete', 'off');
                ta.setAttribute('autocorrect', 'off');
                ta.setAttribute('autocapitalize', 'off');
                // ★ 逐字 ctrl+z 回退
                if (window.qqqCharUndo && typeof window.qqqCharUndo.attach === 'function') {
                    window.qqqCharUndo.attach(ta);
                }
                // ★ 自动扩展（与主编辑框同原理）
                var _taLineH = 0;
                var _taMaxH = 222;
                function _taAutoResize() {
                    if (!_taLineH) _taLineH = parseFloat(getComputedStyle(ta).lineHeight) || 20;
                    if (!ta.value) { ta.style.height = ''; ta.style.overflowY = 'hidden'; return; }
                    ta.style.height = 'auto';
                    var sh = ta.scrollHeight;
                    var newH = sh + _taLineH;
                    if (newH >= _taMaxH) { ta.style.height = _taMaxH + 'px'; ta.style.overflowY = 'auto'; }
                    else { ta.style.height = newH + 'px'; ta.style.overflowY = 'hidden'; }
                }
                ta.addEventListener('input', function () {
                    _taAutoResize();
                    // ★ 实时回写：确保切换 quest 时编辑不丢
                    q.text = ta.value;
                });
                // ★ 失焦也回写一次（兜底）
                ta.addEventListener('blur', function () {
                    q.text = ta.value;
                    _debounceSaveQueue();
                });
                setTimeout(_taAutoResize, 0);
                editArea.appendChild(ta);
                var actions = document.createElement('div');
                actions.className = 'bk-actions';

                var modBtn = document.createElement('button');
                modBtn.textContent = _i2('ai.queue.save', '保存');
                modBtn.onclick = function (e) {
                    e.stopPropagation();
                    q.text = ta.value;
                    renderQueueStrip();
                    _debounceSaveQueue();
                };
                var cancelBtn = document.createElement('button');
                cancelBtn.textContent = _i2('ai.queue.cancel', '取消');
                cancelBtn.onclick = function (e) {
                    e.stopPropagation();
                    q.text = originalText;
                    renderQueueStrip();
                };
                var delBtn = document.createElement('button');
                delBtn.textContent = _i2('ai.queue.delete', '删除');
                delBtn.onclick = function (e) {
                    e.stopPropagation();
                    _queue.splice(idx, 1);
                    renderQueueStrip();
                    _debounceSaveQueue();
                };
                actions.appendChild(modBtn);
                actions.appendChild(cancelBtn);
                actions.appendChild(delBtn);
                editArea.appendChild(actions);
                card.appendChild(editArea);
            };
            $queueStrip.appendChild(card);
        })(_queue[i], i);
    }
}

$queueBtn.onclick = function () {
    if (_switching) return;
    // ★ 2026-09-30：粘贴/拖放处理中拦下（图尚未入条，此刻入队会漏图——与发送入口同规）
    if (_pasteInFlight > 0) { _limitQoast('paste-busy'); return; }
    if (!_activeAgent) {
        var _noAgentMsg = (typeof _i === 'function') ? _i('ai.error.noActiveAgent', '请先发送一条消息创建对话') : '请先发送一条消息创建对话';
        try { if (window.parent && window.parent.qqqideQoast) window.parent.qqqideQoast.show(_noAgentMsg, { type: 'warning', duration: 4000 }); } catch (_) { }
        return;
    }
    if (_queue.length >= QUEUE_MAX) {
        var _fullMsg = (typeof _i === 'function') ? _i('ai.queue.full', '队列限宽3，请等待上一条消息发出。') : '队列限宽3，请等待上一条消息发出。';
        try { if (window.parent && window.parent.qqqideQoast) window.parent.qqqideQoast.show(_fullMsg, { type: 'warning', duration: 4000 }); } catch (_) { }
        return;
    }
    var text = getInputText().trim();
    // ★ 2026-08-16: 纯图片也可排队（sendMessage 允许纯图片发送，与发送语义对齐）
    if (!text && pendingImages.length === 0) return;
    // ★ 背包：冻结当前全部键入状态
    // ★ BYOK 快照（2026-09-17）：捕获按排队按钮这一刻的实际通道（判定式与 panel-pipeline
    //   _tierLabelOf 同源；BYOK 无静默回退，isActive 判定即实际）→ 徽章显 'Z'
    var _byokQueued = false;
    try { _byokQueued = !!(window.qqqByok && window.qqqByok.isActive && window.qqqByok.isActive()); } catch (_) { }
    var backpack = {
        id: 'bk_' + Date.now(),
        text: text,
        images: pendingImages.length > 0 ? pendingImages.map(function (img) { return { id: img.id, base64: img.base64, dataUrl: img.dataUrl }; }) : [],
        selectedTier: selectedTier,
        byok: _byokQueued,
        ts: Date.now()
    };
    _queue.push(backpack);
    renderQueueStrip();
    $input.value = '';
    $input._resetUndo();
    pendingImages = [];
    renderImageStrip();
    $input.focus();
    // ★ 已收编进队列 ≠ 草稿：两条草稿通道同批归零，否则重启会把队列消息又抓回编辑框（与队列条重影）
    if (typeof _clearDraftTextNow === 'function') { try { _clearDraftTextNow(questActiveId); } catch (_) { } }
    if (typeof _clearDraftSnapshotNow === 'function') _clearDraftSnapshotNow(questActiveId);
    _debounceSaveQueue();
    // ★ 空闲时立即触发：若当前无发送/无流式/未暂停，直接排水
    //   （2026-08-20：入队后草稿已被本按钮收编清空 → 若此前因草稿自动暂停，立即恢复排水；人工暂停不动）
    // ★ 2026-09-06: fatal 态不立即排水——agent 卡在网络中断红框，立即排水必被 fatal 闸门拦截
    //   （旧实现 shift 出队后被吞 → 消息消失实锤）；消息待命队列，点红框「继续任务」恢复完成后自动续发
    // ★ 2026-10-03: 加链条真空门（竞态根治详 _queueDrainIdle）——楼层 onDone 与 finally 排水之间的
    //   数秒窗口内点击，绝不再抢排水（否则 finally 二次排水把刚入队的消息静默搬进链条、队列条立空，
    //   消息既未发出也无任何可见形态）。链条忙 → 本条留在队列条可见，由 finally 收尾排水按序接续。
    if (_queueDrainIdle() && !_sending && !streaming && (!_activeAgent || _activeAgent._stopState !== 'fatal')) {
        if (_queuePaused && !_queuePausedManual) _queuePaused = false;
        if (!_queuePaused) _triggerQueueSend();
    }
};

// ═══ qh 滚动条 — AI 面板聊天区（按标准文档接入）═══
(function () {
    var host = document.getElementById('messages-wrap');
    var el = document.getElementById('messages');
    if (!host || !el) return;

    // ★ 冒泡粒子动画（焦点水箱）
    var _bubbleStyle = document.createElement('style');
    _bubbleStyle.textContent =
        '@keyframes qh-bubble-rise { 0%{transform:translateY(0);opacity:0.8} 80%{opacity:0.3} 100%{transform:translateY(-100vh);opacity:0} }' +
        '.qh-bubble-dot { position:absolute; border-radius:50%; pointer-events:none; ' +
        'animation:qh-bubble-rise linear infinite; }';
    document.head.appendChild(_bubbleStyle);

    function _qhColors() {
        var dk = document.documentElement.getAttribute('data-theme') === 'dark';
        var focused = document.body.classList.contains('panel-focused');
        return {
            // 滑块色：始终 q3 标准色
            c: dk ? 'rgba(255,255,255,0.6)' : 'rgba(0,0,0,0.6)',
            // 水箱：A 配色（灰黄橄榄）— 上浅下深；非焦点=透明
            trackBg: focused
                ? (dk
                    ? 'linear-gradient(to bottom, rgba(95,105,45,0.12), rgba(145,155,80,0.45))'
                    : 'linear-gradient(to bottom, rgba(75,85,30,0.15), rgba(115,125,60,0.5))')
                : 'transparent',
            // 粒子：白主题=干草黄，黑主题=暖灰绿
            bubbleC: dk ? 'rgba(180,190,80,0.8)' : '#ffffff'
        };
    }

    // ★ 容器 — 包裹 track+thumb，hover 挂在容器上保证永不闪烁
    // 关键：sync() 频繁移 thumb，只有容器不动的 mouseenter/leave 才可靠
    var wrapper = document.createElement('div');
    wrapper.style.cssText = 'position:absolute; right:-1px; top:0; bottom:0; width:12px; z-index:50;';

    // 滑轨（水箱）— wrapper 子元素
    var track = document.createElement('div');
    var co0 = _qhColors();
    track.style.cssText = 'position:absolute; right:0; top:0; bottom:0; width:9px; ' +
        'background:' + co0.trackBg + '; overflow:hidden;';

    // ★ 冒泡粒子：18 个小圆点，随机大小/位置/速度，从下往上冒
    // A 配色（灰黄橄榄）上浅下深：trackBg = 白 rgba(75,85,30,0.15)→(115,125,60,0.5) / 黑 rgba(95,105,45,0.12)→(145,155,80,0.45)  bubbleC = 白 rgba(160,170,70,0.7) / 黑 rgba(180,190,80,0.8)
    var _bubbles = [];
    for (var bi = 0; bi < 18; bi++) {
        var dot = document.createElement('div');
        dot.className = 'qh-bubble-dot';
        var size = 1.5 + Math.random() * 3.5;  // 1.5~5px
        var left = 0.5 + Math.random() * 6.5;  // 0.5~7px（9px 宽轨道内）
        var dur = 2 + Math.random() * 4.5;     // 2~6.5s 一个周期
        var delay = Math.random() * 6;          // 0~6s 初相位
        var op = 0.45 + Math.random() * 0.55;  // 0.45~1.0 随机不透明
        dot.style.cssText =
            'width:' + size + 'px; height:' + size + 'px; ' +
            'left:' + left + 'px; bottom:0; ' +
            'background:' + _qhColors().bubbleC + '; opacity:' + op.toFixed(2) + '; ' +
            'animation-duration:' + dur + 's; ' +
            'animation-delay:' + delay + 's; ' +
            'display:none;';
        track.appendChild(dot);
        _bubbles.push(dot);
    }
    function _setBubbles(on) {
        for (var i = 0; i < _bubbles.length; i++) {
            _bubbles[i].style.display = on ? '' : 'none';
            if (on) {
                // 随机微调再次触发动画（改变 animation-delay 立即生效）
                _bubbles[i].style.animationDelay = (Math.random() * 5) + 's';
            }
        }
    }
    // 初始状态
    if (document.body.classList.contains('panel-focused')) _setBubbles(true);

    // 滑块（独立渲染，贴合水箱左侧，与水箱零交合）— wrapper 子元素
    var thumb = document.createElement('div');
    var co = _qhColors();
    thumb.style.cssText = 'position:absolute; right:9px; width:2px; min-height:24px; border-radius:0; z-index:2; ' +
        'display:none; background:' + co.c + '; cursor:pointer; ' +
        'transition: width 0.1s ease, right 0.1s ease, background 0.1s ease;';

    // hover 展开/收缩 — 挂在 wrapper 上，容器永不动，sync() 再频繁也不触发 mouseleave
    function _expandThumb() {
        thumb.style.width = '10px'; thumb.style.right = '0px';
        thumb.style.background = _qhColors().c;
    }
    function _shrinkThumb() {
        thumb.style.width = '2px'; thumb.style.right = '9px';
        thumb.style.background = _qhColors().c;
    }
    var _thumbDragging = false;   // ★ F107: 拖拽期间保持粗态，光标移出滑轨 x 范围也不收缩
    wrapper.addEventListener('mouseenter', _expandThumb);
    wrapper.addEventListener('mouseleave', function () { if (!_thumbDragging) _shrinkThumb(); });

    // 同步
    function sync() {
        var sh = el.scrollHeight, ch = el.clientHeight;
        if (sh <= ch) { thumb.style.display = 'none'; return; }
        thumb.style.display = '';
        var thumbH = Math.max(24, (ch / sh) * ch);
        var maxTop = ch - thumbH;
        thumb.style.height = thumbH + 'px';
        thumb.style.top = ((el.scrollTop / (sh - ch)) * maxTop) + 'px';
    }
    el.addEventListener('scroll', sync);

    // 滑轨点击跳转
    track.addEventListener('mousedown', function (e) {
        if (e.target === thumb || e.button !== 0) return;
        var sh = el.scrollHeight, ch = el.clientHeight;
        if (sh <= ch) return;
        var ratio = (e.clientY - track.getBoundingClientRect().top) / ch;
        el.scrollTop = Math.max(0, Math.min(sh - ch, Math.round(ratio * (sh - ch))));
        e.preventDefault();
    });

    // 拖拽
    var dragging = false, dragY = 0, dragS = 0;
    thumb.addEventListener('mousedown', function (e) {
        if (e.button !== 0) return;
        dragging = true; dragY = e.clientY; dragS = el.scrollTop;
        _thumbDragging = true; _expandThumb();   // ★ F107: 抓住即粗，左键松开前永不变细
        e.preventDefault(); e.stopPropagation();
    });
    document.addEventListener('mousemove', function (e) {
        if (!dragging) return;
        var sh = el.scrollHeight, ch = el.clientHeight;
        if (sh <= ch) return;
        var thumbH = Math.max(24, (ch / sh) * ch);
        var ratio = (e.clientY - dragY) / (ch - thumbH);
        el.scrollTop = Math.max(0, Math.min(sh - ch, dragS + ratio * (sh - ch)));
    });
    document.addEventListener('mouseup', function (e) {
        if (!dragging) return;
        dragging = false; _thumbDragging = false;
        // 松开：光标仍落在滑轨上 → 保持粗态（:hover 等价）；已离开 → 收缩
        var at = (e && e.clientX != null) ? document.elementFromPoint(e.clientX, e.clientY) : null;
        if (at && wrapper.contains(at)) _expandThumb(); else _shrinkThumb();
    });

    // 初始 + 内容变化 + 容器尺寸变化（编辑框增高/变窄→messages 缩/涨→重算）
    setTimeout(sync, 50);
    var obs = new MutationObserver(function () { setTimeout(sync, 30); });
    obs.observe(el, { childList: true, subtree: true });
    if (typeof ResizeObserver !== 'undefined') {
        var resizeObs = new ResizeObserver(function () { sync(); });
        resizeObs.observe(el);
    }

    // 主题切换 → 立即刷滑块色 + 滑轨底色 + 粒子色
    var themeObs = new MutationObserver(function () {
        var co2 = _qhColors();
        thumb.style.background = co2.c;
        for (var i = 0; i < _bubbles.length; i++) {
            _bubbles[i].style.background = co2.bubbleC;
        }
        // trackBg 复用 _updateBubbles 的统一判定（panel-focused + 非编辑态）
        _updateBubbles();
    });
    themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    // ★ 是否在编辑框内（键入法/编辑时 12qw 键不响应滚动 → 水箱粒子隐藏）
    function _isEditingFocus() {
        var ae = document.activeElement;
        if (!ae) return false;
        return ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable;
    }
    function _trackBg(on) {
        if (!on) return 'transparent';
        var dk = document.documentElement.getAttribute('data-theme') === 'dark';
        return dk
            ? 'linear-gradient(to bottom, rgba(95,105,45,0.12), rgba(145,155,80,0.45))'
            : 'linear-gradient(to bottom, rgba(75,85,30,0.15), rgba(115,125,60,0.5))';
    }
    function _updateBubbles() {
        var on = document.body.classList.contains('panel-focused') && !_isEditingFocus();
        track.style.background = _trackBg(on);
        _setBubbles(on);
    }

    // 焦点切换 → 水箱显隐 + 粒子显隐
    var focusObs = new MutationObserver(_updateBubbles);
    focusObs.observe(document.body, { attributes: true, attributeFilter: ['class'] });

    // 编辑框焦点进出 → 水箱粒子联动（12qw 键不可用时不显示）
    document.addEventListener('focusin', _updateBubbles);
    document.addEventListener('focusout', _updateBubbles);

    // 初始焦点状态
    if (document.body.classList.contains('panel-focused') && !_isEditingFocus()) _setBubbles(true);

    wrapper.appendChild(track);
    wrapper.appendChild(thumb);
    host.appendChild(wrapper);
})();