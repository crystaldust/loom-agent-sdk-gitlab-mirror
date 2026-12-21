#!/usr/bin/env python3
"""Tier-3 headless GPU onboard visual keyframe & quantitative geometric self-check tool.

Captures live onboard RGB camera streams (`get_entity_rgb_state`) from SimuLauncher
without opening any desktop window (`Xvfb :99` + NVIDIA Vulkan GPU), selects 4 semantic
keyframes (`scene_approach`, `pre_pass_aim`, `plane_crossing`, `terminal_settle`),
annotates an optical-axis crosshair + angular FOV reticle + pose/occlusion HUD, writes a
1280x720 2x2 Contact Sheet PNG for multimodal VLM inspection (`Read`), and outputs
quantitative aperture-offset & crossing-occlusion diagnostics JSON.

Modes:
  1. Live task wrapper (zero UDP 33301 conflict with executor subprocess):
       python3 visual-audit.py --entity uav_01 \
         --cmd "./sim/unity/in_container.sh task <capability_id> '{}'" \
         --out-png /workspace/delivery/visual-contact-sheet.png \
         --out-json /workspace/delivery/visual-audit.json [--strict]
  2. Fast static pose calibration probe (1-4 poses, ~1.5s):
       python3 visual-audit.py --entity uav_01 \
         --probe-pose 2.0,0.0,4.0,0 --probe-pose 3.2,0.0,5.2,0 \
         --out-png /workspace/delivery/visual-probe.png
"""
from __future__ import annotations

import argparse
import io
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import time
from typing import Any
import urllib.request

import numpy as np
from PIL import Image, ImageDraw


