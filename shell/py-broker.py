# Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

#!/usr/bin/env python3
"""py-broker.py — 跨平台窗口管理 broker for qqqide.
常驻子进程。stdin 读 JSON 行命令，stdout 返回 JSON 行响应。
职责:
  1. DevTools 窗口改名 (Win: ctypes / Mac: osascript / Linux: Xlib)
  2. ★ 窗口编队热键 (Win: GetAsyncKeyState 轮询 / mac/Linux: pynput 钩子): Space + {1,2,q,w,a,s,z,x} 召回编队窗口
  3. 启动包内存+CPU 快照 (Win: NtQuerySystemInformation / mac: libproc / Linux: /proc) — mem-meter 每 5s 调用
     ★ 和弦唯一语义（2026-10-02 q319 定案）：空格必须先按下且持续按住（物理键态·心跳续期）→ 槽位键按下才召唤；
       反向/就近时间窗/Alt 修饰键/聚焦声明全部不存在——「没有其他任何逻辑」；目标已在最前 → 跳过。
       播放器窗侧配合：空格按住期间槽位键由其引擎全屏蔽 + 空格松键才切换（响应延迟换和弦纯净，详 core/media-engine.js）
     Truth: %LOCALAPPDATA%/qqqide/squads.json (Electron 主进程唯一写入者, 本进程只读)
     → 召回结果以 {type:"event", event:"summon"} 主动上报主进程 (播放音效反馈)
日志: 写入 {appRoot}/Data/Logs/_py_broker.log
"""
import sys
import json
import os
import platform
import traceback
import threading
import time
from datetime import datetime

OS = platform.system()
LOG_FILE = None  # 由外部通过 --log-file 参数或环境变量设置


_LOG_MAX_BYTES = 1024 * 1024  # ★ 单文件上限（2026-09-24 轮转：曾无上限 append，客户实例 28MB）
_snap_log_n = 0  # ★ mem-snapshot 日志降频计数器（2026-09-24：每 12 次快照 ≈1 分钟记一行）


def _log(msg: str):
    """写入日志文件（超 1MB 滚为 .old 单代覆盖）"""
    global LOG_FILE
    if not LOG_FILE:
        return
    try:
        ts = datetime.now().strftime("%H:%M:%S.%f")[:-3]
        try:
            if os.path.getsize(LOG_FILE) > _LOG_MAX_BYTES:
                try:
                    os.remove(LOG_FILE + ".old")
                except OSError:
                    pass
                os.replace(LOG_FILE, LOG_FILE + ".old")
        except OSError:
            pass
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(f"{ts} {msg}\n")
    except Exception:
        pass


# =============================================================================
#  ★ 启动包集合内存+CPU 快照 — NtQuerySystemInformation (Win) ~7.5ms/次
#   画圈 = 主进程 + 全部后代进程树（递归）: IDE 本体 + py-broker + miniaudio +
#   goods python 全家。Σ 专用工作集（SYSTEM_PROCESS_INFORMATION offset 8
#   LARGE_INTEGER, 任务管理器「内存」列同口径——2026-08-29 实测 8/8 逐字节
#   命中 WMI WorkingSetPrivate）。CPU 差分原料: UserTime @ 0x28 + KernelTime
#   @ 0x30（各 8 字节 LARGE_INTEGER, 100ns ticks, 同结构体链——ImageName
#   @ 0x38/0x40 已实测验证, 前两字段位置必然正确, 2026-08-29 F36 实测 8/8
#   命中任务管理器）。mem-meter 每 5s 调用一次, 差分算利用率。
# =============================================================================
#  ★ v29 通道绝缘（2026-09-09 q209 f76 定案，替代 v28 分类层——废弃即删）：
#    统计圈 = 纯血缘进程树（受管通道圈）。唯一污染源 = win32 打开通道（openExternal/openPath
#    的 ShellExecuteW 由调用进程直接 CreateProcess → 目标 PPID = 主进程永久收养，F75 实测
#    solar-local.html → chrome×38 ≈2GB 入圈）。根治：打开通道全 relay 化（cmd /c start 毫秒
#    退出 → 目标 PPID = 已死 relay → 血缘结构性不可达）；POSIX open/xdg-open 天然同语义。
#    跨平台同一逻辑：受管 = 入圈，打开 = 交给系统（毫秒中转不留后代），零分类零登记。
#    v28 的 own/external exe 路径分类 + 外圈雷达 + pkgRoot 传参整体废弃（2026-09-09）。

def _win_mem_snapshot(root_pid: int):
    """NtQuery 全系统进程表 → root_pid + 全部后代（纯血缘进程树，v29 通道绝缘）。
    返回 {totalMB, nodes, ncpu, rows, nwin} 或 None。rows 的 ws 单位 KB；
    ut/kt = 100ns ticks（mem-meter 差分）。"""
    import ctypes
    import struct as _struct
    ntdll = ctypes.WinDLL('ntdll', use_last_error=True)
    # ★ NTSTATUS 无符号铁律（2026-09-15 实锤）：NtQuerySystemInformation 默认 restype=c_int
    #   → 失败码高位=1 被 ctypes 变负（0xC0000004 → -1073741820），与 Python 正数常量
    #   比较恒不等 → 缓冲不足时永不重试、静默 return None（进程表突破 1MB 后快照全灭，
    #   状态栏恒显示 --）。修复 = 显式 c_ulong + 掩码比较 + 失败落日志（防再静默）。
    ntdll.NtQuerySystemInformation.restype = ctypes.c_ulong
    ntdll.NtQuerySystemInformation.argtypes = [ctypes.c_ulong, ctypes.c_void_p, ctypes.c_ulong, ctypes.c_void_p]
    STATUS_INFO_LENGTH_MISMATCH = 0xC0000004
    buf = None
    last_status = 0
    for size in (1 << 20, 4 << 20, 16 << 20, 64 << 20):
        b = ctypes.create_string_buffer(size)
        status = ntdll.NtQuerySystemInformation(5, b, size, None)  # 5 = SystemProcessInformation
        if status == 0:
            buf = b
            break
        last_status = status & 0xFFFFFFFF
        if last_status != STATUS_INFO_LENGTH_MISMATCH:
            break
    if buf is None:
        _log(f"mem-snapshot: NtQuery failed status=0x{last_status:08X} (buffers 1/4/16/64MB tried)")
        return None
    raw = buf.raw
    n = len(raw)
    base = ctypes.addressof(b)  # 缓冲区基址（ImageName.Buffer 指针换算偏移用）
    procs = {}
    off = 0
    while off + 8 <= n:
        next_off = _struct.unpack_from('<I', raw, off)[0]
        pid = _struct.unpack_from('<Q', raw, off + 80)[0]
        ppid = _struct.unpack_from('<Q', raw, off + 88)[0]
        if pid:
            # ImageName UNICODE_STRING @ 0x38: Length(2) MaxLen(2) pad(4) Buffer(8)
            name_len = _struct.unpack_from('<H', raw, off + 0x38)[0]
            name_ptr = _struct.unpack_from('<Q', raw, off + 0x40)[0]
            name = ''
            noff = name_ptr - base if name_ptr else -1
            if 0 <= noff < n and name_len > 0:
                try:
                    name = raw[noff:noff + name_len].decode('utf-16-le', 'replace')
                    name = name.split('\\')[-1]
                except Exception:
                    name = ''
            # (ppid, private_ws_bytes, name, ut_ticks, kt_ticks) — ut@0x28 kt@0x30 (100ns)
            procs[pid] = (ppid, _struct.unpack_from('<Q', raw, off + 8)[0], name,
                          _struct.unpack_from('<Q', raw, off + 0x28)[0],
                          _struct.unpack_from('<Q', raw, off + 0x30)[0])
        if not next_off:
            break
        off += next_off
    children = {}
    for pid, (ppid, _ws, _nm, _ut, _kt) in procs.items():
        children.setdefault(ppid, []).append(pid)
    # 单遍 BFS：主进程 + 全部后代（纯血缘——受管通道圈；打开通道已 relay 化 →
    # 外部程序 PPID = 已死 relay 结构性不可达，v28 分类代码已删）
    queue = [root_pid]
    seen = set()
    rows = []
    total = 0
    while queue:
        p = queue.pop(0)
        if p in seen:
            continue
        seen.add(p)
        info = procs.get(p)
        if info:
            ppid, ws, nm, ut, kt = info
            total += ws
            rows.append({'pid': p, 'ppid': ppid, 'ws': ws >> 10, 'n': nm, 'ut': ut, 'kt': kt})  # ws 单位 KB
        for c in children.get(p, []):
            if c not in seen:
                queue.append(c)
    # 窗口数（2026-09-05 q209 f66）: EnumWindows 顶层可见窗口且属主进程 pid——
    # Chromium 全部顶层窗口（IDE 各窗 + DevTools 独立窗）都由 browser 进程创建，
    # pid 过滤天然精确；dock 内嵌 DevTools 非顶层窗不计、隐藏窗 IsWindowVisible 滤掉
    # ——正是「用户能看到的一切窗口」口径（含开发者工具窗口）。~1ms 量级零负担。
    nwin = 0
    try:
        user32 = ctypes.windll.user32
        WNDENUMPROC = ctypes.WINFUNCTYPE(ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p)
        holder = [0]

        def _cb_win(hwnd, _lp):
            pid = ctypes.c_ulong()
            user32.GetWindowThreadProcessId(ctypes.c_void_p(hwnd), ctypes.byref(pid))
            if pid.value == root_pid and user32.IsWindowVisible(ctypes.c_void_p(hwnd)):
                holder[0] += 1
            return 1

        user32.EnumWindows(WNDENUMPROC(_cb_win), 0)
        nwin = holder[0]
    except Exception:
        nwin = 0
    total_mb = round(total / 1048576)
    # ★ 降频（2026-09-24）: mem-meter 每 5s 一快照，曾每次全量写日志（28MB 主源之一）→
    #   每 12 次（≈1 分钟）记一行；失败/异常路径日志不降频。
    global _snap_log_n
    _snap_log_n += 1
    if _snap_log_n % 12 == 1:
        _log(f"mem-snapshot: root={root_pid} nodes={len(rows)} total={total_mb}MB nwin={nwin}")
    return {'totalMB': total_mb, 'nodes': len(rows), 'ncpu': os.cpu_count() or 0,
            'rows': rows, 'nwin': nwin}


