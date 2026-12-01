#!/usr/bin/env python3
"""
AgentForge Native Desktop Control Engine (Windows OS & Cross-Platform)
High-DPI screen capture (valid PNG), SendInput scan-code keyboard/mouse injection,
window/process management, app/game/browser launching, and gated system power actions.
"""

import sys
import os
import io
import csv
import json
import time
import zlib
import struct
import shutil
import base64
import ctypes
import tempfile
import subprocess
from ctypes import wintypes

# Win32 Constants
SM_CXSCREEN = 0
SM_CYSCREEN = 1
SM_CXVIRTUALSCREEN = 78
SM_CYVIRTUALSCREEN = 79

INPUT_MOUSE = 0
INPUT_KEYBOARD = 1

MOUSEEVENTF_MOVE = 0x0001
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_RIGHTDOWN = 0x0008
MOUSEEVENTF_RIGHTUP = 0x0010
MOUSEEVENTF_MIDDLEDOWN = 0x0020
MOUSEEVENTF_MIDDLEUP = 0x0040
MOUSEEVENTF_WHEEL = 0x0800
MOUSEEVENTF_ABSOLUTE = 0x8000

KEYEVENTF_EXTENDEDKEY = 0x0001
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004
KEYEVENTF_SCANCODE = 0x0008

WM_CLOSE = 0x0010
SW_MINIMIZE = 6
SW_MAXIMIZE = 3
SW_RESTORE = 9

EXTENDED_VKS = {
    0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28,
    0x2D, 0x2E, 0x5B, 0x5C, 0xA3, 0xA5,
}

VK_MAPPING = {
    'enter': 0x0D, 'return': 0x0D,
    'tab': 0x09,
    'escape': 0x1B, 'esc': 0x1B,
    'space': 0x20, 'spacebar': 0x20,
    'backspace': 0x08,
    'delete': 0x2E, 'del': 0x2E,
    'insert': 0x2D, 'ins': 0x2D,
    'shift': 0x10, 'lshift': 0xA0, 'rshift': 0xA1,
    'ctrl': 0x11, 'control': 0x11, 'lctrl': 0xA2, 'rctrl': 0xA3,
    'alt': 0x12, 'lalt': 0xA4, 'ralt': 0xA5,
    'win': 0x5B, 'windows': 0x5B, 'lwin': 0x5B, 'rwin': 0x5C,
    'capslock': 0x14, 'printscreen': 0x2C, 'pause': 0x13,
    'up': 0x26, 'down': 0x28, 'left': 0x25, 'right': 0x27,
    'home': 0x24, 'end': 0x23, 'pageup': 0x21, 'pagedown': 0x22,
    'f1': 0x70, 'f2': 0x71, 'f3': 0x72, 'f4': 0x73,
    'f5': 0x74, 'f6': 0x75, 'f7': 0x76, 'f8': 0x77,
    'f9': 0x78, 'f10': 0x79, 'f11': 0x7A, 'f12': 0x7B,
    'numpad0': 0x60, 'numpad1': 0x61, 'numpad2': 0x62, 'numpad3': 0x63,
    'numpad4': 0x64, 'numpad5': 0x65, 'numpad6': 0x66, 'numpad7': 0x67,
    'numpad8': 0x68, 'numpad9': 0x69,
    'comma': 0xBC, 'period': 0xBE, 'minus': 0xBD, 'equals': 0xBB, 'slash': 0xBF,
}

class POINT(ctypes.Structure):
    _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]

class RECT(ctypes.Structure):
    _fields_ = [
        ("left", ctypes.c_long),
        ("top", ctypes.c_long),
        ("right", ctypes.c_long),
        ("bottom", ctypes.c_long),
    ]

ULONG_PTR = ctypes.c_size_t

class MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", ctypes.c_long),
        ("dy", ctypes.c_long),
        ("mouseData", ctypes.c_uint32),
        ("dwFlags", ctypes.c_uint32),
        ("time", ctypes.c_uint32),
        ("dwExtraInfo", ULONG_PTR),
    ]

class KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", ctypes.c_uint16),
        ("wScan", ctypes.c_uint16),
        ("dwFlags", ctypes.c_uint32),
        ("time", ctypes.c_uint32),
        ("dwExtraInfo", ULONG_PTR),
    ]

class HARDWAREINPUT(ctypes.Structure):
    _fields_ = [
        ("uMsg", ctypes.c_uint32),
        ("wParamL", ctypes.c_uint16),
        ("wParamH", ctypes.c_uint16),
    ]

class _INPUT_UNION(ctypes.Union):
    _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("hi", HARDWAREINPUT)]

class INPUT(ctypes.Structure):
    _fields_ = [("type", ctypes.c_uint32), ("union", _INPUT_UNION)]

user32 = ctypes.WinDLL('user32', use_last_error=True) if hasattr(ctypes, 'WinDLL') else None
gdi32 = ctypes.windll.gdi32 if hasattr(ctypes, 'windll') else None

if user32:
    user32.SendInput.argtypes = [ctypes.c_uint, ctypes.POINTER(INPUT), ctypes.c_int]
    user32.SendInput.restype = ctypes.c_uint

def enable_dpi_awareness():
    if not user32:
        return
    try:
        user32.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
        user32.SetProcessDpiAwarenessContext.restype = ctypes.c_bool
        if user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4)):
            return
    except Exception:
        pass
    try:
        user32.SetProcessDPIAware()
    except Exception:
        pass

enable_dpi_awareness()

def _send_mouse_batch(specs):
    if not user32 or not specs:
        return 0, 0
    ctypes.set_last_error(0)
    arr_type = INPUT * len(specs)
    arr = arr_type()
    for idx, (dx, dy, mouse_data, flags) in enumerate(specs):
        arr[idx] = INPUT(
            type=INPUT_MOUSE,
            union=_INPUT_UNION(mi=MOUSEINPUT(dx=int(dx), dy=int(dy), mouseData=int(mouse_data), dwFlags=int(flags), time=0, dwExtraInfo=0)),
        )
    sent = int(user32.SendInput(len(specs), ctypes.cast(arr, ctypes.POINTER(INPUT)), ctypes.sizeof(INPUT)))
    err = int(ctypes.get_last_error()) if sent == 0 else 0
    return sent, err

def _send_key_batch(specs):
    if not user32 or not specs:
        return 0, 0
    ctypes.set_last_error(0)
    arr_type = INPUT * len(specs)
    arr = arr_type()
    for idx, (vk, scan, flags) in enumerate(specs):
        arr[idx] = INPUT(
            type=INPUT_KEYBOARD,
            union=_INPUT_UNION(ki=KEYBDINPUT(wVk=int(vk), wScan=int(scan), dwFlags=int(flags), time=0, dwExtraInfo=0)),
        )
    sent = int(user32.SendInput(len(specs), ctypes.cast(arr, ctypes.POINTER(INPUT)), ctypes.sizeof(INPUT)))
    err = int(ctypes.get_last_error()) if sent == 0 else 0
    return sent, err

