// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// cap-matrix.ts — 能力矩阵（这台机器到底能干什么）+ 毒名单（哪些命令在这台机器上会挂）
//
// 为什么需要这一层（第一性原理，改这里先读）：
//   「某条命令会不会挂死」在外部不可判定（停机问题）——所以执行层永不预测，只做两件事：
//     ① 测量：这台机器上哪些解释器/工具真的能跑（探活一次，落盘，注入模型）；
//     ② 记账：哪条命令在这台机器上真的挂过（毒名单，跨会话，带衰减）。
//   模型会失忆（换 house 就归零），执行层不能失忆 —— 环境事实必须住在磁盘上。
//
// 设计边界（禁越界）：
//   · 本模块零 I/O 副作用（存储路径由 initCapMatrix 注入）→ 可被单测完整覆盖；
//   · 探测动作由调用方注入 runner（qz-spawn 提供执行器）→ 不形成循环依赖；
//   · 毒名单只「收紧截止时间 + 附 hint」，永不拒绝执行 —— 拒绝等于替用户预测，
//     而预测是错的（同一条命令在换掉损坏插件后就能跑）。
//   · 唯一例外：探活已证明「这个解释器本机根本起不来」→ 直接短路并给替代写法。
//     这不是预测，是测量结果。
// ============================================================================

import * as fs from 'fs';
import * as path from 'path';

// 画像口径变了就 +1：旧画像自动失效重探（不需要人手动删 cap-profile.json，也不留 24h 错结论信任期）。
// v4（2026-12-11）：探活对象改为「过解析阶梯后的二进制」（内嵌优先），v3 的裸命令名结论一律作废。
export const CAP_SCHEMA = 4;
/** 探活单项硬上限：超过 = 这个程序在这台机器上不可用（不是慢，是坏） */
export const PROBE_HARD_MS = 3000;
/** 毒名单条目寿命（过期自带衰减：系统升级/装补丁会改变事实） */
export const POISON_TTL_MS = 7 * 24 * 3600 * 1000;
/** 画像信任期：超过即视为旧结论（探活失败可能是瞬时资源紧张，不能当一辈子事实） */
export const PROFILE_TRUST_MS = 24 * 3600 * 1000;
/** 毒名单命中后的收紧截止时间 */
export const POISON_DEADLINE_MS = 10_000;
const POISON_MAX = 200;

export interface CapItem {
  ok: boolean;
  ms: number;
  /** spawn = 真跑过；stat = 只查存在性；cached = 直接采用注入值 */
  via: 'spawn' | 'stat' | 'cached';
  detail?: string;
}

export interface CapProfile {
  v: number;
  stamp: number;
  platform: string;
  arch: string;
  osRelease: string;
  appVersion: string;
  items: Record<string, CapItem>;
}

export interface PoisonRec {
  /** 指纹（平台 + 命令 + 参数） */
  fp: string;
  cmd: string;
  argsKey: string;
  fails: number;
  first: number;
  last: number;
  maxMs: number;
  note: string;
}

export type ProbeRunner = (
  cmd: string,
  args: string[],
  timeoutMs: number,
) => Promise<{ ok: boolean; ms: number; detail?: string }>;

interface ProbeDef {
  key: string;
  cmd: string;
  args: string[];
  /** stat 型探测：只查这些候选路径是否存在（不 spawn，零进程开销） */
  statPaths?: string[];
  /** 该探测的回答「能」时，给模型的一句话（禁写模型/供应商字眼） */
  hintWhenBroken: string;
}

