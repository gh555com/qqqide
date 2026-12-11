// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// schedule.ts — 到期日程（把「时间」从进程里搬出去）
//
// 铁律（改这里先读）：
//   ① 时间不许住在进程里——「等 N 分钟 / 等几小时再做」= 登记一条日程 + 进程立刻结束。
//      禁 sleep 脚本：它既占着楼层（实测 12~33 分钟什么也不产出），又会骗过失速看门狗
//      （进程活着、CPU 在动，只是没干活），窗口一关还整段丢失。
//   ② 到期只提醒，不自动执行——本模块永不 spawn 任何东西。无人值守执行是另一类风险，
//      没开就是没开（模型/用户都不该以为「到点它会自己动手」）。
//   ③ 唯一存储入口 = StateStore（ns 'qqqide' / key 'schedule'）——与全局库同一套原子写 + fsync；
//      禁另起 json 文件（绕开落盘保证与持久化六入口）。
//   ④ 提醒必须真到人手里：一条窗口都没接收时不标记「已提醒」，15s 后重试。
//      「登记了、到点了、没人看见」比没有更坏——人以为会有提醒。
// ============================================================================

import { ipcMain, BrowserWindow } from 'electron';

export interface ScheduleItem {
    id: string;
    atMs: number;
    title: string;
    note: string;
    questId: string;
    projectRoot: string;
    createdMs: number;
    firedMs: number;
    doneMs: number;
}

interface StoreLike {
    get(ns: string, key: string): Promise<any>;
    set(ns: string, key: string, v: any): any;
}

const NS = 'qqqide';
const KEY = 'schedule';
const MAX_ITEMS = 200;                        // 上限（超出按创建时间丢最旧）
const KEEP_DONE_MS = 7 * 24 * 3600 * 1000;    // 已完成条目保留 7 天
const HORIZON_MS = 400 * 24 * 3600 * 1000;    // 最远 400 天（再远大概率是算错了）
const RETRY_MS = 15000;                       // 没有窗口可接收时的重试间隔

let _store: StoreLike | null = null;
let _items: ScheduleItem[] = [];
let _loaded = false;
let _timer: any = null;

function _num(v: any, dflt: number): number {
    const n = Number(v);
    return isFinite(n) && n > 0 ? n : dflt;
}

function _norm(raw: any): ScheduleItem[] {
    const arr = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.items) ? raw.items : []);
    const out: ScheduleItem[] = [];
    for (const r of arr) {
        if (!r || typeof r !== 'object') { continue; }
        const atMs = _num(r.atMs, 0);
        const title = String(r.title || '').trim();
        if (!atMs || !title) { continue; }
        out.push({
            id: String(r.id || ('s' + atMs.toString(36) + Math.random().toString(36).slice(2, 6))),
            atMs,
            title: title.slice(0, 200),
            note: String(r.note || '').slice(0, 2000),
            questId: String(r.questId || r.quest_id || ''),
            projectRoot: String(r.projectRoot || r.project_root || ''),
            createdMs: _num(r.createdMs, atMs),
            firedMs: _num(r.firedMs, 0),
            doneMs: _num(r.doneMs, 0),
        });
    }
    return out;
}

async function _ensureLoaded(): Promise<void> {
    if (_loaded) { return; }
    _loaded = true;
    if (!_store) { _items = []; return; }
    try { _items = _norm(await _store.get(NS, KEY)); } catch { _items = []; }
}

async function _write(): Promise<void> {
    if (!_store) { return; }
    try { await _store.set(NS, KEY, _items); } catch { /* 落盘失败不阻断提醒链路 */ }
}

function _prune(): void {
    const now = Date.now();
    _items = _items.filter((it) => !(it.doneMs && now - it.doneMs > KEEP_DONE_MS));
    if (_items.length <= MAX_ITEMS) { return; }
    const keep = _items.slice().sort((a, b) => b.createdMs - a.createdMs).slice(0, MAX_ITEMS);
    const ids = new Set(keep.map((k) => k.id));
    _items = _items.filter((it) => ids.has(it.id));
}