def _send_mouse_input(dx=0, dy=0, mouse_data=0, flags=0):
    return _send_mouse_batch([(dx, dy, mouse_data, flags)])

def _send_key_input(vk=0, scan=0, flags=0):
    return _send_key_batch([(vk, scan, flags)])

def get_screen_size():
    if not user32:
        return {"width": 1920, "height": 1080, "virtualWidth": 1920, "virtualHeight": 1080}
    w = user32.GetSystemMetrics(SM_CXSCREEN)
    h = user32.GetSystemMetrics(SM_CYSCREEN)
    vw = user32.GetSystemMetrics(SM_CXVIRTUALSCREEN) or w
    vh = user32.GetSystemMetrics(SM_CYVIRTUALSCREEN) or h
    return {"width": w, "height": h, "virtualWidth": vw, "virtualHeight": vh}

def get_cursor_pos():
    if not user32:
        return {"x": 0, "y": 0}
    pt = POINT()
    user32.GetCursorPos(ctypes.byref(pt))
    return {"x": pt.x, "y": pt.y}

def set_cursor_pos(x, y):
    if not user32:
        return
    screen = get_screen_size()
    clamped_x = max(0, min(int(x), max(0, screen["width"] - 1)))
    clamped_y = max(0, min(int(y), max(0, screen["height"] - 1)))
    user32.SetCursorPos(clamped_x, clamped_y)

def mouse_move_relative(dx, dy):
    _send_mouse_input(dx=int(dx), dy=int(dy), flags=MOUSEEVENTF_MOVE)

def mouse_click(button='left', click_count=1, x=None, y=None, hold_ms=6):
    if x is not None and y is not None:
        set_cursor_pos(x, y)
        time.sleep(0.008)

    if not user32:
        return 0, 0

    btn = button.lower()
    down_flag = MOUSEEVENTF_LEFTDOWN
    up_flag = MOUSEEVENTF_LEFTUP
    if btn == 'right':
        down_flag = MOUSEEVENTF_RIGHTDOWN
        up_flag = MOUSEEVENTF_RIGHTUP
    elif btn == 'middle':
        down_flag = MOUSEEVENTF_MIDDLEDOWN
        up_flag = MOUSEEVENTF_MIDDLEUP

    total_sent = 0
    last_err = 0
    delay_s = max(0.0, float(hold_ms) / 1000.0)
    if delay_s == 0:
        specs = []
        for _ in range(click_count):
            specs.append((0, 0, 0, down_flag))
            specs.append((0, 0, 0, up_flag))
        return _send_mouse_batch(specs)

    for idx in range(click_count):
        s1, e1 = _send_mouse_input(flags=down_flag)
        time.sleep(delay_s)
        s2, e2 = _send_mouse_input(flags=up_flag)
        total_sent += s1 + s2
        if e1 or e2:
            last_err = e2 or e1
        if click_count > 1 and idx + 1 < click_count:
            time.sleep(0.015)
    return total_sent, last_err

def mouse_drag(from_x, from_y, to_x, to_y, steps=6):
    set_cursor_pos(from_x, from_y)
    time.sleep(0.005)
    if user32:
        _send_mouse_input(flags=MOUSEEVENTF_LEFTDOWN)
        time.sleep(0.005)

    n = max(1, steps)
    for i in range(1, n + 1):
        cur_x = from_x + (to_x - from_x) * (i / n)
        cur_y = from_y + (to_y - from_y) * (i / n)
        set_cursor_pos(cur_x, cur_y)
        time.sleep(0.002)

    if user32:
        time.sleep(0.005)
        _send_mouse_input(flags=MOUSEEVENTF_LEFTUP)

def mouse_scroll(amount=1, direction='up'):
    if not user32:
        return
    delta = int(amount) * 120
    if str(direction).lower() == 'down':
        delta = -delta
    _send_mouse_input(mouse_data=delta & 0xFFFFFFFF, flags=MOUSEEVENTF_WHEEL)

def resolve_vk(key_name):
    k = str(key_name).lower().strip()
    if k in VK_MAPPING:
        return VK_MAPPING[k]
    if len(k) == 1:
        if user32:
            res = user32.VkKeyScanW(ord(k))
            if res != -1:
                return res & 0xFF
        return ord(k.upper())
    return None

def key_down(vk_code, scan_mode=False):
    if not user32:
        return
    scan = user32.MapVirtualKeyW(vk_code, 0)
    flags = 0
    if vk_code in EXTENDED_VKS:
        flags |= KEYEVENTF_EXTENDEDKEY
    if scan_mode and scan:
        flags |= KEYEVENTF_SCANCODE
        _send_key_input(vk=0, scan=scan, flags=flags)
    else:
        _send_key_input(vk=vk_code, scan=scan, flags=flags)

def key_up(vk_code, scan_mode=False):
    if not user32:
        return
    scan = user32.MapVirtualKeyW(vk_code, 0)
    flags = KEYEVENTF_KEYUP
    if vk_code in EXTENDED_VKS:
        flags |= KEYEVENTF_EXTENDEDKEY
    if scan_mode and scan:
        flags |= KEYEVENTF_SCANCODE
        _send_key_input(vk=0, scan=scan, flags=flags)
    else:
        _send_key_input(vk=vk_code, scan=scan, flags=flags)

def press_key(key_name, ctrl=False, alt=False, shift=False, win=False, hold_ms=8, scan_mode=False):
    vk = resolve_vk(key_name)
    if not vk or not user32:
        raise ValueError(f"Unsupported key name: {key_name}")

    if hold_ms <= 0 and not scan_mode:
        specs = []
        mods = [VK_MAPPING[m] for m, flag in (('ctrl', ctrl), ('alt', alt), ('shift', shift), ('win', win)) if flag]
        ext_flag = KEYEVENTF_EXTENDEDKEY if vk in EXTENDED_VKS else 0
        scan = user32.MapVirtualKeyW(vk, 0)
        for m in mods:
            specs.append((m, user32.MapVirtualKeyW(m, 0), KEYEVENTF_EXTENDEDKEY if m in EXTENDED_VKS else 0))
        specs.append((vk, scan, ext_flag))
        specs.append((vk, scan, ext_flag | KEYEVENTF_KEYUP))
        for m in reversed(mods):
            specs.append((m, user32.MapVirtualKeyW(m, 0), KEYEVENTF_KEYUP | (KEYEVENTF_EXTENDEDKEY if m in EXTENDED_VKS else 0)))
        return _send_key_batch(specs)

    if ctrl: key_down(VK_MAPPING['ctrl'], scan_mode=False)
    if alt: key_down(VK_MAPPING['alt'], scan_mode=False)
    if shift: key_down(VK_MAPPING['shift'], scan_mode=False)
    if win: key_down(VK_MAPPING['win'], scan_mode=False)

    if ctrl or alt or shift or win:
        time.sleep(0.004)
    key_down(vk, scan_mode=scan_mode)
    time.sleep(max(0.004, float(hold_ms) / 1000.0))
    key_up(vk, scan_mode=scan_mode)
    if ctrl or alt or shift or win:
        time.sleep(0.004)

    if win: key_up(VK_MAPPING['win'], scan_mode=False)
    if shift: key_up(VK_MAPPING['shift'], scan_mode=False)
    if alt: key_up(VK_MAPPING['alt'], scan_mode=False)
    if ctrl: key_up(VK_MAPPING['ctrl'], scan_mode=False)
    return 2, 0