// ── 探活表（三平台同一张表；不存在的项在对应平台自动跳过）────────────────
// 只探「行为不可假设」的东西。python/node 这类「存在性即可判定」的走 stat，不起进程。
const PROBE_TABLE: ProbeDef[] = [
  {
    key: 'powershell',
    cmd: 'powershell',
    args: ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'],
    hintWhenBroken: 'PowerShell 在本机起不来/不退（探活超时）→ 改用 `cmd /c`、`python -c` 或内置工具；禁再发 powershell 命令',
  },
  {
    key: 'pwsh',
    cmd: 'pwsh',
    args: ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'],
    hintWhenBroken: 'pwsh 不可用',
  },
  {
    key: 'cmd',
    cmd: process.platform === 'win32' ? 'cmd' : 'sh',
    args: process.platform === 'win32' ? ['/c', 'exit', '0'] : ['-c', 'exit 0'],
    hintWhenBroken: '系统 shell 不可用（严重：几乎所有命令都会失效）',
  },
  {
    key: 'wmic',
    cmd: 'wmic',
    args: ['os', 'get', 'Caption', '/value'],
    hintWhenBroken: 'wmic 不可用 → 进程/服务信息改用 tasklist 或内置通道',
  },
  {
    key: 'tasklist',
    cmd: 'tasklist',
    args: ['/nh', '/fi', 'PID eq 0'],
    hintWhenBroken: 'tasklist 不可用 → 进程枚举改用内置通道',
  },
  {
    key: 'curl',
    cmd: 'curl',
    args: ['--version'],
    hintWhenBroken: '本机没有 curl（Win7 与旧系统出厂不带）→ 下载一律走内置下载通道（bridge.download），禁再 spawn curl',
  },
  {
    key: 'tar',
    cmd: 'tar',
    args: ['--version'],
    hintWhenBroken: '本机没有 tar → 归档处理请走内置解包器（不依赖外部程序）',
  },
  {
    key: 'git',
    cmd: 'git',
    args: ['--version'],
    hintWhenBroken: '本机没有 git → 版本历史请用内置 timeline',
  },
  {
    key: 'node',
    cmd: 'node',
    args: ['-e', '0'],
    statPaths: [path.join(process.cwd(), 'engines', 'node', process.platform === 'win32' ? 'node.exe' : 'node')],
    hintWhenBroken: 'node 不在 PATH（引擎路径仍然可用）',
  },
];

/** 解释器名归一（powershell.exe / PowerShell → powershell） */
export function normInterp(cmd: string): string {
  const b = String(cmd || '').replace(/\\/g, '/').split('/').pop() || '';
  return b.toLowerCase().replace(/\.exe$/, '');
}

/** 解释器级判定：探活已证明坏的，直接短路。
 *  返回 null = 无证据，照常执行（不确定就不拦）。 */
export function interpreterVerdict(
  profile: CapProfile | null,
  cmd: string,
): { broken: boolean; hint: string } | null {
  if (!profile) { return null; }
  const key = normInterp(cmd);
  const it = profile.items[key];
  if (!it) { return null; }
  // 只对「真跑过且失败」的项短路；stat 型失败（例如 node 不在 PATH）不拦——
  // node 可能由引擎绝对路径解析成功，拦了就是误伤。
  if (it.via !== 'spawn' || it.ok) { return null; }
  const def = PROBE_TABLE.find((d) => d.key === key);
  return { broken: true, hint: def ? def.hintWhenBroken : (key + ' 在本机不可用') };
}

// ── 状态（initCapMatrix 注入路径）──────────────────────────────────────────
let _dataDir = '';
let _profile: CapProfile | null = null;
let _poison: Record<string, PoisonRec> = {};
let _loaded = false;

export function initCapMatrix(opts: { dataDir: string }): void {
  _dataDir = opts.dataDir || '';
  _loaded = false;
  _profile = null;
  _poison = {};
}

function _profilePath(): string {
  return _dataDir ? path.join(_dataDir, 'cap-profile.json') : '';
}
function _poisonPath(): string {
  return _dataDir ? path.join(_dataDir, 'cmd-guard.json') : '';
}

function _osKey(): string {
  // 探活结论与「系统 + 应用版本」强耦合：系统打补丁或应用升级 → 旧结论作废重探
  return process.platform + '|' + process.arch + '|' + String(osRelease());
}

function osRelease(): string {
  try { return require('os').release(); } catch { return ''; }
}

function _readJson<T>(p: string): T | null {
  try {
    if (!p || !fs.existsSync(p)) { return null; }
    return JSON.parse(fs.readFileSync(p, 'utf8')) as T;
  } catch { return null; }
}

function _writeJson(p: string, obj: any): void {
  if (!p) { return; }
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = p + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 0), 'utf8');
    fs.renameSync(tmp, p);
  } catch { /* 记账失败不阻断执行 */ }
}

function _ensureLoaded(): void {
  if (_loaded) { return; }
  _loaded = true;
  const p = _readJson<CapProfile>(_profilePath());
  if (p && p.v === CAP_SCHEMA) { _profile = p; }
  const g = _readJson<{ recs?: Record<string, PoisonRec> }>(_poisonPath());
  _poison = (g && g.recs) ? g.recs : {};
}