function _pad(n: number): string { return (n < 10 ? '0' : '') + n; }

function _local(ms: number): string {
    const d = new Date(ms);
    return d.getFullYear() + '-' + _pad(d.getMonth() + 1) + '-' + _pad(d.getDate())
        + ' ' + _pad(d.getHours()) + ':' + _pad(d.getMinutes()) + ':' + _pad(d.getSeconds());
}

/** 解析「什么时候到期」：+90s / +10m / +2h / +1d / 纯秒数 / 毫秒 / "2026-12-11 12:13" / ISO。 */
function _parseWhen(v: any): number {
    const now = Date.now();
    if (typeof v === 'number' && isFinite(v) && v > 0) {
        return v < 1e12 ? now + Math.round(v * 1000) : Math.round(v);   // <1e12 视为秒
    }
    const s = String(v == null ? '' : v).trim();
    if (!s) { return 0; }
    const rel = /^\+?\s*(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds|秒|m|min|mins|minute|minutes|分|分钟|h|hr|hrs|hour|hours|小时|时|d|day|days|天|日)$/i.exec(s);
    if (rel) {
        const n = parseFloat(rel[1]);
        const u = rel[2].toLowerCase();
        let mul = 1000;
        if (/^(m|min|mins|minute|minutes|分|分钟)$/.test(u)) { mul = 60000; }
        else if (/^(h|hr|hrs|hour|hours|小时|时)$/.test(u)) { mul = 3600000; }
        else if (/^(d|day|days|天|日)$/.test(u)) { mul = 86400000; }
        return now + Math.round(n * mul);
    }
    if (/^\d+$/.test(s)) {
        const n = Number(s);
        return n > 1e12 ? n : now + n * 1000;
    }
    const t = Date.parse(s.replace(' ', 'T'));
    return (isFinite(t) && t > 0) ? t : 0;
}

function _pub(it: ScheduleItem): any {
    return {
        id: it.id, atMs: it.atMs, at: new Date(it.atMs).toISOString(), local: _local(it.atMs),
        title: it.title, note: it.note, questId: it.questId, projectRoot: it.projectRoot,
        createdMs: it.createdMs, fired: !!it.firedMs, done: !!it.doneMs,
    };
}

function _broadcast(list: ScheduleItem[]): boolean {
    const payload = list.map(_pub);
    let receivers = 0;
    for (const w of BrowserWindow.getAllWindows()) {
        if (!w || w.isDestroyed()) { continue; }
        try { w.webContents.send('qqqide:schedule:due', payload); receivers++; } catch { /* 单窗失败不影响其他窗 */ }
    }
    return receivers > 0;
}

/** 触发所有到期条目。返回 'none'（没有到期的）/ 'delivered' / 'nobody'（没有窗口接收） */
async function _fireDue(): Promise<'none' | 'delivered' | 'nobody'> {
    const now = Date.now();
    const due = _items.filter((it) => !it.firedMs && !it.doneMs && it.atMs <= now);
    if (!due.length) { return 'none'; }
    if (!_broadcast(due)) { return 'nobody'; }
    for (const it of due) { it.firedMs = now; }
    await _write();
    return 'delivered';
}

/** 只为「最近的一条未来到期」装一个一次性定时器；没有未来条目就不留常驻轮询。 */
function _arm(): void {
    if (_timer) { clearTimeout(_timer); _timer = null; }
    const now = Date.now();
    let next = 0;
    for (const it of _items) {
        if (it.firedMs || it.doneMs || it.atMs <= now) { continue; }
        if (!next || it.atMs < next) { next = it.atMs; }
    }
    if (!next) { return; }
    const delay = Math.min(Math.max(next - now + 50, 200), 60000);
    _timer = setTimeout(() => { _tick(); }, delay);
    try { if (_timer && typeof _timer.unref === 'function') { _timer.unref(); } } catch { /* ignore */ }
}