def type_text(text, delay_ms=0, enter_after=False):
    if not user32:
        return 0, 0
    if delay_ms <= 0:
        # Superhuman atomic batch injection: all keystrokes + optional Enter in 1 Win32 SendInput call
        specs = []
        for char in text:
            code = ord(char)
            specs.append((0, code, KEYEVENTF_UNICODE))
            specs.append((0, code, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP))
        if enter_after:
            scan = user32.MapVirtualKeyW(VK_MAPPING['enter'], 0)
            specs.append((VK_MAPPING['enter'], scan, 0))
            specs.append((VK_MAPPING['enter'], scan, KEYEVENTF_KEYUP))
        return _send_key_batch(specs)

    total_sent = 0
    last_err = 0
    for char in text:
        char_code = ord(char)
        s1, e1 = _send_key_input(vk=0, scan=char_code, flags=KEYEVENTF_UNICODE)
        s2, e2 = _send_key_input(vk=0, scan=char_code, flags=KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)
        total_sent += s1 + s2
        if e1 or e2:
            last_err = e2 or e1
        time.sleep(delay_ms / 1000.0)

    if enter_after:
        press_key('enter', hold_ms=6)
    return total_sent, last_err

def get_active_window():
    if not user32:
        return {"title": "Unknown", "hwnd": 0, "processId": 0, "bounds": {"x": 0, "y": 0, "width": 0, "height": 0}}
    hwnd = user32.GetForegroundWindow()
    length = user32.GetWindowTextLengthW(hwnd) if hwnd else 0
    buff = ctypes.create_unicode_buffer(length + 1)
    if hwnd and length > 0:
        user32.GetWindowTextW(hwnd, buff, length + 1)
    rect = RECT()
    if hwnd:
        user32.GetWindowRect(hwnd, ctypes.byref(rect))
    pid = ctypes.c_ulong()
    if hwnd:
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))

    return {
        "title": buff.value,
        "hwnd": int(hwnd or 0),
        "processId": int(pid.value or 0),
        "bounds": {
            "x": rect.left,
            "y": rect.top,
            "width": max(0, rect.right - rect.left),
            "height": max(0, rect.bottom - rect.top),
        },
    }

def list_windows():
    if not user32:
        return []
    windows = []
    WNDENUMPROC = ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)

    def enum_proc(hwnd, _):
        if user32.IsWindowVisible(hwnd):
            length = user32.GetWindowTextLengthW(hwnd)
            if length > 0:
                buff = ctypes.create_unicode_buffer(length + 1)
                user32.GetWindowTextW(hwnd, buff, length + 1)
                rect = RECT()
                user32.GetWindowRect(hwnd, ctypes.byref(rect))
                w = rect.right - rect.left
                h = rect.bottom - rect.top
                if w > 50 and h > 50:
                    pid = ctypes.c_ulong()
                    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                    windows.append({
                        "hwnd": int(hwnd),
                        "processId": int(pid.value),
                        "title": buff.value,
                        "bounds": {"x": rect.left, "y": rect.top, "width": w, "height": h},
                    })
        return True

    user32.EnumWindows(WNDENUMPROC(enum_proc), 0)
    return windows

def find_window_hwnd(title_query=None, hwnd_value=None):
    if hwnd_value:
        return int(hwnd_value), f"hwnd:{hwnd_value}"
    if not title_query:
        return None, None
    q = str(title_query).lower()
    for win in list_windows():
        if q in win["title"].lower():
            return win["hwnd"], win["title"]
    return None, None

def control_window(operation, title_query=None, hwnd_value=None):
    if not user32:
        return {"success": False, "error": "Win32 user32 unavailable on this platform"}
    hwnd, matched_title = find_window_hwnd(title_query, hwnd_value)
    if not hwnd:
        return {"success": False, "found": False, "error": f"No visible window matching {title_query or hwnd_value}"}

    op = str(operation).lower().strip()
    if op == 'focus':
        user32.ShowWindow(hwnd, SW_RESTORE)
        user32.SetForegroundWindow(hwnd)
    elif op == 'minimize':
        user32.ShowWindow(hwnd, SW_MINIMIZE)
    elif op == 'maximize':
        user32.ShowWindow(hwnd, SW_MAXIMIZE)
        user32.SetForegroundWindow(hwnd)
    elif op == 'restore':
        user32.ShowWindow(hwnd, SW_RESTORE)
    elif op == 'close':
        user32.PostMessageW(hwnd, WM_CLOSE, 0, 0)
    else:
        raise ValueError(f"Unsupported window operation: {operation}")

    return {"success": True, "found": True, "hwnd": hwnd, "title": matched_title, "operation": op}

def _encode_png_rgba(width, height, bgra_bytes):
    """Encode raw Windows top-down BGRA DIB pixels into a valid PNG using stdlib zlib."""
    rows = []
    stride = width * 4
    for y in range(height):
        start = y * stride
        row = bytearray(1 + width * 4)
        row[0] = 0  # filter type None
        row[1:] = bgra_bytes[start:start + stride]
        # Convert BGRA -> RGBA in place across row slice
        b_slice = row[1::4]
        r_slice = row[3::4]
        row[1::4] = r_slice
        row[3::4] = b_slice
        rows.append(bytes(row))

    raw_data = b"".join(rows)
    compressed = zlib.compress(raw_data, level=6)

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", compressed) + chunk(b"IEND", b"")

