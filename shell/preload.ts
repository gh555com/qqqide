// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// preload.ts
// Bridges renderer (remote web app loaded from server) to main process via
// a strict contextBridge whitelist. NO arbitrary IPC. NO node integration.
// ============================================================================

import { contextBridge, ipcRenderer } from 'electron';

const QQQ = {    // ---- app info ----
    app: {
        root: () => ipcRenderer.invoke('qqqide:app:root'),
        quitAll: () => ipcRenderer.invoke('qqqide:app:quitAll'),
        // ★ 就绪门控（2026-09-24）: 渲染层 UI 就绪信号（主窗口 core + 中面板恢复完成）
        //   → boot.ts 撤启动面板（窗口亮相即已可交互）；渲染层经 shell.js 转发调用。
        uiReady: () => ipcRenderer.send('qqqide:renderer-ready'),
    },    // ---- 网络基址（线路判定 · 只读：当前基址 + 变更订阅） ----
    //   判定只归壳层（net-link），渲染层禁写口——这里只给读与订阅。
    netOrigin: {
        get: () => ipcRenderer.invoke('qqqide:net:origin:get'),
        onChanged: (cb: (p: { mode?: string; base?: string; alt?: string; at?: number; reason?: string }) => void) => {
            const h = (_e: any, p: any) => { try { cb(p || {}); } catch (_) { } };
            ipcRenderer.on('qqqide:net:origin', h);
            return () => ipcRenderer.removeListener('qqqide:net:origin', h);
        },
    },

    // ---- component binaries ----
    components: {
        getBin: (name: string) => ipcRenderer.invoke('qqqide:components:getBin', name),
        // 按需安装（手动下载+验证；幂等、绕过冷却）——渲染层「安装 yt-dlp」等按钮用
        install: (name: string) => ipcRenderer.invoke('qqqide:components:install', name),
    },

    // ---- auth — 认证中心大脑（2026-07-31 T3） ----
    auth: {
        // ★ 外部浏览器登录（唯一通道）；{fresh:true} = 「换账号」——登录页跳过快速路径走真实验证码
        openLoginExternal: (opts?: { fresh?: boolean }) => ipcRenderer.invoke('qqqide:auth:open-login-external', opts),
        // ★ 手动登录（登录钮右键）：只取一条登录链接，不打开任何浏览器——用户自己粘到想用的浏览器
        copyLoginLink: () => ipcRenderer.invoke('qqqide:auth:copy-login-link'),
        // ★ 身份链 B+：确认屏两钮 —— 拿到 token 不等于授权，落盘必须经【就是它】
        confirmPending: () => ipcRenderer.invoke('qqqide:auth:confirm-pending'),
        rejectPending: () => ipcRenderer.invoke('qqqide:auth:reject-pending'),
        // ★ 订阅认证状态变更（中心大脑广播 → 所有窗口秒级同步）
        onAuthChanged: (cb: (snap: any) => void) => {
            const handler = (_e: any, snap: any) => { try { cb(snap); } catch (err) { console.warn('[auth.onAuthChanged]', err); } };
            ipcRenderer.on('qqqide:auth:changed', handler);
            return () => ipcRenderer.removeListener('qqqide:auth:changed', handler);
        },
        // ★ 获取当前认证状态（新窗口打开时同步）
        getState: () => ipcRenderer.invoke('qqqide:auth:get-state'),
        // ★ 渲染层转达「服务端说这份凭据已死」（401 DEVICE_REVOKED）——登出权仍在主进程（渲染层只是信使）
        invalidate: () => ipcRenderer.invoke('qqqide:auth:invalidate'),
        markPurchased: () => ipcRenderer.invoke('qqqide:auth:mark-purchased'),
        // ★ 退出登录
        logout: () => ipcRenderer.invoke('qqqide:auth:logout'),
        // ★ billing 事件 → 刷新 LV
        notifyBilling: (costWge: number) => ipcRenderer.send('qqqide:auth:billing', costWge),
        // ── 以下为旧 API，保留兼容但标记废弃 ──
        onAuthPush: (cb: (data: { token: string; phone: string; country_iso2?: string; purchased?: boolean; session_id?: string }) => void) => {
            const handler = (_e: any, data: { token: string; phone: string; country_iso2?: string; purchased?: boolean; session_id?: string }) => { try { cb(data); } catch (err) { console.warn('[auth.onAuthPush]', err); } };
            ipcRenderer.on('qqqide-auth', handler);
            return () => ipcRenderer.removeListener('qqqide-auth', handler);
        },
        loadAuth: () => ipcRenderer.invoke('qqqide:auth:load'),
        clearAuth: () => ipcRenderer.invoke('qqqide:auth:clear'),
    },

    // ---- file system (proxied to engine subprocess) ----
    fs: {        read: (p: string) => ipcRenderer.invoke('qqqide:fs:read', p),
        readBase64: (p: string) => ipcRenderer.invoke('qqqide:fs:readBase64', p),
        write: (p: string, content: string | Buffer, enc?: string | null) => ipcRenderer.invoke('qqqide:fs:write', p, content, enc), // enc=另存为该编码
        encoding: (p: string) => ipcRenderer.invoke('qqqide:fs:encoding', p), // {enc,bom,pinned} | null
        setFileEncoding: (p: string, enc: string | null) => ipcRenderer.invoke('qqqide:fs:setFileEncoding', p, enc),
        writeBase64: (p: string, base64: string) => ipcRenderer.invoke('qqqide:fs:writeBase64', p, base64),
        append: (p: string, content: string) => ipcRenderer.invoke('qqqide:fs:append', p, content),        list: async (p: string, opts?: { strict?: boolean }) => {
            var result: any = await ipcRenderer.invoke('qqqide:fs:list', p, new Error('fs.list caller').stack, opts);
            // 新格式（带 stat）：直接返回
            if (Array.isArray(result) && result.length > 0 && typeof result[0] === 'object') return result;
            // 旧兼容（字符串格式）
            if (Array.isArray(result) && result.length > 0 && typeof result[0] === 'string') {
                return result.map((s: string) => ({
                    name: s.endsWith('/') ? s.slice(0, -1) : s,
                    isDir: s.endsWith('/')
                }));
            }
            return result;
        },
        stat: (p: string, opts?: { strict?: boolean }) => ipcRenderer.invoke('qqqide:fs:stat', p, opts),
        fileIcon: (p: string) => ipcRenderer.invoke('qqqide:fs:fileIcon', p),
        // ★ 文件夹体积汇总（codelens 首列「_qqqvault」按钮：体积 + 悬停摘要；主进程扫描不阻塞渲染）
        dirSummary: (p: string) => ipcRenderer.invoke('qqqide:fs:dirSummary', p),
        // ★ 头部字节读取（文本探针用：只读前 N 字节，200MB 级文件零负担）
        readHead: (p: string, n?: number) => ipcRenderer.invoke('qqqide:fs:readHead', p, n),
        exists: (p: string) => ipcRenderer.invoke('qqqide:fs:exists', p),
        mkdir: (p: string) => ipcRenderer.invoke('qqqide:fs:mkdir', p),
        // ★ 原子独占建目录（{ok:true} / {ok:false,code:'EEXIST'}）——落座机器判定「目录名归属」用
        mkdirExclusive: (p: string) => ipcRenderer.invoke('qqqide:fs:mkdirExclusive', p),
        remove: (p: string) => ipcRenderer.invoke('qqqide:fs:remove', p),
        // ★ 删除到回收站（2026-09-19）：roam 'd' 键语义（系统回收站/废纸篓，可还原）
        trashItem: (p: string) => ipcRenderer.invoke('qqqide:fs:trash', p),
        rename: (oldP: string, newP: string) => ipcRenderer.invoke('qqqide:fs:rename', oldP, newP),
        // ★ 流式复制 + 进度回调。onProgress({copied,total})，返回 Promise<最终落盘路径|boolean>
        //   streamId 可选：多路并发共享同一 streamId → 主进程聚合进度（ioast 任务坞）；
        //   缺省自动生成（单发场景零改动）。
        copyFile: (src: string, dest: string, onProgress?: (p: { copied: number; total: number }) => void, streamId?: string): Promise<boolean> => {
            // ★ selfTx = 调用方没有交接事务 id（单发场景）。此类调用的 tx 没人能终结——
            //   旧实现直接扔给主进程 `_txRecover`，结果是 copy-tx.json 里永远挂着一条 pending，
            //   半成品永远没人收（1 万多文件、6.7MB 台账的现场）。引擎现在保证「一次调用结束 = 不留半成品」，
            //   所以这里当场结算：成功是完成、失败也已自己清掉半成品，两条都不需要下次启动再核。
            const selfTx = !streamId;
            const sid = streamId || ('cp-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
            return new Promise((resolve, reject) => {
                const handler = (_e: any, msg: { streamId: string; copied: number; total: number }) => {
                    if (!msg || msg.streamId !== sid) return;
                    try { if (onProgress) onProgress({ copied: msg.copied, total: msg.total }); } catch { }
                };
                ipcRenderer.on('qqqide:fs:copy-progress', handler);
                const settle = (fn: any, arg: any) => {
                    ipcRenderer.removeListener('qqqide:fs:copy-progress', handler);
                    if (selfTx) { try { ipcRenderer.invoke('qqqide:fs:copyTxEnd', sid).catch(() => { }); } catch { } }
                    fn(arg);
                };
                ipcRenderer.invoke('qqqide:fs:copyFile', src, dest, sid).then((result: boolean) => {
                    settle(resolve, result);
                }).catch((err: any) => {
                    settle(reject, err);
                });
            });
        },
        // ★ 取消复制（ioast 中断按钮）：同 streamId 的全部复制路径立即中止 + 事务级半成品清理
        cancelCopy: (streamId: string) => ipcRenderer.invoke('qqqide:fs:cancelCopy', streamId),
        // ★ 复制事务终结（批量任务收尾显式调用；进程崩溃由主进程 _txRecover 兜底）
        copyTxEnd: (streamId: string) => ipcRenderer.invoke('qqqide:fs:copyTxEnd', streamId),
        // ★ 目录复制的「链接处置」结果（收尾时查一次；必须在 copyTxEnd 之前——那是收尾销毁点）
        copyLinks: (streamId: string) => ipcRenderer.invoke('qqqide:fs:copyLinks', streamId),
        drives: () => ipcRenderer.invoke('qqqide:fs:drives'),
        diskFree: (d: string[]) => ipcRenderer.invoke('qqqide:fs:diskFree', d),
    },

    // ---- dialogs ----
    dialog: {
        open: (opts?: any) => ipcRenderer.invoke('qqqide:dialog:open', opts),
        save: (opts?: any) => ipcRenderer.invoke('qqqide:dialog:save', opts),
        message: (opts?: any) => ipcRenderer.invoke('qqqide:dialog:message', opts),
    },

    // ---- asset-roots: extend the qqqide-asset://file/ whitelist at runtime ----
    assetRoots: {
        add: (absDir: string) => ipcRenderer.invoke('qqqide:assetRoots:add', absDir),
        list: () => ipcRenderer.invoke('qqqide:assetRoots:list'),
        remove: (absDir: string) => ipcRenderer.invoke('qqqide:assetRoots:remove', absDir),
    },

    // ---- window controls ----
    window: {
        minimize: () => ipcRenderer.invoke('qqqide:window:minimize'),
        maximize: () => ipcRenderer.invoke('qqqide:window:maximize'),
        unmaximize: () => ipcRenderer.invoke('qqqide:window:unmaximize'),
        close: () => ipcRenderer.invoke('qqqide:window:close'),
        closeConfirmed: () => ipcRenderer.invoke('qqqide:window:close-confirmed'),
        closeConfirmDismissed: () => ipcRenderer.invoke('qqqide:window:close-confirm-dismissed'),
        // ★ 确认框上下文：{ last } = 是否最后一个主窗（决定文案「退出 qd (qqqide)？」/「关闭此窗口？」）
        onCloseConfirm: (cb: (p: { last?: boolean }) => void) => {
            const h = (_e: unknown, p: any) => { try { cb({ last: !!(p && p.last === true) }); } catch (_) {} };
            ipcRenderer.on('qqqide:confirm-close', h);
            return () => ipcRenderer.removeListener('qqqide:confirm-close', h);
        },
        onCloseConfirmDismiss: (cb: (force?: boolean) => void) => { const h = (_e: unknown, force?: boolean) => { try { cb(!!force); } catch (_) {} }; ipcRenderer.on('qqqide:confirm-close-dismiss', h); return () => ipcRenderer.removeListener('qqqide:confirm-close-dismiss', h); },
        isMaximized: () => ipcRenderer.invoke('qqqide:window:isMaximized'),
        setTitle: (s: string) => ipcRenderer.invoke('qqqide:window:setTitle', s),
        toggleDevTools: () => ipcRenderer.invoke('qqqide:window:toggleDevTools'),
        new: (folderPath?: string) => ipcRenderer.invoke('qqqide:window:new', folderPath),
        claimProject: (projectRoot: string) => ipcRenderer.invoke('qqqide:window:claimProject', projectRoot),
        releaseProject: (projectRoot: string) => ipcRenderer.invoke('qqqide:window:releaseProject', projectRoot),
        adjustBounds: (deltaLeft: number, deltaRight: number) => ipcRenderer.invoke('qqqide:window:adjust-bounds', deltaLeft, deltaRight),
        resizeGrip: (w: number, h: number) => ipcRenderer.send('qqqide:window:resize-grip', w, h),
        setWingState: (leftOpen: boolean, rightOpen: boolean) => ipcRenderer.invoke('qqqide:wing:state', leftOpen, rightOpen),
        onWingRestore: (cb: (w: { left: boolean; right: boolean }) => void) => {
            const h = (_e: unknown, w: any) => { try { cb({ left: !!w.left, right: !!w.right }); } catch (_) {} };
            ipcRenderer.on('qqqide:wing:restore', h);
            return () => ipcRenderer.removeListener('qqqide:wing:restore', h);
        },
        // ★ 收进托盘：唯一入口（标题栏 ● 钮）。无可配置项——托盘图标只在真有窗口在里面时出现。
        //   traySupported = 该平台是否提供（mac 不提供：红点本就不退出，再叠托盘 = 两套退出语义）
        toTray: () => ipcRenderer.invoke('qqqide:window:to-tray'),
        traySupported: (() => { try { return process.platform === 'win32'; } catch (_) { return false; } })(),
        // 托盘不可用（建不起来）→ 窗口已亮回，如实上屏
        onTrayFailed: (cb: (p: { reason?: string }) => void) => {
            const h = (_e: unknown, p: any) => { try { cb({ reason: (p && p.reason) || '' }); } catch (_) {} };
            ipcRenderer.on('qqqide:tray:failed', h);
            return () => ipcRenderer.removeListener('qqqide:tray:failed', h);
        },
    },

    // ---- devtools bridge (renderer → main process) ----
    devtools: {
        rename: (projectRoot: string) => ipcRenderer.invoke('qqqide:devtools:rename', projectRoot),
    },    // ---- uiZoom (应用级界面缩放 — 与系统缩放解耦；设置中心/应急快捷键 → shell/ui-zoom.ts) ----
    uiZoom: {
        get: () => ipcRenderer.invoke('qqqide:ui-zoom:get'),
        set: (pct: number) => ipcRenderer.invoke('qqqide:ui-zoom:set', pct),
        onChanged: (cb: (payload: { pct: number; qoast?: boolean }) => void) => {
            const handler = (_e: any, payload: any) => { try { cb(payload || {}); } catch (_) {} };
            ipcRenderer.on('qqqide:ui-zoom:changed', handler);
            return () => ipcRenderer.removeListener('qqqide:ui-zoom:changed', handler);
        },
    },

    // ---- tmpMachine (_qqq/tmp 轮转 — shell/tmp-machine.ts) ----
    tmpMachine: {
        sweep: () => ipcRenderer.invoke('qqqide:tmp:sweep'),
        status: () => ipcRenderer.invoke('qqqide:tmp:status'),
        onSwept: (cb: (payload: any) => void) => {
            const handler = (_e: any, payload: any) => { try { cb(payload || {}); } catch (_) {} };
            ipcRenderer.on('qqqide:tmp:swept', handler);
            return () => ipcRenderer.removeListener('qqqide:tmp:swept', handler);
        },
    },

    // ---- storage（存储体检：只读报告 — shell/storage-report.ts）----
    storage: {
        report: (opts?: { root?: string }) => ipcRenderer.invoke('qqqide:storage:report', opts),
    },

    // ---- zoom (editor font size; was UI scale — 旧名保留) ----
    zoom: {
        get: () => ipcRenderer.invoke('qqqide:zoom:get'),
        set: (factor: number) => ipcRenderer.invoke('qqqide:zoom:set', factor),
        adjust: (delta: number) => ipcRenderer.invoke('qqqide:zoom:adjust', delta),
        onChanged: (cb: (factor: number) => void) => {
            const handler = (_e: any, factor: number) => cb(factor);
            ipcRenderer.on('qqqide:zoom:changed', handler);
            return () => ipcRenderer.removeListener('qqqide:zoom:changed', handler);
        },
    },

    // ---- native menu (server-pushed JSON schema -> Electron Menu) ----
    menu: {
        set: (schema: any) => ipcRenderer.invoke('qqqide:menu:set', schema),
        onFired: (cb: (cmd: string) => void) => {
            const handler = (_e: any, cmd: string) => cb(cmd);
            ipcRenderer.on('qqqide:menu:fired', handler);
            return () => ipcRenderer.removeListener('qqqide:menu:fired', handler);
        },
    },

    // ---- monaco editor pool (in-shell instances) ----
    monaco: {
        create: (opts?: any) => ipcRenderer.invoke('qqqide:monaco:create', opts),
        open: (id: number, file: string) => ipcRenderer.invoke('qqqide:monaco:open', id, file),
        save: (id: number) => ipcRenderer.invoke('qqqide:monaco:save', id),
        dispose: (id: number) => ipcRenderer.invoke('qqqide:monaco:dispose', id),
    },    // ---- audio (will route to miniaudio_v16.py) ----
    audio: {
        play: (file: string, opts?: any) => ipcRenderer.invoke('qqqide:audio:play', file, opts),
        stop: (scope?: string) => ipcRenderer.invoke('qqqide:audio:stop', scope),
        invoke: (action: string, params?: any) => ipcRenderer.invoke('qqqide:audio:invoke', action, params),
        isAlive: () => ipcRenderer.invoke('qqqide:audio:isAlive'),

        // ★ 引擎主动事件（audio_state_changed / audio_finished，Savor 统计与 UI 同步）
        onEvent: (cb: (evt: any) => void) => {
            const handler = (_e: any, evt: any) => { try { cb(evt); } catch { /* ignore */ } };
            ipcRenderer.on('qqqide:audio:event', handler);
            return () => ipcRenderer.removeListener('qqqide:audio:event', handler);
        },
    },

    // ---- tts（朗读：离线合成，按需下载引擎与语种声音包）----
    tts: {
        status: () => ipcRenderer.invoke('qqqide:tts:status'),
        prepare: (req?: any) => ipcRenderer.invoke('qqqide:tts:prepare', req),
        synth: (req: any) => ipcRenderer.invoke('qqqide:tts:synth', req),
        onEvent: (cb: (evt: any) => void) => {
            const handler = (_e: any, evt: any) => { try { cb(evt); } catch { /* ignore */ } };
            ipcRenderer.on('qqqide:tts:event', handler);
            return () => ipcRenderer.removeListener('qqqide:tts:event', handler);
        },
    },

    // ---- wq 统计上报（Savor 偿还 ping: playing 标记 + 立即补发） ----
    wq: {
        playing: (on: boolean) => ipcRenderer.invoke('qqqide:wq:playing', !!on),
    },

    // ---- vig 履历埋点（老 q3 _collectVig 语义；壳层采集机 vig.ts 累计，ping 搭便车上报） ----
    vig: {
        bump: (mod: string, add: Record<string, number>) => ipcRenderer.invoke('qqqide:vig:bump', mod, add).catch(() => { }),
        set: (mod: string, patch: Record<string, number>) => ipcRenderer.invoke('qqqide:vig:set', mod, patch).catch(() => { }),
        floor: (payload: { root: string; tier: number; free: boolean }) => ipcRenderer.invoke('qqqide:vig:floor', payload).catch(() => { }),
        snapshot: () => ipcRenderer.invoke('qqqide:vig:snapshot'),
    },

    // ---- 投放面（独立广告窗：主进程验签/下载/播放；渲染层只发 start 收事件）----
    ad: {
        open: (opts: any) => ipcRenderer.invoke('qqqide:ad:open', opts),
        // 主窗媒体块：整包下载 + sha256 校验 + 缓存 → 只读协议 URL（qqqide-ad://media/<sha>）
        media: (m: any) => ipcRenderer.invoke('qqqide:ad:media', m),
        // 投放面文档（2027-01-01）：验签 + 校验 + 媒体落盘 → 只读协议 URL（主窗 iframe）
        doc: (d: any) => ipcRenderer.invoke('qqqide:ad:doc', d),
        onEvent: (cb: (ev: any) => void) => {
            const handler = (_e: unknown, ev: any) => { try { cb(ev); } catch (err) { console.warn('[ad.onEvent]', err); } };
            ipcRenderer.on('qqqide:ad:event', handler);
            return () => ipcRenderer.removeListener('qqqide:ad:event', handler);
        },
    },

    // ---- SD 系统（独立沙箱窗 · 通用能力桥）：开窗 + 回执（sd-api / sd-pick / sd-host 的响应）----
    sd: {
        open: (o: any) => ipcRenderer.invoke('qqqide:sd:open', o),
        res: (p: any) => ipcRenderer.invoke('qqqide:sd:res', p),
    },

    // ---- system shell ----
    shell: {
        openExternal: (url: string) => ipcRenderer.invoke('qqqide:shell:openExternal', url),
        openPath: (p: string) => ipcRenderer.invoke('qqqide:shell:openPath', p),
        showItemInFolder: (p: string) => ipcRenderer.invoke('qqqide:shell:showItemInFolder', p),
        openTerminal: (p: string, termType: string) => ipcRenderer.invoke('qqqide:shell:openTerminal', p, termType),
        openRecycleBin: () => ipcRenderer.invoke('qqqide:shell:openRecycleBin'),
        hardRefresh: () => ipcRenderer.invoke('qqqide:shell:hardRefresh'),
        // ★ 浏览器启动兜底（2026-07-28）：主进程所有层失败后推 URL 给渲染层弹 qoast
        onBrowserFallback: (cb: (url: string) => void) => {
            const handler = (_e: any, data: { url: string }) => { try { cb(data.url); } catch (err) { console.warn('[shell.onBrowserFallback]', err); } };
            ipcRenderer.on('qqqide:browser-fallback', handler);
            return () => ipcRenderer.removeListener('qqqide:browser-fallback', handler);
        },
    },

    // ---- 跨窗口同步 IPC（替代 BroadcastChannel，终极架构 §C）----
    sync: {
        // 广播消息到所有其他窗口（主进程中转）。静默吞错——广播是 best-effort。
        broadcast: (channel: string, data: any) => ipcRenderer.invoke('qqqide:sync:broadcast', channel, data).catch(() => { }),
        // 订阅来自其他窗口的消息。返回 unsubscribe 函数。
        onMessage: (cb: (channel: string, data: any) => void) => {
            const handler = (_e: any, channel: string, data: any) => {
                try { cb(channel, data); } catch (err) { console.warn('[sync.onMessage]', err); }
            };
            ipcRenderer.on('qqqide:sync:message', handler);
            return () => { ipcRenderer.removeListener('qqqide:sync:message', handler); };
        },
        getProjectPath: () => ipcRenderer.invoke('qqqide:sync:get-project-path'),
        setProjectPath: (p: string) => ipcRenderer.invoke('qqqide:sync:set-project-path', p).catch(() => { }),
        getTheme: () => ipcRenderer.invoke('qqqide:sync:get-theme'),
    },

    // ---- clipboard (klipzap) ----
    clipboard: {
        probe: () => ipcRenderer.invoke('qqqide:clipboard:probe'),
        readText: () => ipcRenderer.invoke('qqqide:clipboard:readText'),
        writeText: (s: string) => ipcRenderer.invoke('qqqide:clipboard:writeText', s),
        readImage: () => ipcRenderer.invoke('qqqide:clipboard:readImage'),
        hasImage: () => ipcRenderer.invoke('qqqide:clipboard:hasImage'),
        readHtml: () => ipcRenderer.invoke('qqqide:clipboard:readHtml'),
        readFiles: (expected?: number) => ipcRenderer.invoke('qqqide:clipboard:readFiles', expected),
        // 最近一次读文件剪贴板的链路报告（哪一路读的/读了几条/卡在哪）——粘贴失败时的唯一证据
        lastRead: () => ipcRenderer.invoke('qqqide:clipboard:lastRead'),
        writeFiles: (paths: string[]) => ipcRenderer.invoke('qqqide:clipboard:writeFiles', paths),
        writeImage: (payload: { path?: string; dataUrl?: string }) => ipcRenderer.invoke('qqqide:clipboard:writeImage', payload),
    },

    // ---- ghrun (qz process manager) ----
    ghrun: {
        exec: (cmd: string, args: string[], opts?: any) => ipcRenderer.invoke('qqqide:ghrun:exec', cmd, args, opts),
        isAlive: () => ipcRenderer.invoke('qqqide:ghrun:isAlive'),
    },    // ---- cap（本机能力矩阵：哪些解释器/工具真能跑 + 画像文本）----
    cap: {
        profile: () => ipcRenderer.invoke('qqqide:cap:profile'),
        text: () => ipcRenderer.invoke('qqqide:cap:text'),
        reprobe: () => ipcRenderer.invoke('qqqide:cap:reprobe'),
    },

    // ---- qz unified spawn (canonical entry; ghrun/runner.py/node fallback) ----
    qz: {
        spawn: (brief: any) => ipcRenderer.invoke('qqqide:qz:spawn', brief),
        // Streaming spawn: real-time stdout/stderr via onChunk(channel, data).
        // Returns Promise<SpawnResult>. Used for long-running commands like git push/pull.
        spawnStream: (brief: any, onChunk: (channel: string, data: string) => void) => {
            const streamId = 'qzs-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
            return new Promise((resolve, reject) => {
                const handler = (_e: any, msg: any) => {
                    if (!msg || msg.streamId !== streamId) return;
                    if (msg.type === 'progress') {
                        try { onChunk(msg.channel || 'stdout', msg.data || ''); } catch { }
                    } else if (msg.type === 'done') {
                        ipcRenderer.removeListener('qqqide:qz:stream', handler);
                        resolve(msg.result);
                    } else if (msg.type === 'error') {
                        ipcRenderer.removeListener('qqqide:qz:stream', handler);
                        reject(new Error(msg.error || 'spawn-stream failed'));
                    }
                };
                ipcRenderer.on('qqqide:qz:stream', handler);
                ipcRenderer.invoke('qqqide:qz:spawn-stream', { ...brief, streamId }).catch((err: any) => {
                    ipcRenderer.removeListener('qqqide:qz:stream', handler);
                    reject(err);
                });
            });
        },
        kill: (tag: string) => ipcRenderer.invoke('qqqide:qz:kill', tag),
        // 后台作业（parked）：status / kill / list —— run_status / run_kill 的唯一底层通道
        job: (req: { op: 'status' | 'kill' | 'list'; jobId?: string }) => ipcRenderer.invoke('qqqide:qz:job', req),
        which: (cmd: string) => ipcRenderer.invoke('qqqide:qz:which', cmd),
        ghrunAlive: () => ipcRenderer.invoke('qqqide:qz:ghrunAlive'),
        runnerAlive: () => ipcRenderer.invoke('qqqide:qz:runnerAlive'),
    },

    // ---- schedule（到期日程：把「等 N 分钟」从进程里搬出去的唯一通道）----
    schedule: {
        add: (req: any) => ipcRenderer.invoke('qqqide:schedule:op', { ...(req || {}), op: 'add' }),
        list: (req?: any) => ipcRenderer.invoke('qqqide:schedule:op', { ...(req || {}), op: 'list' }),
        cancel: (id: string) => ipcRenderer.invoke('qqqide:schedule:op', { op: 'cancel', id }),
        onDue: (cb: (items: any[]) => void) => {
            const h = (_e: unknown, items: any[]) => { try { cb(items || []); } catch (_) { } };
            ipcRenderer.on('qqqide:schedule:due', h);
            return () => { try { ipcRenderer.removeListener('qqqide:schedule:due', h); } catch (_) { } };
        },
    },

    // ---- lsp (language intelligence — spawns language servers for diagnostics) ----
    lsp: {
        startLanguage: (lang: string, rootUri: string) => ipcRenderer.invoke('qqqide:lsp:startLanguage', lang, rootUri),
        stopLanguage: (lang: string) => ipcRenderer.invoke('qqqide:lsp:stopLanguage', lang),
        openDocument: (filePath: string, text: string) => ipcRenderer.invoke('qqqide:lsp:openDocument', filePath, text),
        changeDocument: (filePath: string, changes: any[], version: number) => ipcRenderer.invoke('qqqide:lsp:changeDocument', filePath, changes, version),
        closeDocument: (filePath: string) => ipcRenderer.invoke('qqqide:lsp:closeDocument', filePath),
        hover: (filePath: string, line: number, character: number) => ipcRenderer.invoke('qqqide:lsp:hover', filePath, line, character),
        getDiagnostics: (uri: string) => ipcRenderer.invoke('qqqide:lsp:getDiagnostics', uri),
        activeLanguages: () => ipcRenderer.invoke('qqqide:lsp:activeLanguages'),
        onDiagnostics: (cb: (msg: { uri: string; diagnostics: any[] }) => void) => {
            const handler = (_e: any, msg: any) => { try { cb(msg); } catch (err) { console.warn('[lsp.onDiagnostics]', err); } };
            ipcRenderer.on('qqqide:lsp:diagnostics', handler);
            return () => ipcRenderer.removeListener('qqqide:lsp:diagnostics', handler);
        },
    },    // ---- search (高性能项目搜索引擎 v2: 流式 start/cancel + 兼容 query/replace) ----
    search: {
        // v2 流式：start 立即返回 {ok, reqId}，结果经 onStream 事件（batch/meta/done/phase）推送
        start: (opts: { clientId: string; reqId: number; query: string; searchPath: string; isRegex?: boolean; caseSensitive?: boolean; wholeWord?: boolean; includePattern?: string; excludePattern?: string; maxResults?: number; timeoutMs?: number; respectGitignore?: boolean; matchFilenames?: boolean; listFiles?: boolean }) => ipcRenderer.invoke('qqqide:search:start', opts),
        cancel: (opts: { clientId: string }) => ipcRenderer.invoke('qqqide:search:cancel', opts),
        onStream: (cb: (msg: any) => void) => {
            const handler = (_e: any, msg: any) => { try { cb(msg); } catch (err) { console.warn('[search.onStream]', err); } };
            ipcRenderer.on('qqqide:search:stream', handler);
            return () => ipcRenderer.removeListener('qqqide:search:stream', handler);
        },
        query: (opts: { query: string; searchPath: string; isRegex?: boolean; caseSensitive?: boolean; wholeWord?: boolean; includePattern?: string; excludePattern?: string; contextLines?: number; maxResults?: number; timeoutMs?: number; respectGitignore?: boolean }) => ipcRenderer.invoke('qqqide:search:query', opts),
        replace: (opts: { replacements?: Array<{ file: string; line: number; col: number; matchLen: number; replacement: string }>; files?: string[]; find?: string; replace?: string; useRegex?: boolean; caseSensitive?: boolean; wholeWord?: boolean; searchPath?: string; onProgress?: (data: { current: number; total: number; file: string; replaced: number; errors: string[] }) => void }) => {
            const { onProgress } = opts;
            let handler: ((_e: any, data: any) => void) | null = null;
            if (onProgress) {
                handler = (_e: any, data: any) => { try { onProgress(data); } catch {} };
                ipcRenderer.on('qqqide:search:replace:progress', handler);
            }
            const invokeArgs: any = {};
            if (opts.files) invokeArgs.files = opts.files;
            if (opts.find) invokeArgs.find = opts.find;
            if (opts.replace) invokeArgs.replace = opts.replace;
            if (opts.useRegex !== undefined) invokeArgs.useRegex = opts.useRegex;
            if (opts.caseSensitive !== undefined) invokeArgs.caseSensitive = opts.caseSensitive;
            if (opts.wholeWord !== undefined) invokeArgs.wholeWord = opts.wholeWord;
            if (opts.searchPath) invokeArgs.searchPath = opts.searchPath;
            if (opts.replacements) invokeArgs.replacements = opts.replacements;
            return ipcRenderer.invoke('qqqide:search:replace', invokeArgs).then((res: any) => {
                if (handler) ipcRenderer.removeListener('qqqide:search:replace:progress', handler);
                return res;
            }).catch((err: any) => {
                if (handler) ipcRenderer.removeListener('qqqide:search:replace:progress', handler);
                throw err;
            });
        },
    },

    // ---- ai (one-shot AI calls for hover, inline completions, etc.) ----
    ai: {
        hover: (context: string) => ipcRenderer.invoke('qqqide:ai:hover', context),
        search_text: (args: { query: string; paths?: string[]; path?: string; maxResults?: number; timeoutMs?: number }) => ipcRenderer.invoke('qqqide:ai:search_text', args),
        find_files: (args: { pattern: string; paths?: string[]; path?: string; maxResults?: number; timeoutMs?: number }) => ipcRenderer.invoke('qqqide:ai:find_files', args),
        list_files: (args: { path: string; maxResults?: number; timeoutMs?: number }) => ipcRenderer.invoke('qqqide:ai:list_files', args),
        read_file: (args: { path: string; start_line?: number; end_line?: number; sha256?: string }) => ipcRenderer.invoke('qqqide:ai:read_file', args),
        edit_file: (args: { path: string; edits: Array<{ find: string; replace: string; replace_all?: boolean }> }) => ipcRenderer.invoke('qqqide:ai:edit_file', args),
        create_file: (args: { path: string; content: string }) => ipcRenderer.invoke('qqqide:ai:create_file', args),
        delete_file: (args: { path: string }) => ipcRenderer.invoke('qqqide:ai:delete_file', args),
        write_file: (args: { path: string; content: string }) => ipcRenderer.invoke('qqqide:ai:write_file', args),
        search_smart: (args: { query: string; topK?: number; path?: string; regex?: string }) => ipcRenderer.invoke('qqqide:ai:search_smart', args),
    },

    // ---- cache (KV + bucketed file cache rooted at portable.cache) ----
    cache: {
        get: (key: string) => ipcRenderer.invoke('qqqide:cache:get', key),
        put: (key: string, value: any, opts?: any) => ipcRenderer.invoke('qqqide:cache:put', key, value, opts),
        has: (key: string) => ipcRenderer.invoke('qqqide:cache:has', key),
        delete: (key: string) => ipcRenderer.invoke('qqqide:cache:delete', key),
        path: (key: string) => ipcRenderer.invoke('qqqide:cache:path', key),
        bucketPath: (sig: string, ext?: string) => ipcRenderer.invoke('qqqide:cache:bucketPath', sig, ext),
    },

    // ---- state (唯一真理持久化机器: doc/blob/log via shell/state-sqlite.ts) ----
    state: {
        register: (ns: string, schema: any) => ipcRenderer.invoke('qqqide:state:register', ns, schema),
        get: (ns: string, key: string) => ipcRenderer.invoke('qqqide:state:get', ns, key),
        set: (ns: string, key: string, value: any) => ipcRenderer.invoke('qqqide:state:set', ns, key, value),
        setNow: (ns: string, key: string, value: any) => ipcRenderer.invoke('qqqide:state:setNow', ns, key, value),
        append: (ns: string, key: string, event: any) => ipcRenderer.invoke('qqqide:state:append', ns, key, event),
        del: (ns: string, key: string) => ipcRenderer.invoke('qqqide:state:del', ns, key),
        list: (ns: string) => ipcRenderer.invoke('qqqide:state:list', ns),
        flush: () => ipcRenderer.invoke('qqqide:state:flush'),
        flushOne: (ns: string, key: string) => ipcRenderer.invoke('qqqide:state:flushOne', ns, key),
        stats: () => ipcRenderer.invoke('qqqide:state:stats'),
        sql: (query: string, params?: any[]) => ipcRenderer.invoke('qqqide:state:sql', query, params),
        cloud: {
            pull: () => ipcRenderer.invoke('qqqide:state:cloud:pull'),
            push: () => ipcRenderer.invoke('qqqide:state:cloud:push'),
            sync: () => ipcRenderer.invoke('qqqide:state:cloud:sync'),
            setAuth: (auth: { phone: string; token: string; device_name?: string } | null) => ipcRenderer.invoke('qqqide:state:cloud:setAuth', auth),
        },
        // Subscribe to any (ns,key) change. Returns an unsubscribe fn.
        onChange: (cb: (msg: { ns: string; key: string; value: any; deleted: boolean }) => void) => {
            const handler = (_e: any, msg: any) => { try { cb(msg); } catch (err) { console.warn('[state.onChange]', err); } };
            ipcRenderer.on('qqqide:state:changed', handler);
            return () => ipcRenderer.removeListener('qqqide:state:changed', handler);
        },
        // Project-level SQLite (quest.sq3) — separate DB per dbPath
        project: {
            register: (dbPath: string, ns: string, schema: any) => ipcRenderer.invoke('qqqide:state:project:register', dbPath, ns, schema),
            get: (dbPath: string, ns: string, key: string) => ipcRenderer.invoke('qqqide:state:project:get', dbPath, ns, key),
            set: (dbPath: string, ns: string, key: string, value: any) => ipcRenderer.invoke('qqqide:state:project:set', dbPath, ns, key, value),
            setNow: (dbPath: string, ns: string, key: string, value: any) => ipcRenderer.invoke('qqqide:state:project:setNow', dbPath, ns, key, value),
            append: (dbPath: string, ns: string, key: string, event: any) => ipcRenderer.invoke('qqqide:state:project:append', dbPath, ns, key, event),
            del: (dbPath: string, ns: string, key: string) => ipcRenderer.invoke('qqqide:state:project:del', dbPath, ns, key),
            list: (dbPath: string, ns: string) => ipcRenderer.invoke('qqqide:state:project:list', dbPath, ns),
            flush: (dbPath: string) => ipcRenderer.invoke('qqqide:state:project:flush', dbPath),
            flushOne: (dbPath: string, ns: string, key: string) => ipcRenderer.invoke('qqqide:state:project:flushOne', dbPath, ns, key),
            stats: (dbPath: string) => ipcRenderer.invoke('qqqide:state:project:stats', dbPath),
            atomicIncr: (dbPath: string, ns: string, key: string) => ipcRenderer.invoke('qqqide:state:project:atomicIncr', dbPath, ns, key),
            onChange: (dbPath: string, cb: (msg: { dbPath: string; ns: string; key: string; value: any; deleted: boolean }) => void) => {
                const handler = (_e: any, msg: any) => { if (msg && msg.dbPath === dbPath) { try { cb(msg); } catch (err) { console.warn('[state.project.onChange]', err); } } };
                ipcRenderer.on('qqqide:state:project:changed', handler);
                return () => ipcRenderer.removeListener('qqqide:state:project:changed', handler);
            },
        },
    },    // ---- userData (云同步上传/下载：老 qqq AQ 模式 100% 移植) ----
    userData: {
        push: (labels?: any) => ipcRenderer.invoke('qqqide:userdata:push', labels),
        pull: (labels?: any) => ipcRenderer.invoke('qqqide:userdata:pull', labels),
    },

    // ---- qgf (FS 原子读写真理机) ----
    qgf: {
        register: (rootDir: string, ns: string, schema: any) => ipcRenderer.invoke('qqqide:qgf:register', rootDir, ns, schema),
        get: (rootDir: string, ns: string, key: string) => ipcRenderer.invoke('qqqide:qgf:get', rootDir, ns, key),
        set: (rootDir: string, ns: string, key: string, value: any) => ipcRenderer.invoke('qqqide:qgf:set', rootDir, ns, key, value),
        setNow: (rootDir: string, ns: string, key: string, value: any) => ipcRenderer.invoke('qqqide:qgf:setNow', rootDir, ns, key, value),
        append: (rootDir: string, ns: string, key: string, event: any) => ipcRenderer.invoke('qqqide:qgf:append', rootDir, ns, key, event),
        del: (rootDir: string, ns: string, key: string) => ipcRenderer.invoke('qqqide:qgf:del', rootDir, ns, key),
        list: (rootDir: string, ns: string) => ipcRenderer.invoke('qqqide:qgf:list', rootDir, ns),
        flush: (rootDir: string) => ipcRenderer.invoke('qqqide:qgf:flush', rootDir),
        stats: (rootDir: string) => ipcRenderer.invoke('qqqide:qgf:stats', rootDir),
        flushOne: (rootDir: string, ns: string, key: string) => ipcRenderer.invoke('qqqide:qgf:flushOne', rootDir, ns, key),
        // ★ 任意路径原子读写（突破固定目录限制）
        atomicWrite: (absPath: string, data: string) => ipcRenderer.invoke('qqqide:qgf:atomicWrite', absPath, data),
        atomicRead: (absPath: string) => ipcRenderer.invoke('qqqide:qgf:atomicRead', absPath),
        onChange: (cb: (msg: { rootDir: string; ns: string; key: string; value: any; deleted: boolean }) => void) => {
            const handler = (_e: any, msg: any) => { try { cb(msg); } catch (err) { console.warn('[qgf.onChange]', err); } };
            ipcRenderer.on('qqqide:qgf:changed', handler);
            return () => ipcRenderer.removeListener('qqqide:qgf:changed', handler);
        },
    },

    // ---- timeline (文件版本时间线，SHA256去重 + gzip + SQLite) ----
    timeline: {
        record: (args: { projectRoot: string; filePath: string; content: string; source: string; floorId?: string; addedLines?: number; deletedLines?: number }) => ipcRenderer.invoke('qqqide:timeline:record', args),
        versions: (args: { projectRoot: string; filePath: string }) => ipcRenderer.invoke('qqqide:timeline:versions', args),
        content: (args: { projectRoot: string; blobHash: string }) => ipcRenderer.invoke('qqqide:timeline:content', args),
        stat: (filePath: string) => ipcRenderer.invoke('qqqide:timeline:stat', filePath),
        readCurrent: (filePath: string) => ipcRenderer.invoke('qqqide:timeline:readCurrent', filePath),
        listTrackedFiles: (args: { projectRoot: string }) => ipcRenderer.invoke('qqqide:timeline:listTrackedFiles', args),
        captureChanged: (args: { projectRoot: string; sinceMs: number; cwd?: string }) => ipcRenderer.invoke('qqqide:timeline:captureChanged', args),
        openDiffWindow: (args: { filePath: string; beforeBlobHash?: string; afterBlobHash?: string; projectRoot: string }) => ipcRenderer.invoke('qqqide:open-diff-window', args),
        // 用户在 diff 窗口内切换文件时更新主进程映射
        setPath: (newPath: string) => ipcRenderer.send('qqqide:diff:set-path', newPath),
        // op 按钮：在 X 区 editor 打开文件（= roam Q 键）
        openInEditor: (filePath: string) => ipcRenderer.send('qqqide:timeline:open-in-editor', filePath),
        // op 按钮：喂给 AI
        feedToAi: (filePath: string) => ipcRenderer.send('qqqide:timeline:feed-to-ai', filePath),
        // op 按钮：在 Roam 中召回并打开（复用 AI 面板本地链接同一 Roam 定位引擎）
        revealInRoam: (filePath: string) => ipcRenderer.send('qqqide:timeline:reveal-in-roam', filePath),
        // op 下拉：读取焦点面板方向（0左/1中/2右），用于动态标签 ←喂给 AI/喂给 AI/喂给 AI→
        getAiTarget: () => ipcRenderer.invoke('qqqide:timeline:get-ai-target'),
        // 监听主进程推送的 diff 更新（复用已有窗口时触发）
        onDiffUpdate: (cb: (data: { beforeBlobHash?: string; afterBlobHash?: string }) => void) => {
            const handler = (_e: any, data: any) => { try { cb(data); } catch (err) { console.warn('[timeline.onDiffUpdate]', err); } };
            ipcRenderer.on('qqqide:diff:update', handler);
            return () => ipcRenderer.removeListener('qqqide:diff:update', handler);
        },
    },

        // ---- git diff window (独立 BrowserWindow Monaco diff, read-only) ----
    git: {
        openDiff: (args: { filePath: string; projectRoot: string; commitHash?: string; mode?: string; staged?: boolean }) => ipcRenderer.invoke('qqqide:git:open-diff', args),
    },

    // ---- dirty snapshots (跨窗口脏文件共享，Layer 2: IDE 领域内视觉一致) ----
    dirty: {
        set: (filePath: string, content: string) => ipcRenderer.invoke('qqqide:dirty:set', filePath, content).catch(() => {}),
        get: (filePath: string) => ipcRenderer.invoke('qqqide:dirty:get', filePath),
        remove: (filePath: string) => ipcRenderer.invoke('qqqide:dirty:remove', filePath).catch(() => {}),
        list: () => ipcRenderer.invoke('qqqide:dirty:list'),
    },

    // ---- hash (xxh64 fast + sha256 strong, with mtime cache) ----
    hash: {
        file: (p: string, mode?: 'fast' | 'strong' | 'both') => ipcRenderer.invoke('qqqide:hash:file', p, mode),
        buffer: (b64: string, mode?: 'fast' | 'strong' | 'both') => ipcRenderer.invoke('qqqide:hash:buffer', b64, mode),
    },

    // ---- media (ffmpeg-backed thumbnail / transcode / probe via qz) ----
    media: {
        thumb: (opts: any) => ipcRenderer.invoke('qqqide:media:thumb', opts),
        transcode: (opts: any) => ipcRenderer.invoke('qqqide:media:transcode', opts),        probe: (src: string) => ipcRenderer.invoke('qqqide:media:probe', src),
        // ★ 播放器「媒体信息」详情（[!] 钮悬停详情框；2026-10-03 q319）
        info: (src: string) => ipcRenderer.invoke('qqqide:media:info', src),
        ffmpegPath: () => ipcRenderer.invoke('qqqide:media:ffmpegPath'),
        preview: (opts: any) => ipcRenderer.invoke('qqqide:media:preview', opts),
        textPreview: (opts: any) => ipcRenderer.invoke('qqqide:media:textPreview', opts),
        // ★ 状态栏 wq 卡片：缓存占用读数（媒体缓存 40MB / 转码缓存 2GB；只读）
        cacheStats: () => ipcRenderer.invoke('qqqide:media:cacheStats'),
        // ★ 手动清理（唯一入口）：只清可再生派生品（媒体桶 h/ + 转码区 play/），永不碰 _qqqvault
        cleanCache: (opts?: { bucket?: boolean; play?: boolean }) => ipcRenderer.invoke('qqqide:media:cleanCache', opts),
        // ★ 悬浮层转码兜底（2026-09-21）：avi/psd/prores 等原生不解格式 → ffmpeg 转码可播产物
        playable: (opts: any) => ipcRenderer.invoke('qqqide:media:playable', opts),
        playableCancel: (reqId: string) => ipcRenderer.invoke('qqqide:media:playableCancel', reqId),
        onPlayableProgress: (cb: (m: { reqId: string; pct: number }) => void) => {
            const handler = (_e: any, m: any) => { try { cb(m); } catch { /* ignore */ } };
            ipcRenderer.on('qqqide:media:playable:progress', handler);
            return () => ipcRenderer.removeListener('qqqide:media:playable:progress', handler);
        },
        // ★ 渐进转码（MSE 边转边播；2026-10-02）：启动返回 {mode:'stream',codec,duration} 后，分片经事件流式下送；
        //   渲染层按 seq 喂 MediaSource；ack 供主进程流控（大文件背压）；终局 = done/fail 事件。
        playableStream: (opts: any) => ipcRenderer.invoke('qqqide:media:playableStream', opts),
        playableStreamAck: (reqId: string, bytes: number) => {
            try { ipcRenderer.send('qqqide:media:playableStreamAck', reqId, bytes); } catch { /* ignore */ }
        },
        onPlayableStreamEvent: (cb: (m: any) => void) => {
            const handler = (_e: any, m: any) => { try { cb(m); } catch { /* ignore */ } };
            ipcRenderer.on('qqqide:media:playableStreamEvent', handler);
            return () => ipcRenderer.removeListener('qqqide:media:playableStreamEvent', handler);
        },
    },

    // ---- key (global shortcut bridge; per-window/iframe handled in renderer) ----
    key: {
        registerGlobal: (accel: string, id: string) => ipcRenderer.invoke('qqqide:key:registerGlobal', accel, id),
        unregisterGlobal: (accel: string) => ipcRenderer.invoke('qqqide:key:unregisterGlobal', accel),
        unregisterAllGlobal: () => ipcRenderer.invoke('qqqide:key:unregisterAllGlobal'),
        onGlobal: (cb: (msg: { id: string; accel: string }) => void) => {
            const handler = (_e: any, msg: any) => cb(msg);
            ipcRenderer.on('qqqide:key:global', handler);
            return () => ipcRenderer.removeListener('qqqide:key:global', handler);
        },
    },    // ---- download (SmartHttpDownloader via shell/download-service.ts) ----
    // toFile = 程序化取字节（AI 工具/图像资产）——进程内实现，不依赖任何外部程序。
    download: {
        start: (opts: any) => ipcRenderer.invoke('qqqide:download:start', opts),
        cancel: (id: string) => ipcRenderer.invoke('qqqide:download:cancel', id),
        list: () => ipcRenderer.invoke('qqqide:download:list'),
        toFile: (req: any) => ipcRenderer.invoke('qqqide:download:toFile', req),
        onProgress: (cb: (entry: any) => void) => {
            const handler = (_e: any, entry: any) => { try { cb(entry); } catch (err) { console.warn('[download.onProgress]', err); } };
            ipcRenderer.on('qqqide:download:progress', handler);
            return () => ipcRenderer.removeListener('qqqide:download:progress', handler);
        },
    },

    // ---- paste-dl（网页粘贴媒体下载机器：shell/paste-fetch.ts；老 q3 dow.js 移植 = 安全档位 11 开关 + yt-dlp 平台视频）----
    pasteDl: {
        fetch: (payload: any) => ipcRenderer.invoke('qqqide:paste-dl:fetch', payload),
        cancel: (jobId: string) => ipcRenderer.invoke('qqqide:paste-dl:cancel', jobId),
        onProgress: (cb: (msg: any) => void) => {
            const handler = (_e: any, msg: any) => { try { cb(msg); } catch (err) { console.warn('[pasteDl.onProgress]', err); } };
            ipcRenderer.on('qqqide:paste-dl:progress', handler);
            return () => ipcRenderer.removeListener('qqqide:paste-dl:progress', handler);
        },
        // 网页抓取（URL 粘贴 → 视频嗅探；返回 {ok,html,charset,finalUrl} 或 {ok,directKind}）
        fetchPage: (payload: any) => ipcRenderer.invoke('qqqide:paste-dl:fetch-page', payload),
        // cookies 文件夹（风控自救：确保目录存在+落使用说明；返回 {ok,dir}，由调用方走 shell.openPath 打开）
        cookiesDir: () => ipcRenderer.invoke('qqqide:paste-dl:cookies-dir'),
        // cookies 一键获取（「在 qd 内登录」）：打开 qd 内登录窗口；登录完成自动保存并广播 cookies-saved
        loginCookies: (siteUrl?: string) => ipcRenderer.invoke('qqqide:paste-dl:cookie-login', { siteUrl: siteUrl || '' }),
        onCookiesSaved: (cb: (msg: any) => void) => {
            const handler = (_e: any, msg: any) => { try { cb(msg); } catch (err) { console.warn('[pasteDl.onCookiesSaved]', err); } };
            ipcRenderer.on('qqqide:paste-dl:cookies-saved', handler);
            return () => ipcRenderer.removeListener('qqqide:paste-dl:cookies-saved', handler);
        },
    },

    // ---- export（文档导出机：export doc / export Zip（老 q3 移植），2026-09-18）----
    export: {
        doc: (payload: any) => ipcRenderer.invoke('qqqide:export:doc', payload),
        zip: (payload: any) => ipcRenderer.invoke('qqqide:export:zip', payload),
        cancel: (jobId: string) => ipcRenderer.invoke('qqqide:export:cancel', jobId),
        onProgress: (cb: (msg: any) => void) => {
            const handler = (_e: any, msg: any) => { try { cb(msg); } catch (err) { console.warn('[export.onProgress]', err); } };
            ipcRenderer.on('qqqide:export:progress', handler);
            return () => ipcRenderer.removeListener('qqqide:export:progress', handler);
        },
    },

    // ---- update（mac 应用内更新机制 v0: 检查/下载/暂存/换装，2026-09-18；升级健康快照 2026-09-22）----
    //   Windows 无应用内更新（更新由 C 启动器托管）→ mac-updater 全平台注册，非 mac 返回 unsupported。
    //   health = 升级健康快照（全平台本地文件只读：版本/更新状态/失败数/暂存态，设置面板消费）。
    update: {
        health: () => ipcRenderer.invoke('qqqide:update:health'),
        // ★ 诊断通道（2026-09-22）：核心失败/更新日志本机只读尾段 + 合成报告落盘（零网络零自动外发）
        diag: () => ipcRenderer.invoke('qqqide:update:diag'),
        diagFile: (id: string) => ipcRenderer.invoke('qqqide:update:diag:file', id),
        diagReport: () => ipcRenderer.invoke('qqqide:update:diag:report'),
        macState: () => ipcRenderer.invoke('qqqide:update:mac-state'),
        macCheck: () => ipcRenderer.invoke('qqqide:update:mac-check'),
        macApply: () => ipcRenderer.invoke('qqqide:update:mac-apply'),
        onMacState: (cb: (msg: any) => void) => {
            const handler = (_e: any, msg: any) => { try { cb(msg); } catch (err) { console.warn('[update.onMacState]', err); } };
            ipcRenderer.on('qqqide:update:mac-state', handler);
            return () => ipcRenderer.removeListener('qqqide:update:mac-state', handler);
        },
    },

    // ---- boot info (read once on startup) ----
    boot: {
        getInfo: () => ipcRenderer.invoke('qqqide:boot:info'),
        retry: () => ipcRenderer.invoke('qqqide:boot:retry'),
        probe: () => ipcRenderer.invoke('qqqide:boot:probe'),
    },

    // ---- gaeaProcess (通用 gaea process-type goods 进程管理) ----
    // lifecycle: 'attached'=随主窗口生死 / 'independent'=独立程序
    gaeaProcess: {
        start: (goodsId: string, scriptPath: string, runtime?: string, lifecycle?: string, allowMultiple?: boolean) => ipcRenderer.invoke('qqqide:gaea-process:start', goodsId, scriptPath, runtime, lifecycle, allowMultiple),
        stop: (goodsId: string) => ipcRenderer.invoke('qqqide:gaea-process:stop', goodsId),
        status: (goodsId: string) => ipcRenderer.invoke('qqqide:gaea-process:status', goodsId),
        getAutoStart: (goodsId: string) => ipcRenderer.invoke('qqqide:gaea-process:get-auto-start', goodsId),
        setAutoStart: (goodsId: string, v: boolean, meta?: { scriptPath?: string; runtime?: string; lifecycle?: string; allowMultiple?: boolean }) => ipcRenderer.invoke('qqqide:gaea-process:set-auto-start', goodsId, v, meta),
        onStatusChanged: (cb: (goodsId: string, running: boolean, pid: number | null) => void) => {
            const handler = (_e: any, data: { goodsId: string; running: boolean; pid: number | null }) => cb(data.goodsId, data.running, data.pid);
            ipcRenderer.on('qqqide:gaea-process:status-changed', handler);
            return () => ipcRenderer.removeListener('qqqide:gaea-process:status-changed', handler);
        },
        getSettings: (goodsId: string) => ipcRenderer.invoke('qqqide:gaea-process:get-settings', goodsId),
        setSetting: (goodsId: string, key: string, value: any) => ipcRenderer.invoke('qqqide:gaea-process:set-setting', goodsId, key, value),
    },

    // ---- desktop shortcut（所有权对账；开关真值 = OS 级账本，跨绿色包/跨实例一致）----
    desktop: {
        // 写期望状态（on = 恰好 1 个 / off = 0 个）并立即对账；返回 { ok, action, kept, removed, failed, count }
        syncShortcut: (enabled: boolean) => ipcRenderer.invoke('qqqide:desktop:sync-shortcut', enabled),
        // 读 OS 账本真值（enabled: null = 账本未写过 → 渲染层把本包历史选择迁进账本）
        shortcutState: () => ipcRenderer.invoke('qqqide:desktop:shortcut-state'),
    },

    // ---- 一键任务（空白面板默认任务卡；动作白名单在 shell/task-ops.ts）----
    tasks: {
        probe: () => ipcRenderer.invoke('qqqide:task:probe'),
        run: (id: string, opts?: any) => ipcRenderer.invoke('qqqide:task:run', id, opts),
        onProgress: (cb: (msg: any) => void) => {
            const handler = (_e: any, msg: any) => { try { cb(msg); } catch (err) { console.warn('[tasks.onProgress]', err); } };
            ipcRenderer.on('qqqide:task:progress', handler);
            return () => ipcRenderer.removeListener('qqqide:task:progress', handler);
        },
    },

    // ---- sysPy (系统解释器：.py/.js 关联 → 内置 Python/Node，一次性写入只管当；target 缺省 = python) ----
    sysPy: {
        check: (target?: string) => ipcRenderer.invoke('qqqide:syspy:check', target),
        apply: (target?: string) => ipcRenderer.invoke('qqqide:syspy:apply', target),
        remove: (target?: string) => ipcRenderer.invoke('qqqide:syspy:remove', target),
        picker: (target?: string) => ipcRenderer.invoke('qqqide:syspy:picker', target),
        finalize: (target?: string) => ipcRenderer.invoke('qqqide:syspy:finalize', target),
    },

    // ---- kope (剪贴板历史, sql.js 直接读写 kope.sq3) ----
    kope: {
        getHistory: (limit?: number, offset?: number, keyword?: string) => ipcRenderer.invoke('qqqide:kope:getHistory', limit, offset, keyword),
        getStats: () => ipcRenderer.invoke('qqqide:kope:getStats'),
        togglePin: (id: number) => ipcRenderer.invoke('qqqide:kope:togglePin', id),
        deleteItem: (id: number) => ipcRenderer.invoke('qqqide:kope:deleteItem', id),
    },

    // ---- wsState (工作空间记忆 OS 级持久化, sql.js → %LOCALAPPDATA%/qqqide/ws.sq3) ----
    //   独立库: 删除工作空间记忆只动 ws.sq3, 不污染 ai.sq3 的 sortPrefs/recent 等记忆块
    wsState: {
        get: (key: string) => ipcRenderer.invoke('qqqide:ws-state:get', key),
        set: (key: string, value: any) => ipcRenderer.invoke('qqqide:ws-state:set', key, value),
        del: (key: string) => ipcRenderer.invoke('qqqide:ws-state:del', key),
        getAll: () => ipcRenderer.invoke('qqqide:ws-state:getAll'),
        onChanged: (cb: (msg: { key: string; value: any; deleted?: boolean }) => void) => {
            const handler = (_e: any, msg: any) => { try { cb(msg); } catch (err) { console.warn('[wsState.onChanged]', err); } };
            ipcRenderer.on('qqqide:ws-state:changed', handler);
            return () => ipcRenderer.removeListener('qqqide:ws-state:changed', handler);
        },
    },

    // ---- searchState (goods search 搜索记忆 OS 级持久化, sql.js → %LOCALAPPDATA%/qqqide/search.sq3) ----
    //   2026-08-09 F6: 用户技能偏好(搜索词/替换/范围/仅限/排除) OS 级单一真理源, 逐 key LWW 合并防多窗口大脑分裂
    searchState: {
        get: (key: string) => ipcRenderer.invoke('qqqide:search-state:get', key),
        set: (key: string, value: any) => ipcRenderer.invoke('qqqide:search-state:set', key, value),
        setNow: (key: string, value: any) => ipcRenderer.invoke('qqqide:search-state:setNow', key, value),
        del: (key: string) => ipcRenderer.invoke('qqqide:search-state:del', key),
        getAll: () => ipcRenderer.invoke('qqqide:search-state:getAll'),
        onChanged: (cb: (msg: { key: string; value: any; deleted?: boolean }) => void) => {
            const handler = (_e: any, msg: any) => { try { cb(msg); } catch (err) { console.warn('[searchState.onChanged]', err); } };
            ipcRenderer.on('qqqide:search-state:changed', handler);
            return () => ipcRenderer.removeListener('qqqide:search-state:changed', handler);
        },
    },

    // ---- aiState (AI 视口 OS 级持久化, sql.js → %LOCALAPPDATA%/qqqide/ai.sq3) ----
    aiState: {
        get: (key: string) => ipcRenderer.invoke('qqqide:ai-state:get', key),
        set: (key: string, value: any) => ipcRenderer.invoke('qqqide:ai-state:set', key, value),
        del: (key: string) => ipcRenderer.invoke('qqqide:ai-state:del', key),
        getAll: () => ipcRenderer.invoke('qqqide:ai-state:getAll'),
        onChanged: (cb: (msg: { key: string; value: any; deleted?: boolean }) => void) => {
            const handler = (_e: any, msg: any) => { try { cb(msg); } catch (err) { console.warn('[aiState.onChanged]', err); } };
            ipcRenderer.on('qqqide:ai-state:changed', handler);
            return () => ipcRenderer.removeListener('qqqide:ai-state:changed', handler);
        },
    },

    // ---- roam (文件资源管理器 OS 级持久化, sql.js → roam.sq3) ----
    roam: {
        get: (key: string) => ipcRenderer.invoke('qqqide:roam:get', key),
        set: (key: string, value: any) => ipcRenderer.invoke('qqqide:roam:set', key, value),
        getAll: () => ipcRenderer.invoke('qqqide:roam:getAll'),
        onChanged: (cb: (msg: { key: string; value: any }) => void) => {
            const handler = (_e: any, msg: any) => { try { cb(msg); } catch (err) { console.warn('[roam.onChanged]', err); } };
            ipcRenderer.on('qqqide:roam:changed', handler);
            return () => ipcRenderer.removeListener('qqqide:roam:changed', handler);
        },
        // 自动感知外部变化 (q3 autoWatchChanges 移植, 默认开): 主进程 fs.watch 当前目录
        watchDir: (dir: string) => ipcRenderer.invoke('qqqide:roam:watch', dir),
        watchMark: () => ipcRenderer.invoke('qqqide:roam:watch-mark'),
        onFsChanged: (cb: () => void) => {
            const handler = (_e: any) => { try { cb(); } catch (err) { console.warn('[roam.onFsChanged]', err); } };
            ipcRenderer.on('qqqide:roam:fs-changed', handler);
            return () => ipcRenderer.removeListener('qqqide:roam:fs-changed', handler);
        },
    },

    // ---- crashNet (天罗地网事件上报, fire-and-forget — 渲染层崩溃/主进程强杀前最后动作) ----
    crashNet: {
        log: (evt: any) => { try { ipcRenderer.send('qqqide:crashnet:event', evt); } catch (_) { } },
    },

    // ---- projectLock (项目锁 CP 硬互斥, 主进程原子仲裁 2026-08-10) ----
    projectLock: {
        claim: (folder: string) => ipcRenderer.invoke('qqqide:project:claim', folder),
        release: (folder?: string) => ipcRenderer.invoke('qqqide:project:release', folder),
        query: (folder: string) => ipcRenderer.invoke('qqqide:project:query', folder),
        onLockLost: (cb: (msg: { folder: string; winId: number }) => void) => {
            const handler = (_e: any, msg: any) => { try { cb(msg); } catch (err) { console.warn('[projectLock.onLockLost]', err); } };
            ipcRenderer.on('qqqide:project:lock-lost', handler);
            return () => ipcRenderer.removeListener('qqqide:project:lock-lost', handler);
        },
    },

    // ---- kmd (goods 终端, v1 行模式 — 输出流式推送, 键入走 write) ----
    kmd: {
        spawn: (id: string, shellType: string, cwd: string) => ipcRenderer.invoke('qqqide:kmd:spawn', { id, shellType, cwd }),
        write: (id: string, text: string) => ipcRenderer.invoke('qqqide:kmd:write', id, text),
        interrupt: (id: string) => ipcRenderer.invoke('qqqide:kmd:interrupt', id),
        kill: (id: string, opts?: any) => ipcRenderer.invoke('qqqide:kmd:kill', id, opts),
        list: () => ipcRenderer.invoke('qqqide:kmd:list'),
        onOutput: (cb: (msg: { id: string; stream: string; data: string }) => void) => {
            const handler = (_e: any, msg: any) => { try { cb(msg); } catch (err) { console.warn('[kmd.onOutput]', err); } };
            ipcRenderer.on('qqqide:kmd:output', handler);
            return () => ipcRenderer.removeListener('qqqide:kmd:output', handler);
        },
        onExit: (cb: (msg: { id: string; code: number }) => void) => {
            const handler = (_e: any, msg: any) => { try { cb(msg); } catch (err) { console.warn('[kmd.onExit]', err); } };
            ipcRenderer.on('qqqide:kmd:exit', handler);
            return () => ipcRenderer.removeListener('qqqide:kmd:exit', handler);
        },
        onRestarted: (cb: (msg: { id: string }) => void) => {
            const handler = (_e: any, msg: any) => { try { cb(msg); } catch (err) { console.warn('[kmd.onRestarted]', err); } };
            ipcRenderer.on('qqqide:kmd:restarted', handler);
            return () => ipcRenderer.removeListener('qqqide:kmd:restarted', handler);
        },
    },

    // ---- qmd (goods 真终端, ConPTY 全交互 — xterm.js 网格 + raw 字节透传) ----
    qmd: {
        spawn: (id: string, shellType: string, cwd: string, cols?: number, rows?: number) => ipcRenderer.invoke('qqqide:qmd:spawn', { id, shellType, cwd, cols, rows }),
        write: (id: string, text: string) => ipcRenderer.invoke('qqqide:qmd:write', id, text),
        resize: (id: string, cols: number, rows: number) => ipcRenderer.invoke('qqqide:qmd:resize', id, cols, rows),
        kill: (id: string, opts?: any) => ipcRenderer.invoke('qqqide:qmd:kill', id, opts),
interrupt: (id: string) => ipcRenderer.invoke('qqqide:qmd:interrupt', id),
        list: () => ipcRenderer.invoke('qqqide:qmd:list'),
        onReady: (cb: (msg: { id: string; pid: string }) => void) => {
            const handler = (_e: any, msg: any) => { try { cb(msg); } catch (err) { console.warn('[qmd.onReady]', err); } };
            ipcRenderer.on('qqqide:qmd:ready', handler);
            return () => ipcRenderer.removeListener('qqqide:qmd:ready', handler);
        },
        onOutput: (cb: (msg: { id: string; data: string }) => void) => {
            const handler = (_e: any, msg: any) => { try { cb(msg); } catch (err) { console.warn('[qmd.onOutput]', err); } };
            ipcRenderer.on('qqqide:qmd:output', handler);
            return () => ipcRenderer.removeListener('qqqide:qmd:output', handler);
        },
        onExit: (cb: (msg: { id: string; code: number; error?: string }) => void) => {
            const handler = (_e: any, msg: any) => { try { cb(msg); } catch (err) { console.warn('[qmd.onExit]', err); } };
            ipcRenderer.on('qqqide:qmd:exit', handler);
            return () => ipcRenderer.removeListener('qqqide:qmd:exit', handler);
        },
        onRestarted: (cb: (msg: { id: string }) => void) => {
            const handler = (_e: any, msg: any) => { try { cb(msg); } catch (err) { console.warn('[qmd.onRestarted]', err); } };
            ipcRenderer.on('qqqide:qmd:restarted', handler);
            return () => ipcRenderer.removeListener('qqqide:qmd:restarted', handler);
        },
    },

    // ---- main-process memory watchdog (crash-net 广播 qqqide:mem:warning, 2026-08-20) ----
    // ---- 启动包内存真理机器 (mem-meter 广播 qqqide:mem:metrics, 2026-08-29) ----
    mem: {
        onWarning: (cb: (data: { heapMB: number; rssMB: number }) => void) => {
            const handler = (_e: unknown, data: any) => { try { cb(data); } catch (err) { console.warn('[mem.onWarning]', err); } };
            ipcRenderer.on('qqqide:mem:warning', handler);
            return () => ipcRenderer.removeListener('qqqide:mem:warning', handler);
        },
        onMetrics: (cb: (data: any) => void) => {
            const handler = (_e: unknown, data: any) => { try { cb(data); } catch (err) { console.warn('[mem.onMetrics]', err); } };
            ipcRenderer.on('qqqide:mem:metrics', handler);
            return () => ipcRenderer.removeListener('qqqide:mem:metrics', handler);
        },
        getMetrics: () => ipcRenderer.invoke('qqqide:mem:get-metrics'),
        // 24h 曲线全量（hover 面板首拉，之后增量广播）
        history: () => ipcRenderer.invoke('qqqide:mem:history'),
        // v13: 清除曲线脏历史——scope 'mem'/'cpu'/'all'（v7 定案各区独立 reset），广播全窗口同步
        reset: (scope?: string) => ipcRenderer.invoke('qqqide:mem:reset', scope),
        // ★ 刷新释放（2026-10-02）：按渲染进程 pid → 对应窗口 webContents.reload()（回收该窗口内存）
        release: (pid: number) => ipcRenderer.invoke('qqqide:mem:release', pid),
        onReset: (cb: (scope?: string) => void) => {
            const handler = (_e: unknown, data: any) => { try { cb(data && data.scope); } catch (err) { console.warn('[mem.onReset]', err); } };
            ipcRenderer.on('qqqide:mem:reset', handler);
            return () => ipcRenderer.removeListener('qqqide:mem:reset', handler);
        },
    },    // ---- squad (窗口编队, OS 级 %LOCALAPPDATA%/qqqide/squads.json) ----
    squad: {
        get: () => ipcRenderer.invoke('qqqide:squad:get'),
        set: (slot: string) => ipcRenderer.invoke('qqqide:squad:set', slot),
        onChanged: (cb: () => void) => {
            const handler = () => { try { cb(); } catch (err) { console.warn('[squad.onChanged]', err); } };
            ipcRenderer.on('qqqide:squad:changed', handler);
            return () => ipcRenderer.removeListener('qqqide:squad:changed', handler);
        },
    },

    // ---- secure（安全存储 — safeStorage/DPAPI；BYOK 密钥加密等，2026-09-16）----
    secure: {
        available: () => ipcRenderer.invoke('qqqide:secure:available'),
        encrypt: (text: string) => ipcRenderer.invoke('qqqide:secure:encrypt', text),
        decrypt: (b64: string) => ipcRenderer.invoke('qqqide:secure:decrypt', b64),
    },

    // ---- player（独立播放器窗，2026-10-02 q319 单宿主大整改 v9）----
    //   唯一打开入口 = Roam Q（shell-rpc 泛化转发 bridge.player.open）；每窗独立会话（主进程按 e.sender 归属）；
    //   stow/return/cardHandoff/handoff/queue/claim 等旧多宿主机制已全部删除（禁加回）
    player: {
        open: (payload?: any) => ipcRenderer.invoke('qqqide:player:open', payload),
        append: (payload?: any) => ipcRenderer.invoke('qqqide:player:append', payload),
        getSession: () => ipcRenderer.invoke('qqqide:player:session'),
        setSession: (s: any) => ipcRenderer.invoke('qqqide:player:setSession', s),
        setTitle: (name: string) => ipcRenderer.invoke('qqqide:player:setTitle', name),
        setPin: (on: boolean) => ipcRenderer.invoke('qqqide:player:setPin', on),
        minimize: () => ipcRenderer.invoke('qqqide:player:minimize'),
        maximize: () => ipcRenderer.invoke('qqqide:player:maximize'),
        onMaxState: (cb: (maxed: boolean) => void) => {
            const handler = (_e: unknown, maxed: any) => { try { cb(!!maxed); } catch (err) { console.warn('[player.onMaxState]', err); } };
            ipcRenderer.on('qqqide:player:maxstate', handler);
            return () => ipcRenderer.removeListener('qqqide:player:maxstate', handler);
        },
        onAppend: (cb: (payload: any) => void) => {
            const handler = (_e: unknown, payload: any) => { try { cb(payload); } catch (err) { console.warn('[player.onAppend]', err); } };
            ipcRenderer.on('qqqide:player:append', handler);
            return () => ipcRenderer.removeListener('qqqide:player:append', handler);
        },
        reveal: (p: string) => ipcRenderer.invoke('qqqide:player:reveal', p),
        revealMode: () => ipcRenderer.invoke('qqqide:player:reveal-mode'),
        close: () => ipcRenderer.invoke('qqqide:player:close'),
        // ★ 定时关机（v25）：定时面板勾选「定时关机」→ 到点暂停一切播放后执行系统关机（三平台；壳层裁决命令映射）
        scheduledShutdown: () => ipcRenderer.invoke('qqqide:player:scheduled-shutdown'),
        // ★ 播放器履历埋点（2026-10-29）：媒体引擎 mount 内唯一调用点（n/sec/a/v/nat/tx/tw）——
        //   壳层按域分派（宿主域 → player-vig.host.json / IDE 域 → vig.json 'player' 模块），wq-ping 合并上报
        vig: (add: Record<string, number>) => ipcRenderer.invoke('qqqide:player:vig', add).catch(() => { }),
    },

    // ---- fileAssoc（文件关联；2026-10-03 播放器定案 + 2026-10-07 编辑器域）----
    //   apply         = 媒体全量夺默认（播放器窗头部 ★ 钮；win=HKCU 注册表机 / mac=LaunchServices / linux xdg-mime）
    //   applyEditor   = 参与族夺默认（设置行〔设为默认〕）
    //   editorCatalog = 五组明细 + 参与清单（`1 by 1` 子卡片渲染源；壳层唯一真理源）
    //   editorState   = 逐扩展真实归属 { ext: 'taken'|'cand'|'free' }（Windows 只读快照；其余平台 unsupported）
    //   setEditorOff  = `1 by 1` 勾选变更唯一写入口（落盘 + 立即归还 + 重注册，返回 released 清单）
    //   settings      = 系统「默认应用」设置页（被拦截场景的手动兜底通道）
    fileAssoc: {
        apply: () => ipcRenderer.invoke('qqqide:fileassoc:apply'),
        applyEditor: () => ipcRenderer.invoke('qqqide:fileassoc:apply-editor'),
        editorCatalog: () => ipcRenderer.invoke('qqqide:fileassoc:editor-catalog'),
        editorState: () => ipcRenderer.invoke('qqqide:fileassoc:editor-state'),
        setEditorOff: (off?: string[]) => ipcRenderer.invoke('qqqide:fileassoc:set-editor-off', off),
        settings: () => ipcRenderer.invoke('qqqide:fileassoc:settings'),
    },

};

contextBridge.exposeInMainWorld('qqqideBridge', QQQ);
