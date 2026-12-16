// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// cache-store.ts
// Two-tier portable cache rooted at $QQQIDE_QDIR/cache (or portable.cache):
//   - KV  : cache/kv/<safekey>.json
//   - file: cache/h/<aa>/<aabbcc...><ext>     (bucketed by content sig)
//
// Designed to be the canonical sink for:
//   - hash-service mtime cache
//   - media-service ffmpeg outputs (thumb/transcode), keyed by input sig
//   - paste-everything dedup'd blobs
//
// Keys are arbitrary user strings; they are hashed to a safe filename internally.
// ============================================================================

import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';

export interface CachePutOpts {
    /** When true the value is a base64-encoded Buffer (default: auto-detect Buffer). */
    base64?: boolean;
    /** Optional extension for file-bucket layout (used when bucketPath() is used by caller). */
    ext?: string;
    /** Optional TTL in ms (records mtime check on get; older means miss). */
    ttlMs?: number;
}

interface KvEntry {
    v: any;
    t: number;          // write time
    ttl?: number;       // ttl ms
}

export class CacheStore {
    private kvDir: string;
    private bucketRoot: string;
    private hashDir: string;

    constructor(public root: string) {
        this.kvDir = path.join(root, 'kv');
        this.bucketRoot = path.join(root, 'h');     // file bucket
        this.hashDir = path.join(root, 'hash');     // hash-service mtime db
        for (const d of [root, this.kvDir, this.bucketRoot, this.hashDir]) {
            try { fs.mkdirSync(d, { recursive: true }); } catch { /* ignore */ }
        }
    }

    // ----- safe key -> filename ------------------------------------------------
    private keyToFile(key: string): string {
        const h = crypto.createHash('sha256').update(String(key)).digest('hex');
        return path.join(this.kvDir, h.slice(0, 2), h + '.json');
    }

    // ----- KV API -------------------------------------------------------------

    async has(key: string): Promise<boolean> {
        const p = this.keyToFile(key);
        return fs.existsSync(p);
    }

    async get(key: string): Promise<any> {
        const p = this.keyToFile(key);
        try {
            const raw = await fs.promises.readFile(p, 'utf8');
            const ent = JSON.parse(raw) as KvEntry;
            if (ent.ttl && (Date.now() - ent.t) > ent.ttl) { return null; }
            return ent.v;
        } catch { return null; }
    }

    async put(key: string, value: any, opts?: CachePutOpts): Promise<boolean> {
        const p = this.keyToFile(key);
        try { fs.mkdirSync(path.dirname(p), { recursive: true }); } catch { /* ignore */ }
        const ent: KvEntry = { v: value, t: Date.now() };
        if (opts && opts.ttlMs) { ent.ttl = opts.ttlMs; }
        try {
            await fs.promises.writeFile(p, JSON.stringify(ent), 'utf8');
            return true;
        } catch (e) {
            console.warn('[cache] put failed:', key, e);
            return false;
        }
    }

    async del(key: string): Promise<boolean> {
        const p = this.keyToFile(key);
        try { await fs.promises.unlink(p); return true; }
        catch { return false; }
    }

    /** Absolute filesystem path of the KV entry for a key (may not exist). */
    async path(key: string): Promise<string> {
        return this.keyToFile(key);
    }

    // ----- File bucket --------------------------------------------------------

    /**
     * Resolve the bucketed path for a content signature (typically a hex hash).
     * `sig` is the full hash; bucket = first 2 chars.
     * Returns absolute path, regardless of whether the file exists.
     */
    bucketPath(sig: string, ext?: string): string {
        const clean = String(sig || '').replace(/[^a-zA-Z0-9]/g, '');
        if (!clean) { throw new Error('bucketPath: empty sig'); }
        const bucket = clean.slice(0, 2).toLowerCase();
        const dir = path.join(this.bucketRoot, bucket);
        try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
        const safeExt = ext && /^\.[a-zA-Z0-9]{1,8}$/.test(ext) ? ext : '';
        return path.join(dir, clean + safeExt);
    }

    /** File bucket 根（h/）——容量/对账机器需要遍历实体文件（禁调用方自拼 'h' 路径）。 */
    bucketRootDir(): string { return this.bucketRoot; }

    /** Hash-service mtime db dir (kept separate so we can clean independently). */
    hashDbDir(): string { return this.hashDir; }

    // ----- KV 按类清理（唯一入口）--------------------------------------------
    /**
     * KV 记录按类 LRU。键名被 sha256 后不可逆推 → 只能按「值形状」认类，谓词由调用方给。
     *   ① 常态零成本：先数文件，未超 max 一次 readdir 就返回（不 stat、不读内容）
     *   ② 超线才逐个 stat（>4KB 直接跳过——记录级 json 都是几百字节）→ read+parse → 谓词
     *   ③ 命中类按 mtime LRU 收到 target；非命中类一个也不碰（media:index 等状态键天然安全）
     * 丢掉的都是纯派生缓存：下次用到即重算，不会错、不会丢用户数据。
     */
    async sweepKvWhere(where: (ent: any) => boolean, max: number, target: number):
        Promise<{ total: number; matched: number; deleted: number; freedBytes: number }> {
        const out = { total: 0, matched: 0, deleted: 0, freedBytes: 0 };
        const files: string[] = [];
        let subs: fs.Dirent[] = [];
        try { subs = await fs.promises.readdir(this.kvDir, { withFileTypes: true }); } catch { return out; }
        for (const s of subs) {
            if (!s.isDirectory() || s.isSymbolicLink()) { continue; }
            const bd = path.join(this.kvDir, s.name);
            let ents: fs.Dirent[] = [];
            try { ents = await fs.promises.readdir(bd, { withFileTypes: true }); } catch { continue; }
            for (const e of ents) {
                if (!e.isFile() || e.isSymbolicLink()) { continue; }
                if (!/\.json$/.test(e.name)) { continue; }
                files.push(path.join(bd, e.name));
            }
        }
        out.total = files.length;
        if (out.total <= max) { return out; }
        const cand: Array<{ p: string; m: number; s: number }> = [];
        for (const p of files) {
            try {
                const st = await fs.promises.stat(p);
                if (st.size > 4096) { continue; }
                const ent = JSON.parse(await fs.promises.readFile(p, 'utf8'));
                if (!where(ent)) { continue; }
                cand.push({ p, m: Number(st.mtimeMs) || 0, s: st.size });
            } catch { /* 半截/无权限 → 跳过（单条坏记录不得中断整轮） */ }
        }
        out.matched = cand.length;
        if (cand.length <= max) { return out; }
        cand.sort((a, b) => a.m - b.m);
        let kept = cand.length;
        for (const c of cand) {
            if (kept <= target) { break; }
            try { await fs.promises.rm(c.p, { force: true }); kept--; out.deleted++; out.freedBytes += c.s; }
            catch { /* 占用 → 下轮再清 */ }
        }
        return out;
    }
}