def capture_screen_png():
    screen = get_screen_size()
    width = screen["width"]
    height = screen["height"]

    if not user32 or not gdi32 or width <= 0 or height <= 0:
        raise RuntimeError("No accessible Win32 desktop display to capture")

    try:
        from PIL import ImageGrab
        im = ImageGrab.grab(all_screens=True)
        buf = io.BytesIO()
        im.save(buf, format='PNG')
        return base64.b64encode(buf.getvalue()).decode('ascii'), im.width, im.height
    except Exception:
        pass

    h_desktop = user32.GetDesktopWindow()
    h_dc = user32.GetDC(h_desktop)
    h_mem_dc = gdi32.CreateCompatibleDC(h_dc)
    h_bitmap = gdi32.CreateCompatibleBitmap(h_dc, width, height)
    old_obj = gdi32.SelectObject(h_mem_dc, h_bitmap)
    gdi32.BitBlt(h_mem_dc, 0, 0, width, height, h_dc, 0, 0, 0x00CC0020)

    class BITMAPINFOHEADER(ctypes.Structure):
        _fields_ = [
            ('biSize', ctypes.c_uint32),
            ('biWidth', ctypes.c_int32),
            ('biHeight', ctypes.c_int32),
            ('biPlanes', ctypes.c_uint16),
            ('biBitCount', ctypes.c_uint16),
            ('biCompression', ctypes.c_uint32),
            ('biSizeImage', ctypes.c_uint32),
            ('biXPelsPerMeter', ctypes.c_int32),
            ('biYPelsPerMeter', ctypes.c_int32),
            ('biClrUsed', ctypes.c_uint32),
            ('biClrImportant', ctypes.c_uint32),
        ]

    bmi = BITMAPINFOHEADER()
    bmi.biSize = ctypes.sizeof(BITMAPINFOHEADER)
    bmi.biWidth = width
    bmi.biHeight = -height
    bmi.biPlanes = 1
    bmi.biBitCount = 32
    bmi.biCompression = 0

    buffer_size = width * height * 4
    pixel_data = ctypes.create_string_buffer(buffer_size)
    gdi32.GetDIBits(h_mem_dc, h_bitmap, 0, height, pixel_data, ctypes.byref(bmi), 0)

    gdi32.SelectObject(h_mem_dc, old_obj)
    gdi32.DeleteObject(h_bitmap)
    gdi32.DeleteDC(h_mem_dc)
    user32.ReleaseDC(h_desktop, h_dc)

    png_bytes = _encode_png_rgba(width, height, bytes(pixel_data))
    return base64.b64encode(png_bytes).decode('ascii'), width, height

def resolve_known_binary(name_or_path):
    aliases = {
        'chrome': [
            r'C:\Program Files\Google\Chrome\Application\chrome.exe',
            r'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe',
            os.path.join(os.path.expanduser('~'), 'AppData', 'Local', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        ],
        'edge': [
            r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
            r'C:\Program Files\Microsoft\Edge\Application\msedge.exe',
        ],
        'steam': [
            r'C:\Program Files (x86)\Steam\steam.exe',
            r'C:\Program Files\Steam\steam.exe',
        ],
        'epic': [
            r'C:\Program Files (x86)\Epic Games\Launcher\Portal\Binaries\Win32\EpicGamesLauncher.exe',
            r'C:\Program Files (x86)\Epic Games\Launcher\Portal\Binaries\Win64\EpicGamesLauncher.exe',
        ],
    }
    key = name_or_path.lower().strip()
    if key in aliases:
        for candidate in aliases[key]:
            if os.path.exists(candidate):
                return candidate
    if os.path.exists(name_or_path):
        return os.path.abspath(name_or_path)
    which = shutil.which(name_or_path)
    return which

def launch_app(target, args=None, working_dir=None, wait_ms=0):
    target_str = str(target or '').strip()
    if not target_str:
        raise ValueError("launch-app requires 'target'")

    arg_list = [str(a) for a in (args or [])]
    # Handle protocol URIs (e.g. steam://rungameid/..., ms-settings:, https://) or shortcuts (.lnk)
    if '://' in target_str or target_str.endswith('.lnk') or target_str.startswith('ms-'):
        if hasattr(os, 'startfile') and not arg_list:
            os.startfile(target_str)
            if wait_ms > 0:
                time.sleep(float(wait_ms) / 1000.0)
            return {"success": True, "launched": target_str, "method": "startfile", "pid": None}

    resolved = resolve_known_binary(target_str)
    if resolved:
        proc = subprocess.Popen(
            [resolved, *arg_list],
            cwd=working_dir if working_dir and os.path.isdir(working_dir) else None,
            creationflags=getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0) | getattr(subprocess, 'DETACHED_PROCESS', 0),
        )
        if wait_ms > 0:
            time.sleep(float(wait_ms) / 1000.0)
        return {"success": True, "launched": resolved, "args": arg_list, "method": "spawn", "pid": proc.pid}

    if hasattr(os, 'startfile') and not arg_list:
        os.startfile(target_str)
        if wait_ms > 0:
            time.sleep(float(wait_ms) / 1000.0)
        return {"success": True, "launched": target_str, "method": "startfile", "pid": None}

    raise FileNotFoundError(f"Application or executable not found: {target_str}")

def open_url(url, browser='default', new_window=False, incognito=False, app_mode=False, remote_debugging_port=None, user_data_dir=None):
    url_str = str(url or '').strip()
    if not url_str:
        raise ValueError("open-url requires 'url'")

    b = str(browser or 'default').lower().strip()
    if b == 'default' and not new_window and not incognito and not app_mode and not remote_debugging_port:
        if hasattr(os, 'startfile'):
            os.startfile(url_str)
            return {"success": True, "url": url_str, "browser": "default", "method": "startfile", "pid": None}

    bin_name = 'chrome' if b in ('default', 'chrome') else b
    binary = resolve_known_binary(bin_name) or resolve_known_binary('edge')
    if not binary:
        if hasattr(os, 'startfile'):
            os.startfile(url_str)
            return {"success": True, "url": url_str, "browser": "default", "method": "startfile", "pid": None}
        raise FileNotFoundError(f"No browser binary found for '{b}'")

    flags = []
    if new_window:
        flags.append('--new-window')
    if incognito:
        flags.append('--incognito')
    if remote_debugging_port:
        flags.append(f'--remote-debugging-port={int(remote_debugging_port)}')
    if user_data_dir:
        flags.append(f'--user-data-dir={os.path.abspath(str(user_data_dir))}')
    if app_mode:
        flags.append(f'--app={url_str}')
    else:
        flags.append(url_str)

    proc = subprocess.Popen(
        [binary, *flags],
        creationflags=getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0) | getattr(subprocess, 'DETACHED_PROCESS', 0),
    )
    return {
        "success": True,
        "url": url_str,
        "browser": os.path.basename(binary),
        "executable": binary,
        "pid": proc.pid,
        "remoteDebuggingPort": int(remote_debugging_port) if remote_debugging_port else None,
    }