def _mac_mem_snapshot(root_pid: int):
    """macOS: libproc 全系统快照 → root_pid + 全部后代（纯血缘进程树，与 Win 同口径）。
    - 进程表: proc_listpids(PROC_ALL_PIDS)
    - ppid/名: proc_pidinfo(PROC_PIDTBSDINFO)（实测 sizeof=136: ppid@16 comm@48 name@64）
    - 内存: proc_pid_rusage(RUSAGE_INFO_V2).ri_phys_footprint@72（活动监视器「内存」
      列同口径=去重共享内存）；失败回落 PROC_PIDTASKINFO.pti_resident_size@8
    - CPU 时间: rusage ri_user_time@16 / ri_system_time@24（纳秒，VM busy-loop 实测
      0.93 核/1.0 正确）→ ÷100 换算 100ns ticks（与 Win 差分公式 dt/1e7 同量纲）；
      失败回落 taskinfo pti_total_user/system（同实测纳秒）
    返回 {totalMB, nodes, ncpu, rows, nwin} 或 None；rows 的 ws 单位 KB（与 Win 一致）。
    """
    import ctypes

    class _proc_bsdinfo(ctypes.Structure):
        _fields_ = [('pbi_flags', ctypes.c_uint32), ('pbi_status', ctypes.c_uint32),
                    ('pbi_xstatus', ctypes.c_uint32), ('pbi_pid', ctypes.c_uint32),
                    ('pbi_ppid', ctypes.c_uint32), ('pbi_uid', ctypes.c_uint32),
                    ('pbi_gid', ctypes.c_uint32), ('pbi_ruid', ctypes.c_uint32),
                    ('pbi_rgid', ctypes.c_uint32), ('pbi_svuid', ctypes.c_uint32),
                    ('pbi_svgid', ctypes.c_uint32), ('rfu_1', ctypes.c_uint32),
                    ('pbi_comm', ctypes.c_char * 16), ('pbi_name', ctypes.c_char * 32),
                    ('pbi_nfiles', ctypes.c_uint32), ('pbi_pgid', ctypes.c_uint32),
                    ('pbi_pjobc', ctypes.c_uint32), ('e_tdev', ctypes.c_uint32),
                    ('e_tpgid', ctypes.c_uint32), ('pbi_nice', ctypes.c_int32),
                    ('pbi_start_tvsec', ctypes.c_uint64), ('pbi_start_tvusec', ctypes.c_uint64)]

    class _proc_taskinfo(ctypes.Structure):
        _fields_ = [('pti_virtual_size', ctypes.c_uint64), ('pti_resident_size', ctypes.c_uint64),
                    ('pti_total_user', ctypes.c_uint64), ('pti_total_system', ctypes.c_uint64),
                    ('pti_threads_user', ctypes.c_uint64), ('pti_threads_system', ctypes.c_uint64),
                    ('pti_policy', ctypes.c_int32), ('pti_faults', ctypes.c_int32),
                    ('pti_pageins', ctypes.c_int32), ('pti_cow_faults', ctypes.c_int32),
                    ('pti_messages_sent', ctypes.c_int32), ('pti_messages_received', ctypes.c_int32),
                    ('pti_syscalls_mach', ctypes.c_int32), ('pti_syscalls_unix', ctypes.c_int32),
                    ('pti_csw', ctypes.c_int32), ('pti_threadnum', ctypes.c_int32),
                    ('pti_numrunning', ctypes.c_int32), ('pti_priority', ctypes.c_int32)]

    try:
        libproc = ctypes.CDLL('/usr/lib/libproc.dylib', use_errno=True)
    except OSError:
        try:
            libproc = ctypes.CDLL('libproc.dylib', use_errno=True)
        except OSError:
            _log("mem-snapshot(mac): libproc.dylib load failed")
            return None

    libproc.proc_listpids.restype = ctypes.c_int
    libproc.proc_listpids.argtypes = [ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_int]
    libproc.proc_pidinfo.restype = ctypes.c_int
    libproc.proc_pidinfo.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64, ctypes.c_void_p, ctypes.c_int]
    libproc.proc_pid_rusage.restype = ctypes.c_int
    libproc.proc_pid_rusage.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_void_p]

    PROC_ALL_PIDS = 1
    PROC_PIDTBSDINFO = 3
    PROC_PIDTASKINFO = 4
    RUSAGE_INFO_V2 = 2

    # 1) 全部 pid（两段式：先问大小再取表）
    need = libproc.proc_listpids(PROC_ALL_PIDS, 0, None, 0)
    if need <= 0:
        _log("mem-snapshot(mac): proc_listpids size probe failed")
        return None
    cnt = need // ctypes.sizeof(ctypes.c_int) + 64
    arr = (ctypes.c_int * cnt)()
    got = libproc.proc_listpids(PROC_ALL_PIDS, 0, arr, ctypes.sizeof(arr))
    if got <= 0:
        _log("mem-snapshot(mac): proc_listpids fetch failed")
        return None
    pids = [p for p in arr[:min(cnt, got // ctypes.sizeof(ctypes.c_int))] if p > 0]

    # 2) 每进程取 ppid/名 + 内存 + CPU 时间（无权限的（如他人/系统进程）跳过，
    #    血缘树只依赖本方进程——同用户全可读）
    procs = {}
    ru_buf = ctypes.create_string_buffer(2048)  # rusage V2 结构 < 512B，留足余量
    for pid in pids:
        bsd = _proc_bsdinfo()
        if libproc.proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, ctypes.byref(bsd), ctypes.sizeof(bsd)) <= 0:
            continue
        try:
            nm = bytes(bsd.pbi_name).split(b'\x00', 1)[0].decode('utf-8', 'replace') or \
                 bytes(bsd.pbi_comm).split(b'\x00', 1)[0].decode('utf-8', 'replace')
        except Exception:
            nm = ''
        ws = 0
        ut = 0
        kt = 0
        ok = False
        ctypes.memset(ru_buf, 0, 2048)
        if libproc.proc_pid_rusage(pid, RUSAGE_INFO_V2, ru_buf) == 0:
            raw = ru_buf.raw
            ws = int.from_bytes(raw[72:80], 'little')           # ri_phys_footprint
            ut = int.from_bytes(raw[16:24], 'little') // 100    # ns → 100ns ticks
            kt = int.from_bytes(raw[24:32], 'little') // 100    # ns → 100ns ticks
            ok = True
        if (not ok) or ws <= 0:
            ti = _proc_taskinfo()
            if libproc.proc_pidinfo(pid, PROC_PIDTASKINFO, 0, ctypes.byref(ti), ctypes.sizeof(ti)) > 0:
                if ws <= 0:
                    ws = int(ti.pti_resident_size)
                if not ok:
                    ut = int(ti.pti_total_user) // 100
                    kt = int(ti.pti_total_system) // 100
                ok = True
        if not ok:
            continue
        procs[pid] = (int(bsd.pbi_ppid), ws, nm, ut, kt)

    children = {}
    for pid, (ppid, _ws, _nm, _ut, _kt) in procs.items():
        children.setdefault(ppid, []).append(pid)
    # 单遍 BFS：主进程 + 全部后代（纯血缘——与 v29 通道绝缘定案同语义）
    queue = [root_pid]
    seen = set()
    rows = []
    total = 0
    while queue:
        p = queue.pop(0)
        if p in seen:
            continue
        seen.add(p)
        info = procs.get(p)
        if info:
            ppid, ws, nm, ut, kt = info
            total += ws
            rows.append({'pid': p, 'ppid': ppid, 'ws': ws >> 10, 'n': nm, 'ut': ut, 'kt': kt})
        for c in children.get(p, []):
            if c not in seen:
                queue.append(c)
    # 窗口数：CGWindowList 屏上窗口按属主 pid（Electron 全部顶层窗归 browser 进程）
    nwin = 0
    try:
        from Quartz import CGWindowListCopyWindowInfo, kCGWindowListOptionOnScreenOnly, kCGNullWindowID
        for w in (CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID) or []):
            if w.get('kCGWindowOwnerPID') == root_pid:
                nwin += 1
    except Exception:
        nwin = 0
    total_mb = round(total / 1048576)
    global _snap_log_n   # ★ 降频（2026-09-24，同 Win 版）：每 12 次快照记一行
    _snap_log_n += 1
    if _snap_log_n % 12 == 1:
        _log(f"mem-snapshot(mac): root={root_pid} nodes={len(rows)} total={total_mb}MB nwin={nwin}")
    return {'totalMB': total_mb, 'nodes': len(rows), 'ncpu': os.cpu_count() or 0,
            'rows': rows, 'nwin': nwin}


def _linux_proc_mem_kb(pid: int) -> int:
    """单进程内存 KB（去重口径）：smaps_rollup Pss 优先（共享页按比例摊分 =
    Win 专用工作集 / mac phys_footprint 对应物）；回退 status VmRSS → statm。"""
    try:
        with open(f'/proc/{pid}/smaps_rollup') as f:
            for line in f:
                if line.startswith('Pss:'):
                    return int(line.split()[1])
    except Exception:
        pass
    try:
        with open(f'/proc/{pid}/status') as f:
            for line in f:
                if line.startswith('VmRSS:'):
                    return int(line.split()[1])
    except Exception:
        pass
    try:
        with open(f'/proc/{pid}/statm') as f:
            return int(f.read().split()[1]) * (os.sysconf('SC_PAGE_SIZE') // 1024)
    except Exception:
        return 0


def _linux_proc_name(pid: int, comm: str) -> str:
    """进程显示名：cmdline 首段 basename（+ --type= 子类型后缀，区分 Electron 各进程）
    → 回退 stat comm。★ Chromium 子进程会把整个 cmdline 重写成空格拼接标题
    （NUL 变空格）——按空白分词解析，禁按 NUL 分段（否则吃到半截字符串）。"""
    try:
        with open(f'/proc/{pid}/cmdline', 'rb') as f:
            chunk = f.read(65536).split(b'\x00', 1)[0].decode('utf-8', 'replace')
        tokens = chunk.split()
        if tokens:
            name = os.path.basename(tokens[0]) or comm
            for tok in tokens[1:]:
                if tok.startswith('--type='):
                    return name + ' [' + tok.split('=', 1)[1] + ']'
            return name
    except Exception:
        pass
    return comm


_X_CACHE = None  # 复用 X 连接 (display, pid_atom)——python-xlib 建连实测 210ms/次，
                 # 缓存后每次快照只剩几个 round-trip（~10ms）；失效自动重建（X 重启等罕见场景）


def _linux_window_count(root_pid: int) -> int:
    """顶层可见窗口数（X11/XWayland）：_NET_WM_PID == root_pid 且 map_state=IsViewable，
    override_redirect（菜单/提示浮层）不计——Chromium 顶层窗均由主进程创建，与 Win
    EnumWindows「用户可见窗口」口径同语义。X 不可达 → 0（调用方保留旧值）。"""
    global _X_CACHE
    try:
        import Xlib.display
        from Xlib import X as _X
    except Exception:
        return 0
    for attempt in (0, 1):
        if _X_CACHE is None:
            try:
                d = Xlib.display.Display()
                _X_CACHE = (d, d.intern_atom('_NET_WM_PID'))
            except Exception:
                _X_CACHE = None
                return 0
        d, pid_atom = _X_CACHE
        try:
            root = d.screen().root
            n = 0
            for w in root.query_tree().children:
                try:
                    p = w.get_full_property(pid_atom, _X.AnyPropertyType)
                    if not p or not p.value or int(p.value[0]) != root_pid:
                        continue
                    at = w.get_attributes()
                    if at.override_redirect or at.map_state != _X.IsViewable:
                        continue
                    n += 1
                except Exception:
                    continue
            return n
        except Exception:
            _X_CACHE = None  # 连接失效 → 重建一次（重试后仍败则本 tick 返回 0）
            if attempt == 1:
                return 0
    return 0


def _linux_mem_snapshot(root_pid: int):
    """Linux: /proc 全系统扫描 → root_pid + 全部后代（纯血缘进程树，与 Win/mac 同口径）。
    - 进程表: /proc/<pid>/stat（ppid + utime/stime；USER_HZ ticks × (1e7/CLK_TCK)
      → 100ns ticks，与 mem-meter 差分公式 dt/1e7 同量纲）
    - 内存: Pss（见 _linux_proc_mem_kb，共享页去重）
    - 窗口数: Xlib 顶层可见窗口（见 _linux_window_count）
    返回 {totalMB, nodes, ncpu, rows, nwin} 或 None；rows 的 ws 单位 KB。"""
    try:
        clk = int(os.sysconf('SC_CLK_TCK')) or 100
    except Exception:
        clk = 100
    tick_100ns = 10000000 // clk  # 1 USER_HZ tick → 100ns 单位
    try:
        pids = [int(x) for x in os.listdir('/proc') if x.isdigit()]
    except Exception:
        _log("mem-snapshot(linux): /proc scan failed")
        return None
    procs = {}
    for pid in pids:
        try:
            with open(f'/proc/{pid}/stat', 'rb') as f:
                st = f.read()
            rp = st.rfind(b')')
            if rp < 0:
                continue
            rest = st[rp + 2:].split()
            comm = st[st.find(b'(') + 1:rp].decode('utf-8', 'replace')
            procs[pid] = (int(rest[1]), comm, int(rest[11]) * tick_100ns, int(rest[12]) * tick_100ns)
        except Exception:
            continue  # 进程刚退出 / 读失败 → 跳过（下一 tick 自然收敛）
    children = {}
    for pid, (ppid, _nm, _ut, _kt) in procs.items():
        children.setdefault(ppid, []).append(pid)
    # 单遍 BFS：主进程 + 全部后代（纯血缘——与 Win/mac 同语义）
    queue = [root_pid]
    seen = set()
    rows = []
    total = 0
    while queue:
        p = queue.pop(0)
        if p in seen:
            continue
        seen.add(p)
        info = procs.get(p)
        if info:
            ppid, comm, ut, kt = info
            ws = _linux_proc_mem_kb(p)
            total += ws
            rows.append({'pid': p, 'ppid': ppid, 'ws': ws,
                         'n': _linux_proc_name(p, comm), 'ut': ut, 'kt': kt})
        for c in children.get(p, []):
            if c not in seen:
                queue.append(c)
    nwin = _linux_window_count(root_pid)
    total_mb = round(total / 1024)  # ws 单位 KB
    global _snap_log_n   # ★ 降频（2026-09-24，同 Win/mac）：每 12 次快照记一行
    _snap_log_n += 1
    if _snap_log_n % 12 == 1:
        _log(f"mem-snapshot(linux): root={root_pid} nodes={len(rows)} total={total_mb}MB nwin={nwin}")
    return {'totalMB': total_mb, 'nodes': len(rows), 'ncpu': os.cpu_count() or 0,
            'rows': rows, 'nwin': nwin}


# ── DevTools 窗体标题（唯一入口 shell/devtools-title.ts）──────────────────────
# 铁律：detached DevTools 原生 owner 恒为 0 → 归属只能靠调用方「打开前快照→打开后差集」；本进程只认显式句柄，扫荡仅作保守兜底。
_DT_PREFIX = "Developer Tools"
_DT_WRENCH = "\u300c\U0001f527\u300d"   # 「🔧」改名后的前缀


def _is_devtools_title(t: str) -> bool:
    return bool(t) and (t.startswith(_DT_PREFIX) or t.startswith(_DT_WRENCH))


def _win_user32():
    """user32 + 显式原型（默认 restype=c_int 会把 HWND 截成 32 位）"""
    import ctypes
    from ctypes import wintypes

    u = ctypes.windll.user32
    u.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    u.GetWindowTextW.restype = ctypes.c_int
    u.GetWindow.argtypes = [wintypes.HWND, wintypes.UINT]
    u.GetWindow.restype = wintypes.HWND
    u.SetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPCWSTR]
    u.SetWindowTextW.restype = wintypes.BOOL
    return ctypes, wintypes, u


def _win_list_devtools() -> dict:
    """枚举桌面上一切 DevTools 顶层窗体 → {ok, windows:[{hwnd,title,owner}]}（配对基准）"""
    ctypes, wintypes, user32 = _win_user32()
    GW_OWNER = 4
    out = []

    WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    @WNDENUMPROC
    def _cb(hwnd, _lparam):
        buf = ctypes.create_unicode_buffer(512)
        user32.GetWindowTextW(hwnd, buf, 512)
        title = buf.value
        if not _is_devtools_title(title):
            return True
        try:
            owner = int(user32.GetWindow(hwnd, GW_OWNER) or 0)
        except Exception:
            owner = 0
        out.append({"hwnd": int(hwnd), "title": title, "owner": owner})
        return True

    user32.EnumWindows(_cb, 0)
    return {"ok": True, "windows": out}


def _win_rename_devtools(main_hwnd: int, new_title: str, hwnd: int = 0) -> dict:
    """Windows 改名 DevTools 窗体。
    ① hwnd > 0 —— 调用方已配对（唯一可信路径）：只改这一个句柄。
    ② hwnd == 0 —— 只认「owner 证明属于本窗」或「全桌面唯一一个未改名候选」；
       已改名却无 owner 证明的窗体可能属于另一个 IDE 窗口 → 绝不动手。"""
    ctypes, wintypes, user32 = _win_user32()

    if hwnd > 0:
        ok = user32.SetWindowTextW(hwnd, new_title)
        _log(f"set-title(hwnd) hwnd={hwnd} result={ok} title=[{new_title}]")
        return {"ok": bool(ok), "renamed": 1 if ok else 0, "hwnd": hwnd}

    wins = _win_list_devtools().get("windows", [])
    _log(f"set-title(fallback): candidates={len(wins)} mainHwnd={main_hwnd}")
    for w in wins: _log(f"  DT: hwnd={w['hwnd']} owner={w['owner']} title=[{w['title']}]")

    owner_hits = [w for w in wins if main_hwnd and w["owner"] == main_hwnd]
    unrenamed = [w for w in wins if w["title"].startswith(_DT_PREFIX)]
    target = None
    if len(owner_hits) == 1:
        target = owner_hits[0]
    elif len(unrenamed) == 1:
        target = unrenamed[0]
    if target is None:
        return {"ok": False,
                "error": (f"no certain target: candidates={len(wins)} "
                          f"ownerHits={len(owner_hits)} unrenamed={len(unrenamed)}")}

    ok = user32.SetWindowTextW(target["hwnd"], new_title)
    _log(f"set-title(fallback) hwnd={target['hwnd']} result={ok}")
    if ok:
        return {"ok": True, "renamed": 1, "hwnd": target["hwnd"]}
    return {"ok": False, "error": f"SetWindowTextW failed hwnd={target['hwnd']}"}


def _mac_rename_devtools(new_title: str) -> dict:
    """macOS: osascript 找 Electron 进程的 Developer Tools 窗口改名"""
    import subprocess
    # 双引号内的 new_title 可能含特殊字符，用 base64 传参
    import base64
    encoded = base64.b64encode(new_title.encode("utf-8")).decode()
    script = f'''
tell application "System Events"
    set appList to name of every process whose name contains "Electron" or name contains "qqqide"
    repeat with appName in appList
        tell process appName
            repeat with w in windows
                if name of w starts with "Developer Tools" then
                    set name of w to (do shell script "echo $(base64 -d <<< '{encoded}')")
                    return "ok"
                end if
            end repeat
        end tell
    end repeat
end tell
return "not found"
'''
    try:
        r = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=10)
        _log(f"osascript: stdout={r.stdout.strip()} stderr={r.stderr.strip()}")
        if "ok" in r.stdout:
            return {"ok": True}
        return {"ok": False, "error": r.stdout.strip() or "No DevTools window"}
    except FileNotFoundError:
        return {"ok": False, "error": "osascript not found"}
    except Exception as e:
        return {"ok": False, "error": str(e)}