export function getProfile(): CapProfile | null {
  _ensureLoaded();
  return _profile;
}

/** 可信画像：不存在 / 过期 → null（= 无证据，一切照常执行） */
export function trustedProfile(): CapProfile | null {
  const p = getProfile();
  if (!p) { return null; }
  if (Date.now() - p.stamp > PROFILE_TRUST_MS) { return null; }
  return p;
}

export function setProfile(p: CapProfile | null): void {
  _profile = p;
  _loaded = true;
  if (p) { _writeJson(_profilePath(), p); }
}

/** 画像是否与当前系统/应用一致（不一致 = 需要重探） */
export function profileFresh(p: CapProfile | null, appVersion: string): boolean {
  if (!p) { return false; }
  if (p.v !== CAP_SCHEMA) { return false; }
  if (p.platform + '|' + p.arch + '|' + p.osRelease !== _osKey()) { return false; }
  if (appVersion && p.appVersion && p.appVersion !== appVersion) { return false; }
  return true;
}

/** 跑全量探活（并行，每项硬超时；总耗时 ≈ 最慢一项 ≤ PROBE_HARD_MS + 余量） */
export async function runProbes(
  run: ProbeRunner,
  opts: { appVersion?: string; statExists?: (p: string) => boolean } = {},
): Promise<CapProfile> {
  const statExists = opts.statExists || ((p: string) => { try { return fs.existsSync(p); } catch { return false; } });
  const items: Record<string, CapItem> = {};
  await Promise.all(PROBE_TABLE.map(async (d) => {
    // stat 型：候选路径存在即可用（不起进程，零挂死风险）
    if (d.statPaths && d.statPaths.some(statExists)) {
      items[d.key] = { ok: true, ms: 0, via: 'stat', detail: 'found on disk' };
      return;
    }
    const t0 = Date.now();
    try {
      const r = await run(d.cmd, d.args, PROBE_HARD_MS);
      items[d.key] = { ok: !!r.ok, ms: r.ms || (Date.now() - t0), via: 'spawn', detail: r.detail };
    } catch (e: any) {
      items[d.key] = { ok: false, ms: Date.now() - t0, via: 'spawn', detail: String((e && e.message) || e).slice(0, 200) };
    }
  }));
  const p: CapProfile = {
    v: CAP_SCHEMA,
    stamp: Date.now(),
    platform: process.platform,
    arch: process.arch,
    osRelease: osRelease(),
    appVersion: opts.appVersion || '',
    items,
  };
  setProfile(p);
  // 环境变了 → 旧毒名单失去意义（同一条命令在新环境下可能完全正常）
  _ensureLoaded();
  _poison = {};
  _writeJson(_poisonPath(), { recs: {} });
  return p;
}

// ── 毒名单 ────────────────────────────────────────────────────────────────

/** 指纹：平台 + 归一命令名 + 参数（保留参数原样——`powershell -File a.ps1` 与 `-Command x` 是两条不同的坑） */
export function cmdFingerprint(cmd: string, args?: string[]): string {
  const c = normInterp(cmd);
  const a = Array.isArray(args) ? args.join('\u0001') : '';
  return process.platform + '\u0000' + c + '\u0000' + a;
}

function _prunePoison(now: number): void {
  const keys = Object.keys(_poison);
  if (!keys.length) { return; }
  let dirty = false;
  for (const k of keys) {
    const r = _poison[k];
    if (!r || now - r.last > POISON_TTL_MS) { delete _poison[k]; dirty = true; }
  }
  const left = Object.keys(_poison);
  if (left.length > POISON_MAX) {
    left.sort((a, b) => _poison[a].last - _poison[b].last);
    for (const k of left.slice(0, left.length - POISON_MAX)) { delete _poison[k]; dirty = true; }
  }
  if (dirty) { _writeJson(_poisonPath(), { recs: _poison }); }
}

/** 查毒：命中 = 这条命令在本机挂过（返回记录，调用方据此收紧截止时间并附 hint） */
export function poisonOf(cmd: string, args?: string[]): PoisonRec | null {
  _ensureLoaded();
  const fp = cmdFingerprint(cmd, args);
  const r = _poison[fp];
  if (!r) { return null; }
  if (Date.now() - r.last > POISON_TTL_MS) { return null; }
  return r;
}

