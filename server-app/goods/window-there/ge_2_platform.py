# Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

# platform.py
import sys
import os
import time

# 共享翻译助手（goods/_goods_i18n.py）
try:
    from _goods_i18n import t as _t
except Exception:
    def _t(key, fallback=None, **params):
        val = fallback if fallback is not None else key
        for _k, _v in params.items():
            val = val.replace('{' + str(_k) + '}', str(_v))
        return val

# --- 平台抽象基类 ---
class BasePlatformManager:
    """
    (R20) 平台抽象基类 (接口)
    定义了所有平台都必须实现的通用功能。
    """
    def __init__(self):
        self.mutex_handle = None
        print(f"R20: 已加载平台管理器: {self.get_platform_name()}")

    def get_platform_name(self):
        return "Base (Unsupported)"

    def check_requirements(self, show_message_callback):
        """
        检查平台特定需求 (如 Wayland 警告, macOS 权限)
        """
        show_message_callback(_t('common.error', '错误'), _t('goods.winthere.platformUnsupported', '当前平台 ({platform}) 尚不支持。', platform=sys.platform))
        return False # 默认失败

    def create_mutex(self, aqq_id, show_message_callback):
        """
        实现单例运行。
        """
        print("R20: 警告: 未实现平台特定的单例模式。")
        return True # 默认允许运行

    def release_mutex(self):
        """
        释放互斥锁。
        """
        pass

    def get_window_under_cursor(self):
        """
        (R20) 核心: 获取光标下的窗口信息
        返回一个包含 'handle', 'title', 'class_name', 'x', 'y', 'width', 'height', 'desktop_width', 'desktop_height' 的字典
        """
        print("R20: 错误: 未实现 get_window_under_cursor")
        return None

    def get_window_info(self, handle):
        """
        (R20) 核心: 通过句柄获取窗口信息 (用于 'W' 秘籍)
        """
        print("R20: 错误: 未实现 get_window_info")
        return None

    def set_window_layout(self, handle, layout_info):
        """
        (R20) 核心: 应用窗口布局
        """
        print("R20: 错误: 未实现 set_window_layout")

    def get_screen_metrics(self):
        """
        (R20) 获取屏幕分辨率 (用于 UI 预览)
        """
        print("R20: 错误: 未实现 get_screen_metrics")
        return {'width': 1920, 'height': 1080} # 默认值

    def get_foreground_window_handle(self):
        """
        (R20) 获取当前焦点窗口句柄 (用于选择器失焦检测)
        """
        print("R20: 错误: 未实现 get_foreground_window_handle")
        return None

    def get_ancestor(self, handle):
        """
        (R20) 获取顶层父窗口 (用于选择器失焦检测)
        """
        print("R20: 错误: 未实现 get_ancestor")
        return handle