def _linux_toplevels():
    # Xlib 遍历 toplevel → (display, [(window, title)]) ；python-xlib 缺失 → None
    try:
        import Xlib.display
        from Xlib import X
    except Exception:
        return None
    try:
        d = Xlib.display.Display()
        root = d.screen().root
        name_atom = d.intern_atom('_NET_WM_NAME')
        out = []
        for w in root.query_tree().children:
            try:
                t = ''
                n = w.get_full_property(name_atom, X.AnyPropertyType)
                if n and n.value:
                    v = n.value
                    t = v.decode('utf-8', 'replace') if isinstance(v, bytes) else str(v)
                if not t:
                    t = w.get_wm_name() or ''
            except Exception:
                continue
            out.append((w, t))
        return (d, out)
    except Exception:
        return None


def _linux_list_devtools() -> dict:
    # X11 顶层 DevTools 窗体（window id 即句柄）
    r = _linux_toplevels()
    if r is None:
        return {"ok": False, "error": "python-xlib missing", "windows": []}
    _d, items = r
    return {"ok": True,
            "windows": [{"hwnd": int(w.id), "title": t, "owner": 0}
                        for (w, t) in items if _is_devtools_title(t)]}


def _linux_rename_devtools(new_title: str, hwnd: int = 0) -> dict:
    """Linux: Xlib 改写 _NET_WM_NAME。hwnd>0 = 调用方已配对只改该窗体；hwnd=0 = 只认全桌面唯一未改名候选。"""
    r = _linux_toplevels()
    if r is None:
        return {"ok": False, "error": "python-xlib missing"}
    d, items = r
    try:
        utf8_atom = d.intern_atom('UTF8_STRING')
        name_atom = d.intern_atom('_NET_WM_NAME')
        dev = [(w, t) for (w, t) in items if _is_devtools_title(t)]
        if hwnd > 0:
            target = [(w, t) for (w, t) in dev if int(w.id) == hwnd]
        else:
            unrenamed = [(w, t) for (w, t) in dev if t.startswith(_DT_PREFIX)]
            target = unrenamed if len(unrenamed) == 1 else []
        if not target:
            return {"ok": False, "error": f"no certain target (candidates={len(dev)})"}
        w, _t = target[0]
        try:
            w.change_property(name_atom, utf8_atom, 8, new_title.encode('utf-8'))
        except Exception:
            pass
        try:
            w.set_wm_name(new_title)
        except Exception:
            pass
        d.sync()
        return {"ok": True, "renamed": 1}
    except Exception as e:
        return {"ok": False, "error": str(e)}