/**
 * 记账：一条命令结束了，把「它是不是挂过」写进毒名单。
 * 只在「零输出 + 被 stall/deadline 杀 + 超过 10s」时计数 —— 有输出的慢命令是正常业务，
 * 记进毒名单会让真正该跑的编译被收紧截止时间（误伤）。
 */
export function recordOutcome(o: {
  cmd: string; args?: string[]; killReason: string;
  durationMs: number; stdoutBytes: number; stderrBytes: number;
}): PoisonRec | null {
  _ensureLoaded();
  const silent = (o.stdoutBytes | 0) === 0 && (o.stderrBytes | 0) === 0;
  const hung = o.killReason === 'stall' || o.killReason === 'deadline';
  if (!hung || !silent || o.durationMs < 10000) { return null; }
  const fp = cmdFingerprint(o.cmd, o.args);
  const now = Date.now();
  const prev = _poison[fp];
  const rec: PoisonRec = prev
    ? { ...prev, fails: prev.fails + 1, last: now, maxMs: Math.max(prev.maxMs, o.durationMs) }
    : {
      fp,
      cmd: normInterp(o.cmd),
      argsKey: (o.args || []).join(' ').slice(0, 160),
      fails: 1,
      first: now,
      last: now,
      maxMs: o.durationMs,
      note: 'silent until ' + o.killReason,
    };
  _poison[fp] = rec;
  _prunePoison(now);
  _writeJson(_poisonPath(), { recs: _poison });
  return rec;
}

/** 毒名单命中 → 收紧后的截止时间（永不延长调用方给的时间） */
export function effectiveDeadline(wantMs: number, hit: PoisonRec | null): number {
  if (!hit) { return wantMs; }
  const cap = hit.fails >= 2 ? POISON_DEADLINE_MS : POISON_DEADLINE_MS * 6;
  if (!wantMs || wantMs <= 0) { return cap; }
  return Math.min(wantMs, cap);
}

/** 毒名单命中的提醒（附在工具结果里，让模型当场换路） */
export function poisonHint(cmd: string, hit: PoisonRec | null): string {
  if (!hit) { return ''; }
  const k = normInterp(cmd);
  const advice: Record<string, string> = {
    powershell: '改用 `cmd /c` 或 `python -c`（本机 PowerShell 会挂住不退出）',
    pwsh: '改用 `cmd /c` 或 `python -c`',
    curl: '改用内置下载通道（bridge.download）',
    wmic: '改用 tasklist 或内置进程枚举',
    tar: '改用内置解包器',
  };
  return '[KNOWN-BAD] 这条命令在本机挂过 ' + hit.fails + ' 次（累计静默 ' +
    Math.round(hit.maxMs / 1000) + 's）→ 本次截止时间已收紧到 ' +
    Math.round(POISON_DEADLINE_MS / 1000) + 's。' + (advice[k] ? '建议：' + advice[k] : '');
}

// ── 画像 → 给模型看的一段话 ────────────────────────────────────────────────

/**
 * 环境画像文本（注入系统提示用）。只讲「和写命令有关」的差异，不讲实现。
 * 硬上限 700 字符：它是每轮都要付的成本。
 */
export function profileText(p: CapProfile | null): string {
  if (!p) { return ''; }
  const rows: string[] = [];
  const broken: string[] = [];
  const good: string[] = [];
  for (const d of PROBE_TABLE) {
    const it = p.items[d.key];
    if (!it) { continue; }
    if (it.ok) { good.push(d.key); } else { broken.push(d.key + '（' + d.hintWhenBroken + '）'); }
  }
  const d = new Date(p.stamp);
  const pad = (n: number) => (n < 10 ? '0' : '') + n;
  rows.push('[本机能力画像 · 实测 ' + d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
    ' · ' + p.platform + '/' + p.arch + ' ' + p.osRelease + ']');
  if (good.length) { rows.push('可用：' + good.join('、')); }
  for (const b of broken) { rows.push('⚠ ' + b); }
  rows.push('写命令前先看这张表：表里标不可用的，换一条路，别试第二次。');
  let t = rows.join('\n');
  if (t.length > 700) { t = t.slice(0, 697) + '...'; }
  return t;
}
