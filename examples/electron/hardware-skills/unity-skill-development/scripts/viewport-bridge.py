#!/usr/bin/env python3
"""Headless X11 (:99) 3rd-person viewport HTTP capture & chase-camera auto-focus daemon.

Runs inside the SimuLauncher container (`DISPLAY=:99`, zero host desktop windows) on port 8023,
allowing isolated developer containers to fetch live GPU-rendered 3rd-person chase-camera
frames over HTTP (`GET /viewport.png?focus=1&hide_drawer=1`) during Tier-3 visual self-audits.
"""
from __future__ import annotations

import argparse
import ctypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
import threading
import time
from urllib.parse import parse_qs, urlparse
import urllib.request

from PIL import Image


class XImage(ctypes.Structure):
    _fields_ = [
        ("width", ctypes.c_int),
        ("height", ctypes.c_int),
        ("xoffset", ctypes.c_int),
        ("format", ctypes.c_int),
        ("data", ctypes.c_void_p),
        ("byte_order", ctypes.c_int),
        ("bitmap_unit", ctypes.c_int),
        ("bitmap_bit_order", ctypes.c_int),
        ("bitmap_pad", ctypes.c_int),
        ("depth", ctypes.c_int),
        ("bytes_per_line", ctypes.c_int),
        ("bits_per_pixel", ctypes.c_int),
    ]


class HeadlessViewportBridge:
    def __init__(self, display_name: str = ":99", launcher_url: str = "http://127.0.0.1:8021") -> None:
        self._display_bytes = display_name.encode("utf-8")
        self._launcher_url = launcher_url.rstrip("/")
        self._width = int(os.environ.get("UNITY_SCREEN_WIDTH", "1280"))
        self._height = int(os.environ.get("UNITY_SCREEN_HEIGHT", "720"))
        self._lock = threading.Lock()
        self._focused_scene_key: str | None = None

        self._x11 = ctypes.cdll.LoadLibrary("libX11.so.6")
        self._xtst = ctypes.cdll.LoadLibrary("libXtst.so.6")
        self._x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
        self._x11.XOpenDisplay.restype = ctypes.c_void_p
        self._x11.XCloseDisplay.argtypes = [ctypes.c_void_p]
        self._x11.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
        self._x11.XDefaultRootWindow.restype = ctypes.c_ulong
        self._x11.XGetImage.argtypes = [
            ctypes.c_void_p,
            ctypes.c_ulong,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_uint,
            ctypes.c_uint,
            ctypes.c_ulong,
            ctypes.c_int,
        ]
        self._x11.XGetImage.restype = ctypes.POINTER(XImage)
        self._x11.XDestroyImage.argtypes = [ctypes.POINTER(XImage)]
        self._x11.XDestroyImage.restype = ctypes.c_int
        self._x11.XFlush.argtypes = [ctypes.c_void_p]
        self._xtst.XTestFakeMotionEvent.argtypes = [
            ctypes.c_void_p,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_ulong,
        ]
        self._xtst.XTestFakeButtonEvent.argtypes = [
            ctypes.c_void_p,
            ctypes.c_uint,
            ctypes.c_int,
            ctypes.c_ulong,
        ]

    def _current_scene_key(self) -> str | None:
        try:
            with urllib.request.urlopen(f"{self._launcher_url}/api/v1/simulation/status", timeout=0.8) as resp:
                st = json.loads(resp.read().decode("utf-8"))
            if st.get("state") != "ready":
                return None
            return f"{st.get('scene_id')}:{st.get('updated_at') or st.get('started_at') or ''}"
        except Exception:
            return None

    def _click_unlocked(self, dpy: int, norm_x: float, norm_y: float, wait_s: float = 0.28) -> None:
        px = int(round(self._width * (norm_x / 1280.0)))
        py = int(round(self._height * (norm_y / 720.0)))
        self._xtst.XTestFakeMotionEvent(dpy, -1, px, py, 0)
        self._x11.XFlush(dpy)
        time.sleep(0.04)
        self._xtst.XTestFakeButtonEvent(dpy, 1, 1, 0)
        self._x11.XFlush(dpy)
        time.sleep(0.04)
        self._xtst.XTestFakeButtonEvent(dpy, 1, 0, 0)
        self._x11.XFlush(dpy)
        time.sleep(wait_s)

    def _grab_image_unlocked(self, dpy: int) -> Image.Image:
        root = self._x11.XDefaultRootWindow(dpy)
        xim = self._x11.XGetImage(dpy, root, 0, 0, self._width, self._height, 0xFFFFFFFF, 2)
        if not xim:
            raise RuntimeError("XGetImage returned NULL")
        try:
            raw = ctypes.string_at(xim.contents.data, self._width * self._height * 4)
            # Crop top/bottom Fluxbox window decorations (24px top titlebar, 24px bottom toolbar) for clean 3D view
            im = Image.frombuffer("RGB", (self._width, self._height), raw, "raw", "BGRX", 0, 1)
            return im
        finally:
            self._x11.XDestroyImage(xim)

    def ensure_chase_focus(self, *, force: bool = False, hide_drawer: bool = True) -> bool:
        scene_key = self._current_scene_key()
        if scene_key is None:
            return False
        with self._lock:
            if not force and self._focused_scene_key == scene_key:
                return True
            dpy = self._x11.XOpenDisplay(self._display_bytes)
            if not dpy:
                return False
            try:
                im = self._grab_image_unlocked(dpy)
                # Ensure Unity "运行模式" (575, 667) is active blue before moving mouse so we never race simu_runtime_bridge
                r_run, g_run, b_run = im.getpixel((int(self._width * 575 / 1280), int(self._height * 667 / 720)))
                if not (b_run > 140 and b_run > r_run + 40):
                    self._click_unlocked(dpy, 575, 667, wait_s=0.35)
                    im = self._grab_image_unlocked(dpy)

                # Check if right-hand entity drawer is currently open (dark panel interior around (1080, 300))
                r_drw, g_drw, b_drw = im.getpixel((int(self._width * 1080 / 1280), int(self._height * 300 / 720)))
                drawer_open = (r_drw < 45 and g_drw < 55 and b_drw < 75)
                if not drawer_open:
                    self._click_unlocked(dpy, 1266, 405, wait_s=0.35)
                    im = self._grab_image_unlocked(dpy)

                # Expand first vehicle category row ONLY if sub-item cyan badge around (1036, 212..242) is not already visible
                sub_x = int(round(self._width * 1036 / 1280))
                already_expanded = False
                for raw_y in range(int(round(self._height * 212 / 720)), int(round(self._height * 244 / 720)), 2):
                    _, g_sub, b_sub = im.getpixel((sub_x, raw_y))
                    if g_sub > 90 and b_sub > 110:
                        already_expanded = True
                        break
                if not already_expanded:
                    self._click_unlocked(dpy, 1100, 178, wait_s=0.28)
                self._click_unlocked(dpy, 1100, 226, wait_s=0.25)

                # Activate top-right "锁定追踪" chase camera button if not already active blue
                im2 = self._grab_image_unlocked(dpy)
                r_trk, g_trk, b_trk = im2.getpixel((int(self._width * 1195 / 1280), int(self._height * 76 / 720)))
                if not (b_trk > 150 and b_trk > r_trk + 50):
                    self._click_unlocked(dpy, 1195, 76, wait_s=0.30)

                if hide_drawer:
                    im3 = self._grab_image_unlocked(dpy)
                    r3, g3, b3 = im3.getpixel((int(self._width * 1080 / 1280), int(self._height * 300 / 720)))
                    if r3 < 45 and g3 < 55 and b3 < 75:
                        # The right drawer toggle tab [>] stays at the right screen edge ~(1266, 405)
                        self._click_unlocked(dpy, 1266, 405, wait_s=0.28)

                self._focused_scene_key = scene_key
                return True
            finally:
                self._x11.XCloseDisplay(dpy)

    def capture_png_bytes(self, *, focus: bool = False, force_focus: bool = False, hide_drawer: bool = True) -> bytes:
        if focus:
            self.ensure_chase_focus(force=force_focus, hide_drawer=hide_drawer)
        with self._lock:
            dpy = self._x11.XOpenDisplay(self._display_bytes)
            if not dpy:
                raise RuntimeError("Cannot open X11 display")
            try:
                im = self._grab_image_unlocked(dpy)
            finally:
                self._x11.XCloseDisplay(dpy)
        # Crop Fluxbox 22px titlebar & 24px bottom taskbar and resize back to clean 1280x720
        cropped = im.crop((0, 22, self._width, self._height - 24))
        resample_bilinear = getattr(getattr(Image, "Resampling", Image), "BILINEAR")
        clean = cropped.resize((1280, 720), resample_bilinear)
        buf = io.BytesIO()
        clean.save(buf, format="PNG")
        return buf.getvalue()