def list_processes(name_filter=None, limit=50):
    if os.name == 'nt':
        proc = subprocess.run(['tasklist', '/FO', 'CSV', '/NH'], capture_output=True, text=True, check=True)
        items = []
        q = str(name_filter).lower() if name_filter else None
        for row in csv.reader(io.StringIO(proc.stdout)):
            if len(row) >= 5:
                name, pid_str, sess_name, sess_num, mem = row[:5]
                if q and q not in name.lower():
                    continue
                items.append({
                    "name": name,
                    "pid": int(pid_str) if pid_str.isdigit() else pid_str,
                    "sessionName": sess_name,
                    "sessionNumber": int(sess_num) if sess_num.isdigit() else sess_num,
                    "memory": mem,
                })
                if len(items) >= int(limit):
                    break
        return items
    proc = subprocess.run(['ps', '-eo', 'pid,comm'], capture_output=True, text=True, check=True)
    items = []
    for line in proc.stdout.splitlines()[1:]:
        parts = line.strip().split(None, 1)
        if len(parts) == 2:
            if name_filter and name_filter.lower() not in parts[1].lower():
                continue
            items.append({"pid": int(parts[0]), "name": parts[1]})
            if len(items) >= int(limit):
                break
    return items

def execute_power_action(operation, delay_seconds=0, force=False):
    if os.name != 'nt':
        raise RuntimeError("power-action is currently implemented for Windows hosts")
    op = str(operation or '').lower().strip()
    delay = max(0, int(delay_seconds))
    if op == 'lock':
        ok = bool(user32 and user32.LockWorkStation())
        return {"success": ok, "operation": "lock"}
    elif op == 'sleep':
        ctypes.windll.powrprof.SetSuspendState(0, 1, 0)
        return {"success": True, "operation": "sleep"}
    elif op == 'hibernate':
        ctypes.windll.powrprof.SetSuspendState(1, 1, 0)
        return {"success": True, "operation": "hibernate"}
    elif op == 'shutdown':
        cmd = ['shutdown.exe', '/s', '/t', str(delay)]
        if force:
            cmd.append('/f')
        subprocess.run(cmd, check=True)
        return {"success": True, "operation": "shutdown", "delaySeconds": delay, "force": bool(force)}
    elif op == 'restart':
        cmd = ['shutdown.exe', '/r', '/t', str(delay)]
        if force:
            cmd.append('/f')
        subprocess.run(cmd, check=True)
        return {"success": True, "operation": "restart", "delaySeconds": delay, "force": bool(force)}
    elif op == 'cancel-shutdown':
        subprocess.run(['shutdown.exe', '/a'], check=True)
        return {"success": True, "operation": "cancel-shutdown"}
    else:
        raise ValueError(f"Unsupported power operation: {operation}")

def _isolation_hint(active, wins):
    if os.name == 'nt' and active.get('hwnd', 0) == 0 and len(wins) == 0:
        return (
            "No visible windows on current window station (process may be running inside an "
            "isolated desktop sandbox separate from your interactive Windows session)."
        )
    return None

OVERLAY_STATE_PATH = os.path.join(tempfile.gettempdir(), 'agentforge_overlay_state.json')
OVERLAY_PID_PATH = os.path.join(tempfile.gettempdir(), 'agentforge_overlay.pid')
OVERLAY_ABORT_PATH = os.path.join(tempfile.gettempdir(), 'agentforge_overlay_abort.flag')
DEFAULT_IDLE_HIDE_MS = 20000
DEFAULT_DONE_HIDE_MS = 15000
OVERLAY_AUTO_ACTIONS = {
    'take-screenshot', 'mouse-move', 'mouse-move-relative', 'mouse-click',
    'mouse-drag', 'mouse-scroll', 'keyboard-type', 'keyboard-press',
    'keyboard-shortcut', 'focus-window', 'window-control', 'close-window',
    'launch-app', 'open-url', 'power-action', 'batch-actions',
}
INPUT_LOCKABLE_ACTIONS = {
    'mouse-click', 'mouse-drag', 'mouse-scroll',
    'keyboard-type', 'keyboard-press', 'keyboard-shortcut',
}

def _clear_abort_flag():
    try:
        if os.path.exists(OVERLAY_ABORT_PATH):
            os.remove(OVERLAY_ABORT_PATH)
    except Exception:
        pass

def _assert_not_aborted():
    if os.path.exists(OVERLAY_ABORT_PATH):
        raise RuntimeError(
            "Desktop automation aborted by user (Stop button or Ctrl+Shift+X). "
            "Call overlay-show or pass clearAbort=true to resume."
        )

def enforce_target_window(inputs):
    target_title = inputs.get('targetWindow')
    target_hwnd = inputs.get('targetHwnd')
    if not target_title and not target_hwnd:
        return None
    active = get_active_window()
    matched = False
    if target_hwnd and active.get('hwnd') == int(target_hwnd):
        matched = True
    elif target_title and str(target_title).lower() in str(active.get('title', '')).lower():
        matched = True

    if matched:
        return active

    if inputs.get('autoFocusTarget'):
        control_window('focus', title_query=target_title, hwnd_value=target_hwnd)
        deadline = time.time() + float(inputs.get('focusTimeoutMs', 300)) / 1000.0
        while time.time() < deadline:
            time.sleep(0.02)
            active = get_active_window()
            if (target_hwnd and active.get('hwnd') == int(target_hwnd)) or (
                target_title and str(target_title).lower() in str(active.get('title', '')).lower()
            ):
                return active

    expected = f"hwnd:{target_hwnd}" if target_hwnd else str(target_title)
    raise RuntimeError(
        f"Target window lock aborted input: expected \"{expected}\", active window is \"{active.get('title', '')}\" (hwnd={active.get('hwnd', 0)})."
    )

def _is_pid_alive(pid):
    if not pid or pid <= 0 or os.name != 'nt':
        return False
    kernel32 = getattr(ctypes, 'windll', None) and ctypes.windll.kernel32
    if not kernel32:
        return False
    handle = kernel32.OpenProcess(0x1000, False, int(pid))  # PROCESS_QUERY_LIMITED_INFORMATION
    if not handle:
        return False
    try:
        code = ctypes.c_ulong()
        ok = kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
        return bool(ok and code.value == 259)  # STILL_ACTIVE
    finally:
        kernel32.CloseHandle(handle)

