#!/usr/bin/env python3
"""
AgentForge Advanced Desktop HUD Overlay (Windows 10/11)
- Native Win11 DWM rounded corners & translucent glass aesthetic
- Non-activating (never steals focus from Chrome, games, or editor)
- Click-through status pill, 2px perimeter glow, and animated expanding click ripple
- Interactive clickable Stop pill + global Ctrl+Shift+X abort hotkey
- Step trail history + live elapsed timer + 15-20s configurable idle/done auto-hide
"""

import os
import sys
import json
import time
import ctypes
import tempfile
import tkinter as tk

STATE_PATH = os.path.join(tempfile.gettempdir(), 'agentforge_overlay_state.json')
PID_PATH = os.path.join(tempfile.gettempdir(), 'agentforge_overlay.pid')
ABORT_PATH = os.path.join(tempfile.gettempdir(), 'agentforge_overlay_abort.flag')

GWL_EXSTYLE = -20
WS_EX_LAYERED = 0x00080000
WS_EX_TRANSPARENT = 0x00000020
WS_EX_TOPMOST = 0x00000008
WS_EX_TOOLWINDOW = 0x00000080
WS_EX_NOACTIVATE = 0x08000000
WDA_NONE = 0x00000000
WDA_EXCLUDEFROMCAPTURE = 0x00000011

SWP_NOSIZE = 0x0001
SWP_NOMOVE = 0x0002
SWP_NOACTIVATE = 0x0010
SWP_FRAMECHANGED = 0x0020
HWND_TOPMOST = -1
SW_HIDE = 0
SW_SHOWNOACTIVATE = 4

DWMWA_WINDOW_CORNER_PREFERENCE = 33
DWMWCP_ROUND = 2
DWMWA_BORDER_COLOR = 34

MOD_CONTROL = 0x0002
MOD_SHIFT = 0x0004
VK_X = 0x58

user32 = ctypes.WinDLL('user32', use_last_error=True) if hasattr(ctypes, 'WinDLL') else None
dwmapi = getattr(ctypes, 'windll', None) and getattr(ctypes.windll, 'dwmapi', None)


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


def _resolve_hwnd(win_widget):
    win_widget.update_idletasks()
    hwnd = int(win_widget.wm_frame(), 16)
    if not hwnd:
        hwnd = win_widget.winfo_id()
    try:
        top = user32.GetAncestor(hwnd, 2)
        if top:
            hwnd = top
    except Exception:
        pass
    return hwnd


def show_no_activate(win_widget):
    if not user32:
        win_widget.deiconify()
        return
    try:
        user32.ShowWindow(_resolve_hwnd(win_widget), SW_SHOWNOACTIVATE)
    except Exception:
        pass


def hide_window_native(win_widget):
    if not user32:
        win_widget.withdraw()
        return
    try:
        user32.ShowWindow(_resolve_hwnd(win_widget), SW_HIDE)
    except Exception:
        pass


def _apply_dwm_rounding(hwnd, border_bgr=0x00F8BD38):
    if not dwmapi:
        return
    try:
        pref = ctypes.c_int(DWMWCP_ROUND)
        dwmapi.DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, ctypes.byref(pref), ctypes.sizeof(pref))
        col = ctypes.c_uint32(border_bgr)
        dwmapi.DwmSetWindowAttribute(hwnd, DWMWA_BORDER_COLOR, ctypes.byref(col), ctypes.sizeof(col))
    except Exception:
        pass


def _hex_to_bgr_int(hex_color):
    h = str(hex_color or '#38BDF8').lstrip('#')
    if len(h) != 6:
        return 0x00F8BD38
    r = int(h[0:2], 16)
    g = int(h[2:4], 16)
    b = int(h[4:6], 16)
    return (b << 16) | (g << 8) | r


def apply_overlay_styles(win_widget, clickthrough=True, exclude_from_capture=True, rounded=False, border_color='#38BDF8'):
    if not user32:
        return
    try:
        hwnd = _resolve_hwnd(win_widget)
        get_long = getattr(user32, 'GetWindowLongPtrW', user32.GetWindowLongW)
        set_long = getattr(user32, 'SetWindowLongPtrW', user32.SetWindowLongW)

        style = get_long(hwnd, GWL_EXSTYLE)
        style |= WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE
        if clickthrough:
            style |= WS_EX_TRANSPARENT
        else:
            style &= ~WS_EX_TRANSPARENT
        set_long(hwnd, GWL_EXSTYLE, style)
        user32.SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED)

        if rounded:
            _apply_dwm_rounding(hwnd, _hex_to_bgr_int(border_color))

        try:
            affinity = WDA_EXCLUDEFROMCAPTURE if exclude_from_capture else WDA_NONE
            user32.SetWindowDisplayAffinity(hwnd, affinity)
        except Exception:
            pass
    except Exception:
        pass