async function _tick(): Promise<void> {
    if (_timer) { clearTimeout(_timer); _timer = null; }
    let r: 'none' | 'delivered' | 'nobody' = 'none';
    try { r = await _fireDue(); } catch { r = 'none'; }
    if (r === 'nobody') {
        _timer = setTimeout(() => { _tick(); }, RETRY_MS);
        try { if (_timer && typeof _timer.unref === 'function') { _timer.unref(); } } catch { /* ignore */ }
        return;
    }
    _arm();
}

function _newId(): string {
    return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

async function _opAdd(o: any): Promise<any> {
    const atMs = _parseWhen(o.when != null ? o.when : (o.at != null ? o.at : o.atMs));
    if (!atMs) { return { ok: false, error: 'when is required ("+90s" / "+10m" / "+2h" / "2026-12-11 12:13" / ISO)' }; }
    const now = Date.now();
    if (atMs > now + HORIZON_MS) { return { ok: false, error: 'too far in the future (max 400d)' }; }
    const title = String(o.title || o.text || '').trim().slice(0, 200);
    if (!title) { return { ok: false, error: 'title is required' }; }
    const it: ScheduleItem = {
        id: _newId(), atMs, title,
        note: String(o.note || '').slice(0, 2000),
        questId: String(o.questId || o.quest_id || ''),
        projectRoot: String(o.projectRoot || o.project_root || ''),
        createdMs: now, firedMs: 0, doneMs: 0,
    };
    _items.push(it);
    _prune();
    await _write();
    _arm();
    return { ok: true, item: _pub(it) };
}

async function _opCancel(o: any): Promise<any> {
    const id = String(o.id || o.schedule_id || '').trim();
    if (!id) { return { ok: false, error: 'id is required' }; }
    const it = _items.find((x) => x.id === id);
    if (!it) { return { ok: false, error: 'not found: ' + id }; }
    if (it.doneMs) { return { ok: true, item: _pub(it), already: 'done' }; }
    it.doneMs = Date.now();
    await _write();
    _arm();
    return { ok: true, item: _pub(it) };
}

function _opList(o: any): any {
    const pr = String(o.projectRoot || o.project_root || '');
    const includeDone = o.include_done === true || o.includeDone === true;
    let list = _items.slice();
    if (pr) { list = list.filter((it) => !it.projectRoot || it.projectRoot === pr); }
    if (!includeDone) { list = list.filter((it) => !it.doneMs); }
    list.sort((a, b) => a.atMs - b.atMs);
    return { ok: true, items: list.map(_pub) };
}

/** 注册 IPC 唯一入口（qqqide:schedule:op）。main.ts 在拿得到 stateStore 时调用一次。 */
export function registerScheduleIpc(store: StoreLike): void {
    _store = store || null;
    ipcMain.handle('qqqide:schedule:op', async (_e, req: any) => {
        try {
            const o = req || {};
            await _ensureLoaded();
            const op = String(o.op || 'list');
            if (op === 'add') { return await _opAdd(o); }
            if (op === 'cancel') { return await _opCancel(o); }
            if (op === 'list') { return _opList(o); }
            return { ok: false, error: 'unknown op: ' + op };
        } catch (e: any) {
            return { ok: false, error: String((e && e.message) || e) };
        }
    });
}

/** 启动时装载 + 首扫（延后 3s：先让主窗口建出来，否则「已到期」会推给空窗户）。 */
export function startScheduleMachine(store: StoreLike): void {
    if (store) { _store = store; }
    if (!_store) { return; }
    _ensureLoaded().then(() => {
        setTimeout(() => { _tick().catch(() => { /* 提醒失败不影响任何业务 */ }); }, 3000);
    }).catch(() => { /* 读不到 = 没有日程 */ });
}