def _estimate_reference_bg(frames: list[dict[str, Any]]) -> np.ndarray | None:
    """Find an unobstructed sky/ground frame (horizontally uniform rows + blue sky top third) if present."""
    best_std = float("inf")
    best_rgb: np.ndarray | None = None
    for f in frames:
        arr = f["rgb"].astype(np.float32)
        h = arr.shape[0]
        top_blue_excess = float(np.mean(arr[: max(1, h // 3), :, 2] - arr[: max(1, h // 3), :, 0]))
        if top_blue_excess < 18.0:
            continue
        # Procedural sky + flat ground has near-zero horizontal standard deviation along every scanline
        row_std = float(np.mean(np.std(arr, axis=1)))
        if row_std < best_std:
            best_std = row_std
            best_rgb = arr
    if best_rgb is not None and best_std <= 4.5:
        # Smooth horizontally to build an exact noise-free row-wise sky/ground background template
        return np.median(best_rgb, axis=1, keepdims=True)
    return None


def _segment_foreground_and_aperture(
    rgb: np.ndarray,
    hfov_deg: float = 60.0,
    vfov_deg: float = 36.2,
    bg_row_template: np.ndarray | None = None,
) -> dict[str, Any]:
    """Segment 3D foreground obstacle pixels vs procedural sky/ground background & enclosed aperture."""
    h, w, _ = rgb.shape
    arr = rgb.astype(np.float32)
    r, g, b = arr[..., 0], arr[..., 1], arr[..., 2]
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    chroma = np.maximum(np.maximum(r, g), b) - np.minimum(np.minimum(r, g), b)

    gx = np.zeros((h, w), dtype=np.float32)
    gx[:, 1:] = np.mean(np.abs(arr[:, 1:, :] - arr[:, :-1, :]), axis=-1)

    yy = np.arange(h, dtype=np.float32)[:, None]
    horizon_y = 0.50 * h

    # Procedural Unity skybox above horizon: blue sky or bright white-blue horizon haze
    is_sky = (yy <= horizon_y + 0.04 * h) & (
        ((b - r >= 10.0) & (b >= g - 6.0) & (lum >= 90.0))
        | ((lum >= 192.0) & (chroma <= 35.0) & (b >= r - 3.0))
    ) & (gx <= 12.0)

    # Procedural ground / lower skybox below horizon: cool blue-gray ground or bright white-blue lower haze
    is_ground = (yy >= horizon_y - 0.03 * h) & (
        ((b >= r - 3.0) & (g >= r - 3.0) & (chroma <= 32.0) & (lum >= 65.0))
    ) & (gx <= 9.0)

    procedural_fg = ~(is_sky | is_ground)

    if bg_row_template is not None and bg_row_template.shape[0] == h:
        diff_bg = np.max(np.abs(arr - bg_row_template), axis=-1)
        # Note: if camera altitude changes slightly across flight, horizon row can shift a few px;
        # require BOTH template difference > 15 AND either non-horizon band or procedural/gradient mismatch
        near_horizon = np.abs(yy - horizon_y) <= 0.045 * h
        fg_mask = (diff_bg > 16.0) & (~near_horizon | procedural_fg | (diff_bg > 32.0))
    else:
        fg_mask = procedural_fg

    bg_mask = ~fg_mask
    fg_fraction = float(np.mean(fg_mask))

    # Detect physical mesh tumble / upside-down camera inversion (sky blue in bottom third, dark ground in top third)
    top_third = arr[: max(1, h // 3), :, :]
    bot_third = arr[h - max(1, h // 3) :, :, :]
    top_b_minus_r = float(np.mean(top_third[..., 2] - top_third[..., 0]))
    bot_b_minus_r = float(np.mean(bot_third[..., 2] - bot_third[..., 0]))
    top_lum = float(np.mean(lum[: max(1, h // 3), :]))
    bot_lum = float(np.mean(lum[h - max(1, h // 3) :, :]))
    horizon_inverted = bool(bot_b_minus_r >= 22.0 and (bot_b_minus_r - top_b_minus_r) >= 14.0 and bot_lum > top_lum + 25.0)

    # Detect severe roll tilt (>30 deg sideways horizon: one lateral side is sky-blue/bright, opposite side is dark ground)
    left_quarter = arr[:, : max(1, w // 4), :]
    right_quarter = arr[:, w - max(1, w // 4) :, :]
    left_b_minus_r = float(np.mean(left_quarter[..., 2] - left_quarter[..., 0]))
    right_b_minus_r = float(np.mean(right_quarter[..., 2] - right_quarter[..., 0]))
    left_lum = float(np.mean(lum[:, : max(1, w // 4)]))
    right_lum = float(np.mean(lum[:, w - max(1, w // 4) :]))
    horizon_rolled = bool(abs(left_b_minus_r - right_b_minus_r) >= 22.0 and abs(left_lum - right_lum) >= 32.0)

    # Central +-6 deg optical-axis clearance ROI
    half_box_w = max(12, int(round(0.5 * w * math.tan(math.radians(6.0)) / math.tan(math.radians(0.5 * hfov_deg)))))
    half_box_h = max(10, int(round(0.5 * h * math.tan(math.radians(6.0)) / math.tan(math.radians(0.5 * vfov_deg)))))
    cx, cy = w // 2, h // 2
    x0, x1 = max(0, cx - half_box_w), min(w, cx + half_box_w)
    y0, y1 = max(0, cy - half_box_h), min(h, cy + half_box_h)
    center_occ = float(np.mean(fg_mask[y0:y1, x0:x1]))

    # Outer frame border ring obstacle presence (confirms passing inside a surrounding frame/portal)
    bw, bh = max(16, int(0.12 * w)), max(16, int(0.12 * h))
    border_mask = np.zeros((h, w), dtype=bool)
    border_mask[:bh, :] = True
    border_mask[h - bh :, :] = True
    border_mask[:, :bw] = True
    border_mask[:, w - bw :] = True
    border_occ = float(np.mean(fg_mask[border_mask]))

    # Detect enclosed pass-through aperture (background pixels flanked left & right and top/bottom by foreground)
    aperture_info: dict[str, Any] | None = None
    if 0.03 <= fg_fraction <= 0.96:
        # Downsample 4x for fast vector scan of enclosed hole pixels
        ds = 4
        fg_s = fg_mask[::ds, ::ds]
        bg_s = ~fg_s
        # Cumulative foreground counts left/right/up/down
        has_left = np.maximum.accumulate(fg_s, axis=1)
        has_right = np.maximum.accumulate(fg_s[:, ::-1], axis=1)[:, ::-1]
        has_top = np.maximum.accumulate(fg_s, axis=0)
        has_bot = np.maximum.accumulate(fg_s[::-1, :], axis=0)[::-1, :]
        # Require left + right flanking AND at least top or bottom structural frame
        enclosed = bg_s & has_left & has_right & (has_top | has_bot)
        enc_count = int(np.sum(enclosed))
        if enc_count >= 25:
            ys, xs = np.nonzero(enclosed)
            u_px = float(np.mean(xs) * ds + 0.5 * ds)
            v_px = float(np.mean(ys) * ds + 0.5 * ds)
            touches_v_edge = bool(int(np.min(ys)) <= 2 or int(np.max(ys)) >= fg_s.shape[0] - 3)
            # Normalized image coordinates: du > 0 right, dv_up > 0 UP in world (v_px < cy)
            nx = (u_px - cx) / (0.5 * w)
            ny_up = (cy - v_px) / (0.5 * h)
            du_deg = math.degrees(math.atan(nx * math.tan(math.radians(0.5 * hfov_deg))))
            dv_up_deg = math.degrees(math.atan(ny_up * math.tan(math.radians(0.5 * vfov_deg))))
            aperture_info = {
                "detected": True,
                "clipped_vertical_fov": touches_v_edge,
                "centroid_px": [round(u_px, 1), round(v_px, 1)],
                "offset_from_crosshair_deg": {
                    "right_deg": round(du_deg, 2),
                    "up_deg": round(dv_up_deg, 2),
                },
                "area_fraction": round(enc_count / float(fg_s.size), 4),
            }

    return {
        "width": w,
        "height": h,
        "mean_luminance": round(float(np.mean(lum)), 2),
        "horizon_inverted": horizon_inverted,
        "horizon_rolled": horizon_rolled,
        "foreground_fraction": round(fg_fraction, 4),
        "center_occlusion_ratio": round(center_occ, 4),
        "border_occlusion_ratio": round(border_occ, 4),
        "center_roi_px": [x0, y0, x1, y1],
        "aperture": aperture_info,
    }


def _extract_native_pip_rgb(viewport_rgb: np.ndarray) -> np.ndarray | None:
    """Extract Unity's native bottom-left '可见光相机' onboard FPV inset from a 1280x720 viewport frame if visible."""
    if viewport_rgb.ndim != 3 or viewport_rgb.shape[0] < 700 or viewport_rgb.shape[1] < 1200:
        return None
    h, w, _ = viewport_rgb.shape
    sx, sy = w / 1280.0, h / 720.0
    hx0, hx1 = int(round(45 * sx)), int(round(175 * sx))
    hy0, hy1 = int(round(544 * sy)), int(round(566 * sy))
    header = viewport_rgb[hy0:hy1, hx0:hx1]
    if header.size == 0 or float(np.mean(header)) > 44.0:
        return None
    ix0, ix1 = int(round(42 * sx)), int(round(262 * sx))
    iy0, iy1 = int(round(580 * sy)), int(round(706 * sy))
    crop = viewport_rgb[iy0:iy1, ix0:ix1]
    if crop.size == 0 or int(np.max(crop)) <= 40 or float(np.mean(crop)) <= 20.0:
        return None
    return crop.copy()


def _analyze_3pv_chase_corridor(viewport_rgb: np.ndarray) -> dict[str, float]:
    """Measure foreground/center occlusion in the central 3rd-person chase corridor above/around the vehicle."""
    h, w, _ = viewport_rgb.shape
    x0, x1 = int(round(0.265 * w)), int(round(0.735 * w))
    y0, y1 = int(round(0.085 * h)), int(round(0.575 * h))
    roi = viewport_rgb[y0:y1, x0:x1]
    st = _segment_foreground_and_aperture(roi)
    return {
        "corridor_foreground_fraction": st["foreground_fraction"],
        "corridor_center_occlusion_ratio": st["center_occlusion_ratio"],
    }


def _annotate_panel(
    rgb: np.ndarray,
    meta: dict[str, Any],
    panel_idx: int,
    total_panels: int,
    hfov_deg: float,
    vfov_deg: float,
    panel_size: tuple[int, int] = (640, 360),
) -> Image.Image:
    pw, ph = panel_size
    src_h, src_w, _ = rgb.shape
    resample_bilinear = getattr(getattr(Image, "Resampling", Image), "BILINEAR")
    has_3pv = isinstance(meta.get("viewport_rgb"), np.ndarray)
    base_rgb = meta["viewport_rgb"] if has_3pv else rgb
    src_h, src_w, _ = base_rgb.shape
    img = Image.fromarray(base_rgb, mode="RGB").resize((pw, ph), resample_bilinear)
    draw = ImageDraw.Draw(img)

    fstats = meta["stats"]
    c_occ = fstats["center_occlusion_ratio"]
    inv_or_roll = bool(fstats.get("horizon_inverted") or fstats.get("horizon_rolled"))
    box_color = (
        (255, 55, 55)
        if (inv_or_roll or c_occ >= 0.55)
        else ((255, 190, 30) if c_occ >= 0.20 else (40, 235, 90))
    )

    if not has_3pv:
        sx, sy = pw / float(src_w), ph / float(src_h)
        cx, cy = pw // 2, ph // 2
        for deg in (-20, -10, 10, 20):
            if abs(deg) < 0.5 * hfov_deg:
                dx = int(round(0.5 * pw * math.tan(math.radians(deg)) / math.tan(math.radians(0.5 * hfov_deg))))
                draw.line([(cx + dx, cy - 5), (cx + dx, cy + 5)], fill=(0, 230, 255), width=1)
            if abs(deg) < 0.5 * vfov_deg:
                dy = int(round(0.5 * ph * math.tan(math.radians(deg)) / math.tan(math.radians(0.5 * vfov_deg))))
                draw.line([(cx - 5, cy - dy), (cx + 5, cy - dy)], fill=(0, 230, 255), width=1)

        rx0, ry0, rx1, ry1 = fstats["center_roi_px"]
        bx0, by0, bx1, by1 = int(rx0 * sx), int(ry0 * sy), int(rx1 * sx), int(ry1 * sy)
        draw.rectangle([bx0, by0, bx1, by1], outline=box_color, width=2)
        draw.line([(cx - 18, cy), (cx + 18, cy)], fill=(255, 240, 40), width=2)
        draw.line([(cx, cy - 18), (cx, cy + 18)], fill=(255, 240, 40), width=2)

        ap = fstats.get("aperture")
        if ap and ap.get("detected"):
            ax = int(round(ap["centroid_px"][0] * sx))
            ay = int(round(ap["centroid_px"][1] * sy))
            draw.ellipse([ax - 6, ay - 6, ax + 6, ay + 6], outline=(50, 255, 255), width=2)
            draw.line([(cx, cy), (ax, ay)], fill=(50, 255, 255), width=1)
    else:
        # Composite live onboard FPV inset (PiP) with optical crosshair in bottom-left above status bar
        pip_w, pip_h = 192, 108
        fpv_img = Image.fromarray(rgb, mode="RGB").resize((pip_w, pip_h), resample_bilinear)
        pdraw = ImageDraw.Draw(fpv_img)
        pcx, pcy = pip_w // 2, pip_h // 2
        pdraw.line([(pcx - 10, pcy), (pcx + 10, pcy)], fill=(255, 240, 40), width=2)
        pdraw.line([(pcx, pcy - 10), (pcx, pcy + 10)], fill=(255, 240, 40), width=2)
        pdraw.rectangle([0, 0, pip_w - 1, pip_h - 1], outline=box_color, width=2)
        pdraw.rectangle([0, 0, 52, 14], fill=(12, 18, 28))
        pdraw.text((4, 2), "FPV RGB", fill=(255, 240, 40))
        img.paste(fpv_img, (8, ph - 22 - pip_h - 4))
        ap = fstats.get("aperture")

    # Top pose & stage banner
    pose = meta.get("pose") or {}
    pose_txt = (
        f"root=({pose.get('x', 0.0):.2f},{pose.get('y', 0.0):.2f},{pose.get('z', 0.0):.2f}) yaw={pose.get('yaw_ecom_deg', 0.0):.1f}deg"
        if pose
        else "pose=n/a"
    )
    top_text = f"[{panel_idx}/{total_panels}] {meta.get('label', 'frame')} | t={meta.get('t', 0.0):.2f}s | {pose_txt}"
    draw.rectangle([0, 0, pw, 22], fill=(12, 18, 28))
    draw.text((8, 5), top_text, fill=(240, 248, 255))

    # Bottom quantitative metrics banner
    ap_txt = ""
    if ap and ap.get("detected"):
        off = ap["offset_from_crosshair_deg"]
        ap_txt = f" | hole_offset=(R:{off['right_deg']:+.1f}deg, UP:{off['up_deg']:+.1f}deg)"
    d_obs = meta.get("dist_to_target_xy_m")
    d_txt = f" | d_root_obs={d_obs:.2f}m" if d_obs is not None else ""
    tpv_st = meta.get("viewport_3pv_stats")
    tpv_txt = f" | 3pv_occ={tpv_st['corridor_center_occlusion_ratio'] * 100:.0f}%" if tpv_st else ""
    if tpv_st and tpv_st["corridor_center_occlusion_ratio"] >= 0.80 and tpv_st["corridor_foreground_fraction"] >= 0.80 and (d_obs is not None and d_obs <= 0.85):
        box_color = (255, 55, 55)
    bot_text = f"fpv_occ={c_occ * 100:.0f}%{tpv_txt} | fg={fstats['foreground_fraction'] * 100:.0f}%{d_txt}{ap_txt}"
    draw.rectangle([0, ph - 22, pw, ph], fill=(12, 18, 28))
    draw.text((8, ph - 17), bot_text, fill=box_color)
    draw.rectangle([0, 0, pw - 1, ph - 1], outline=(70, 85, 105), width=1)
    return img


def compose_contact_sheet(
    keyframes: list[dict[str, Any]],
    out_png: Path,
    *,
    hfov_deg: float = 60.0,
    vfov_deg: float = 36.2,
) -> None:
    panel_w, panel_h = 640, 360
    canvas = Image.new("RGB", (panel_w * 2, panel_h * 2), (18, 22, 30))
    for idx, kf in enumerate(keyframes[:4]):
        panel = _annotate_panel(
            kf["rgb"],
            kf,
            idx + 1,
            min(4, len(keyframes)),
            hfov_deg,
            vfov_deg,
            panel_size=(panel_w, panel_h),
        )
        gx = (idx % 2) * panel_w
        gy = (idx // 2) * panel_h
        canvas.paste(panel, (gx, gy))
    out_png.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(str(out_png), format="PNG")


def evaluate_visual_timeline(
    frames: list[dict[str, Any]],
    *,
    hfov_deg: float = 60.0,
    vfov_deg: float = 36.2,
    target_xyz: tuple[float, float, float] | None = None,
    max_crossing_center_occlusion: float = 0.35,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Select 4 semantic keyframes and compute visual occlusion / anchor-lead diagnostics."""
    warnings: list[str] = []
    if not frames:
        return [], {
            "ok": True,
            "camera_available": False,
            "frames_captured": 0,
            "skipped_reason": "no_gpu_rgb_frames",
            "warnings": [],
        }

    bg_template = _estimate_reference_bg(frames)
    for f in frames:
        if "stats" not in f:
            f["stats"] = _segment_foreground_and_aperture(
                f["rgb"],
                hfov_deg=hfov_deg,
                vfov_deg=vfov_deg,
                bg_row_template=bg_template,
            )
        pose = f.get("pose")
        if pose and target_xyz is not None:
            f["dist_to_target_xy_m"] = round(math.hypot(pose["x"] - target_xyz[0], pose["y"] - target_xyz[1]), 3)
        else:
            f["dist_to_target_xy_m"] = None
        if isinstance(f.get("viewport_rgb"), np.ndarray) and "viewport_3pv_stats" not in f:
            f["viewport_3pv_stats"] = _analyze_3pv_chase_corridor(f["viewport_rgb"])

    n = len(frames)
    has_any_3pv = any(isinstance(f.get("viewport_rgb"), np.ndarray) for f in frames)
    fg_indices = [
        i for i, f in enumerate(frames)
        if f["stats"]["foreground_fraction"] >= 0.035
        and not f["stats"].get("horizon_inverted", False)
        and not f["stats"].get("horizon_rolled", False)
    ]
    inverted_indices = [i for i, f in enumerate(frames) if f["stats"].get("horizon_inverted", False)]
    rolled_indices = [i for i, f in enumerate(frames) if f["stats"].get("horizon_rolled", False)]
    if inverted_indices:
        first_inv = frames[inverted_indices[0]]
        warnings.append(
            f"visual_horizon_inverted_collision: onboard camera flipped upside-down at t={first_inv['t']:.2f}s "
            f"pose={first_inv.get('pose')} ({len(inverted_indices)}/{n} frames inverted — rendered 3D body physically "
            f"collided with obstacle/ground and tumbled while root telemetry remained level; inspect 2x2 contact sheet & prefab local offset)"
        )
    elif len(rolled_indices) >= 2 and frames[-1]["stats"].get("horizon_rolled", False):
        first_rol = frames[rolled_indices[0]]
        warnings.append(
            f"visual_horizon_rolled_collision: onboard camera rolled sideways (>30deg) at t={first_rol['t']:.2f}s "
            f"pose={first_rol.get('pose')} and remained tilted at terminal frame — rendered 3D body collided or tipped"
        )

    # Also flag if terminal frame remains heavily occluded by solid wall (pinned against obstacle without breaking through)
    if n >= 5 and frames[-1]["stats"]["center_occlusion_ratio"] >= 0.60 and frames[-1]["stats"]["foreground_fraction"] >= 0.45:
        warnings.append(
            f"visual_terminal_pinned_on_obstacle: final frame remains {frames[-1]['stats']['center_occlusion_ratio'] * 100:.0f}% center-occluded "
            f"by obstacle (3D body blocked against wall instead of clearing opening)"
        )

    # Identify breakthrough index: last frame with significant foreground before camera exits into open background
    breakthrough_idx: int | None = None
    if fg_indices and fg_indices[-1] < n - 1:
        breakthrough_idx = fg_indices[-1]

    if n <= 4:
        chosen_indices = list(range(n))
        labels = [f"probe_{i + 1}" for i in chosen_indices]
    elif has_any_3pv:
        # In 3rd-person + FPV dual-view mode, sample 4 milestone frames spanning approach, ~4.5m pre-wall, root-at-wall/pass, and exit
        valid_3pv = [i for i, f in enumerate(frames) if isinstance(f.get("viewport_rgb"), np.ndarray)] or list(range(n))
        idx1 = valid_3pv[min(len(valid_3pv) - 1, max(0, len(valid_3pv) // 7))]
        if target_xyz is not None and any(frames[i].get("dist_to_target_xy_m") is not None for i in valid_3pv):
            with_d = [i for i in valid_3pv if frames[i].get("dist_to_target_xy_m") is not None]
            idx3 = min(with_d, key=lambda i: frames[i]["dist_to_target_xy_m"])
            pre_cands = [i for i in with_d if i <= idx3] or with_d
            idx2 = min(pre_cands, key=lambda i: abs(frames[i]["dist_to_target_xy_m"] - 4.6))
            if idx2 <= idx1 and len(pre_cands) >= 3:
                idx2 = pre_cands[len(pre_cands) // 2]
        else:
            idx2 = valid_3pv[len(valid_3pv) // 3]
            idx3 = valid_3pv[(2 * len(valid_3pv)) // 3]
        idx4 = valid_3pv[-1]
        chosen_indices = [idx1, idx2, idx3, idx4]
        labels = ["scene_approach", "pre_pass_check", "obstacle_crossing", "terminal_settle"]
    elif breakthrough_idx is not None and len(fg_indices) >= 2:
        idx_approach = fg_indices[min(len(fg_indices) - 1, max(0, len(fg_indices) // 6))]
        # Pre-pass aim: ~0.5s (or ~6 frames) before breakthrough where obstacle + aperture are framed
        target_aim_t = frames[breakthrough_idx]["t"] - 0.55
        idx_aim = min(fg_indices, key=lambda i: abs(frames[i]["t"] - target_aim_t))
        if idx_aim >= breakthrough_idx and breakthrough_idx > fg_indices[0]:
            idx_aim = max(fg_indices[0], breakthrough_idx - 1)
        idx_cross = breakthrough_idx
        idx_end = n - 1
        raw_picks = [
            (idx_approach, "scene_approach"),
            (idx_aim, "pre_pass_aim"),
            (idx_cross, "plane_crossing"),
            (idx_end, "terminal_settle"),
        ]
        chosen_indices = [p[0] for p in raw_picks]
        labels = [p[1] for p in raw_picks]
    else:
        chosen_indices = [0, max(1, n // 3), max(2, (2 * n) // 3), n - 1]
        labels = ["start_view", "mid_early", "mid_late", "terminal_view"]

    keyframes: list[dict[str, Any]] = []
    for idx, lbl in zip(chosen_indices, labels):
        kf = dict(frames[idx])
        kf["label"] = lbl
        kf["frame_index"] = idx
        keyframes.append(kf)

    # Quantitative crossing occlusion & anchor lead metrics
    crossing_window_occ = 0.0
    crossing_3pv_occ: float | None = None
    forward_crossing_lead_m: float | None = None
    aim_aperture_offset_deg: dict[str, float] | None = None
    estimated_vertical_offset_m: float | None = None
    estimated_lateral_offset_m: float | None = None

    # Check 3rd-person chase viewport at closest obstacle crossing (catches 3D airframe ground-drop / rigid-offset wall collisions
    # even when ECom root telemetry and <SensorRoot> FPV camera appear clear above the obstacle!)
    if has_any_3pv and target_xyz is not None:
        near_3pv = [
            f for f in frames
            if isinstance(f.get("viewport_3pv_stats"), dict)
            and f.get("dist_to_target_xy_m") is not None
            and f["dist_to_target_xy_m"] <= 0.85
        ]
        if near_3pv:
            closest_3pv = min(near_3pv, key=lambda f: f["dist_to_target_xy_m"])
            st_3pv = closest_3pv["viewport_3pv_stats"]
            crossing_3pv_occ = round(st_3pv["corridor_center_occlusion_ratio"], 4)
            if st_3pv["corridor_center_occlusion_ratio"] >= 0.80 and st_3pv["corridor_foreground_fraction"] >= 0.80:
                warnings.append(
                    f"visual_3pv_body_occluded_at_crossing: 3rd-person chase viewport remained "
                    f"{st_3pv['corridor_center_occlusion_ratio'] * 100:.1f}% occluded by solid obstacle at crossing "
                    f"(d_root_obs={closest_3pv['dist_to_target_xy_m']:.2f}m, pose={closest_3pv.get('pose')}) — rendered 3D vehicle body "
                    f"collided with solid obstacle or dropped to ground under Run-Mode Rigidbody gravity despite clean root telemetry; "
                    f"inspect 2x2 contact sheet and test alternative builtin model-id via GET :8021/api/v1/simulation/options "
                    f"(visual-audit.py natively captures all model-ids via :8023/viewport.png chase+PiP even when UDP get_entity_rgb_state is inactive)"
                )

    if breakthrough_idx is not None:
        bt_t = frames[breakthrough_idx]["t"]
        win_frames = [
            frames[i]
            for i in fg_indices
            if (bt_t - 0.45) <= frames[i]["t"] <= bt_t
        ] or [frames[breakthrough_idx]]
        crossing_window_occ = max(f["stats"]["center_occlusion_ratio"] for f in win_frames)

        bt_pose = frames[breakthrough_idx].get("pose")
        if bt_pose and target_xyz is not None:
            # SimuLauncher NWU: ECom yaw is clockwise deg -> heading_nwu_rad = -radians(yaw_ecom_deg)
            h_rad = -math.radians(bt_pose.get("yaw_ecom_deg", 0.0))
            hx, hy = math.cos(h_rad), math.sin(h_rad)
            dx = target_xyz[0] - bt_pose["x"]
            dy = target_xyz[1] - bt_pose["y"]
            forward_crossing_lead_m = round(dx * hx + dy * hy, 3)

        # Measure aperture angular offset at pre_pass_aim (or scene_approach) and estimate metric offset across unclipped frames
        aim_kf = next((k for k in keyframes if k["label"] == "pre_pass_aim" and k["stats"].get("aperture")), None)
        if aim_kf is None:
            aim_kf = next((k for k in keyframes if k["stats"].get("aperture")), None)
        if aim_kf and aim_kf["stats"].get("aperture"):
            aim_aperture_offset_deg = aim_kf["stats"]["aperture"]["offset_from_crosshair_deg"]

        if bt_pose:
            dz_ests: list[float] = []
            dy_ests: list[float] = []
            for idx_f in fg_indices:
                if idx_f >= breakthrough_idx:
                    continue
                fp = frames[idx_f].get("pose")
                ap = frames[idx_f]["stats"].get("aperture")
                if not fp or not ap:
                    continue
                cam_d = math.hypot(bt_pose["x"] - fp["x"], bt_pose["y"] - fp["y"]) + 0.15
                if cam_d < 0.50:
                    continue
                off = ap["offset_from_crosshair_deg"]
                if not ap.get("clipped_vertical_fov", False) or not dz_ests:
                    dz_ests.append(-cam_d * math.tan(math.radians(off["up_deg"])))
                    dy_ests.append(cam_d * math.tan(math.radians(off["right_deg"])))
            if dz_ests:
                dz_ests.sort()
                dy_ests.sort()
                estimated_vertical_offset_m = round(dz_ests[len(dz_ests) // 2], 3)
                estimated_lateral_offset_m = round(dy_ests[len(dy_ests) // 2], 3)

        if crossing_window_occ > max_crossing_center_occlusion:
            warnings.append(
                f"visual_center_occluded_on_crossing: center optical corridor was {crossing_window_occ * 100:.1f}% occluded by solid obstacle right before plane crossing "
                f"(camera/body clipped obstacle instead of passing through clear opening; measured camera_lead_from_root_m={forward_crossing_lead_m}, "
                f"aim_hole_offset_deg={aim_aperture_offset_deg}, est_cam_vertical_offset_m={estimated_vertical_offset_m})"
            )
        elif aim_aperture_offset_deg is not None and (
            abs(aim_aperture_offset_deg["up_deg"]) > 8.5 or abs(aim_aperture_offset_deg["right_deg"]) > 10.5
        ):
            warnings.append(
                f"visual_aperture_misaligned_with_crosshair: opening center offset ({aim_aperture_offset_deg['right_deg']:+.1f}deg right, "
                f"{aim_aperture_offset_deg['up_deg']:+.1f}deg up) exceeds alignment tolerance before crossing "
                f"(measured camera_lead_from_root_m={forward_crossing_lead_m}, est_cam_vertical_offset_m={estimated_vertical_offset_m})"
            )

    summary_keyframes = []
    for kf in keyframes:
        st = dict(kf["stats"])
        st.pop("center_roi_px", None)
        summary_keyframes.append({
            "label": kf["label"],
            "frame_index": kf["frame_index"],
            "t": round(kf["t"], 3),
            "pose": kf.get("pose"),
            "dist_to_target_xy_m": kf.get("dist_to_target_xy_m"),
            "stats": st,
        })

    report = {
        "ok": len(warnings) == 0,
        "passed": len(warnings) == 0,
        "camera_available": True,
        "viewport_3pv_available": has_any_3pv,
        "frames_captured": n,
        "foreground_frames": len(fg_indices),
        "hfov_deg": round(hfov_deg, 2),
        "vfov_deg": round(vfov_deg, 2),
        "target_xyz": list(target_xyz) if target_xyz is not None else None,
        "breakthrough_frame_index": breakthrough_idx,
        "crossing_center_occlusion_ratio": round(crossing_window_occ, 4),
        "crossing_3pv_center_occlusion_ratio": crossing_3pv_occ,
        "forward_crossing_lead_m": forward_crossing_lead_m,
        "aim_aperture_offset_deg": aim_aperture_offset_deg,
        "estimated_camera_local_offset_m": (
            {
                "forward_m": forward_crossing_lead_m,
                "left_m": estimated_lateral_offset_m,
                "up_m": estimated_vertical_offset_m,
            }
            if any(v is not None for v in (forward_crossing_lead_m, estimated_lateral_offset_m, estimated_vertical_offset_m))
            else None
        ),
        "keyframes": summary_keyframes,
        "warnings": warnings,
    }
    return keyframes, report


def _query_camera_fov(sim_mod: Any, entity: str) -> tuple[float, float]:
    hfov, vfov = 60.0, 36.2
    try:
        sensors = sim_mod.get_entity_sensors_http(entity, timeout=1.0).get("sensors", [])
        for s in sensors:
            if s.get("sensor_type") in ("ST_Rgb", "ST_RgbDepth"):
                info = sim_mod.get_entity_sensor_http(entity, s["name"], timeout=1.0)
                params = info.get("params") or {}
                if params.get("horizontal_fov_deg"):
                    hfov = float(params["horizontal_fov_deg"])
                if params.get("vertical_fov_deg"):
                    vfov = float(params["vertical_fov_deg"])
                else:
                    w = float(params.get("resolution_width", 1280))
                    h = float(params.get("resolution_height", 720))
                    vfov = math.degrees(2.0 * math.atan((h / w) * math.tan(math.radians(0.5 * hfov))))
                break
    except Exception:
        pass
    return hfov, vfov


def _read_pose_http(sim_mod: Any, entity: str) -> dict[str, float] | None:
    try:
        ent = sim_mod.get_entity_http(entity, timeout=0.8)
        c = ent.get("cartesian")
        o = ent.get("orientation") or {}
        if c and c.get("x") is not None:
            return {
                "x": round(float(c["x"]), 4),
                "y": round(float(c["y"]), 4),
                "z": round(float(c.get("z", 0.0)), 4),
                "pitch_deg": round(float(o.get("pitch", 0.0)), 2),
                "yaw_ecom_deg": round(float(o.get("yaw", 0.0)), 2),
                "roll_deg": round(float(o.get("roll", 0.0)), 2),
            }
    except Exception:
        return None
    return None


def _discover_misc_target(sim_mod: Any, self_entity: str) -> tuple[float, float, float] | None:
    try:
        ents = sim_mod.get_entities_http(timeout=0.8).get("entities", [])
        miscs = [
            e for e in ents
            if e.get("name") != self_entity
            and e.get("entity_type") == "misc"
            and isinstance(e.get("cartesian"), dict)
            and e["cartesian"].get("x") is not None
        ]
        if len(miscs) == 1:
            c = miscs[0]["cartesian"]
            return (float(c["x"]), float(c["y"]), float(c.get("z", 0.0)))
    except Exception:
        pass
    return None


def _probe_viewport_bridge(viewport_url: str) -> bool:
    try:
        with urllib.request.urlopen(f"{viewport_url.rstrip('/')}/healthz", timeout=0.6) as resp:
            return resp.status == 200
    except Exception:
        return False


def _fetch_viewport_rgb(viewport_url: str, *, focus: bool = True, force_focus: bool = False) -> np.ndarray | None:
    q = f"focus={'1' if focus else '0'}&force={'1' if force_focus else '0'}&hide_drawer=1"
    try:
        with urllib.request.urlopen(f"{viewport_url.rstrip('/')}/viewport.png?{q}", timeout=2.5) as resp:
            raw = resp.read()
        im = Image.open(io.BytesIO(raw)).convert("RGB")
        return np.asarray(im, dtype=np.uint8)
    except Exception:
        return None


def run_live_capture(args: argparse.Namespace) -> tuple[list[dict[str, Any]], float, float, tuple[float, float, float] | None, int, str]:
    sdk_py = os.environ.get("SIMU_SDK_PYTHON", "/opt/simu-launcher/python")
    if sdk_py not in sys.path:
        sys.path.insert(0, sdk_py)
    import interface_to_unity as sim  # type: ignore

    target_ip = os.environ.get("SIMU_TARGET_IP", "172.29.10.10")
    viewport_url = os.environ.get("SIMU_VIEWPORT_URL", f"http://{target_ip}:8023")
    has_viewport_bridge = _probe_viewport_bridge(viewport_url)
    sim.configure_target_ip(target_ip)

    target_xyz: tuple[float, float, float] | None = None
    if args.target_xyz:
        parts = [float(x.strip()) for x in args.target_xyz.split(",")]
        if len(parts) != 3:
            raise ValueError("--target-xyz expects x,y,z")
        target_xyz = (parts[0], parts[1], parts[2])

    frames: list[dict[str, Any]] = []
    cmd_rc = 0
    cmd_stdout = ""
    hfov, vfov = 60.0, 36.2

    sim.set_image_publish_rate(float(args.rate_hz), quality=85)
    try:
        # Warm up two-call UDP lease if entity already exists
        try:
            sim.get_entity_rgb_state(args.entity)
        except Exception:
            pass
        time.sleep(0.15)
        hfov, vfov = _query_camera_fov(sim, args.entity)

        if args.probe_pose:
            cur_p = _read_pose_http(sim, args.entity)
            for p_idx, p_str in enumerate(args.probe_pose[:4]):
                vals = [float(v.strip()) for v in p_str.split(",")]
                if len(vals) not in (3, 4):
                    raise ValueError(f"--probe-pose expects x,y,z[,yaw_ecom_deg], got {p_str!r}")
                px, py, pz = vals[0], vals[1], vals[2]
                pyaw = vals[3] if len(vals) == 4 else 0.0
                # Smoothly ramp from current pose to target probe pose so child Rigidbody does not slingshot
                if cur_p is not None:
                    sx0, sy0, sz0, syaw0 = cur_p["x"], cur_p["y"], cur_p["z"], cur_p["yaw_ecom_deg"]
                    dyaw = ((pyaw - syaw0 + 180.0) % 360.0) - 180.0
                    dist = math.sqrt((px - sx0) ** 2 + (py - sy0) ** 2 + (pz - sz0) ** 2)
                    steps = max(12, min(40, int(math.ceil(dist / 0.15))))
                    for k in range(1, steps + 1):
                        s_e = 0.5 - 0.5 * math.cos(math.pi * (k / steps))
                        sim.set_entity_cartesian_position(
                            args.entity,
                            sx0 + (px - sx0) * s_e,
                            sy0 + (py - sy0) * s_e,
                            sz0 + (pz - sz0) * s_e,
                        )
                        sim.set_entity_orientation(args.entity, 0.0, syaw0 + dyaw * s_e, 0.0)
                        time.sleep(0.03)
                for _ in range(5):
                    sim.set_entity_cartesian_position(args.entity, px, py, pz)
                    sim.set_entity_orientation(args.entity, 0.0, pyaw, 0.0)
                    time.sleep(0.03)
                cur_p = {"x": px, "y": py, "z": pz, "pitch_deg": 0.0, "yaw_ecom_deg": pyaw, "roll_deg": 0.0}
                if target_xyz is None:
                    target_xyz = _discover_misc_target(sim, args.entity)
                last_seq = None
                rgb_arr = None
                try:
                    prev = sim.get_entity_rgb_state(args.entity)
                    if prev:
                        last_seq = prev.get("seq")
                except Exception:
                    pass
                deadline = time.monotonic() + 0.65
                while time.monotonic() < deadline:
                    time.sleep(0.08)
                    try:
                        st = sim.get_entity_rgb_state(args.entity)
                    except Exception:
                        st = None
                    if st and isinstance(st.get("image"), np.ndarray) and st.get("seq") != last_seq:
                        if int(np.max(st["image"])) > 0:
                            rgb_arr = st["image"].copy()
                            break
                vp_rgb = _fetch_viewport_rgb(viewport_url, focus=True, force_focus=(p_idx == 0)) if has_viewport_bridge else None
                if rgb_arr is None and vp_rgb is not None:
                    rgb_arr = _extract_native_pip_rgb(vp_rgb)
                    if rgb_arr is None:
                        h_v, w_v, _ = vp_rgb.shape
                        rgb_arr = vp_rgb[int(0.12 * h_v) : int(0.88 * h_v), int(0.12 * w_v) : int(0.88 * w_v)].copy()
                if rgb_arr is not None:
                    frames.append({
                        "t": round(p_idx * 0.3, 3),
                        "rgb": rgb_arr,
                        "viewport_rgb": vp_rgb,
                        "pose": {"x": px, "y": py, "z": pz, "pitch_deg": 0.0, "yaw_ecom_deg": pyaw, "roll_deg": 0.0},
                    })
            return frames, hfov, vfov, target_xyz, 0, ""

        # Mode 1: Concurrent live capture while --cmd executes
        proc = subprocess.Popen(
            ["bash", "-c", args.cmd],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        t0 = time.monotonic()
        last_seq = None
        last_pose_t = -1.0
        last_disc_t = -1.0
        last_vp_t = -1.0
        cached_pose: dict[str, float] | None = None
        cached_vp_rgb: np.ndarray | None = None
        vp_focused_once = False
        fov_queried = False

        while True:
            now = time.monotonic()
            elapsed = now - t0
            if elapsed > args.timeout_sec and proc.poll() is None:
                proc.terminate()
                time.sleep(0.5)
                proc.kill()
                cmd_rc = 124
                break

            if now - last_pose_t >= 0.12:
                p = _read_pose_http(sim, args.entity)
                if p is not None:
                    cached_pose = p
                    if not fov_queried:
                        hfov, vfov = _query_camera_fov(sim, args.entity)
                        fov_queried = True
                last_pose_t = now

            if target_xyz is None and (now - last_disc_t >= 0.45):
                target_xyz = _discover_misc_target(sim, args.entity)
                last_disc_t = now

            vp_fresh = False
            if has_viewport_bridge and cached_pose is not None and (now - last_vp_t >= 0.18):
                vp = _fetch_viewport_rgb(viewport_url, focus=True, force_focus=(not vp_focused_once))
                if vp is not None:
                    cached_vp_rgb = vp
                    vp_focused_once = True
                    vp_fresh = True
                last_vp_t = now

            try:
                rgb_state = sim.get_entity_rgb_state(args.entity)
            except Exception:
                rgb_state = None

            recorded_ecom = False
            if rgb_state and isinstance(rgb_state.get("image"), np.ndarray):
                seq = rgb_state.get("seq")
                if seq != last_seq and int(np.max(rgb_state["image"])) > 0:
                    last_seq = seq
                    recorded_ecom = True
                    frames.append({
                        "t": round(elapsed, 3),
                        "seq": seq,
                        "rgb": rgb_state["image"].copy(),
                        "viewport_rgb": cached_vp_rgb.copy() if cached_vp_rgb is not None else None,
                        "pose": dict(cached_pose) if cached_pose else None,
                    })

            if not recorded_ecom and vp_fresh and cached_vp_rgb is not None:
                pip_arr = _extract_native_pip_rgb(cached_vp_rgb)
                if pip_arr is None:
                    hv, wv, _ = cached_vp_rgb.shape
                    pip_arr = cached_vp_rgb[int(0.12 * hv) : int(0.88 * hv), int(0.12 * wv) : int(0.88 * wv)].copy()
                frames.append({
                    "t": round(elapsed, 3),
                    "seq": f"vp-{len(frames)}",
                    "rgb": pip_arr,
                    "viewport_rgb": cached_vp_rgb.copy(),
                    "pose": dict(cached_pose) if cached_pose else None,
                })

            if proc.poll() is not None:
                # Capture one final post-settle frame if available
                time.sleep(0.12)
                try:
                    vp_end = None
                    if has_viewport_bridge:
                        vp_end = _fetch_viewport_rgb(viewport_url, focus=True, force_focus=False)
                        if vp_end is not None:
                            cached_vp_rgb = vp_end
                    rgb_state = sim.get_entity_rgb_state(args.entity)
                    p = _read_pose_http(sim, args.entity) or cached_pose
                    if rgb_state and isinstance(rgb_state.get("image"), np.ndarray) and rgb_state.get("seq") != last_seq:
                        frames.append({
                            "t": round(time.monotonic() - t0, 3),
                            "seq": rgb_state.get("seq"),
                            "rgb": rgb_state["image"].copy(),
                            "viewport_rgb": cached_vp_rgb.copy() if cached_vp_rgb is not None else None,
                            "pose": dict(p) if p else None,
                        })
                    elif vp_end is not None:
                        pip_end = _extract_native_pip_rgb(vp_end)
                        if pip_end is None:
                            hv, wv, _ = vp_end.shape
                            pip_end = vp_end[int(0.12 * hv) : int(0.88 * hv), int(0.12 * wv) : int(0.88 * wv)].copy()
                        frames.append({
                            "t": round(time.monotonic() - t0, 3),
                            "seq": f"vp-{len(frames)}",
                            "rgb": pip_end,
                            "viewport_rgb": vp_end.copy(),
                            "pose": dict(p) if p else None,
                        })
                except Exception:
                    pass
                break
            time.sleep(0.05)

        out_s, err_s = proc.communicate(timeout=5)
        cmd_stdout = (out_s or "").strip()
        if cmd_rc == 0:
            cmd_rc = proc.returncode or 0
        if cmd_rc != 0 and err_s:
            cmd_stdout = f"{cmd_stdout}\n{err_s.strip()}".strip()
    finally:
        try:
            sim.set_image_publish_rate(0)
        except Exception:
            pass

    return frames, hfov, vfov, target_xyz, cmd_rc, cmd_stdout


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Headless GPU onboard FPV 2x2 keyframe contact-sheet & occlusion auditor")
    parser.add_argument("--entity", default="uav_01", help="SimuLauncher entity name with onboard RGB camera (default: uav_01)")
    parser.add_argument("--cmd", default=None, help="Task command to execute while capturing live onboard RGB frames")
    parser.add_argument(
        "--probe-pose",
        action="append",
        default=[],
        help="Static calibration pose probe 'x,y,z[,yaw_ecom_deg]' (repeatable up to 4 poses)",
    )
    parser.add_argument("--target-xyz", default=None, help="Optional obstacle/opening reference 'x,y,z' in NWU world frame")
    parser.add_argument("--out-png", type=Path, default=Path("/workspace/delivery/visual-contact-sheet.png"))
    parser.add_argument("--out-json", type=Path, default=None)
    parser.add_argument("--rate-hz", type=float, default=15.0)
    parser.add_argument("--timeout-sec", type=float, default=150.0)
    parser.add_argument("--max-crossing-occlusion", type=float, default=0.35)
    parser.add_argument("--require-camera", action="store_true", help="Fail if no GPU RGB frames arrive")
    parser.add_argument("--strict", action="store_true", help="Exit with code 2 when visual warnings are detected")
    args = parser.parse_args(argv)

    if not args.cmd and not args.probe_pose:
        parser.error("Provide either --cmd '<task command>' or at least one --probe-pose 'x,y,z[,yaw_deg]'")

    try:
        frames, hfov, vfov, target_xyz, cmd_rc, cmd_stdout = run_live_capture(args)
    except Exception as exc:
        rep = {"ok": False, "passed": False, "error": str(exc), "warnings": [str(exc)]}
        print(json.dumps(rep, ensure_ascii=False, indent=2))
        return 2

    keyframes, report = evaluate_visual_timeline(
        frames,
        hfov_deg=hfov,
        vfov_deg=vfov,
        target_xyz=target_xyz,
        max_crossing_center_occlusion=args.max_crossing_occlusion,
    )
    report["entity"] = args.entity
    report["cmd_exit_code"] = cmd_rc
    if cmd_stdout:
        try:
            report["task_output"] = json.loads(cmd_stdout.splitlines()[-1])
        except Exception:
            report["task_output_preview"] = cmd_stdout[-500:]

    if keyframes:
        compose_contact_sheet(keyframes, args.out_png, hfov_deg=hfov, vfov_deg=vfov)
        report["contact_sheet_png"] = str(args.out_png)

    if cmd_rc != 0:
        report["ok"] = False
        report["passed"] = False
        report["warnings"].insert(0, f"task_command_failed: --cmd exited with code {cmd_rc}")
    if args.require_camera and not report.get("camera_available"):
        report["ok"] = False
        report["passed"] = False
        report["warnings"].append("camera_unavailable: zero non-black RGB frames received")

    if args.out_json:
        args.out_json.parent.mkdir(parents=True, exist_ok=True)
        args.out_json.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print(json.dumps(report, ensure_ascii=False, indent=2))
    if cmd_rc != 0:
        return cmd_rc
    if args.strict and not report["ok"]:
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
