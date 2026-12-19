"""Small desktop driver for the Windows and macOS CI runners (the role xdotool plays on Linux).

Used by selftest.py and e2e_task.py. Everything here is test tooling: it acts on the runner's own
desktop session from OUTSIDE the app, like a user would (mouse, keyboard, window lookup, screenshots).

Windows: ctypes on user32 (no extra package). macOS: pyobjc (pyobjc-framework-Quartz) for window
lookup and CGEvent injection, `screencapture` for screenshots.
"""
from __future__ import annotations

import os
import subprocess
import sys
import time

IS_WIN = sys.platform == "win32"
IS_MAC = sys.platform == "darwin"


class Win:
    def __init__(self, title: str, x: int, y: int, w: int, h: int, owner: str = "", handle: object = None):
        self.title, self.x, self.y, self.w, self.h, self.owner, self.handle = title, x, y, w, h, owner, handle

    def __repr__(self) -> str:
        return f"Win({self.title!r} {self.w}x{self.h}@{self.x},{self.y} owner={self.owner!r})"


# ---------------------------------------------------------------------------------------------
# Windows
# ---------------------------------------------------------------------------------------------
if IS_WIN:
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    try:  # physical pixels everywhere, same as the app (per-monitor DPI aware v2)
        user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
    except Exception:
        pass

    ULONG_PTR = ctypes.c_size_t

    class MOUSEINPUT(ctypes.Structure):
        _fields_ = [("dx", wintypes.LONG), ("dy", wintypes.LONG), ("mouseData", wintypes.DWORD),
                    ("dwFlags", wintypes.DWORD), ("time", wintypes.DWORD), ("dwExtraInfo", ULONG_PTR)]

    class KEYBDINPUT(ctypes.Structure):
        _fields_ = [("wVk", wintypes.WORD), ("wScan", wintypes.WORD), ("dwFlags", wintypes.DWORD),
                    ("time", wintypes.DWORD), ("dwExtraInfo", ULONG_PTR)]

    class HARDWAREINPUT(ctypes.Structure):
        _fields_ = [("uMsg", wintypes.DWORD), ("wParamL", wintypes.WORD), ("wParamH", wintypes.WORD)]

    class _U(ctypes.Union):
        _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("hi", HARDWAREINPUT)]

    class INPUT(ctypes.Structure):
        _fields_ = [("type", wintypes.DWORD), ("u", _U)]

    def _send(*inputs: INPUT) -> None:
        arr = (INPUT * len(inputs))(*inputs)
        user32.SendInput(len(inputs), arr, ctypes.sizeof(INPUT))

    def _key(vk: int = 0, scan: int = 0, flags: int = 0) -> INPUT:
        i = INPUT(type=1)
        i.u.ki = KEYBDINPUT(vk, scan, flags, 0, 0)
        return i

    def _mouse(flags: int) -> INPUT:
        i = INPUT(type=0)
        i.u.mi = MOUSEINPUT(0, 0, 0, flags, 0, 0)
        return i

    VK = {"ctrl": 0x11, "alt": 0x12, "shift": 0x10, "win": 0x5B, "enter": 0x0D, "return": 0x0D, "esc": 0x1B,
          "escape": 0x1B, "space": 0x20, "tab": 0x09, "y": 0x59, "n": 0x4E, "a": 0x41}
    for _i in range(1, 25):
        VK[f"f{_i}"] = 0x70 + _i - 1

    def windows(title_sub: str | None = None) -> list[Win]:
        out: list[Win] = []
        proto = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

        def cb(hwnd, _l):
            if not user32.IsWindowVisible(hwnd):
                return True
            n = user32.GetWindowTextLengthW(hwnd)
            buf = ctypes.create_unicode_buffer(n + 1)
            user32.GetWindowTextW(hwnd, buf, n + 1)
            t = buf.value
            if not t or (title_sub is not None and title_sub not in t):
                return True
            r = wintypes.RECT()
            user32.GetWindowRect(hwnd, ctypes.byref(r))
            out.append(Win(t, r.left, r.top, r.right - r.left, r.bottom - r.top, handle=hwnd))
            return True

        user32.EnumWindows(proto(cb), 0)
        return out

    def foreground_title() -> str:
        hwnd = user32.GetForegroundWindow()
        n = user32.GetWindowTextLengthW(hwnd)
        buf = ctypes.create_unicode_buffer(n + 1)
        user32.GetWindowTextW(hwnd, buf, n + 1)
        return buf.value

    def screen_size() -> tuple[int, int]:
        return user32.GetSystemMetrics(0), user32.GetSystemMetrics(1)

    def click(x: int, y: int) -> None:
        user32.SetCursorPos(int(x), int(y))
        time.sleep(0.08)
        _send(_mouse(0x0002))
        time.sleep(0.04)
        _send(_mouse(0x0004))

    def type_text(text: str, delay: float = 0.02) -> None:
        for ch in text:
            data = ch.encode("utf-16-le")
            for k in range(0, len(data), 2):
                unit = int.from_bytes(data[k:k + 2], "little")
                _send(_key(0, unit, 0x0004), _key(0, unit, 0x0004 | 0x0002))
            time.sleep(delay)

    def combo(spec: str) -> None:
        keys = [VK[k.strip().lower()] if k.strip().lower() in VK else ord(k.strip().upper()) for k in spec.split("+")]
        for vk in keys:
            _send(_key(vk))
            time.sleep(0.03)
        time.sleep(0.15)
        for vk in reversed(keys):
            _send(_key(vk, 0, 0x0002))
            time.sleep(0.03)

    def activate(w: Win) -> None:
        user32.SetForegroundWindow(w.handle)

    def hotkey(spec: str) -> None:
        combo(spec)

    def screenshot(path: str) -> bool:
        try:
            from PIL import ImageGrab
            ImageGrab.grab(all_screens=True).save(path)
            return True
        except Exception as e:  # pragma: no cover - evidence only
            print(f"screenshot failed: {e}")
            return False