# =============================================================================
#  ★ 窗口编队热键 — Space + {1,2,q,w,a,s,z,x} 召回编队窗口（Windows: GetAsyncKeyState 轮询 / mac: pynput 钩子）
#   Truth: %LOCALAPPDATA%/qqqide/squads.json (Electron 主进程唯一写入者, 本进程只读)
# =============================================================================
_SQUAD_ORDER = ["1", "2", "q", "w", "a", "s", "z", "x"]
# ★ 和弦裁决（2026-10-02 q319）：只在「槽位键按下」时裁决——空格必须已按住（反向/Alt 修饰键/聚焦声明全部废除）。
_SQUAD_CHAR_NORMS = set("char:" + c for c in _SQUAD_ORDER)
_HOTKEY_LISTENER = None
_HOTKEY_PRESSED_KEYS = {}  # {normalized_key_str: press_timestamp_ms}
_HOTKEY_LOCK = threading.Lock()
_HOTKEY_ENABLED = True
_HOTKEY_LAST_TRIGGER = 0
_HOTKEY_DEBOUNCE_MS = 400
_HOTKEY_KEY_TTL_MS = 600  # 超过此时间的按键视为陈旧（漏掉的 release）

try:
    from pynput import keyboard as pynput_keyboard
    _HAS_PYNPUT = True
except Exception:
    _HAS_PYNPUT = False


def _squad_os_base():
    """OS 级目录根 — 与 shell portable-paths.getOsBaseDir() 逐字对齐。
    win: %LOCALAPPDATA% ｜ mac: ~/Library/Application Support ｜ linux: XDG_DATA_HOME 或 ~/.local/share"""
    if sys.platform == "darwin":
        return os.path.join(os.path.expanduser("~"), "Library", "Application Support")
    if sys.platform == "win32":
        return os.path.join(os.path.expanduser("~"), "AppData", "Local")
    return os.environ.get("XDG_DATA_HOME") or os.path.join(os.path.expanduser("~"), ".local", "share")