def _read_overlay_state():
    try:
        if not os.path.exists(OVERLAY_STATE_PATH):
            return None
        with open(OVERLAY_STATE_PATH, 'r', encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return None

def _is_overlay_running():
    try:
        if not os.path.exists(OVERLAY_PID_PATH):
            return False, None
        with open(OVERLAY_PID_PATH, 'r', encoding='utf-8') as f:
            pid = int(f.read().strip())
        return _is_pid_alive(pid), pid
    except Exception:
        return False, None

def _write_overlay_state(payload):
    prev = _read_overlay_state() or {}
    trail = list(prev.get("trail") or [])
    if payload.get("appendTrail"):
        trail = (trail + [str(payload["appendTrail"])])[-3:]
    elif payload.get("clearTrail"):
        trail = []
    merged = {
        "active": True,
        "stepCount": int(prev.get("stepCount", 0)) if payload.get("incrementStep") is not True else int(prev.get("stepCount", 0)) + 1,
        "updatedAt": int(time.time() * 1000),
        "autoHideMs": int(payload.get("autoHideMs") or prev.get("autoHideMs") or DEFAULT_IDLE_HIDE_MS),
        "excludeFromCapture": bool(prev.get("excludeFromCapture", True)),
        "trail": trail,
        **{k: v for k, v in payload.items() if k not in ("incrementStep", "appendTrail", "clearTrail")},
    }
    tmp_path = f"{OVERLAY_STATE_PATH}.{os.getpid()}.tmp"
    for _ in range(3):
        try:
            with open(tmp_path, 'w', encoding='utf-8') as f:
                json.dump(merged, f)
            os.replace(tmp_path, OVERLAY_STATE_PATH)
            return merged
        except PermissionError:
            time.sleep(0.01)
        except Exception:
            break
    return merged

def _ensure_overlay_daemon():
    if os.name != 'nt':
        return False
    running, _ = _is_overlay_running()
    if running:
        return True
    overlay_script = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'desktop_overlay.py')
    if not os.path.exists(overlay_script):
        return False
    py_dir = os.path.dirname(sys.executable)
    pythonw = os.path.join(py_dir, 'pythonw.exe')
    exe = pythonw if os.path.exists(pythonw) else sys.executable
    flags = getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0) | getattr(subprocess, 'DETACHED_PROCESS', 0) | getattr(subprocess, 'CREATE_NO_WINDOW', 0)
    try:
        subprocess.Popen([exe, overlay_script], creationflags=flags)
        return True
    except Exception:
        return False

def _describe_overlay_step(action, inputs):
    x = inputs.get('x') if inputs.get('x') is not None else inputs.get('toX')
    y = inputs.get('y') if inputs.get('y') is not None else inputs.get('toY')
    if action == 'take-screenshot':
        return 'SCREENSHOT', 'Capturing desktop screen for AI vision...', '#38BDF8', None, None
    if action == 'mouse-click':
        btn = inputs.get('button', 'left')
        loc = f" at ({x}, {y})" if x is not None and y is not None else ""
        return 'CLICKING', f"Clicking {btn} mouse button{loc}...", '#22D3EE', x, y
    if action == 'mouse-move':
        return 'MOVING', f"Moving cursor to ({x}, {y})...", '#38BDF8', x, y
    if action == 'mouse-move-relative':
        return 'MOVING', f"Moving camera/cursor ({inputs.get('dx', 0)}, {inputs.get('dy', 0)})...", '#38BDF8', None, None
    if action == 'mouse-drag':
        return 'DRAGGING', f"Dragging from ({inputs.get('fromX')}, {inputs.get('fromY')}) to ({x}, {y})...", '#22D3EE', x, y
    if action == 'mouse-scroll':
        return 'SCROLLING', f"Scrolling {inputs.get('direction', 'up')} ({inputs.get('amount', 1)}x)...", '#38BDF8', None, None
    if action == 'keyboard-type':
        txt = str(inputs.get('text', ''))
        return 'TYPING', f"Typing {len(txt)} characters into active window...", '#A855F7', None, None
    if action == 'keyboard-press':
        return 'KEYPRESS', f"Pressing key '{inputs.get('key', 'enter')}'...", '#A855F7', None, None
    if action == 'keyboard-shortcut':
        return 'SHORTCUT', f"Running shortcut '{inputs.get('shortcut', '')}'...", '#A855F7', None, None
    if action == 'launch-app':
        return 'LAUNCHING', f"Opening application: {inputs.get('target', '')}...", '#10B981', None, None
    if action == 'open-url':
        mode = 'incognito ' if inputs.get('incognito') else ''
        return 'BROWSER', f"Opening {mode}{inputs.get('browser', 'browser')}: {inputs.get('url', '')}...", '#10B981', None, None
    if action in ('focus-window', 'window-control', 'close-window'):
        op = inputs.get('operation', action)
        return 'WINDOW', f"Window {op}: {inputs.get('title', 'target')}...", '#38BDF8', None, None
    if action == 'power-action':
        return 'POWER', f"Executing power action: {inputs.get('operation', '')}...", '#EF4444', None, None
    if action == 'batch-actions':
        n = len(inputs.get('steps') or [])
        return 'BATCH', f"Running {n}-step superfast macro...", '#10B981', None, None
    if action == 'wait':
        return 'WAITING', f"Waiting {inputs.get('waitMs', 100)}ms...", '#38BDF8', None, None
    return action.upper(), f"Executing {action}...", '#38BDF8', x, y