# ---------------------------------------------------------------------------------------------
# macOS
# ---------------------------------------------------------------------------------------------
elif IS_MAC:
    import Quartz  # pyobjc-framework-Quartz

    MAC_KEYCODE = {"return": 36, "enter": 36, "tab": 48, "esc": 53, "escape": 53, "space": 49, "y": 16, "n": 45, "a": 0,
                   "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100,
                   "f9": 101, "f10": 109, "f11": 103, "f12": 111}
    MAC_FLAG = {"ctrl": Quartz.kCGEventFlagMaskControl, "alt": Quartz.kCGEventFlagMaskAlternate,
                "shift": Quartz.kCGEventFlagMaskShift, "cmd": Quartz.kCGEventFlagMaskCommand}
    MAC_MODKEY = {"ctrl": 59, "alt": 58, "shift": 56, "cmd": 55}

    def windows(title_sub: str | None = None) -> list[Win]:
        info = Quartz.CGWindowListCopyWindowInfo(
            Quartz.kCGWindowListOptionOnScreenOnly | Quartz.kCGWindowListExcludeDesktopElements, Quartz.kCGNullWindowID) or []
        out: list[Win] = []
        for d in info:
            t = str(d.get("kCGWindowName") or "")
            owner = str(d.get("kCGWindowOwnerName") or "")
            b = d.get("kCGWindowBounds") or {}
            w = Win(t, int(b.get("X", 0)), int(b.get("Y", 0)), int(b.get("Width", 0)), int(b.get("Height", 0)), owner,
                    d.get("kCGWindowNumber"))
            if title_sub is None or title_sub in t:
                out.append(w)
        return out

    def foreground_title() -> str:
        try:
            from AppKit import NSWorkspace
            app = NSWorkspace.sharedWorkspace().frontmostApplication()
            return str(app.localizedName()) if app else ""
        except Exception:
            return ""

    def screen_size() -> tuple[int, int]:
        b = Quartz.CGDisplayBounds(Quartz.CGMainDisplayID())
        return int(b.size.width), int(b.size.height)

    def _post(ev) -> None:
        Quartz.CGEventPost(Quartz.kCGHIDEventTap, ev)

    def click(x: int, y: int) -> None:
        p = (float(x), float(y))
        _post(Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventMouseMoved, p, Quartz.kCGMouseButtonLeft))
        time.sleep(0.08)
        _post(Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventLeftMouseDown, p, Quartz.kCGMouseButtonLeft))
        time.sleep(0.04)
        _post(Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventLeftMouseUp, p, Quartz.kCGMouseButtonLeft))

    def type_text(text: str, delay: float = 0.02) -> None:
        for ch in text:
            for down in (True, False):
                ev = Quartz.CGEventCreateKeyboardEvent(None, 0, down)
                Quartz.CGEventKeyboardSetUnicodeString(ev, len(ch.encode("utf-16-le")) // 2, ch)
                _post(ev)
            time.sleep(delay)

    def combo(spec: str) -> None:
        parts = [k.strip().lower() for k in spec.split("+")]
        mods = [k for k in parts if k in MAC_FLAG]
        keys = [k for k in parts if k not in MAC_FLAG]
        flags = 0
        for m in mods:
            flags |= MAC_FLAG[m]
            ev = Quartz.CGEventCreateKeyboardEvent(None, MAC_MODKEY[m], True)
            Quartz.CGEventSetFlags(ev, flags)
            _post(ev)
            time.sleep(0.03)
        for k in keys:
            code = MAC_KEYCODE[k]
            for down in (True, False):
                ev = Quartz.CGEventCreateKeyboardEvent(None, code, down)
                Quartz.CGEventSetFlags(ev, flags)
                _post(ev)
                time.sleep(0.12 if down else 0.03)
        for m in reversed(mods):
            flags &= ~MAC_FLAG[m]
            ev = Quartz.CGEventCreateKeyboardEvent(None, MAC_MODKEY[m], False)
            Quartz.CGEventSetFlags(ev, flags)
            _post(ev)
            time.sleep(0.03)

    def activate(w: Win) -> None:
        click(w.x + w.w // 2, w.y + 12)

    def hotkey(spec: str) -> None:
        """Global shortcut press through System Events (osascript holds Accessibility on the runner
        image). Used instead of `combo` so a missed shortcut cannot be blamed on our CGEvents."""
        parts = [k.strip().lower() for k in spec.split("+")]
        mods = [{"ctrl": "control down", "alt": "option down", "shift": "shift down", "cmd": "command down"}[k]
                for k in parts if k in MAC_FLAG]
        keys = [k for k in parts if k not in MAC_FLAG]
        script = f'tell application "System Events" to key code {MAC_KEYCODE[keys[0]]} using {{{", ".join(mods)}}}'
        r = subprocess.run(["osascript", "-e", script], capture_output=True, text=True)
        if r.returncode != 0:
            print(f"osascript hotkey failed: {r.stderr.strip()}")

    def screenshot(path: str) -> bool:
        r = subprocess.run(["screencapture", "-x", path], capture_output=True, text=True)
        if r.returncode != 0:
            print(f"screencapture failed: {r.stderr.strip()}")
        return r.returncode == 0 and os.path.exists(path)


def wait_window(title_sub: str, timeout: float = 60, exact: bool = False) -> Win | None:
    end = time.time() + timeout
    while time.time() < end:
        for w in windows(title_sub):
            if w.w > 0 and w.h > 0 and (not exact or w.title == title_sub):
                return w
        time.sleep(0.25)
    return None


def image_stats(path: str) -> dict:
    """Size, mean brightness and share of non-black pixels of a screenshot (needs Pillow)."""
    try:
        from PIL import Image, ImageStat
        im = Image.open(path).convert("L")
        small = im.resize((max(1, im.width // 8), max(1, im.height // 8)))
        px = list(small.getdata())
        return {"width": im.width, "height": im.height, "mean": round(ImageStat.Stat(im).mean[0], 1),
                "nonBlack": round(sum(1 for v in px if v > 16) / max(1, len(px)), 3)}
    except Exception as e:
        return {"error": str(e)}


def app_dirs() -> tuple[str, str]:
    """(data root, config root) as Tauri resolves app_data_dir / app_config_dir, minus the identifier."""
    if IS_WIN:
        r = os.environ["APPDATA"]
        return r, r
    home = os.path.expanduser("~/Library/Application Support")
    return home, home