def _squad_registry_path():
    # 主进程真理源: squad-manager.ts registryPath（= {getOsBaseDir()}/qqqide/squads.json）
    # ★ 旧布局（win 式 ~/AppData/Local）保留兜底：迁移窗口期 / 旧包共存
    # ★ env LOCALAPPDATA 可能被 C 启动器便携层重定向 → 仅作候选，探测存在性优先
    candidates = [os.path.join(_squad_os_base(), "qqqide", "squads.json")]
    if sys.platform == "darwin":
        candidates.append(os.path.join(os.path.expanduser("~"), "AppData", "Local", "qqqide", "squads.json"))
    up = os.environ.get("USERPROFILE") or os.path.expanduser("~")
    candidates.append(os.path.join(up, "AppData", "Local", "qqqide", "squads.json"))
    la = os.environ.get("LOCALAPPDATA")
    if la:
        candidates.append(os.path.join(la, "qqqide", "squads.json"))
    for c in candidates:
        if os.path.exists(c):
            return c
    return candidates[0] if candidates else ""


def _load_squad_registry():
    p = _squad_registry_path()
    if not p or not os.path.exists(p):
        return None
    try:
        with open(p, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def _normalize_key(key):
    """归一化 pynput 按键（win/mac press/release 可能产生不同对象）
    ★ mac: space 可能以 KeyCode(char=' ') 到达 → 先于 name 判定并转 special:space"""
    try:
        if hasattr(key, 'char') and key.char:
            c = key.char.lower()
            if c == ' ':
                return "special:space"
            return "char:" + c
        if hasattr(key, 'name') and key.name:
            return "special:" + key.name
        if hasattr(key, 'vk') and key.vk is not None:
            if key.vk == 32:
                return "special:space"
            return "vk:" + str(key.vk)
    except Exception:
        pass
    return "raw:" + repr(key)


def _activate_window(hwnd):
    """还原最小化 + 绕过前台锁置前 + 聚焦
    ★ 只置前不改窗口状态（2026-10-02 q319）：SW_RESTORE 仅在最小化时——无条件 SW_RESTORE 会把
      最大化窗口还原成普通尺寸（召回 ≠ 改变窗口形态；目标已是前台时 _squad_summon 早已提前跳过）。
    ★ 返回 "hidden" = 该窗在 OS 层面不可见（宿主 hide 遗留；Win32 收托盘 minimize → 走下面 SW_RESTORE）：
      本进程绝不 ShowWindow——外部把 Chromium 已标隐藏的窗弄可见会绕过其可见性状态机 → 能看不能点。"""
    import ctypes
    user32 = ctypes.windll.user32
    if not user32.IsWindow(hwnd):
        return "gone"
    # ★ 可见性判定必须在 IsIconic 之前：最小化窗仍算 visible，隐藏（托盘）窗才是 false
    if not user32.IsWindowVisible(hwnd):
        _log(f"[Squad] activate {hwnd} hidden(tray) -> hand back to host")
        return "hidden"
    if user32.IsIconic(hwnd):
        user32.ShowWindow(hwnd, 9)  # SW_RESTORE（仅最小化窗口）
        _log(f"[Squad] activate {hwnd} iconic->restore")
    user32.keybd_event(0x12, 0, 0, 0)  # Alt down (bypass foreground lock)
    user32.SetForegroundWindow(hwnd)
    user32.keybd_event(0x12, 0, 2, 0)  # Alt up
    user32.BringWindowToTop(hwnd)
    return "ok"


def _is_window_alive(hwnd, pid):
    """hwnd 存活 + 归属 pid 校验（防句柄复用）"""
    import ctypes
    try:
        user32 = ctypes.windll.user32
        if not user32.IsWindow(hwnd):
            return False
        cur = ctypes.c_ulong()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(cur))
        return cur.value == pid
    except Exception:
        return False


def _find_hwnd_by_title(title, pid):
    """hwnd 失效时按 OS 标题 EnumWindows 找回（含 pid 校验）"""
    import ctypes
    from ctypes import wintypes
    try:
        user32 = ctypes.windll.user32
        found = []

        @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
        def _cb(hwnd, _lp):
            buf = ctypes.create_unicode_buffer(512)
            user32.GetWindowTextW(hwnd, buf, 512)
            if buf.value == title:
                cur = ctypes.c_ulong()
                user32.GetWindowThreadProcessId(hwnd, ctypes.byref(cur))
                if cur.value == pid:
                    found.append(hwnd)
                    return False
            return True

        user32.EnumWindows(_cb, 0)
        return found[0] if found else 0
    except Exception:
        return 0


def _mac_squad_summon(slot, entry):
    """macOS: AX 窗口级精确 raise（2026-10-02 F53 实测定案）。
    旧实现 = NSRunningApplication 应用级激活：同进程多窗时只能带「最后活跃窗」——
    实测按 空格+2 想召 2■t_modern，眼前出现的却是 w■t_legacy（带错窗，比没反应更糟）；
    且 app.isActive() 为实例级——目标窗在后台而实例活跃时被误判 already 静默跳过。
    新实现 = AX 枚举 pid 窗口按标题精确匹配（entry.title → {slot}■ 前缀 → 首窗退化）：
    还原最小化（kAXMinimized=False）+ frontmost 激活实例 + AXRaise 目标窗（全局最前）。
    already 判定 = 实例活跃 且 焦点窗即目标窗（AXFocusedWindow 引用相等——精确到窗）。
    TCC：辅助功能/输入监控授权随 qqqide 子进程继承（py-broker 实测可用全链）。"""
    pid = int(entry.get("pid") or 0)
    folder = str(entry.get("folder") or "")
    title = str(entry.get("title") or "")
    if pid <= 0:
        return {"ok": False, "folder": folder}
    try:
        os.kill(pid, 0)  # 进程存活校验（信号 0 探测，不发送真实信号）
    except OSError:
        _log(f"[Squad] summon {slot} miss (pid {pid} gone) folder={folder}")
        return {"ok": False, "folder": folder}
    # ★ 窗口级路径（首选）：AX 精确 raise——复活最小化 + 目标窗置前
    try:
        from ApplicationServices import (AXUIElementCreateApplication, AXUIElementCopyAttributeValue,
                                         AXUIElementPerformAction, AXUIElementSetAttributeValue,
                                         kAXWindowsAttribute, kAXTitleAttribute, kAXRaiseAction,
                                         kAXFrontmostAttribute, kAXMinimizedAttribute, kAXFocusedWindowAttribute)
        appx = AXUIElementCreateApplication(pid)
        err, wins = AXUIElementCopyAttributeValue(appx, kAXWindowsAttribute, None)
        if err == 0 and wins:
            pref = str(slot) + "\u25a0"
            target = None
            fallback = None
            for w in wins:
                if fallback is None:
                    fallback = w
                _e, t = AXUIElementCopyAttributeValue(w, kAXTitleAttribute, None)
                ts = str(t) if t is not None else ""
                if title and ts == title:
                    target = w
                    break
                if target is None and ts.startswith(pref):
                    target = w
            if target is None:
                target = fallback
            # already：实例活跃且焦点窗即目标窗（引用相等——精确到窗，防误跳过）
            _active = False
            try:
                from AppKit import NSRunningApplication
                _ra = NSRunningApplication.runningApplicationWithProcessIdentifier_(pid)
                _active = bool(_ra and _ra.isActive())
            except Exception:
                _active = False
            if _active:
                _e, fw = AXUIElementCopyAttributeValue(appx, kAXFocusedWindowAttribute, None)
                if fw is not None and target is not None and fw == target:
                    return {"ok": False, "folder": folder, "already": True}
            AXUIElementSetAttributeValue(appx, kAXFrontmostAttribute, True)
            try:
                AXUIElementSetAttributeValue(target, kAXMinimizedAttribute, False)
            except Exception:
                pass
            rc = AXUIElementPerformAction(target, kAXRaiseAction)
            ok = (rc == 0)
            _log(f"[Squad] summon {slot} pid={pid} ax-raise ok={ok} folder={folder}")
            if ok:
                return {"ok": True, "folder": folder}
            # raise 失败 → 落回退链（不直接放弃）
        else:
            _log(f"[Squad] summon {slot} ax enum empty (err={err}) pid={pid} — fallback")
    except Exception as e:
        _log(f"[Squad] mac ax summon fallback: {e}")
    # 回退：老 NSRunningApplication 应用级激活（AX 不可用/枚举失败时）
    try:
        from AppKit import NSRunningApplication, NSApplicationActivateIgnoringOtherApps
        app = NSRunningApplication.runningApplicationWithProcessIdentifier_(pid)
        if app is None:
            _log(f"[Squad] summon {slot} miss (no NSRunningApplication for pid {pid})")
            return {"ok": False, "folder": folder}
        try:
            if app.isActive():
                return {"ok": False, "folder": folder, "already": True}
        except Exception:
            pass
        try:
            if app.isHidden():
                app.unhide()
        except Exception:
            pass
        ok = bool(app.activateWithOptions_(NSApplicationActivateIgnoringOtherApps))
        if ok:
            _log(f"[Squad] summon {slot} pid={pid} folder={folder}")
            return {"ok": True, "folder": folder}
        _log(f"[Squad] summon {slot} activate returned False pid={pid}")
        return {"ok": False, "folder": folder}
    except Exception as e:
        _log(f"[Squad] mac summon exception: {e}")
        return {"ok": False, "folder": folder}