def handle_action(action, inputs):
    if action == 'overlay-status':
        running, pid = _is_overlay_running()
        return {
            "success": True,
            "running": running,
            "pid": pid,
            "aborted": os.path.exists(OVERLAY_ABORT_PATH),
            "state": _read_overlay_state(),
        }

    elif action == 'overlay-show':
        _clear_abort_flag()
        state = _write_overlay_state({
            "active": True,
            "phase": str(inputs.get('phase', 'READY')).upper(),
            "detail": str(inputs.get('detail', 'AgentForge desktop control active')),
            "color": str(inputs.get('color', '#38BDF8')),
            "x": inputs.get('x'),
            "y": inputs.get('y'),
            "targetWindow": inputs.get('targetWindow'),
            "idleLabel": inputs.get('idleLabel', 'Thinking / analyzing next step...'),
            "autoHideMs": int(inputs.get('autoHideMs', DEFAULT_IDLE_HIDE_MS)),
            "excludeFromCapture": bool(inputs.get('excludeFromCapture', True)),
            "clearTrail": True,
            "incrementStep": True,
        })
        started = _ensure_overlay_daemon()
        return {"success": True, "visible": started, "state": state}

    elif action == 'overlay-update':
        if inputs.get('clearAbort') is True:
            _clear_abort_flag()
        state = _write_overlay_state({
            "active": True,
            "phase": str(inputs.get('phase', 'THINKING')).upper(),
            "detail": str(inputs.get('detail', 'Thinking / analyzing next step...')),
            "color": str(inputs.get('color', '#F59E0B')),
            "x": inputs.get('x'),
            "y": inputs.get('y'),
            **({"targetWindow": inputs['targetWindow']} if 'targetWindow' in inputs else {}),
            "idleLabel": inputs.get('idleLabel', inputs.get('detail', 'Thinking / analyzing next step...')),
            "autoHideMs": int(inputs.get('autoHideMs', DEFAULT_IDLE_HIDE_MS)),
            **({"excludeFromCapture": bool(inputs['excludeFromCapture'])} if 'excludeFromCapture' in inputs else {}),
            "incrementStep": bool(inputs.get('incrementStep', False)),
        })
        if inputs.get('ensureStarted', True):
            _ensure_overlay_daemon()
        return {"success": True, "state": state}

    elif action == 'overlay-hide':
        state = _write_overlay_state({
            "active": False,
            "phase": "DONE",
            "detail": str(inputs.get('detail', 'Finished')),
            "color": "#10B981",
        })
        return {"success": True, "hidden": True, "state": state}

    elif action == 'get-screen-info':
        screen = get_screen_size()
        cursor = get_cursor_pos()
        active = get_active_window()
        wins = list_windows()
        res = {
            "success": True,
            "screen": screen,
            "cursor": cursor,
            "activeWindow": active,
            "desktopAccessible": active.get('hwnd', 0) != 0 or len(wins) > 0,
        }
        hint = _isolation_hint(active, wins)
        if hint:
            res["warning"] = hint
        return res

    elif action == 'take-screenshot':
        save_path = inputs.get('savePath')
        b64, w, h = capture_screen_png()
        cursor = get_cursor_pos()
        active = get_active_window()

        if save_path:
            os.makedirs(os.path.dirname(os.path.abspath(save_path)), exist_ok=True)
            with open(save_path, 'wb') as f:
                f.write(base64.b64decode(b64))

        return {
            "success": True,
            "width": w,
            "height": h,
            "format": "png",
            "cursor": cursor,
            "activeWindow": active,
            "base64": b64[:200] + "...[truncated]" if len(b64) > 200 and not inputs.get('fullBase64', True) else b64,
            "savedPath": save_path if save_path else None,
        }

    if action in INPUT_LOCKABLE_ACTIONS:
        _assert_not_aborted()
        enforce_target_window(inputs)

    if action == 'mouse-move':
        prev = get_cursor_pos()
        x = int(inputs['x'])
        y = int(inputs['y'])
        smooth = bool(inputs.get('smooth', False))
        steps = int(inputs.get('steps', 10))
        if smooth:
            mouse_drag(prev['x'], prev['y'], x, y, steps=steps)
        else:
            set_cursor_pos(x, y)
        return {"success": True, "previous": prev, "current": get_cursor_pos()}

    elif action == 'mouse-move-relative':
        dx = int(inputs.get('dx', 0))
        dy = int(inputs.get('dy', 0))
        mouse_move_relative(dx, dy)
        return {"success": True, "dx": dx, "dy": dy, "current": get_cursor_pos()}

    elif action == 'mouse-click':
        x = inputs.get('x')
        y = inputs.get('y')
        btn = inputs.get('button', 'left')
        count = int(inputs.get('clickCount', 1))
        hold_ms = int(inputs.get('holdMs', 6))
        res_click = mouse_click(button=btn, click_count=count, x=int(x) if x is not None else None, y=int(y) if y is not None else None, hold_ms=hold_ms)
        sent_count, last_err = res_click if isinstance(res_click, tuple) else (0, 0)
        return {
            "success": True,
            "button": btn,
            "clickCount": count,
            "sentEvents": sent_count,
            "lastError": last_err,
            "cursor": get_cursor_pos(),
        }

    elif action == 'mouse-drag':
        from_x = int(inputs['fromX'])
        from_y = int(inputs['fromY'])
        to_x = int(inputs['toX'])
        to_y = int(inputs['toY'])
        steps = int(inputs.get('steps', 6))
        mouse_drag(from_x, from_y, to_x, to_y, steps=steps)
        return {"success": True, "from": {"x": from_x, "y": from_y}, "to": {"x": to_x, "y": to_y}, "cursor": get_cursor_pos()}

    elif action == 'mouse-scroll':
        amount = int(inputs.get('amount', 1))
        direction = inputs.get('direction', 'up')
        mouse_scroll(amount=amount, direction=direction)
        return {"success": True, "amount": amount, "direction": direction}

    elif action == 'keyboard-type':
        text = str(inputs.get('text', ''))
        delay_ms = int(inputs.get('delayMs', 0))
        enter_after = bool(inputs.get('enterAfter', False))
        res_type = type_text(text, delay_ms=delay_ms, enter_after=enter_after)
        sent_count, last_err = res_type if isinstance(res_type, tuple) else (0, 0)
        return {
            "success": True,
            "charactersTyped": len(text),
            "sentEvents": sent_count,
            "lastError": last_err,
        }

    elif action == 'keyboard-press':
        key = str(inputs.get('key', 'enter'))
        ctrl = bool(inputs.get('ctrl', False))
        alt = bool(inputs.get('alt', False))
        shift = bool(inputs.get('shift', False))
        win = bool(inputs.get('win', False))
        hold_ms = int(inputs.get('holdMs', 8))
        scan_mode = bool(inputs.get('scanCodeMode', False))
        press_key(key, ctrl=ctrl, alt=alt, shift=shift, win=win, hold_ms=hold_ms, scan_mode=scan_mode)
        return {"success": True, "key": key, "holdMs": hold_ms, "modifiers": [m for m, v in [('ctrl', ctrl), ('alt', alt), ('shift', shift), ('win', win)] if v]}

    elif action == 'keyboard-shortcut':
        shortcut = str(inputs.get('shortcut', '')).lower()
        parts = [p.strip() for p in shortcut.split('+') if p.strip()]
        if not parts:
            raise ValueError("keyboard-shortcut requires 'shortcut'")
        key = parts[-1]
        ctrl = 'ctrl' in parts or 'control' in parts
        alt = 'alt' in parts
        shift = 'shift' in parts
        win = 'win' in parts or 'windows' in parts
        press_key(key, ctrl=ctrl, alt=alt, shift=shift, win=win)
        return {"success": True, "shortcut": shortcut}

    elif action == 'get-active-window':
        active = get_active_window()
        return {"success": True, "window": active}

    elif action == 'focus-window':
        return control_window('focus', title_query=inputs.get('title', ''), hwnd_value=inputs.get('hwnd'))

    elif action == 'window-control':
        return control_window(inputs.get('operation', 'focus'), title_query=inputs.get('title'), hwnd_value=inputs.get('hwnd'))

    elif action == 'close-window':
        if inputs.get('forceKill') and inputs.get('pid'):
            pid = int(inputs['pid'])
            subprocess.run(['taskkill', '/PID', str(pid), '/F'], check=True)
            return {"success": True, "closed": True, "pid": pid, "forceKill": True}
        return control_window('close', title_query=inputs.get('title'), hwnd_value=inputs.get('hwnd'))

    elif action == 'list-windows':
        wins = list_windows()
        active = get_active_window()
        res = {"success": True, "count": len(wins), "windows": wins}
        hint = _isolation_hint(active, wins)
        if hint:
            res["warning"] = hint
        return res

    elif action == 'launch-app':
        return launch_app(
            target=inputs.get('target', ''),
            args=inputs.get('args'),
            working_dir=inputs.get('workingDir'),
            wait_ms=inputs.get('waitMs', 0),
        )

    elif action == 'open-url':
        return open_url(
            url=inputs.get('url', ''),
            browser=inputs.get('browser', 'default'),
            new_window=bool(inputs.get('newWindow', False)),
            incognito=bool(inputs.get('incognito', False)),
            app_mode=bool(inputs.get('appMode', False)),
            remote_debugging_port=inputs.get('remoteDebuggingPort'),
            user_data_dir=inputs.get('userDataDir'),
        )

    elif action == 'list-processes':
        procs = list_processes(name_filter=inputs.get('filter'), limit=inputs.get('limit', 50))
        return {"success": True, "count": len(procs), "processes": procs}

    elif action == 'wait':
        wait_ms = max(0, int(inputs.get('waitMs', 100)))
        time.sleep(wait_ms / 1000.0)
        return {"success": True, "waitedMs": wait_ms}

    elif action == 'batch-actions':
        _assert_not_aborted()
        steps = inputs.get('steps') or []
        if not isinstance(steps, list) or len(steps) == 0:
            raise ValueError("batch-actions requires non-empty 'steps' array")
        top_target = inputs.get('targetWindow')
        top_hwnd = inputs.get('targetHwnd')
        auto_focus = bool(inputs.get('autoFocusTarget', False))
        step_results = []
        started_all = time.time()
        for idx, step in enumerate(steps):
            _assert_not_aborted()
            sub_action = str(step.get('action', '')).strip()
            if not sub_action:
                raise ValueError(f"Step {idx} missing 'action'")
            if sub_action in ('power-action', 'close-window', 'batch-actions'):
                raise ValueError(f"Action '{sub_action}' is not allowed inside batch-actions; invoke standalone with explicit confirmation.")
            sub_inputs = dict(step.get('inputs') or {})
            if top_target and 'targetWindow' not in sub_inputs:
                sub_inputs['targetWindow'] = top_target
            if top_hwnd and 'targetHwnd' not in sub_inputs:
                sub_inputs['targetHwnd'] = top_hwnd
            if auto_focus and 'autoFocusTarget' not in sub_inputs:
                sub_inputs['autoFocusTarget'] = True

            ph, det, col, ox, oy = _describe_overlay_step(sub_action, sub_inputs)
            _write_overlay_state({
                "active": True,
                "phase": ph,
                "detail": f"[{idx + 1}/{len(steps)}] {det}",
                "color": col,
                "x": ox,
                "y": oy,
                "targetWindow": sub_inputs.get('targetWindow'),
                "autoHideMs": int(inputs.get('autoHideMs', DEFAULT_IDLE_HIDE_MS)),
                "incrementStep": True,
            })

            t0 = time.time()
            sub_res = handle_action(sub_action, sub_inputs)
            dt_ms = int((time.time() - t0) * 1000)
            _write_overlay_state({
                "active": True,
                "phase": ph,
                "detail": f"[{idx + 1}/{len(steps)}] {det}",
                "color": col,
                "appendTrail": f"✓ {sub_action} ({dt_ms}ms)",
                "autoHideMs": int(inputs.get('autoHideMs', DEFAULT_IDLE_HIDE_MS)),
            })
            step_results.append({"step": idx + 1, "action": sub_action, "durationMs": dt_ms, "result": sub_res})
            wait_after = int(step.get('waitMs', 0))
            if wait_after > 0:
                time.sleep(wait_after / 1000.0)

        total_ms = int((time.time() - started_all) * 1000)
        return {"success": True, "count": len(step_results), "totalDurationMs": total_ms, "steps": step_results}

    elif action == 'power-action':
        return execute_power_action(
            operation=inputs.get('operation') or inputs.get('actionType'),
            delay_seconds=inputs.get('delaySeconds', 0),
            force=bool(inputs.get('force', False)),
        )

    else:
        raise ValueError(f"Unknown desktop action: {action}")