def read_state():
    for _ in range(3):
        try:
            if not os.path.exists(STATE_PATH):
                return None
            with open(STATE_PATH, 'r', encoding='utf-8') as f:
                return json.load(f)
        except Exception:
            time.sleep(0.005)
    return None


def trigger_abort():
    try:
        with open(ABORT_PATH, 'w', encoding='utf-8') as f:
            json.dump({"aborted": True, "at": int(time.time() * 1000)}, f)
    except Exception:
        pass
    try:
        prev = read_state() or {}
        prev.update({
            "active": False,
            "phase": "ABORTED",
            "detail": "Stopped by user (Stop button / Ctrl+Shift+X)",
            "color": "#EF4444",
            "updatedAt": int(time.time() * 1000),
        })
        tmp = f"{STATE_PATH}.abort.tmp"
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(prev, f)
        os.replace(tmp, STATE_PATH)
    except Exception:
        pass


class AgentForgeOverlayApp:
    def __init__(self):
        enable_dpi_awareness()
        prev_fg = user32.GetForegroundWindow() if user32 else 0
        self.root = tk.Tk()
        self.root.withdraw()
        self.root.title('AgentForge Overlay')
        self.root.overrideredirect(True)
        self.root.attributes('-disabled', True)
        self.root.attributes('-topmost', True)
        self.root.attributes('-alpha', 0.93)

        self.screen_w = self.root.winfo_screenwidth()
        self.screen_h = self.root.winfo_screenheight()

        # Compact modern HUD pill (click-through)
        self.pill_w = min(560, max(380, self.screen_w - 180))
        self.pill_h = 74
        pill_x = (self.screen_w - self.pill_w) // 2 - 46
        pill_y = 10
        self.root.geometry(f"{self.pill_w}x{self.pill_h}+{pill_x}+{pill_y}")
        self.root.configure(bg='#0B1120')

        self.accent_bar = tk.Frame(self.root, bg='#38BDF8', width=4)
        self.accent_bar.pack(side='left', fill='y')

        self.body = tk.Frame(self.root, bg='#0B1120', padx=12, pady=7)
        self.body.pack(side='left', fill='both', expand=True)

        # Row 1: Pulsing indicator + Phase + Step counter & timer
        top_row = tk.Frame(self.body, bg='#0B1120')
        top_row.pack(fill='x')

        self.dot_canvas = tk.Canvas(top_row, width=12, height=12, bg='#0B1120', highlightthickness=0)
        self.dot_canvas.pack(side='left', padx=(0, 6), pady=2)
        self.dot_id = self.dot_canvas.create_oval(2, 2, 10, 10, fill='#38BDF8', outline='')

        self.phase_label = tk.Label(
            top_row, text='AGENTFORGE · READY', fg='#38BDF8', bg='#0B1120', font=('Segoe UI', 9, 'bold')
        )
        self.phase_label.pack(side='left')

        self.lock_label = tk.Label(
            top_row, text='', fg='#94A3B8', bg='#1E293B', font=('Segoe UI', 7, 'bold'), padx=5, pady=0
        )
        self.lock_label.pack(side='left', padx=(8, 0))

        self.meta_label = tk.Label(
            top_row, text='Step #0 · 0.0s · Auto-hide 20s', fg='#94A3B8', bg='#0B1120', font=('Segoe UI', 8)
        )
        self.meta_label.pack(side='right')

        # Row 2: Action detail
        self.detail_label = tk.Label(
            self.body,
            text='Initializing super-fast desktop control...',
            fg='#F8FAFC',
            bg='#0B1120',
            font=('Segoe UI', 9),
            anchor='w',
            justify='left',
        )
        self.detail_label.pack(fill='x', pady=(1, 1))

        # Row 3: Compact step trail
        self.trail_label = tk.Label(
            self.body,
            text='Ctrl+Shift+X to abort anytime',
            fg='#64748B',
            bg='#0B1120',
            font=('Segoe UI', 8),
            anchor='w',
            justify='left',
        )
        self.trail_label.pack(fill='x')

        # Separate interactive Stop button pill right next to the HUD (NOT click-through, NO focus theft)
        self.stop_win = tk.Toplevel(self.root)
        self.stop_win.withdraw()
        self.stop_win.title('AgentForge Stop')
        self.stop_win.overrideredirect(True)
        self.stop_win.attributes('-topmost', True)
        self.stop_win.attributes('-alpha', 0.94)
        self.stop_w = 88
        self.stop_h = 34
        stop_x = pill_x + self.pill_w + 8
        stop_y = pill_y + 10
        self.stop_win.geometry(f"{self.stop_w}x{self.stop_h}+{stop_x}+{stop_y}")
        self.stop_win.configure(bg='#7F1D1D')

        self.stop_btn = tk.Label(
            self.stop_win,
            text='■ STOP',
            fg='#FEE2E2',
            bg='#991B1B',
            font=('Segoe UI', 9, 'bold'),
            cursor='hand2',
        )
        self.stop_btn.pack(fill='both', expand=True, padx=1, pady=1)
        self.stop_btn.bind('<Button-1>', lambda _e: self.on_stop_clicked())
        self.stop_btn.bind('<Enter>', lambda _e: self.stop_btn.configure(bg='#DC2626'))
        self.stop_btn.bind('<Leave>', lambda _e: self.stop_btn.configure(bg='#991B1B'))

        # Thin 2px click-through screen border frame
        self.border_wins = []
        edge = 2
        for g in (
            f"{self.screen_w}x{edge}+0+0",
            f"{self.screen_w}x{edge}+0+{self.screen_h - edge}",
            f"{edge}x{self.screen_h}+0+0",
            f"{edge}x{self.screen_h}+{self.screen_w - edge}+0",
        ):
            bw = tk.Toplevel(self.root)
            bw.withdraw()
            bw.title('AgentForge Border')
            bw.overrideredirect(True)
            bw.attributes('-disabled', True)
            bw.attributes('-topmost', True)
            bw.attributes('-alpha', 0.75)
            bw.configure(bg='#38BDF8')
            bw.geometry(g)
            self.border_wins.append(bw)

        # Animated expanding click ripple window
        self.reticle = tk.Toplevel(self.root)
        self.reticle.withdraw()
        self.reticle.title('AgentForge Reticle')
        self.reticle.overrideredirect(True)
        self.reticle.attributes('-disabled', True)
        self.reticle.attributes('-topmost', True)
        self.reticle.attributes('-transparentcolor', '#010101')
        self.reticle.configure(bg='#010101')
        self.reticle.geometry('88x88+0+0')
        self.reticle_canvas = tk.Canvas(self.reticle, width=88, height=88, bg='#010101', highlightthickness=0)
        self.reticle_canvas.pack()
        self.reticle_outer = self.reticle_canvas.create_oval(12, 12, 76, 76, outline='#22D3EE', width=3)
        self.reticle_inner = self.reticle_canvas.create_oval(34, 34, 54, 54, outline='#FFFFFF', width=2)

        self.exclude_capture = True
        self.pulse_tick = 0
        self.ripple_frame = 0
        self.reticle_until = 0.0
        self.last_reticle_key = None
        self.current_color = '#38BDF8'
        self.hotkey_registered = False

        self.apply_all_styles()
        show_no_activate(self.root)
        show_no_activate(self.stop_win)
        for bw in self.border_wins:
            show_no_activate(bw)
        hide_window_native(self.reticle)
        if user32 and prev_fg:
            try:
                user32.SetForegroundWindow(prev_fg)
            except Exception:
                pass

        with open(PID_PATH, 'w', encoding='utf-8') as f:
            f.write(str(os.getpid()))

    def on_stop_clicked(self):
        trigger_abort()
        self.shutdown()

    def apply_all_styles(self):
        apply_overlay_styles(
            self.root, clickthrough=True, exclude_from_capture=self.exclude_capture, rounded=True, border_color=self.current_color
        )
        apply_overlay_styles(
            self.stop_win, clickthrough=False, exclude_from_capture=self.exclude_capture, rounded=True, border_color='#EF4444'
        )
        for bw in self.border_wins:
            apply_overlay_styles(bw, clickthrough=True, exclude_from_capture=self.exclude_capture, rounded=False)
        apply_overlay_styles(self.reticle, clickthrough=True, exclude_from_capture=self.exclude_capture, rounded=False)

    def _check_global_abort_hotkey(self):
        if not user32:
            return False
        # Poll Ctrl+Shift+X reliably without stealing message queue
        ctrl_down = (user32.GetAsyncKeyState(0x11) & 0x8000) != 0
        shift_down = (user32.GetAsyncKeyState(0x10) & 0x8000) != 0
        x_down = (user32.GetAsyncKeyState(VK_X) & 0x8000) != 0
        return ctrl_down and shift_down and x_down

    def _animate_ripple(self):
        self.ripple_frame = (self.ripple_frame + 1) % 6
        r1 = 10 + self.ripple_frame * 5
        r2 = 88 - r1
        c1 = 36 - self.ripple_frame * 2
        c2 = 88 - c1
        self.reticle_canvas.coords(self.reticle_outer, r1, r1, r2, r2)
        self.reticle_canvas.coords(self.reticle_inner, c1, c1, c2, c2)

    def _poll(self):
        if self._check_global_abort_hotkey():
            self.on_stop_clicked()
            return

        state = read_state()
        now_ms = time.time() * 1000.0

        if not state or state.get('active') is False:
            self.shutdown()
            return

        updated_at = float(state.get('updatedAt', now_ms))
        # Default short auto-hide: 20s idle / 15s on DONE
        phase = str(state.get('phase', 'ACTIVE')).upper()
        default_hide = 15000 if phase == 'DONE' else 20000
        auto_hide_ms = float(state.get('autoHideMs', default_hide))
        elapsed_ms = max(0.0, now_ms - updated_at)

        if auto_hide_ms > 0 and elapsed_ms > auto_hide_ms:
            self.shutdown()
            return

        desired_exclude = bool(state.get('excludeFromCapture', True))
        if desired_exclude != self.exclude_capture:
            self.exclude_capture = desired_exclude
            self.apply_all_styles()

        detail = str(state.get('detail', 'Working...'))
        color = str(state.get('color', '#38BDF8'))
        step_count = int(state.get('stepCount', 0))
        elapsed_sec = elapsed_ms / 1000.0

        if phase == 'THINKING' or (state.get('idleLabel') and elapsed_ms > 900 and phase not in ('DONE', 'ERROR', 'ABORTED', 'THINKING')):
            if phase != 'THINKING':
                phase = 'THINKING'
                detail = str(state.get('idleLabel'))
                color = '#F59E0B'

        self.pulse_tick = (self.pulse_tick + 1) % 6
        dot_color = color if self.pulse_tick < 4 else '#1E293B'
        self.dot_canvas.itemconfig(self.dot_id, fill=dot_color)

        if color != self.current_color:
            self.current_color = color
            self.accent_bar.configure(bg=color)
            self.phase_label.configure(fg=color)
            _apply_dwm_rounding(_resolve_hwnd(self.root), _hex_to_bgr_int(color))
            for bw in self.border_wins:
                bw.configure(bg=color)

        lock_txt = f"LOCK: {state['targetWindow']}" if state.get('targetWindow') else ''
        self.lock_label.configure(text=lock_txt)

        remaining_s = max(0, int((auto_hide_ms - elapsed_ms) // 1000))
        self.phase_label.configure(text=f"AGENTFORGE · {phase}")
        self.detail_label.configure(text=detail[:92])
        self.meta_label.configure(text=f"Step #{step_count} · {elapsed_sec:.1f}s · hide in {remaining_s}s")

        trail = state.get('trail') or []
        if isinstance(trail, list) and trail:
            trail_str = '  →  '.join(str(t) for t in trail[-3:])
            self.trail_label.configure(text=f"Recent: {trail_str}  ·  Ctrl+Shift+X Stop")
        else:
            self.trail_label.configure(text='Ctrl+Shift+X or click ■ STOP anytime')

        # Animated click ripple
        rx = state.get('x')
        ry = state.get('y')
        reticle_key = (rx, ry, updated_at)
        if rx is not None and ry is not None and reticle_key != self.last_reticle_key and elapsed_ms < 1200:
            self.last_reticle_key = reticle_key
            self.reticle_until = time.time() + 0.65
            self.ripple_frame = 0
            px = max(0, min(int(rx) - 44, self.screen_w - 88))
            py = max(0, min(int(ry) - 44, self.screen_h - 88))
            self.reticle.geometry(f"88x88+{px}+{py}")
            apply_overlay_styles(self.reticle, clickthrough=True, exclude_from_capture=self.exclude_capture, rounded=False)
            show_no_activate(self.reticle)

        if time.time() <= self.reticle_until:
            self._animate_ripple()
        else:
            hide_window_native(self.reticle)

        self.root.after(90, self._poll)

    def shutdown(self):
        try:
            if os.path.exists(PID_PATH):
                with open(PID_PATH, 'r', encoding='utf-8') as f:
                    if f.read().strip() == str(os.getpid()):
                        os.remove(PID_PATH)
        except Exception:
            pass
        try:
            self.root.destroy()
        except Exception:
            pass

    def run(self):
        self.root.after(30, self._poll)
        self.root.mainloop()


if __name__ == '__main__':
    app = AgentForgeOverlayApp()
    app.run()