def _linux_squad_summon(slot, entry):
    """Linux: Xlib 窗口级精确 raise（2026-10-05 实测定案，与 mac 版同源代码跨平台对齐）。
    XWayland 下 qd 全部窗口是 X 客户端：_NET_WM_PID 找进程 toplevel → 标题精确匹配
    （entry.title；失配退化为同 pid 首窗）→ 还原最小化（_NET_WM_STATE_HIDDEN 移除）
    + _NET_ACTIVE_WINDOW 标准激活 + 抬升。already = 当前焦点窗上溯 toplevel 即目标窗。"""
    pid = int(entry.get("pid") or 0)
    folder = str(entry.get("folder") or "")
    title = str(entry.get("title") or "")
    if pid <= 0:
        return {"ok": False, "folder": folder}
    try:
        import Xlib.display
        from Xlib import X, protocol
    except Exception as e:
        _log(f"[Squad] summon {slot} linux xlib missing: {e}")
        return {"ok": False, "folder": folder}
    try:
        d = Xlib.display.Display()
        root = d.screen().root
        pid_atom = d.intern_atom('_NET_WM_PID')
        name_atom = d.intern_atom('_NET_WM_NAME')
        state_atom = d.intern_atom('_NET_WM_STATE')
        hidden_atom = d.intern_atom('_NET_WM_STATE_HIDDEN')
        active_atom = d.intern_atom('_NET_ACTIVE_WINDOW')

        def _win_pid(w):
            try:
                p = w.get_full_property(pid_atom, X.AnyPropertyType)
                return int(p.value[0]) if p and p.value else 0
            except Exception:
                return 0

        def _win_title(w):
            try:
                n = w.get_full_property(name_atom, X.AnyPropertyType)
                if n and n.value:
                    v = n.value
                    return v.decode('utf-8', 'replace') if isinstance(v, bytes) else str(v)
            except Exception:
                pass
            try:
                return w.get_wm_name() or ''
            except Exception:
                return ''

        def _is_viewable(w):
            try:
                return w.get_attributes().map_state == X.IsViewable
            except Exception:
                return False

        # ① 首选：注册表 hwnd（Electron 原生句柄 = X 窗口 id，2026-10-05 实测精确；
        #   同进程常另有隐藏工具窗——纯 pid 扫描会抓错窗，hwnd 直取杜绝歧义）
        hwnd = 0
        try:
            hwnd = int(str(entry.get("hwnd") or "0")) or 0
        except Exception:
            hwnd = 0
        target = None
        if hwnd:
            try:
                w = d.create_resource_object('window', hwnd)
                w.get_attributes()  # 存在性探测（坏窗口抛 BadWindow）
                hpid = _win_pid(w)
                if (not pid) or (not hpid) or (hpid == pid):
                    target = w
            except Exception:
                target = None
        # ② 回退：pid 扫描（有标题→标题精确匹配；否则优先可见窗——同 pid 可能有多个隐藏窗）
        if target is None:
            candidates = []
            for w in root.query_tree().children:
                if pid and _win_pid(w) != pid:
                    continue
                candidates.append(w)
            if candidates:
                if title:
                    for w in candidates:
                        if _win_title(w) == title:
                            target = w
                            break
                if target is None:
                    vis = [w for w in candidates if _is_viewable(w)]
                    target = vis[0] if vis else candidates[0]
        if target is None:
            _log(f"[Squad] summon {slot} miss (window gone) pid={pid} folder={folder}")
            return {"ok": False, "folder": folder}

        # already：当前活动窗（_NET_ACTIVE_WINDOW — EWMH 权威源，mutter/KDE 一致；
        # X input-focus 在 XWayland 下不可靠——2026-10-05 实测改用活动窗口属性）
        try:
            aw = root.get_full_property(active_atom, X.AnyPropertyType)
            cur = int(aw.value[0]) if aw and aw.value else 0
            for _ in range(32):
                if not cur:
                    break
                parent = d.create_resource_object('window', cur).query_tree().parent
                if parent is None or parent.id == 0 or parent.id == root.id:
                    break
                cur = parent.id
            if cur == target.id:
                _log(f"[Squad] summon {slot} already-foreground")
                return {"ok": False, "folder": folder, "already": True}
        except Exception:
            pass

        # 还原最小化（_NET_WM_STATE 含 HIDDEN → 发移除请求）
        try:
            st = target.get_full_property(state_atom, X.AnyPropertyType)
            vals = list(st.value) if st and st.value else []
            if hidden_atom in vals:
                data = [0, hidden_atom, 0, 1, 0]
                ev = protocol.event.ClientMessage(window=target, client_type=state_atom, data=(32, data))
                root.send_event(ev, event_mask=X.SubstructureRedirectMask | X.SubstructureNotifyMask)
                d.sync()
        except Exception:
            pass

        # 标准激活（EWMH）+ 抬升 + X 层焦点兜底（WM 忽略激活请求时的最后防线）
        try:
            data = [1, X.CurrentTime, 0, 0, 0]
            ev = protocol.event.ClientMessage(window=target, client_type=active_atom, data=(32, data))
            root.send_event(ev, event_mask=X.SubstructureRedirectMask | X.SubstructureNotifyMask)
            target.configure(stack_mode=X.Above)
            d.sync()
            try:
                if _is_viewable(target):
                    target.set_input_focus(X.RevertToParent, X.CurrentTime)
                    d.sync()
            except Exception:
                pass
        except Exception as e:
            _log(f"[Squad] summon {slot} linux raise failed: {e}")
            return {"ok": False, "folder": folder}
        _log(f"[Squad] summon {slot} pid={pid} xlib-raise folder={folder}")
        return {"ok": True, "folder": folder}
    except Exception as e:
        _log(f"[Squad] linux summon exception: {e}")
        return {"ok": False, "folder": folder}


def _squad_summon(slot):
    """召回 slot 对应编队窗口 → {ok, folder, already}"""
    reg = _load_squad_registry()
    if not reg:
        _log(f"[Squad] summon {slot} miss (no registry)")
        return {"ok": False}
    slots = reg.get("slots") or {}
    entry = slots.get(slot)
    if not entry:
        _log(f"[Squad] summon {slot} miss (slot empty)")
        return {"ok": False}
    if OS == "Darwin":
        return _mac_squad_summon(slot, entry)
    if OS == "Linux":
        return _linux_squad_summon(slot, entry)
    if OS != "Windows":
        return {"ok": False}
    pid = int(entry.get("pid") or 0)
    folder = str(entry.get("folder") or "")
    title = str(entry.get("title") or "")
    try:
        hwnd = int(entry.get("hwnd") or 0)
    except Exception:
        hwnd = 0
    if hwnd and not _is_window_alive(hwnd, pid):
        hwnd = 0
    if not hwnd and title:
        hwnd = _find_hwnd_by_title(title, pid)
    if not hwnd:
        _log(f"[Squad] summon {slot} miss (window gone) folder={folder}")
        return {"ok": False, "folder": folder}
    import ctypes
    user32 = ctypes.windll.user32
    if user32.GetForegroundWindow() == hwnd:
        _log(f"[Squad] summon {slot} already-foreground")
        return {"ok": False, "folder": folder, "already": True}
    state = _activate_window(hwnd)
    if state == "hidden":
        # ★ 托盘隐藏窗：本进程只报案，真正唤醒由宿主在进程内做（revealWindow 唯一入口）
        _log(f"[Squad] summon {slot} hwnd={hwnd} hidden->host folder={folder}")
        return {"ok": True, "hidden": True, "folder": folder, "title": title}
    _log(f"[Squad] summon {slot} hwnd={hwnd} state={state} folder={folder}")
    return {"ok": True, "folder": folder, "title": title}


# ★ Windows 触发源改档（2026-09-26）：WH_KEYBOARD_LL 钩子在部分 Win10/11 机器上会随
#   前台状态静默失聪——回调不再被调用，无错误、无通知、GetLastError 无话可说，按键却正常
#   送达前台程序（社区多起实证；该失聪按前台状态确定性复现）。桌面焦点下 Space+编队召回
#   全灭即此病。根治 = Windows 弃钩子，改用 GetAsyncKeyState 物理键态轮询（与焦点无关）；
#   mac/Linux 保留 pynput。轮询线程只跑状态机，召回工作移交独立线程（绝不阻塞检测节拍）。
_POLL_VK_MAP = {
    0x20: "special:space",
    0x31: "char:1", 0x32: "char:2", 0x51: "char:q", 0x57: "char:w",
    0x41: "char:a", 0x53: "char:s", 0x5A: "char:z", 0x58: "char:x",
}
_POLL_TICK_S = 0.02