# --- Windows 平台实现 (R19 逻辑) ---
if sys.platform == 'win32':
    import ctypes
    import ctypes.wintypes

    class POINT(ctypes.Structure): _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]

    user32 = ctypes.windll.user32
    kernel32 = ctypes.windll.kernel32

    # (R20) 常量移至 Windows 实现内部
    SWP_NOZORDER, SWP_NOACTIVATE = 0x0004, 0x0010
    SW_RESTORE = 9  # 还原显示（去最大化/去最小化）
    SM_CXSCREEN, SM_CYSCREEN = 0, 1
    GA_ROOTOWNER = 3
    ERROR_ALREADY_EXISTS = 183
    NULL = 0
    MB_OK = 0x00000000
    MB_ICONINFORMATION = 0x00000040

    # (R20) API 定义移至 Windows 实现内部
    user32.GetWindowTextLengthW.argtypes = [ctypes.wintypes.HWND]
    user32.GetWindowTextW.argtypes = [ctypes.wintypes.HWND, ctypes.c_wchar_p, ctypes.c_int]
    user32.GetClassNameW.argtypes = [ctypes.wintypes.HWND, ctypes.c_wchar_p, ctypes.c_int]
    user32.GetWindowRect.argtypes = [ctypes.wintypes.HWND, ctypes.POINTER(ctypes.wintypes.RECT)]
    user32.SetWindowPos.argtypes = [ctypes.wintypes.HWND, ctypes.wintypes.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_uint]
    user32.IsIconic.argtypes = [ctypes.wintypes.HWND]
    user32.IsIconic.restype = ctypes.wintypes.BOOL
    user32.IsZoomed.argtypes = [ctypes.wintypes.HWND]
    user32.IsZoomed.restype = ctypes.wintypes.BOOL
    user32.ShowWindow.argtypes = [ctypes.wintypes.HWND, ctypes.c_int]
    user32.ShowWindow.restype = ctypes.wintypes.BOOL
    user32.IsWindowVisible.argtypes = [ctypes.wintypes.HWND]
    user32.IsWindowVisible.restype = ctypes.wintypes.BOOL
    user32.GetSystemMetrics.argtypes = [ctypes.c_int]
    user32.GetCursorPos.argtypes = [ctypes.POINTER(POINT)]
    user32.WindowFromPoint.argtypes = [POINT]
    user32.GetAncestor.argtypes = [ctypes.wintypes.HWND, ctypes.c_uint]
    user32.GetForegroundWindow.restype = ctypes.wintypes.HWND
    user32.GetForegroundWindow.argtypes = []
    user32.MessageBoxW.argtypes = [ctypes.wintypes.HWND, ctypes.c_wchar_p, ctypes.c_wchar_p, ctypes.wintypes.UINT]
    user32.MessageBoxW.restype = ctypes.c_int
    kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.wintypes.BOOL, ctypes.c_wchar_p]
    kernel32.CreateMutexW.restype = ctypes.wintypes.HANDLE
    kernel32.GetLastError.argtypes = []
    kernel32.GetLastError.restype = ctypes.wintypes.DWORD
    kernel32.CloseHandle.argtypes = [ctypes.wintypes.HANDLE]
    kernel32.CloseHandle.restype = ctypes.wintypes.BOOL

    class WindowsPlatformManager(BasePlatformManager):

        def get_platform_name(self):
            return "Windows (win32)"

        def check_requirements(self, show_message_callback):
            # Windows 平台无需额外检查
            return True

        def create_mutex(self, aqq_id, show_message_callback):
            mutex_name = f"Global\\{aqq_id}_KQS_WinLayout_Mutex_v2"
            self.mutex_handle = kernel32.CreateMutexW(NULL, True, mutex_name)
            last_error = kernel32.GetLastError()

            if not self.mutex_handle:
                show_message_callback(_t('goods.winthere.titleStartupError', 'kqs 窗口布局 - 启动错误'), _t('goods.winthere.mutexFail', '创建互斥锁失败，无法启动。\n错误码: {code}', code=last_error), "ok")
                return False

            if last_error == ERROR_ALREADY_EXISTS:
                # ★ 静默退出：另一实例已运行（可能来自其他 IDE）
                print("R20: 程序已在运行 (互斥锁冲突)，静默退出。")
                self.release_mutex() # 释放刚创建的多余句柄
                return False

            print("R20: 程序单例检查通过 (Windows)。")
            return True

        def release_mutex(self):
            if self.mutex_handle:
                kernel32.CloseHandle(self.mutex_handle)
                self.mutex_handle = None
                print("R20: 互斥锁已释放 (Windows)。")

        def _get_window_info(self, hwnd):
            """(R20) 内部辅助函数"""
            try:
                if not hwnd: return None
                hwnd_root = hwnd
                title_len = user32.GetWindowTextLengthW(hwnd_root) + 1; title_buf = ctypes.create_unicode_buffer(title_len)
                user32.GetWindowTextW(hwnd_root, title_buf, title_len); class_name_buf = ctypes.create_unicode_buffer(256)
                user32.GetClassNameW(hwnd_root, class_name_buf, 256); rect = ctypes.wintypes.RECT()
                user32.GetWindowRect(hwnd_root, ctypes.byref(rect));
                desktop_width = user32.GetSystemMetrics(SM_CXSCREEN)
                desktop_height = user32.GetSystemMetrics(SM_CYSCREEN)
                return {
                    'handle': hwnd_root,
                    'title': title_buf.value,
                    'class_name': class_name_buf.value,
                    'x': rect.left, 'y': rect.top,
                    'width': rect.right - rect.left,
                    'height': rect.bottom - rect.top,
                    'desktop_width': desktop_width,
                    'desktop_height': desktop_height
                }
            except Exception as e:
                print(f"获取 HWND {hwnd} 窗口信息时出错: {e}")
                return None

        def _handle_accessibility_error(self, operation_name, error=None):
            """
            处理因权限不足导致的操作失败
            返回: None (用于替代返回值)
            """
            error_msg = f"操作'{operation_name}'失败，可能是因为缺少辅助功能权限。"

            if not self.accessibility_checked:
                error_msg += "\n\n权限尚未检查，请重启程序。"
            elif not self.accessibility_granted:
                error_msg += f"\n\n{self._get_accessibility_instructions()}"

            if error:
                error_msg += f"\n\n错误详情: {str(error)}"

            print(error_msg)
            return None

        def get_window_under_cursor(self):
            """(R20) Windows 实现 (抓光标下)"""
            try:
                pt = POINT(); user32.GetCursorPos(ctypes.byref(pt)); hwnd = user32.WindowFromPoint(pt);
                if not hwnd: return None
                hwnd_root = user32.GetAncestor(hwnd, GA_ROOTOWNER);
                if not hwnd_root: hwnd_root = hwnd
                return self._get_window_info(hwnd_root)
            except Exception as e:
                print(f"获取光标窗口信息时出错: {e}")
                return None

        def get_window_info(self, handle):
            """(R20) Windows 实现 (抓指定句柄)"""
            return self._get_window_info(handle)

        def set_window_layout(self, handle, layout_info):
            """(R20) Windows 实现"""
            try:
                flags = SWP_NOZORDER | SWP_NOACTIVATE
                x, y, w, h = layout_info['x'], layout_info['y'], layout_info['width'], layout_info['height']
                # ★ 隐藏窗（宿主收进托盘）禁任何 ShowWindow：外部把它弄可见会绕过 Chromium 的
                #   可见性状态机 → 窗口能看不能点。位置仍照常 SetWindowPos（隐藏态下无害）。
                # ★ 最大化/最小化窗口必须先还原普通态：两种状态都会吞掉 SetWindowPos（窗口纹丝不动）
                if user32.IsWindowVisible(handle) and (user32.IsIconic(handle) or user32.IsZoomed(handle)):
                    user32.ShowWindow(handle, SW_RESTORE)
                    print(f"目标窗口处于最大化/最小化状态，已先还原 (HWND: {handle})")
                user32.SetWindowPos(handle, None, x, y, w, h, flags)
                # 读回校验（应用自身逻辑/还原动画可能覆盖首帧移动）→ 不符按点补发（幂等）
                rect = ctypes.wintypes.RECT()
                user32.GetWindowRect(handle, ctypes.byref(rect))
                for wait_s in (0.15, 0.3, 0.5):
                    if (rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top) == (x, y, w, h):
                        break
                    time.sleep(wait_s)
                    user32.SetWindowPos(handle, None, x, y, w, h, flags)
                    user32.GetWindowRect(handle, ctypes.byref(rect))
                if (rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top) == (x, y, w, h):
                    print(f"窗口布局已还原 (HWND: {handle})")
                else:
                    print(f"应用窗口布局失败 (HWND: {handle})，实际位置 ({rect.left},{rect.top} {rect.right - rect.left}x{rect.bottom - rect.top})")
            except Exception as e:
                print(f"设置窗口位置时出错: {e}")

        def get_screen_metrics(self):
            """(R20) Windows 实现"""
            return {
                'width': user32.GetSystemMetrics(SM_CXSCREEN),
                'height': user32.GetSystemMetrics(SM_CYSCREEN)
            }

        def get_foreground_window_handle(self):
            """(R20) Windows 实现"""
            try: return user32.GetForegroundWindow()
            except: return None

        def get_ancestor(self, handle):
            """(R20) Windows 实现"""
            try: return user32.GetAncestor(handle, GA_ROOTOWNER)
            except: return handle