def main():
    if len(sys.argv) > 1:
        raw = sys.argv[1].lstrip('\ufeff').strip()
        req = json.loads(raw)
    else:
        raw = sys.stdin.read().lstrip('\ufeff').strip()
        req = json.loads(raw) if raw else {"action": "get-screen-info", "inputs": {}}

    action = req.get('action')
    inputs = req.get('inputs', {})

    try:
        if inputs.get('clearAbort') is True:
            _clear_abort_flag()

        use_overlay = (
            os.name == 'nt'
            and not bool(inputs.get('noOverlay', False))
            and action in OVERLAY_AUTO_ACTIONS
        )
        overlay_started = False
        if use_overlay:
            active = get_active_window()
            wins = list_windows()
            if active.get('hwnd', 0) != 0 or len(wins) > 0:
                phase, detail, color, ox, oy = _describe_overlay_step(action, inputs)
                _write_overlay_state({
                    "active": True,
                    "phase": phase,
                    "detail": detail,
                    "color": color,
                    "x": ox,
                    "y": oy,
                    "targetWindow": inputs.get('targetWindow'),
                    "idleLabel": f"Thinking · Planning after {action}...",
                    "autoHideMs": int(inputs.get('autoHideMs', DEFAULT_IDLE_HIDE_MS)),
                    "incrementStep": True,
                })
                overlay_started = _ensure_overlay_daemon()

        t_action = time.time()
        res = handle_action(action, inputs)
        elapsed_action_ms = int((time.time() - t_action) * 1000)

        if overlay_started and action != 'power-action':
            if action == 'batch-actions' or inputs.get('done') is True:
                hide_ms = int(inputs.get('autoHideMs', DEFAULT_DONE_HIDE_MS))
                _write_overlay_state({
                    "active": True,
                    "phase": "DONE",
                    "detail": f"Completed {action} in {elapsed_action_ms}ms (auto-hides in {hide_ms // 1000}s)",
                    "color": "#10B981",
                    "x": None,
                    "y": None,
                    "appendTrail": f"✓ {action} ({elapsed_action_ms}ms)",
                    "autoHideMs": hide_ms,
                    "incrementStep": False,
                })
            else:
                _write_overlay_state({
                    "active": True,
                    "phase": "THINKING",
                    "detail": f"Thinking · Finished {action} ({elapsed_action_ms}ms), planning next AI step...",
                    "color": "#F59E0B",
                    "x": None,
                    "y": None,
                    "appendTrail": f"✓ {action} ({elapsed_action_ms}ms)",
                    "idleLabel": f"Thinking · Finished {action} ({elapsed_action_ms}ms)...",
                    "autoHideMs": int(inputs.get('autoHideMs', DEFAULT_IDLE_HIDE_MS)),
                    "incrementStep": False,
                })

        print(json.dumps(res))
    except Exception as e:
        if os.name == 'nt' and _is_overlay_running()[0]:
            _write_overlay_state({
                "active": True,
                "phase": "ERROR",
                "detail": str(e)[:88],
                "color": "#EF4444",
                "autoHideMs": DEFAULT_DONE_HIDE_MS,
            })
        print(json.dumps({"success": False, "error": str(e)}))
        sys.exit(1)

if __name__ == '__main__':
    main()