def _poll_hotkey_loop():
    """Windows: GetAsyncKeyState 轮询状态机 — 键态跃迁合成为 press/release 事件"""
    import ctypes
    user32 = ctypes.windll.user32
    prev = {}
    err_n = 0
    while True:
        try:
            for vk, norm in _POLL_VK_MAP.items():
                down = bool(user32.GetAsyncKeyState(vk) & 0x8000)
                if down != prev.get(vk, False):
                    prev[vk] = down
                    if down:
                        _hotkey_note_press(norm)
                    else:
                        _hotkey_note_release(norm)
            # ★ 存活心跳（2026-10-02 q319）：「空格一直按住不放」恒有效——物理按住期间逐 tick 刷新时间戳；
            #   TTL 仅用于清理「漏 release 的陈旧键」（无心跳续期者自然过期）。
            _held = [n for v, n in _POLL_VK_MAP.items() if prev.get(v)]
            if _held:
                _now_ms = time.time() * 1000
                with _HOTKEY_LOCK:
                    for _n in _held:
                        _HOTKEY_PRESSED_KEYS[_n] = _now_ms
        except Exception:
            err_n += 1
            if err_n <= 3:  # ★ 前 3 次落日志（键态读取若持续失败，现场要能从日志看出来）
                _log("[Squad] poller error #%d: %s" % (err_n, traceback.format_exc().splitlines()[-1]))
        time.sleep(_POLL_TICK_S)


def _fire_squad_summon(ch):
    """独立线程执行召回 + 事件上报（文件读/窗口激活/写 stdout 一律不出现在检测线程）"""
    _log(f"[Squad] hotkey fired: space+{ch}")  # ★ 现场取证: 触发已到达（与召回结果行分离）
    r = _squad_summon(ch)
    try:
        sys.stdout.write(json.dumps({"type": "event", "event": "summon", "squad": ch, "ok": r.get("ok", False), "hidden": bool(r.get("hidden", False)), "folder": r.get("folder", "")}, ensure_ascii=False) + "\n")
        sys.stdout.flush()
    except Exception:
        pass


def _hotkey_note_press(norm):
    """按下入账 + 槽位键按下时裁决召回和弦（pynput / 轮询双源共用同一状态机）
    ★ 2026-10-02 q319 和弦唯一语义（用户定案）:
      ① 只在「槽位键按下」时裁决，且空格必须先按下并持续按住（物理键态；轮询心跳续期 → 超长按恒有效）
         反向（先槽位后空格）永不触发、无任何就近时间窗——「没有其他任何逻辑」
      ② 空格式唯一修饰键（Alt 修饰键 + 聚焦声明机制已整体废除）
      ③ 空格单独按下永不触发（无槽位键不裁决）；目标已在最前 → _squad_summon 提前跳过"""
    global _HOTKEY_PRESSED_KEYS, _HOTKEY_LAST_TRIGGER
    if not _HOTKEY_ENABLED:
        return
    now = time.time() * 1000
    with _HOTKEY_LOCK:
        _HOTKEY_PRESSED_KEYS[norm] = now
        stale_cutoff = now - _HOTKEY_KEY_TTL_MS
        for k in [k for k, ts in _HOTKEY_PRESSED_KEYS.items() if ts < stale_cutoff]:
            del _HOTKEY_PRESSED_KEYS[k]
        if norm not in _SQUAD_CHAR_NORMS:
            return
        # 快速通道：空格不在按（普通打字/单键）→ 零代价直接返回
        if "special:space" not in _HOTKEY_PRESSED_KEYS:
            return
        mod_ts = _HOTKEY_PRESSED_KEYS.get("special:space")
        if not mod_ts or (now - mod_ts) > _HOTKEY_KEY_TTL_MS:
            return
        if now - _HOTKEY_LAST_TRIGGER < _HOTKEY_DEBOUNCE_MS:
            return
        ch = norm[5:]
        _HOTKEY_LAST_TRIGGER = now
        _HOTKEY_PRESSED_KEYS.pop("special:space", None)
        _HOTKEY_PRESSED_KEYS.pop(norm, None)
        threading.Thread(target=_fire_squad_summon, args=(ch,), daemon=True).start()


def _hotkey_note_release(norm):
    with _HOTKEY_LOCK:
        _HOTKEY_PRESSED_KEYS.pop(norm, None)


def _hotkey_on_press(key):
    """pynput 回调（mac/Linux）"""
    if not _HAS_PYNPUT:
        return
    _hotkey_note_press(_normalize_key(key))


def _hotkey_on_release(key):
    if not _HAS_PYNPUT:
        return
    _hotkey_note_release(_normalize_key(key))


# ★ 跨进程互斥（2026-08-10 F15 缺口1）: 热键 = OS 直达的全局监听，dev + 绿色包同跑时
#   两个 pynput 钩子会双重触发召回（双激活 + 双音效）。每用户会话仅一个 broker
#   持有监听权（CreateMutexW Local\ 命名空间）: 先启动者监听，后启动者静默降级
#   为纯改名服务（stdin 职责保留）；持有者退出（mutex 自动释放）→ 让位者 5s 内
#   自动接管监听（_hotkey_guard_loop 自愈，监督者模式同款哲学）。
_HOTKEY_MUTEX_HANDLE = None
_HOTKEY_MUTEX_ACQUIRED = False
_HOTKEY_LISTENING = False
# 测试/会话隔离可经环境变量覆盖（零配置原则: 生产默认硬编码）
_MUTEX_NAME = os.environ.get("QQQIDE_SQUAD_MUTEX") or "Local\\QqqIdeSquadHotkey"


def _try_acquire_hotkey_mutex():
    """Win: CreateMutexW(Local\\QqqIdeSquadHotkey)；mac: /tmp flock — 抢到 True，被占 False"""
    global _HOTKEY_MUTEX_HANDLE, _HOTKEY_MUTEX_ACQUIRED
    if OS != "Windows":
        # ★ mac（2026-09-16）: 文件锁替代命名互斥——flock 随进程退出自动释放，与 mutex
        #   同语义（先启动者监听 / 后启动者改名服务 / 持有者退出 → guard 轮接管）
        try:
            import fcntl
            import tempfile
            lock_path = os.path.join(tempfile.gettempdir(), 'qqqide-squad-hotkey.lock')
            fh = open(lock_path, 'a+')
            fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            _HOTKEY_MUTEX_HANDLE = fh
            _HOTKEY_MUTEX_ACQUIRED = True
            _log("[Squad] hotkey flock acquired")
            return True
        except Exception as e:
            _log(f"[Squad] hotkey flock busy -> rename-only mode ({e})")
            return False
    import ctypes
    ERROR_ALREADY_EXISTS = 183
    try:
        handle = ctypes.windll.kernel32.CreateMutexW(None, False, _MUTEX_NAME)
        if not handle:
            _log("[Squad] CreateMutexW failed, hotkeys disabled")
            return False
        if ctypes.windll.kernel32.GetLastError() == ERROR_ALREADY_EXISTS:
            ctypes.windll.kernel32.CloseHandle(handle)
            _log("[Squad] hotkey mutex held by another instance -> rename-only mode")
            return False
        _HOTKEY_MUTEX_HANDLE = handle
        _HOTKEY_MUTEX_ACQUIRED = True
        return True
    except Exception as e:
        _log(f"[Squad] mutex exception: {e}")
        return False


def _hotkey_guard_loop():
    """让位者自愈: 持有者退出后 mutex 自动释放 → 5s 轮询抢回并接管监听"""
    global _HOTKEY_MUTEX_ACQUIRED
    while True:
        time.sleep(5)
        if _HOTKEY_MUTEX_ACQUIRED or (OS != "Windows" and not _HAS_PYNPUT):
            continue
        if _try_acquire_hotkey_mutex():
            _log("[Squad] mutex acquired after holder exit, taking over listener")
            try:
                _start_hotkey_listener()
            except Exception as e:
                _log(f"[Squad] takeover listener start failed: {e}")