# --- Linux 平台实现 (R20 占位符) ---
elif sys.platform == 'linux':

    class LinuxPlatformManager(BasePlatformManager):

        def __init__(self):
            self.display_server = self._detect_display_server()
            print(f"检测到显示服务器类型: {self.display_server}")

        def _detect_display_server(self):
            """
            检测Linux系统使用的显示服务器类型 (X11 或 Wayland)
            """
            import os

            # 方法1: 检查WAYLAND_DISPLAY环境变量
            if os.environ.get('WAYLAND_DISPLAY'):
                return "Wayland"

            # 方法2: 检查XDG_SESSION_TYPE环境变量
            session_type = os.environ.get('XDG_SESSION_TYPE', '').lower()
            if session_type == 'wayland':
                return "Wayland"
            elif session_type == 'x11':
                return "X11"

            # 方法3: 检查DISPLAY环境变量 (X11)
            if os.environ.get('DISPLAY'):
                return "X11"

            # 方法4: 尝试通过ps命令检查当前会话
            try:
                import subprocess
                result = subprocess.run(['ps', '-e'], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
                if result.returncode == 0:
                    processes = result.stdout.lower()
                    if 'wayland' in processes:
                        return "Wayland"
                    elif 'xorg' in processes or 'x11' in processes:
                        return "X11"
            except Exception:
                pass

            # 方法5: 尝试检查登录管理器配置
            try:
                import subprocess
                # 检查当前桌面环境
                desktop = os.environ.get('XDG_CURRENT_DESKTOP', '').lower()
                if desktop in ('gnome', 'ubuntu'):
                    # GNOME默认使用Wayland，但可能在X11下运行
                    try:
                        result = subprocess.run(['echo', '$XDG_SESSION_TYPE'], shell=True,
                                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
                        if 'wayland' in result.stdout.lower():
                            return "Wayland"
                    except Exception:
                        pass
            except Exception:
                pass

            # 默认假设为X11
            return "X11"

        def get_platform_name(self):
            return f"Linux ({self.display_server})"

        def check_requirements(self, show_message_callback):
            """
            (R24) 检测Linux依赖和显示服务器
            """
            # 检查显示服务器类型
            if self.display_server == "Wayland":
                # 尝试检测是否支持XWayland
                if self._check_xwayland_support():
                    # ★ 仅首次提示（幂等标记）——之后静默进入 XWayland 模式（2026-10-05：
                    #   每次启动弹窗属噪音；有限性只影响「原生 Wayland 应用」，提示一次足够）
                    import os as _os
                    _mark = _os.path.join(_os.path.expanduser("~"), ".local", "share", "window-there", ".wayland-warned")
                    _warned = False
                    try:
                        _warned = _os.path.exists(_mark)
                    except Exception:
                        _warned = False
                    if not _warned:
                        show_message_callback(
                            _t('goods.winthere.titleLimitedSupport', 'kqs 窗口布局 - 有限支持'),
                            _t('goods.winthere.waylandLimited',
                               "检测到 Wayland 显示服务器，但检测到 XWayland 支持。\n\n"
                               "程序将以有限模式运行，仅支持 XWayland 应用程序。\n\n"
                               "对于原生 Wayland 应用程序，窗口管理功能可能不可用。"),
                            "ok"
                        )
                        try:
                            _os.makedirs(_os.path.dirname(_mark), exist_ok=True)
                            with open(_mark, "w", encoding="utf-8") as _f:
                                _f.write("1")
                        except Exception:
                            pass
                    self.wayland_mode = "XWayland"
                    return True
                else:
                    show_message_callback(
                        _t('goods.winthere.titleIncompatible', 'kqs 窗口布局 - 不兼容'),
                        _t('goods.winthere.waylandNoSupport',
                           "检测到 Wayland 显示服务器，且未检测到 XWayland 支持。\n\n"
                           "Wayland 的安全策略禁止本程序抓取其他窗口信息和监听全局按键。\n\n"
                           "请尝试在登录界面切换到 X11 (X.Org) 会话以使用本程序。\n\n"
                           "或者，您可以尝试安装 XWayland 以获得有限支持。"),
                        "ok"
                    )
                    self.wayland_mode = "Unsupported"
                    return False
            else:
                self.wayland_mode = "X11"

            # 检查 python-xlib 是否安装
            try:
                import Xlib
                print(f"检测到 {self.display_server} 会话, Xlib 已安装。")
            except ImportError:
                show_message_callback(
                    _t('goods.winthere.titleMissingDep', 'kqs 窗口布局 - 缺少依赖'),
                    _t('goods.winthere.linuxNeedXlib', '在 Linux ({server}) 平台运行需要 `python-xlib` 库。\n\n请运行: pip install python-xlib', server=self.display_server),
                    "ok"
                )
                return False

            print(f"检测到 {self.display_server} 会话, 检查通过。")
            return True

        def _check_xwayland_support(self):
            """
            检查是否支持XWayland
            """
            import os
            import subprocess

            # 方法1: 检查XWayland进程
            try:
                result = subprocess.run(['ps', '-e'], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
                if result.returncode == 0 and 'Xwayland' in result.stdout:
                    return True
            except Exception:
                pass

            # 方法2: 检查WAYLAND_DISPLAY和DISPLAY环境变量
            if os.environ.get('WAYLAND_DISPLAY') and os.environ.get('DISPLAY'):
                return True

            # 方法3: 尝试连接到X11显示
            try:
                import Xlib.display
                display = Xlib.display.Display()
                display.close()
                return True
            except Exception:
                pass

            return False

        def create_mutex(self, aqq_id, show_message_callback):
            """
            (R24) Linux 单例实现，使用文件锁
            """
            import fcntl
            import os
            import tempfile

            # 在临时目录创建锁文件
            lock_dir = tempfile.gettempdir()
            lock_file_path = os.path.join(lock_dir, f".{aqq_id}_KQS_WinLayout_Mutex_v2.lock")

            try:
                # 创建并打开锁文件
                self.lock_file = open(lock_file_path, 'w')

                # 尝试获取排他锁
                fcntl.flock(self.lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)

                # 写入当前进程ID
                self.lock_file.write(str(os.getpid()))
                self.lock_file.flush()

                # 保存aqq_id用于后续释放锁
                self.aqq_id = aqq_id

                print("R24: 程序单例检查通过 (Linux)。")
                return True

            except (IOError, OSError):
                # 获取锁失败，说明程序已在运行
                if hasattr(self, 'lock_file') and self.lock_file:
                    self.lock_file.close()
                    self.lock_file = None

                # ★ 静默退出：另一实例已运行
                print("R24: 程序已在运行 (文件锁冲突)，静默退出。")
                return False

        def release_mutex(self):
            """
            (R24) 释放Linux文件锁
            """
            if hasattr(self, 'lock_file') and self.lock_file:
                try:
                    # 释放文件锁
                    fcntl.flock(self.lock_file, fcntl.LOCK_UN)
                    self.lock_file.close()

                    # 删除锁文件
                    import tempfile
                    import os
                    lock_dir = tempfile.gettempdir()
                    if hasattr(self, 'aqq_id'):
                        lock_file_path = os.path.join(lock_dir, f".{self.aqq_id}_KQS_WinLayout_Mutex_v2.lock")
                        if os.path.exists(lock_file_path):
                            os.remove(lock_file_path)

                    self.lock_file = None
                    print("R24: 互斥锁已释放 (Linux)。")
                except Exception as e:
                    print(f"R24: 释放互斥锁时出错: {e}")

        def get_window_under_cursor(self):
            """
            (R24) Linux实现：获取光标下的窗口信息
            """
            # 在纯Wayland环境下无法实现
            if hasattr(self, 'wayland_mode') and self.wayland_mode == "Unsupported":
                print("错误: 纯Wayland环境下无法获取窗口信息")
                return None

            # 在XWayland环境下尝试使用X11 API
            try:
                import Xlib.display
                from Xlib.ext import randr
                from Xlib import X

                # 连接到X11显示
                display = Xlib.display.Display()
                screen = display.screen()
                root = screen.root

                # 获取鼠标位置
                root_query = root.query_pointer()
                mouse_x, mouse_y = root_query.root_x, root_query.root_y

                # 获取鼠标位置的窗口
                window = root_query.child

                if not window:
                    return None

                # 获取窗口的几何信息
                geom = window.get_geometry()
                x, y, width, height = geom.x, geom.y, geom.width, geom.height

                # 获取窗口属性
                window_class = window.get_wm_class()
                window_name = window.get_wm_name()

                # 获取窗口ID
                window_id = window.id

                # 获取屏幕分辨率
                screen_width = screen.width_in_pixels
                screen_height = screen.height_in_pixels

                # 获取窗口在屏幕上的绝对位置
                tree = window.query_tree()
                parent = tree.parent

                # 计算窗口的绝对位置
                abs_x, abs_y = x, y
                while parent and parent.id != root.id:
                    parent_geom = parent.get_geometry()
                    abs_x += parent_geom.x
                    abs_y += parent_geom.y
                    tree = parent.query_tree()
                    parent = tree.parent

                return {
                    'handle': window_id,
                    'title': window_name or "",
                    'class_name': window_class[0] if window_class and len(window_class) > 0 else "",
                    'x': abs_x,
                    'y': abs_y,
                    'width': width,
                    'height': height,
                    'desktop_width': screen_width,
                    'desktop_height': screen_height
                }

            except ImportError:
                print("错误: 需要安装 python-xlib 库")
                return None
            except Exception as e:
                if hasattr(self, 'wayland_mode') and self.wayland_mode == "XWayland":
                    print(f"在XWayland环境下获取窗口信息失败 (可能不是XWayland应用): {e}")
                else:
                    print(f"获取光标下窗口信息时出错: {e}")
                return None

        def get_window_info(self, handle):
            """
            (R24) Linux实现：获取指定句柄的窗口信息
            """
            # 在纯Wayland环境下无法实现
            if hasattr(self, 'wayland_mode') and self.wayland_mode == "Unsupported":
                print("错误: 纯Wayland环境下无法获取窗口信息")
                return None

            # 在XWayland环境下尝试使用X11 API
            try:
                import Xlib.display

                # 连接到X11显示
                display = Xlib.display.Display()
                screen = display.screen()
                root = screen.root

                # 通过句柄获取窗口对象
                window = display.create_resource_object('window', handle)

                # 获取窗口的几何信息
                geom = window.get_geometry()
                x, y, width, height = geom.x, geom.y, geom.width, geom.height

                # 获取窗口属性
                window_class = window.get_wm_class()
                window_name = window.get_wm_name()

                # 获取屏幕分辨率
                screen_width = screen.width_in_pixels
                screen_height = screen.height_in_pixels

                # 获取窗口在屏幕上的绝对位置
                tree = window.query_tree()
                parent = tree.parent

                # 计算窗口的绝对位置
                abs_x, abs_y = x, y
                while parent and parent.id != root.id:
                    parent_geom = parent.get_geometry()
                    abs_x += parent_geom.x
                    abs_y += parent_geom.y
                    tree = parent.query_tree()
                    parent = tree.parent

                return {
                    'handle': handle,
                    'title': window_name or "",
                    'class_name': window_class[0] if window_class and len(window_class) > 0 else "",
                    'x': abs_x,
                    'y': abs_y,
                    'width': width,
                    'height': height,
                    'desktop_width': screen_width,
                    'desktop_height': screen_height
                }

            except ImportError:
                print("错误: 需要安装 python-xlib 库")
                return None
            except Exception as e:
                if hasattr(self, 'wayland_mode') and self.wayland_mode == "XWayland":
                    print(f"在XWayland环境下获取窗口信息失败 (可能不是XWayland应用): {e}")
                else:
                    print(f"获取窗口信息时出错: {e}")
                return None

        _WM_STATE_ATOMS = ('_NET_WM_STATE_MAXIMIZED_HORZ', '_NET_WM_STATE_MAXIMIZED_VERT', '_NET_WM_STATE_FULLSCREEN')

        def _clear_wm_states(self, display, window):
            """
            (R31) 去掉 EWMH 最大化/全屏状态——处于这两态的窗口会吞掉 configure 请求
            （WM 恒把几何拉回原态，窗口纹丝不动）。去状态是异步的：发完 _NET_WM_STATE
            消息后轮询窗口属性直到清空（≤1s）。返回是否真正发过移除请求。
            """
            try:
                from Xlib import X
                import Xlib.protocol.event

                root = display.screen().root
                wm_state = display.intern_atom('_NET_WM_STATE')
                prop = window.get_full_property(wm_state, X.AnyPropertyType)
                if not prop or prop.value is None:
                    return False
                present = set(int(a) for a in prop.value)
                active = [a for a in (display.intern_atom(n) for n in self._WM_STATE_ATOMS) if a in present]
                if not active:
                    return False

                # _NET_WM_STATE 一次最多携带两个状态原子；移除（action=0），source=1（应用）
                for i in range(0, len(active), 2):
                    pair = list(active[i:i + 2])
                    pair += [0] * (2 - len(pair))
                    ev = Xlib.protocol.event.ClientMessage(
                        window=window, client_type=wm_state,
                        data=(32, [0, pair[0], pair[1], 1, 0]))
                    root.send_event(ev, event_mask=X.SubstructureRedirectMask | X.SubstructureNotifyMask)
                display.flush()
                print(f"目标窗口处于最大化/全屏状态，已请求还原 (handle: {window.id})")

                for _ in range(20):  # ≤1s 等 WM 落实去状态
                    time.sleep(0.05)
                    p = window.get_full_property(wm_state, X.AnyPropertyType)
                    if not p or p.value is None:
                        break
                    now = set(int(v) for v in p.value)
                    if not any(a in now for a in active):
                        break
                time.sleep(0.1)  # WM 去状态收尾
                return True
            except Exception as e:
                print(f"清除窗口最大化/全屏状态时出错: {e}")
                return False

        def set_window_layout(self, handle, layout_info):
            """
            (R24) Linux实现：设置窗口布局
            """
            # 在纯Wayland环境下无法实现
            if hasattr(self, 'wayland_mode') and self.wayland_mode == "Unsupported":
                print("错误: 纯Wayland环境下无法设置窗口布局")
                return False

            # 在XWayland环境下尝试使用X11 API
            try:
                import Xlib.display
                from Xlib import X

                # 连接到X11显示
                display = Xlib.display.Display()

                # 通过句柄获取窗口对象
                window = display.create_resource_object('window', handle)

                # 获取布局信息
                x, y, width, height = layout_info['x'], layout_info['y'], layout_info['width'], layout_info['height']

                # ★ 最大化/全屏窗口先清 EWMH 状态（否则 configure 会被 WM 拉回——窗口纹丝不动）
                cleared = self._clear_wm_states(display, window)

                # 配置窗口
                window.configure(x=x, y=y, width=width, height=height, border_width=0)

                # 刷新显示
                display.sync()

                # 去状态收尾可能覆盖首遍配置 → 补发一遍（幂等）
                if cleared:
                    time.sleep(0.1)
                    window.configure(x=x, y=y, width=width, height=height, border_width=0)
                    display.sync()

                print(f"窗口布局已设置 (handle: {handle})")
                return True

            except ImportError:
                print("错误: 需要安装 python-xlib 库")
                return False
            except Exception as e:
                if hasattr(self, 'wayland_mode') and self.wayland_mode == "XWayland":
                    print(f"在XWayland环境下设置窗口布局失败 (可能不是XWayland应用): {e}")
                else:
                    print(f"设置窗口布局时出错: {e}")
                return False

        def get_screen_metrics(self):
            """
            (R24) Linux实现：获取屏幕分辨率
            """
            try:
                import Xlib.display

                # 连接到X11显示
                display = Xlib.display.Display()
                screen = display.screen()

                return {
                    'width': screen.width_in_pixels,
                    'height': screen.height_in_pixels
                }

            except ImportError:
                print("错误: 需要安装 python-xlib 库")
                return {'width': 0, 'height': 0}
            except Exception as e:
                print(f"获取屏幕分辨率时出错: {e}")
                return {'width': 0, 'height': 0}

        def get_foreground_window_handle(self):
            """
            (R24) Linux实现：获取当前活动窗口的句柄
            ★ R29（2026-10-05）：权威源改 EWMH _NET_ACTIVE_WINDOW —— Wayland 会话下
              XGetInputFocus 不可信（XWayland 输入焦点可被任意 X 客户端直写、且不随
              Wayland 焦点回清 —— 实测导致 3W/3X 误判「光标下窗口即焦点窗口」恒触发跳过）；
              _NET_ACTIVE_WINDOW 由合成器维护（无 X11 窗口活跃时清 0）。属性缺失时回退原实现。
            """
            try:
                import Xlib.display
                from Xlib import X

                # 连接到X11显示
                display = Xlib.display.Display()
                screen = display.screen()
                root = screen.root

                # ① EWMH 权威源（合成器维护）
                try:
                    prop = root.get_full_property(display.intern_atom('_NET_ACTIVE_WINDOW'), X.AnyPropertyType)
                    if prop and prop.value is not None and len(prop.value) >= 1:
                        active_id = int(prop.value[0])
                        if active_id and active_id not in (X.NONE, 0):
                            return active_id
                        return None  # 0 = 当前无 X11 窗口活跃（焦点在 Wayland 原生侧）
                except Exception:
                    pass

                # ② 回退：XGetInputFocus（无 EWMH 的 X11 WM）
                focused_window = display.get_input_focus().focus

                if focused_window is None:
                    return None
                fw_id = focused_window.id if hasattr(focused_window, 'id') else int(focused_window)
                if fw_id == X.NONE or fw_id == 0:
                    return None

                # 焦点可能是子窗口 → 上溯到根窗口的直接子窗（toplevel）——与 Windows 句柄语义对齐
                # （2026-10-05 修复：原实现引用 X.NONE 但函数内未导入 X → 恒 NameError →
                #   活跃窗口恒 None → 3W 防误触 / 选择器自动收起 / 3Shift 全链失效 + 日志刷屏）
                try:
                    win = display.create_resource_object('window', fw_id)
                    for _ in range(32):
                        parent = win.query_tree().parent
                        if parent is None or parent.id == 0 or parent.id == root.id:
                            break
                        win = parent
                    return win.id
                except Exception:
                    return fw_id

            except ImportError:
                print("错误: 需要安装 python-xlib 库")
                return None
            except Exception as e:
                print(f"获取当前活动窗口时出错: {e}")
                return None

        def get_ancestor(self, handle):
            """
            (R24) Linux实现：获取窗口的根父窗口
            """
            try:
                import Xlib.display

                # 连接到X11显示
                display = Xlib.display.Display()
                screen = display.screen()
                root = screen.root

                # 通过句柄获取窗口对象
                window = display.create_resource_object('window', handle)

                # 获取窗口树
                tree = window.query_tree()
                parent = tree.parent

                # 如果父窗口是根窗口，则返回当前窗口
                if parent.id == root.id:
                    return handle

                # 递归查找根父窗口
                while parent and parent.id != root.id:
                    tree = parent.query_tree()
                    grandparent = tree.parent

                    if grandparent.id == root.id:
                        return parent.id

                    parent = grandparent

                return handle

            except ImportError:
                print("错误: 需要安装 python-xlib 库")
                return handle
            except Exception as e:
                print(f"获取窗口根父窗口时出错: {e}")
                return handle


# --- macOS 平台实现 (R20 占位符) ---
elif sys.platform == 'darwin':

    class MacOSPlatformManager(BasePlatformManager):

        def __init__(self):
            """
            初始化MacOSPlatformManager
            """
            self.accessibility_checked = False
            self.accessibility_granted = False

        def get_platform_name(self):
            return "macOS (darwin)"

        def _check_accessibility_permission(self, allow_prompt=True):
            """
            内部方法：检查辅助功能权限
            返回: (has_permission, error_message)
            """
            try:
                from ApplicationServices import AXIsProcessTrusted, AXIsProcessTrustedWithOptions, kAXTrustedCheckOptionPrompt

                # 检查当前进程是否有辅助功能权限
                if AXIsProcessTrusted():
                    return True, ""

                if allow_prompt:
                    # 尝试显示系统权限请求对话框（每次进程生命周期内仅尝试一次）
                    try:
                        options = {kAXTrustedCheckOptionPrompt: True}
                        AXIsProcessTrustedWithOptions(options)
                    except Exception:
                        pass
                    if AXIsProcessTrusted():
                        return True, ""

                return False, "DENIED"

            except Exception as e:
                return False, "ERROR: " + str(e)

        def _get_accessibility_instructions(self):
            """
            获取详细的辅助功能权限设置指导
            """
            return _t(
                'goods.winthere.macPermGuide',
                "请按以下步骤操作:\n\n"
                "1. 打开 [系统偏好设置]\n"
                "2. 进入 [安全性与隐私]\n"
                "3. 选择 [隐私] 标签页\n"
                "4. 在左侧列表中找到 [辅助功能]\n"
                "5. 在右侧列表中找到本程序 (或运行它的终端) 并打上勾\n\n"
                "如果列表中已有本程序但仍不可用：把开关关闭再重新打开一次（刷新授权）。\n\n"
                "如果列表中没有本程序，请点击 + 号手动添加。\n\n"
                "授权后本程序会自动继续，无需重启。"
            )

        def check_requirements(self, show_message_callback):
            """
            (R24) 检测macOS依赖和权限，提供详细的用户引导
            """
            # 检查pyobjc依赖
            try:
                import Cocoa
                import ApplicationServices
                print("R24: pyobjc 已安装。")
            except ImportError:
                show_message_callback(
                    _t('goods.winthere.titleMissingDep', 'kqs 窗口布局 - 缺少依赖'),
                    _t('goods.winthere.macNeedPyobjc',
                       "在 macOS 平台运行需要 `pyobjc` 库。\n\n"
                       "请运行: pip install pyobjc\n\n"
                       "或者使用完整安装命令:\n"
                       "pip install pyobjc-framework-Cocoa pyobjc-framework-ApplicationServices"),
                    "ok"
                )
                return False

            # 检查辅助功能权限
            has_permission, error_message = self._check_accessibility_permission()
            self.accessibility_checked = True
            self.accessibility_granted = has_permission

            if not has_permission:
                show_message_callback(
                    _t('goods.winthere.titleNeedPerm', 'kqs 窗口布局 - 需要权限'),
                    _t('goods.winthere.macNeedPerm', 'macOS 需要您手动开启"辅助功能"权限，本程序才能工作。\n\n{guide}', guide=self._get_accessibility_instructions()),
                    "ok"
                )
                return False

            print("R24: 辅助功能权限检查通过。")
            return True

        def wait_for_permission(self, timeout_s=1800, poll_s=2.0):
            """
            (R27) 权限等待模式：检查失败后不再立即退出（会被看门狗拉起→弹窗死循环），
            进程保持存活静默轮询，用户授权后自动继续启动（无需重启）。
            """
            import time
            ok, msg = self._check_accessibility_permission(allow_prompt=False)
            if ok:
                return True
            if msg.startswith("ERROR"):
                return False
            t0 = time.time()
            last_log = t0
            while (time.time() - t0) < timeout_s:
                try:
                    from PySide2.QtWidgets import QApplication
                    app = QApplication.instance()
                    if app:
                        app.processEvents()
                except Exception:
                    pass
                time.sleep(poll_s)
                ok, msg = self._check_accessibility_permission(allow_prompt=False)
                if ok:
                    self.accessibility_granted = True
                    print("R27: 辅助功能权限已生效，自动继续启动（无需重启）。")
                    return True
                now = time.time()
                if now - last_log >= 30:
                    last_log = now
                    print(f"R27: 正在等待辅助功能权限… 已等待 {int(now - t0)}s / {timeout_s}s")
            return False

        def create_mutex(self, aqq_id, show_message_callback):
            """
            (R24) macOS 单例实现，使用文件锁
            """
            import fcntl
            import os
            import tempfile

            # 在临时目录创建锁文件
            lock_dir = tempfile.gettempdir()
            lock_file_path = os.path.join(lock_dir, f".{aqq_id}_KQS_WinLayout_Mutex_v2.lock")

            try:
                # 创建并打开锁文件
                self.lock_file = open(lock_file_path, 'w')

                # 尝试获取排他锁
                fcntl.flock(self.lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)

                # 写入当前进程ID
                self.lock_file.write(str(os.getpid()))
                self.lock_file.flush()

                # 保存aqq_id用于后续释放锁
                self.aqq_id = aqq_id

                print("R24: 程序单例检查通过 (macOS)。")
                return True

            except (IOError, OSError):
                # 获取锁失败，说明程序已在运行
                if hasattr(self, 'lock_file') and self.lock_file:
                    self.lock_file.close()
                    self.lock_file = None

                # ★ 静默退出：另一实例已运行
                print("R24: 程序已在运行 (文件锁冲突)，静默退出。")
                return False

        def release_mutex(self):
            """
            (R24) 释放macOS文件锁
            """
            if hasattr(self, 'lock_file') and self.lock_file:
                try:
                    # 释放文件锁
                    fcntl.flock(self.lock_file, fcntl.LOCK_UN)
                    self.lock_file.close()

                    # 删除锁文件
                    import tempfile
                    import os
                    lock_dir = tempfile.gettempdir()
                    if hasattr(self, 'aqq_id'):
                        lock_file_path = os.path.join(lock_dir, f".{self.aqq_id}_KQS_WinLayout_Mutex_v2.lock")
                        if os.path.exists(lock_file_path):
                            os.remove(lock_file_path)

                    self.lock_file = None
                    print("R24: 互斥锁已释放 (macOS)。")
                except Exception as e:
                    print(f"R24: 释放互斥锁时出错: {e}")

        def _walk_to_window(self, element, max_depth=60):
            """
            (R24) 沿 AX 父链爬到顶层窗口 (AXWindow)；找不到返回 None
            """
            import ApplicationServices as AS
            cur = element
            for _ in range(max_depth):
                r = AS.AXUIElementCopyAttributeValue(cur, "AXRole", None)
                role = str(r[1]) if (r[0] == 0 and r[1] is not None) else ""
                if role == "AXWindow":
                    return cur
                p = AS.AXUIElementCopyAttributeValue(cur, "AXParent", None)
                if p[0] != 0 or p[1] is None:
                    # 兜底：直接读当前元素的 AXWindow 属性
                    w = AS.AXUIElementCopyAttributeValue(cur, "AXWindow", None)
                    if w[0] == 0 and w[1] is not None:
                        return w[1]
                    return None
                cur = p[1]
            return None

        def _read_window_geometry(self, win):
            """
            (R24) 读窗口 title/position/size → (title, x, y, w, h)
            """
            import ApplicationServices as AS
            title = ""
            r = AS.AXUIElementCopyAttributeValue(win, "AXTitle", None)
            if r[0] == 0 and r[1] is not None:
                title = str(r[1])

            x = y = w = h = 0
            r = AS.AXUIElementCopyAttributeValue(win, "AXPosition", None)
            if r[0] == 0 and r[1] is not None:
                res = AS.AXValueGetValue(r[1], AS.kAXValueCGPointType, None)
                if isinstance(res, tuple) and res[0]:
                    pt = res[1]
                    x = int(pt.x)
                    y = int(pt.y)
            r = AS.AXUIElementCopyAttributeValue(win, "AXSize", None)
            if r[0] == 0 and r[1] is not None:
                res = AS.AXValueGetValue(r[1], AS.kAXValueCGSizeType, None)
                if isinstance(res, tuple) and res[0]:
                    sz = res[1]
                    w = int(sz.width)
                    h = int(sz.height)
            return title, x, y, w, h

        def _app_display_class(self, pid):
            """
            (R24) 类名语义：bundle id 优先，回退应用名（等价 Windows 窗口类名）
            """
            try:
                from AppKit import NSRunningApplication
                app = NSRunningApplication.runningApplicationWithProcessIdentifier_(int(pid))
                if app is not None:
                    bid = app.bundleIdentifier()
                    if bid:
                        return str(bid)
                    nm = app.localizedName()
                    if nm:
                        return str(nm)
            except Exception:
                pass
            return ""

        def _build_window_info(self, pid, title, x, y, w, h):
            """
            (R24) 组装统一窗口信息字典（含主屏分辨率）
            """
            dw = dh = 0
            try:
                from Cocoa import NSScreen
                screens = NSScreen.screens()
                frame = screens[0].frame() if screens else NSScreen.mainScreen().frame()
                dw = int(frame.size.width)
                dh = int(frame.size.height)
            except Exception:
                pass
            return {
                'handle': int(pid),
                'title': title,
                'class_name': self._app_display_class(pid),
                'x': int(x),
                'y': int(y),
                'width': int(w),
                'height': int(h),
                'desktop_width': dw,
                'desktop_height': dh
            }

        def _window_under_cursor_cgl(self, x, y):
            """
            (R24) 兜底：CGWindowList 顶层窗口命中测试（不穿 AX 树）
            """
            try:
                import Quartz
                wl = Quartz.CGWindowListCopyWindowInfo(
                    Quartz.kCGWindowListOptionOnScreenOnly | Quartz.kCGWindowListExcludeDesktopElements, 0)
                for w in (wl or []):
                    d = dict(w)
                    if d.get("kCGWindowLayer") != 0:
                        continue
                    b = d.get("kCGWindowBounds")
                    if not b:
                        continue
                    bx, by = b.get("X"), b.get("Y")
                    bw, bh = b.get("Width"), b.get("Height")
                    if None in (bx, by, bw, bh):
                        continue
                    if bx <= x <= bx + bw and by <= y <= by + bh:
                        pid = int(d.get("kCGWindowOwnerPID") or 0)
                        if pid <= 0:
                            continue
                        title = d.get("kCGWindowName") or d.get("kCGWindowOwnerName") or ""
                        return self._build_window_info(pid, str(title), bx, by, bw, bh)
                return None
            except Exception as e:
                print(f"CGWindowList 兜底失败: {e}")
                return None

        def get_window_under_cursor(self):
            """
            (R24) macOS实现：获取光标下的窗口信息
            主路径 = AX 系统级元素 + 父链爬窗；兜底 = CGWindowList 命中测试
            """
            # 检查权限
            if self.accessibility_checked and not self.accessibility_granted:
                return self._handle_accessibility_error("获取光标下窗口信息")

            try:
                import Quartz
                import ApplicationServices as AS

                # 光标位置：CGEvent 与 AX 同为左上原点坐标系，免翻转换算
                cg = Quartz.CGEventGetLocation(Quartz.CGEventCreate(None))
                cursor_x, cursor_y = float(cg.x), float(cg.y)

                # AX 主路径：系统级元素 → 光标处元素 → 父链爬到窗口
                # 注意：首参传 None 会返回 kAXErrorIllegalArgument(-25201)，必须系统级元素
                win = None
                err, element = AS.AXUIElementCopyElementAtPosition(
                    AS.AXUIElementCreateSystemWide(), cursor_x, cursor_y, None)
                if err == 0 and element is not None:
                    win = self._walk_to_window(element)

                if win is not None:
                    title, x, y, w, h = self._read_window_geometry(win)
                    pid = 0
                    r = AS.AXUIElementGetPid(win, None)
                    if r[0] == 0 and r[1] is not None:
                        pid = int(r[1])
                    if pid > 0 and w > 0 and h > 0:
                        return self._build_window_info(pid, title, x, y, w, h)

                # 兜底：CGWindowList
                return self._window_under_cursor_cgl(cursor_x, cursor_y)

            except ImportError as e:
                print(f"错误: pyobjc 导入失败: {e}")
                return None
            except Exception as e:
                return self._handle_accessibility_error("获取光标下窗口信息", e)

        def get_window_info(self, handle):
            """
            (R24) macOS实现：获取指定句柄（PID）的窗口信息
            """
            # 检查权限
            if self.accessibility_checked and not self.accessibility_granted:
                return self._handle_accessibility_error("获取窗口信息")

            try:
                import ApplicationServices as AS

                pid = int(handle)
                app_element = AS.AXUIElementCreateApplication(pid)
                if not app_element:
                    return self._handle_accessibility_error("获取窗口信息", f"无法创建应用程序元素 (PID: {pid})")

                # 主窗口 → 焦点窗口 → 第一个窗口
                win = None
                for attr in ("AXMainWindow", "AXFocusedWindow", "AXWindows"):
                    r = AS.AXUIElementCopyAttributeValue(app_element, attr, None)
                    if r[0] != 0 or r[1] is None:
                        continue
                    v = r[1]
                    if attr == "AXWindows":
                        try:
                            if len(v) == 0:
                                continue
                            v = v[0]
                        except Exception:
                            continue
                    win = v
                    break

                if win is None:
                    return None

                title, x, y, w, h = self._read_window_geometry(win)
                return self._build_window_info(pid, title, x, y, w, h)

            except ImportError as e:
                print(f"错误: pyobjc 导入失败: {e}")
                return None
            except Exception as e:
                return self._handle_accessibility_error("获取窗口信息", e)

        def _pick_target_window(self, AS, app_element, layout_info):
            """
            (R31) 选窗：标题精确匹配优先，其次位置最接近保存值；无候选返回 None
            （从 set_window_layout 抽出——全屏退出后需按同规则重新定位窗口元素）
            """
            win_list = []
            r = AS.AXUIElementCopyAttributeValue(app_element, "AXWindows", None)
            if r[0] == 0 and r[1] is not None:
                try:
                    for i in range(len(r[1])):
                        win_list.append(r[1][i])
                except Exception:
                    pass
            if not win_list:
                for attr in ("AXMainWindow", "AXFocusedWindow"):
                    rr = AS.AXUIElementCopyAttributeValue(app_element, attr, None)
                    if rr[0] == 0 and rr[1] is not None:
                        win_list.append(rr[1])
                        break
            if not win_list:
                return None

            want_title = layout_info.get('title') or ""
            if want_title:
                for w in win_list:
                    t, _, _, _, _ = self._read_window_geometry(w)
                    if t == want_title:
                        return w

            tx = int(layout_info.get('x', 0))
            ty = int(layout_info.get('y', 0))
            best, best_d = None, None
            for w in win_list:
                _, x, y, _, _ = self._read_window_geometry(w)
                d = abs(x - tx) + abs(y - ty)
                if best_d is None or d < best_d:
                    best, best_d = w, d
            return best

        def set_window_layout(self, handle, layout_info):
            """
            (R24) macOS实现：设置窗口布局（PID 定位应用；标题精确匹配优先，其次位置就近）
            """
            # 检查权限
            if self.accessibility_checked and not self.accessibility_granted:
                return self._handle_accessibility_error("设置窗口布局")

            try:
                import Quartz
                import ApplicationServices as AS

                pid = int(handle)
                app_element = AS.AXUIElementCreateApplication(pid)
                if not app_element:
                    self._handle_accessibility_error("设置窗口布局", f"无法创建应用程序元素 (PID: {pid})")
                    return False

                # 选窗：标题精确匹配优先，其次位置最接近保存值
                target = self._pick_target_window(AS, app_element, layout_info)
                if target is None:
                    return False

                x = int(layout_info['x'])
                y = int(layout_info['y'])
                width = int(layout_info['width'])
                height = int(layout_info['height'])

                # ★ 全屏/最小化窗口先退态——全屏窗口处于独立空间（位置/尺寸写入必败）、
                #   最小化窗口拒绝写入（「3X 选卡片纹丝不动」的 mac 同源根因）
                was_fs = False
                try:
                    fr = AS.AXUIElementCopyAttributeValue(target, "AXFullScreen", None)
                    if fr[0] == 0 and fr[1] is not None and bool(fr[1]):
                        fs_ret = AS.AXUIElementSetAttributeValue(target, "AXFullScreen", False)
                        if fs_ret == 0:
                            was_fs = True
                            print("目标窗口处于全屏，正在退出全屏…")
                            for _ in range(60):  # ≤3s 等空间切换
                                time.sleep(0.05)
                                rr = AS.AXUIElementCopyAttributeValue(target, "AXFullScreen", None)
                                if rr[0] != 0 or not rr[1]:
                                    break
                            time.sleep(0.3)  # 空间切换收尾
                        else:
                            print(f"退出全屏请求被拒 (err={fs_ret})")
                except Exception as fe:
                    print(f"退出全屏时出错: {fe}")
                if was_fs:
                    # 空间切换后窗口元素可能被应用重建（旧引用失效 → 写入恒 -25202）
                    # ——轮询等待「可读的新元素」就绪（≤4s；标题/尺寸能读出 = 引用有效）
                    for _ in range(80):
                        t2 = self._pick_target_window(AS, app_element, layout_info)
                        if t2 is not None:
                            _, _, _, _w2, _h2 = self._read_window_geometry(t2)
                            if _w2 > 0 and _h2 > 0:
                                target = t2
                                break
                        time.sleep(0.05)
                    time.sleep(0.3)
                try:
                    mr = AS.AXUIElementCopyAttributeValue(target, "AXMinimized", None)
                    if mr[0] == 0 and mr[1] is not None and bool(mr[1]):
                        AS.AXUIElementSetAttributeValue(target, "AXMinimized", False)
                        time.sleep(0.2)
                except Exception as me:
                    print(f"还原最小化窗口时出错: {me}")

                # 写位置与尺寸（必须 AXValueCreate 造值，3 参调用）——退全屏动画期写入可能被拒，失败重试
                pos_ret = size_ret = -1
                for _ in range(8):
                    pos_value = AS.AXValueCreate(AS.kAXValueCGPointType, Quartz.CGPointMake(x, y))
                    pos_ret = AS.AXUIElementSetAttributeValue(target, AS.kAXPositionAttribute, pos_value)
                    size_value = AS.AXValueCreate(AS.kAXValueCGSizeType, Quartz.CGSizeMake(width, height))
                    size_ret = AS.AXUIElementSetAttributeValue(target, AS.kAXSizeAttribute, size_value)
                    if pos_ret == 0 and size_ret == 0:
                        break
                    if was_fs:
                        # 元素在退全屏期间被重建 → 每轮失败后重取可读候选（新引用）
                        t3 = self._pick_target_window(AS, app_element, layout_info)
                        if t3 is not None:
                            _, _, _, _w3, _h3 = self._read_window_geometry(t3)
                            if _w3 > 0 and _h3 > 0:
                                target = t3
                    time.sleep(0.25)

                if pos_ret == 0 and size_ret == 0:
                    print(f"窗口布局已设置 (PID: {pid} -> {x},{y} {width}x{height})")
                    return True
                print(f"设置窗口布局失败 (PID: {pid}, pos_err={pos_ret}, size_err={size_ret})")
                return False

            except ImportError as e:
                print(f"错误: pyobjc 导入失败: {e}")
                return False
            except Exception as e:
                self._handle_accessibility_error("设置窗口布局", e)
                return False

        def get_screen_metrics(self):
            """
            (R24) macOS实现：获取屏幕分辨率
            """
            try:
                from Cocoa import NSScreen

                main_screen = NSScreen.mainScreen()
                screen_frame = main_screen.frame()

                return {
                    'width': int(screen_frame.size.width),
                    'height': int(screen_frame.size.height)
                }

            except ImportError:
                print("错误: 需要安装 pyobjc 库")
                return {'width': 0, 'height': 0}
            except Exception as e:
                print(f"获取屏幕分辨率时出错: {e}")
                return {'width': 0, 'height': 0}

        def get_foreground_window_handle(self):
            """
            (R24) macOS实现：获取当前活动窗口的句柄
            """
            try:
                from Cocoa import NSWorkspace
                from ApplicationServices import AXUIElementCreateApplication, kAXErrorSuccess

                # 获取当前活动的应用程序
                workspace = NSWorkspace.sharedWorkspace()
                frontmost_app = workspace.frontmostApplication()

                if not frontmost_app:
                    return None

                # 获取应用程序的PID
                pid = frontmost_app.processIdentifier()

                return int(pid)

            except ImportError:
                print("错误: 需要安装 pyobjc 库")
                return None
            except Exception as e:
                print(f"获取当前活动窗口时出错: {e}")
                return None

        def get_ancestor(self, handle):
            """
            (R24) macOS实现：获取窗口的根父窗口
            """
            try:
                from ApplicationServices import AXUIElementCreateApplication, AXUIElementCopyAttributeValue, kAXWindowAttribute, kAXErrorSuccess

                # 通过PID获取应用程序元素
                app_element = AXUIElementCreateApplication(handle)

                if not app_element:
                    return handle

                # 在macOS上，应用程序本身就是根父窗口
                return handle

            except ImportError:
                print("错误: 需要安装 pyobjc 库")
                return handle
            except Exception as e:
                print(f"获取窗口根父窗口时出错: {e}")
                return handle


# --- 平台加载器 ---
def get_platform_manager():
    """
    (R20) 核心: 一次性检测
    根据 sys.platform 加载并返回对应的平台管理器实例。
    """
    if sys.platform == 'win32':
        return WindowsPlatformManager()
    elif sys.platform == 'linux':
        return LinuxPlatformManager()
    elif sys.platform == 'darwin':
        return MacOSPlatformManager()
    else:
        return BasePlatformManager() # 返回一个所有功能都会报错的基类