def main() -> int:
    parser = argparse.ArgumentParser(description="Headless X11 3rd-person viewport HTTP server")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8023)
    parser.add_argument("--display", default=os.environ.get("DISPLAY", ":99"))
    parser.add_argument("--launcher-url", default="http://127.0.0.1:8021")
    args = parser.parse_args()

    bridge = HeadlessViewportBridge(display_name=args.display, launcher_url=args.launcher_url)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *log_args) -> None:
            return

        def do_GET(self) -> None:  # noqa: N802
            parsed = urlparse(self.path)
            if parsed.path == "/healthz":
                body = json.dumps({"status": "ok", "display": args.display}).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if parsed.path == "/viewport.png":
                qs = parse_qs(parsed.query)
                focus = qs.get("focus", ["1"])[0] != "0"
                force = qs.get("force", ["0"])[0] == "1"
                hide_drawer = qs.get("hide_drawer", ["1"])[0] != "0"
                try:
                    png = bridge.capture_png_bytes(focus=focus, force_focus=force, hide_drawer=hide_drawer)
                except Exception as exc:
                    err = json.dumps({"ok": False, "error": str(exc)}).encode("utf-8")
                    self.send_response(500)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(err)))
                    self.end_headers()
                    self.wfile.write(err)
                    return
                self.send_response(200)
                self.send_header("Content-Type", "image/png")
                self.send_header("Content-Length", str(len(png)))
                self.end_headers()
                self.wfile.write(png)
                return
            self.send_response(404)
            self.end_headers()

    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    srv.serve_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