def _start_evdev_listener(_evdev, _probe):
    """Linux evdev 内核级按键源（X11/Wayland 通用）+ 按住心跳。
    ★ 与 Windows 轮询同一状态机语义（2026-10-02 q319）：边沿 = press/release 事件；
      按住心跳逐 tick 刷新时间戳（绕过裁决函数，不重复触发）→「空格一直按住不放」恒有效。"""
    _held = set()
    _held_lock = threading.Lock()

    def _ev_to_norm(name):
        if name == "space":
            return "special:space"
        if len(name) == 1:
            return "char:" + name
        return "special:" + name

    def _on_press(name):
        _norm = _ev_to_norm(name)
        with _held_lock:
            _held.add(_norm)
        _hotkey_note_press(_norm)

    def _on_release(name):
        _norm = _ev_to_norm(name)
        with _held_lock:
            _held.discard(_norm)
        _hotkey_note_release(_norm)

    def _heartbeat():
        while True:
            time.sleep(0.05)
            with _held_lock:
                _now_held = list(_held)
            if not _now_held:
                continue
            _now_ms = time.time() * 1000
            with _HOTKEY_LOCK:
                for _n in _now_held:
                    _HOTKEY_PRESSED_KEYS[_n] = _now_ms

    _src = _evdev.KeySource(on_press=_on_press, on_release=_on_release)
    _src.start()
    threading.Thread(target=_heartbeat, daemon=True).start()
    _log("[Squad] hotkey listener started (evdev %s; Space+1/2/q/w/a/s/z/x)" % ",".join(_probe.get("readable", [])))
    return _src


def _start_hotkey_listener():
    global _HOTKEY_LISTENER, _HOTKEY_LISTENING
    if OS == "Windows":
        # ★ Windows 唯一触发源 = GetAsyncKeyState 轮询（钩子静默失聪弃用，见上方改档注释）
        if _HOTKEY_LISTENING:
            return {"status": "already_running"}
        threading.Thread(target=_poll_hotkey_loop, daemon=True).start()
        _HOTKEY_LISTENING = True
        _log("[Squad] hotkey poller started (GetAsyncKeyState %dms)" % int(_POLL_TICK_S * 1000))
        return {"status": "started"}
    # ★ Linux 触发源（2026-10-05）：Wayland 会话下 X11 监听器（XRecord）只能看到「X11 窗口
    #   获焦」时的按键——Wayland 原生窗口获焦时按键不经 Xwayland → 全局热键天然失聪（实测
    #   真实按键零到达；此前测试用 XTEST 合成按键恰好绕过了这个盲区）。首选 evdev 内核级
    #   按键源（/dev/input，与焦点/合成器无关，X11/Wayland 通用）；无读权限回退 X11 监听。
    if OS == "Linux":
        if _HOTKEY_LISTENER is not None:
            return {"status": "already_running"}
        _evdev = None
        _probe = {}
        try:
            import qqqide_evdev as _evdev
            _probe = _evdev.probe()
        except Exception as e:
            _log(f"[Squad] evdev probe failed: {e} -> X11 listener fallback")
            _evdev = None
        if _evdev is not None and _probe.get("ok"):
            try:
                _src = _start_evdev_listener(_evdev, _probe)
                _HOTKEY_LISTENER = _src
                _HOTKEY_LISTENING = True
                return {"status": "started"}
            except Exception as e:
                _log(f"[Squad] evdev listener failed: {e} -> X11 listener fallback")
        elif _evdev is not None:
            _log("[Squad] evdev: no readable keyboard devices -> X11 listener fallback | " + _evdev.permission_hint())
    if not _HAS_PYNPUT:
        _log("[Squad] pynput not available, hotkeys disabled")
        return {"status": "error", "error": "pynput not installed"}
    if _HOTKEY_LISTENER is not None:
        return {"status": "already_running"}
    try:
        _HOTKEY_LISTENER = pynput_keyboard.Listener(on_press=_hotkey_on_press, on_release=_hotkey_on_release)
        _HOTKEY_LISTENER.daemon = True  # 不阻塞进程退出
        _HOTKEY_LISTENER.start()
        _HOTKEY_LISTENING = True
        _log("[Squad] hotkey listener started (x11; Space+1/2/q/w/a/s/z/x)")
        return {"status": "started"}
    except Exception as e:
        _log(f"[Squad] hotkey listener failed: {e}")
        return {"status": "error", "error": str(e)}


def main():
    global LOG_FILE

    # 日志文件路径：从命令行参数或环境变量取
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--log-file", default=os.environ.get("PY_BROKER_LOG", ""))
    args, _ = ap.parse_known_args()
    if args.log_file:
        LOG_FILE = args.log_file
        # 确保日志目录存在
        d = os.path.dirname(LOG_FILE)
        if d and not os.path.exists(d):
            os.makedirs(d, exist_ok=True)

    # 无缓冲 stdout/stderr
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(line_buffering=True)
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(line_buffering=True)

    _log("START")
    _log(f"OS={OS} python={sys.version} pid={os.getpid()}")

    # ★ 编队热键抢锁 + 监听（先于就绪信号 — ready.hotkeys 必须反映真实监听状态）
    #   mac（2026-09-16）: pynput 监听需「输入监控」TCC 授权 —— 未授权时 tap 静默无效；
    #   启动预检 + 触发系统授权弹窗（CGRequestListenEventAccess，仅首次）
    if OS in ("Windows", "Darwin", "Linux"):
        if OS == "Darwin":
            try:
                from Quartz import CGPreflightListenEventAccess, CGRequestListenEventAccess
                granted = bool(CGPreflightListenEventAccess())
                _log(f"[Squad] mac input-monitoring preflight: {granted}")
                if not granted:
                    r = bool(CGRequestListenEventAccess())
                    _log(f"[Squad] mac input-monitoring request -> {r} (System Settings > Privacy > Input Monitoring)")
            except Exception as e:
                _log(f"[Squad] mac permission probe failed: {e}")
        _try_acquire_hotkey_mutex()
        if _HOTKEY_MUTEX_ACQUIRED:
            try:
                _start_hotkey_listener()
            except Exception as e:
                _log(f"[Squad] hotkey start failed: {e}")
        else:
            _log("[Squad] rename-only mode (no hotkey listener)")
            threading.Thread(target=_hotkey_guard_loop, daemon=True).start()

    # 就绪信号（hotkeys: 本实例是否实际持有全局热键监听, false=互斥让位已降级改名服务）
    sys.stdout.write(json.dumps({"type": "ready", "platform": OS, "hotkeys": _HOTKEY_LISTENING}, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    _log("sent ready signal")

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            cmd = json.loads(line)
        except json.JSONDecodeError:
            _log(f"BAD JSON: {line[:200]}")
            continue

        action = cmd.get("action", "")
        rid = cmd.get("id", 0)
        result = {"id": rid, "action": action}

        try:
            if action == "ping":
                result["ok"] = True
            elif action == "exit":
                result["ok"] = True
                sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
                sys.stdout.flush()
                _log("EXIT command received")
                break
            elif action == "mem-snapshot":
                root_pid = int(cmd.get("rootPid") or 0)
                r = None
                err = "unsupported platform or missing rootPid"
                if root_pid > 0:
                    if OS == "Windows":
                        r = _win_mem_snapshot(root_pid)  # v29: 纯血缘整树（v28 pkgRoot 分类参数已废弃）
                        err = "NtQuery failed"
                    elif OS == "Darwin":
                        r = _mac_mem_snapshot(root_pid)
                        err = "libproc snapshot failed"
                    elif OS == "Linux":
                        r = _linux_mem_snapshot(root_pid)
                        err = "/proc snapshot failed"
                if r is None:
                    result["ok"] = False
                    result["error"] = err
                else:
                    result["ok"] = True
                    result.update(r)
            elif action == "list-devtools":
                if OS == "Windows":
                    r = _win_list_devtools()
                elif OS == "Linux":
                    r = _linux_list_devtools()
                else:
                    r = {"ok": True, "windows": []}   # mac: System Events 无稳定句柄 → 走保守兜底
                result.update(r)
            elif action == "rename-devtools":
                _log(f"rename-devtools: hwnd={cmd.get('hwnd')} mainHwnd={cmd.get('mainHwnd')} title={cmd.get('title')}")
                _hwnd = int(cmd.get("hwnd") or 0)
                if OS == "Windows":
                    r = _win_rename_devtools(
                        int(cmd.get("mainHwnd", "0")),
                        str(cmd.get("title", "")),
                        _hwnd,
                    )
                elif OS == "Darwin":
                    r = _mac_rename_devtools(str(cmd.get("title", "")))
                else:
                    r = _linux_rename_devtools(str(cmd.get("title", "")), _hwnd)
                result.update(r)
                _log(f"rename-devtools result: {json.dumps(r, ensure_ascii=False)}")
            else:
                result["ok"] = False
                result["error"] = f"Unknown action: {action}"
                _log(f"UNKNOWN action: {action}")
        except Exception:
            result["ok"] = False
            result["error"] = traceback.format_exc()
            _log(f"EXCEPTION: {traceback.format_exc()}")

        sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
        sys.stdout.flush()

    _log("EXIT")


if __name__ == "__main__":
    main()
