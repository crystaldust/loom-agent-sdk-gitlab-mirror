#!/usr/bin/env python3
"""Cross-platform 6-DOF motion quality, smoothness & 3D envelope clearance auditor.

Supports two execution modes:
1. Live ROS 2 wrapper (samples Odometry at ~50Hz across pre-task idle, task command,
   and post-task settle windows):
     python3 motion-audit.py --odom-topic /ns/gazebo/odom --cmd "<task_cmd>" --out /tmp/trace.jsonl
2. Platform-agnostic offline JSONL trajectory audit (pure Python, no ROS imports required;
   works for Gazebo, Unity, PX4 SITL, Isaac, or custom simulators):
     python3 motion-audit.py /tmp/trace.jsonl [--body-extents front,rear,half_w,top_off] \
       [--obstacle-corridor s_min,s_max,d_min,d_max,h_min,h_max] \
       [--obstacle-aabb xmin,xmax,ymin,ymax,zmin,zmax] \
       [--obstacle-obb cx,cy,cz,sx,sy,sz,yaw_deg[,pitch_deg,roll_deg]] \
       [--kinodynamic-preset uav|car|boat|dog] [--phase-rule <rule>]
     (also accepts `--trace /tmp/trace.jsonl`)

Audits:
  - Static-anchor / zero-motion illusion & Zero-Order-Hold (ZOH) duplicate poll collapse
  - Pre-task stationary drift & startup reverse chatter along travel direction
  - 3D vertical coordinate availability (`--expect-3d-z`)
  - 6-DOF attitude impulse peaks & residual terminal tilt relative to idle baseline
  - High-frequency second-difference chatter RMS & straight-line cross-track / yaw excursion
  - Clean terminal zero-velocity settle
  - Sub-step interpolated 3D rigid-body outer envelope vs obstacle non-intersection (Corridor, World AABB, and 3D OBB SAT)
  - Kinodynamic feasibility envelopes (speed, acceleration, jerk, yaw rate)
  - Declarative temporal stage/phase ordering and within-stage motion invariants
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
import statistics
import subprocess
import sys
import time


def quat_to_rpy_deg(qx: float, qy: float, qz: float, qw: float) -> tuple[float, float, float]:
    sinr_cosp = 2.0 * (qw * qx + qy * qz)
    cosr_cosp = 1.0 - 2.0 * (qx * qx + qy * qy)
    roll = math.degrees(math.atan2(sinr_cosp, cosr_cosp))

    sinp = 2.0 * (qw * qy - qz * qx)
    pitch = math.degrees(math.copysign(math.pi / 2.0, sinp) if abs(sinp) >= 1.0 else math.asin(sinp))

    siny_cosp = 2.0 * (qw * qz + qx * qy)
    cosy_cosp = 1.0 - 2.0 * (qy * qy + qz * qz)
    yaw = math.degrees(math.atan2(siny_cosp, cosy_cosp))
    return roll, pitch, yaw


def wrap_deg(angle: float) -> float:
    while angle > 180.0:
        angle -= 360.0
    while angle < -180.0:
        angle += 360.0
    return angle


def _extract_record(obj: dict) -> dict | None:
    t = obj.get("t")
    if t is None:
        t = obj.get("time", obj.get("timestamp", obj.get("sim_time_s")))
    src = obj
    for nested in ("cartesian", "position", "pose"):
        cand = obj.get(nested)
        if isinstance(cand, dict):
            if isinstance(cand.get("position"), dict):
                src = cand["position"]
                break
            if "x" in cand and "y" in cand:
                src = cand
                break
    if t is None or "x" not in src or "y" not in src:
        return None

    yaw_rad: float | None = None
    yaw_deg: float | None = None
    if obj.get("yaw_rad") is not None:
        yaw_rad = float(obj["yaw_rad"])
        yaw_deg = math.degrees(yaw_rad)
    elif obj.get("yaw_deg") is not None:
        yaw_deg = float(obj["yaw_deg"])
        yaw_rad = math.radians(yaw_deg)
    elif obj.get("yaw") is not None:
        yaw_rad = float(obj["yaw"])
        yaw_deg = math.degrees(yaw_rad)

    raw_s = obj.get("progress_m", obj.get("s"))
    s_val = float(raw_s) if raw_s is not None else None
    raw_d = obj.get("lateral_m", obj.get("d"))
    d_val = float(raw_d) if raw_d is not None else None
    raw_h = obj.get("height_m")
    if raw_h is None:
        raw_h = next(
            (v for k, v in obj.items() if k.endswith("_height_m") and not k.startswith("target_") and v is not None),
            None,
        )
    h_val = float(raw_h) if raw_h is not None else None

    raw_stage = obj.get("stage", obj.get("step", obj.get("state", obj.get("phase"))))
    stage_val = str(raw_stage) if raw_stage is not None else None

    return {
        "t": float(t),
        "phase": obj.get("phase"),
        "stage": stage_val,
        "x": float(src["x"]),
        "y": float(src["y"]),
        "z": float(src.get("z", obj.get("z", 0.0))),
        "roll_deg": float(obj["roll_deg"]) if obj.get("roll_deg") is not None else 0.0,
        "pitch_deg": float(obj["pitch_deg"]) if obj.get("pitch_deg") is not None else 0.0,
        "yaw_deg": yaw_deg,
        "yaw": yaw_rad,
        "speed_mps": float(obj["speed_mps"]) if obj.get("speed_mps") is not None else None,
        "s": s_val,
        "d": d_val,
        "h": h_val,
    }


def _normalize_records(samples: list) -> list[dict]:
    out: list[dict] = []
    for item in samples:
        if isinstance(item, dict):
            rec = _extract_record(item)
            if rec is not None:
                out.append(rec)
        else:
            out.append(
                {
                    "t": float(item[0]),
                    "phase": None,
                    "stage": None,
                    "x": float(item[1]),
                    "y": float(item[2]),
                    "z": float(item[3]),
                    "roll_deg": 0.0,
                    "pitch_deg": 0.0,
                    "yaw_deg": None,
                    "yaw": None,
                    "speed_mps": None,
                    "s": None,
                    "d": None,
                    "h": None,
                }
            )
    return out


def _collapse_zoh_duplicates(samples: list[dict], stationary_hold_s: float = 0.45) -> list[dict]:
    """Collapse Zero-Order-Hold cached duplicate poses when polling faster than simulator publish rate."""
    if len(samples) <= 2:
        return list(samples)

    def xyz_t(s: dict):
        return s["t"], s["x"], s["y"], s["z"], s.get("h"), s.get("phase"), s.get("stage")

    dedup = [samples[0]]
    for i in range(1, len(samples)):
        cur = samples[i]
        prev_keep = dedup[-1]
        ct, cx, cy, cz, ch, cphase, cstage = xyz_t(cur)
        pt, px, py, pz, ph, pphase, pstage = xyz_t(prev_keep)
        same_pose = (
            cphase == pphase
            and cstage == pstage
            and abs(cx - px) <= 1e-9
            and abs(cy - py) <= 1e-9
            and abs(cz - pz) <= 1e-9
            and (ch is None or ph is None or abs(ch - ph) <= 1e-9)
        )
        if not same_pose:
            prev_raw = samples[i - 1]
            if prev_raw is not prev_keep and (ct - pt) > stationary_hold_s:
                dedup.append(prev_raw)
            dedup.append(cur)
        elif i == len(samples) - 1:
            dedup.append(cur)
    return dedup


def _parse_csv_floats(spec: str, expected_lens: tuple[int, ...], flag_name: str) -> tuple[float, ...]:
    parts = [p.strip() for p in spec.split(",") if p.strip()]
    if len(parts) not in expected_lens:
        raise ValueError(f"{flag_name} expects {expected_lens} comma-separated numbers, got {spec!r}")
    vals = tuple(float(p) for p in parts)
    if not all(math.isfinite(v) for v in vals):
        raise ValueError(f"{flag_name} contains non-finite number: {spec!r}")
    return vals


def _box_gap_or_penetration(
    a_min: tuple[float, float, float],
    a_max: tuple[float, float, float],
    b_min: tuple[float, float, float],
    b_max: tuple[float, float, float],
) -> tuple[bool, float, float]:
    """Return `(collides, clearance_m, penetration_m)` between two 3D AABBs."""
    axis_gaps = []
    axis_overlaps = []
    for i in range(3):
        overlap = min(a_max[i], b_max[i]) - max(a_min[i], b_min[i])
        if overlap <= 0.0:
            axis_gaps.append(-overlap)
        else:
            axis_overlaps.append(overlap)
    if axis_gaps:
        clearance = math.sqrt(sum(g * g for g in axis_gaps))
        return False, clearance, 0.0
    penetration = min(axis_overlaps) if axis_overlaps else 0.0
    return True, -penetration, penetration


Vec3 = tuple[float, float, float]


def _dot3(a: Vec3, b: Vec3) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _sub3(a: Vec3, b: Vec3) -> Vec3:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _cross3(a: Vec3, b: Vec3) -> Vec3:
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def _norm3(a: Vec3) -> float:
    return math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2])


def _rpy_axes(yaw_rad: float, pitch_rad: float = 0.0, roll_rad: float = 0.0) -> tuple[Vec3, Vec3, Vec3]:
    """Return orthonormal body axes (ux, uy, uz) in world frame for Rz(yaw)*Ry(pitch)*Rx(roll)."""
    cy, sy = math.cos(yaw_rad), math.sin(yaw_rad)
    cp, sp = math.cos(pitch_rad), math.sin(pitch_rad)
    cr, sr = math.cos(roll_rad), math.sin(roll_rad)
    ux = (cy * cp, sy * cp, -sp)
    uy = (cy * sp * sr - sy * cr, sy * sp * sr + cy * cr, cp * sr)
    uz = (cy * sp * cr + sy * sr, sy * sp * cr - cy * sr, cp * cr)
    return ux, uy, uz


def _clamp_point_to_obb(pt: Vec3, center: Vec3, axes: tuple[Vec3, Vec3, Vec3], half: Vec3) -> Vec3:
    d = _sub3(pt, center)
    c0 = max(-half[0], min(half[0], _dot3(d, axes[0])))
    c1 = max(-half[1], min(half[1], _dot3(d, axes[1])))
    c2 = max(-half[2], min(half[2], _dot3(d, axes[2])))
    return (
        center[0] + c0 * axes[0][0] + c1 * axes[1][0] + c2 * axes[2][0],
        center[1] + c0 * axes[0][1] + c1 * axes[1][1] + c2 * axes[2][1],
        center[2] + c0 * axes[0][2] + c1 * axes[1][2] + c2 * axes[2][2],
    )


def _obb_gap_or_penetration(
    c_a: Vec3,
    axes_a: tuple[Vec3, Vec3, Vec3],
    half_a: Vec3,
    c_b: Vec3,
    axes_b: tuple[Vec3, Vec3, Vec3],
    half_b: Vec3,
) -> tuple[bool, float, float]:
    """Exact 3D OBB vs OBB Separating Axis Theorem (15 SAT axes + dual support witness)."""
    t_vec = _sub3(c_b, c_a)

    def axis_gap(unit_axis: Vec3) -> float:
        ra = (
            half_a[0] * abs(_dot3(axes_a[0], unit_axis))
            + half_a[1] * abs(_dot3(axes_a[1], unit_axis))
            + half_a[2] * abs(_dot3(axes_a[2], unit_axis))
        )
        rb = (
            half_b[0] * abs(_dot3(axes_b[0], unit_axis))
            + half_b[1] * abs(_dot3(axes_b[1], unit_axis))
            + half_b[2] * abs(_dot3(axes_b[2], unit_axis))
        )
        return abs(_dot3(t_vec, unit_axis)) - (ra + rb)

    max_gap = -float("inf")
    for ax in (*axes_a, *axes_b):
        g = axis_gap(ax)
        if g > max_gap:
            max_gap = g
    for ua in axes_a:
        for ub in axes_b:
            cr = _cross3(ua, ub)
            n = _norm3(cr)
            if n > 1e-8:
                g = axis_gap((cr[0] / n, cr[1] / n, cr[2] / n))
                if g > max_gap:
                    max_gap = g

    if max_gap <= 0.0:
        pen = -max_gap
        return True, -pen, pen

    # Disjoint OBBs: refine exact Euclidean margin via alternating convex projection + dual hyperplane gap
    pa = _clamp_point_to_obb(c_b, c_a, axes_a, half_a)
    pb = _clamp_point_to_obb(pa, c_b, axes_b, half_b)
    for _ in range(10):
        pa = _clamp_point_to_obb(pb, c_a, axes_a, half_a)
        pb = _clamp_point_to_obb(pa, c_b, axes_b, half_b)
    diff = _sub3(pb, pa)
    dn = _norm3(diff)
    if dn > 1e-9:
        dual_gap = axis_gap((diff[0] / dn, diff[1] / dn, diff[2] / dn))
        if dual_gap > max_gap:
            max_gap = dual_gap
    return False, max_gap, 0.0


KINODYNAMIC_PRESETS: dict[str, dict[str, float]] = {
    "uav": {"max_speed_mps": 15.0, "max_accel_mps2": 18.0, "max_jerk_mps3": 140.0, "max_yaw_rate_degps": 180.0},
    "car": {"max_speed_mps": 18.0, "max_accel_mps2": 12.0, "max_jerk_mps3": 100.0, "max_yaw_rate_degps": 120.0},
    "boat": {"max_speed_mps": 12.0, "max_accel_mps2": 8.0, "max_jerk_mps3": 65.0, "max_yaw_rate_degps": 95.0},
    "dog": {"max_speed_mps": 5.0, "max_accel_mps2": 10.0, "max_jerk_mps3": 85.0, "max_yaw_rate_degps": 150.0},
}


def _audit_3d_envelope(
    records: list[dict],
    body_extents: tuple[float, ...],
    corridors: list[tuple[float, ...]],
    world_aabbs: list[tuple[float, ...]],
    world_obbs: list[tuple[float, ...]] | None = None,
) -> dict:
    obbs = world_obbs or []
    if len(body_extents) == 4:
        front_m, rear_m, half_w_m, top_off_m = body_extents
        bottom_off_m = None  # ground-contact vehicle: vertical box spans [0.0, ref_h + top_off_m]
    else:
        front_m, rear_m, half_w_m, top_off_m, bottom_off_m = body_extents

    r0 = records[0]
    r_end = records[-1]
    yaw0 = r0["yaw"]
    if yaw0 is None:
        dx0 = r_end["x"] - r0["x"]
        dy0 = r_end["y"] - r0["y"]
        yaw0 = math.atan2(dy0, dx0) if math.hypot(dx0, dy0) > 1e-6 else 0.0
    fx0, fy0 = math.cos(yaw0), math.sin(yaw0)
    lx0, ly0 = -fy0, fx0

    def enrich(rec: dict, fallback_yaw: float) -> dict:
        dx = rec["x"] - r0["x"]
        dy = rec["y"] - r0["y"]
        s = rec["s"] if rec["s"] is not None else (dx * fx0 + dy * fy0)
        d = rec["d"] if rec["d"] is not None else (dx * lx0 + dy * ly0)
        h = rec["h"] if rec["h"] is not None else rec["z"]
        yaw = rec["yaw"] if rec["yaw"] is not None else fallback_yaw
        return {
            "t": rec["t"],
            "x": rec["x"],
            "y": rec["y"],
            "z": rec["z"],
            "s": s,
            "d": d,
            "h": h,
            "yaw": yaw,
            "pitch_rad": math.radians(rec.get("pitch_deg", 0.0)),
            "roll_rad": math.radians(rec.get("roll_deg", 0.0)),
        }

    enriched = []
    last_yaw = yaw0
    for idx, rec in enumerate(records):
        if rec["yaw"] is None and idx + 1 < len(records):
            ddx = records[idx + 1]["x"] - rec["x"]
            ddy = records[idx + 1]["y"] - rec["y"]
            if math.hypot(ddx, ddy) > 0.015:
                last_yaw = math.atan2(ddy, ddx)
        e = enrich(rec, last_yaw)
        last_yaw = e["yaw"]
        enriched.append(e)

    def lerp_angle(a: float, b: float, u: float) -> float:
        diff = (b - a + math.pi) % (2.0 * math.pi) - math.pi
        return a + diff * u

    # Adaptive sub-step interpolation (<=4cm spatial step) so thin walls cannot be tunneled between frames
    eval_points = []
    for i, cur in enumerate(enriched):
        if i == 0:
            eval_points.append((0, cur))
            continue
        prev = enriched[i - 1]
        seg_d = math.sqrt(
            (cur["x"] - prev["x"]) ** 2
            + (cur["y"] - prev["y"]) ** 2
            + (cur["z"] - prev["z"]) ** 2
        )
        sub_steps = max(8, min(80, int(math.ceil(seg_d / 0.04))))
        for k in range(1, sub_steps + 1):
            u = k / sub_steps
            pt = {
                "t": prev["t"] + (cur["t"] - prev["t"]) * u,
                "x": prev["x"] + (cur["x"] - prev["x"]) * u,
                "y": prev["y"] + (cur["y"] - prev["y"]) * u,
                "z": prev["z"] + (cur["z"] - prev["z"]) * u,
                "s": prev["s"] + (cur["s"] - prev["s"]) * u,
                "d": prev["d"] + (cur["d"] - prev["d"]) * u,
                "h": prev["h"] + (cur["h"] - prev["h"]) * u,
                "yaw": lerp_angle(prev["yaw"], cur["yaw"], u),
                "pitch_rad": prev["pitch_rad"] + (cur["pitch_rad"] - prev["pitch_rad"]) * u,
                "roll_rad": prev["roll_rad"] + (cur["roll_rad"] - prev["roll_rad"]) * u,
            }
            eval_points.append((i, pt))

    parsed_obbs = []
    for ob in obbs:
        cx, cy, cz, sx, sy, sz = ob[0], ob[1], ob[2], ob[3], ob[4], ob[5]
        if sx <= 0.0 or sy <= 0.0 or sz <= 0.0:
            raise ValueError(f"--obstacle-obb side lengths sx,sy,sz must be > 0, got {(sx, sy, sz)}")
        ob_yaw = math.radians(ob[6])
        ob_pitch = math.radians(ob[7]) if len(ob) >= 8 else 0.0
        ob_roll = math.radians(ob[8]) if len(ob) >= 9 else 0.0
        parsed_obbs.append(((cx, cy, cz), _rpy_axes(ob_yaw, ob_pitch, ob_roll), (0.5 * sx, 0.5 * sy, 0.5 * sz)))

    collision_frames = set()
    min_clearance_m = float("inf")
    max_penetration_m = 0.0
    first_collision = None
    nearest_obstacle = None

    corners_local = (
        (front_m, half_w_m),
        (front_m, -half_w_m),
        (-rear_m, half_w_m),
        (-rear_m, -half_w_m),
    )

    for frame_idx, pt in eval_points:
        if corridors:
            rel_yaw = pt["yaw"] - yaw0
            cr, sr = math.cos(rel_yaw), math.sin(rel_yaw)
            ds_vals = [cx * cr - cy * sr for cx, cy in corners_local]
            dd_vals = [cx * sr + cy * cr for cx, cy in corners_local]
            h_min_v = 0.0 if bottom_off_m is None else (pt["h"] - bottom_off_m)
            h_max_v = pt["h"] + top_off_m
            veh_min = (pt["s"] + min(ds_vals), pt["d"] + min(dd_vals), h_min_v)
            veh_max = (pt["s"] + max(ds_vals), pt["d"] + max(dd_vals), h_max_v)
            for ob_idx, ob in enumerate(corridors):
                ob_min = (ob[0], ob[2], ob[4])
                ob_max = (ob[1], ob[3], ob[5])
                hit, clr, pen = _box_gap_or_penetration(veh_min, veh_max, ob_min, ob_max)
                if clr < min_clearance_m:
                    min_clearance_m = clr
                    nearest_obstacle = {"kind": "corridor", "obstacle_index": ob_idx, "t": round(pt["t"], 3), "clearance_m": round(clr, 4)}
                if hit:
                    collision_frames.add(frame_idx)
                    if pen > max_penetration_m:
                        max_penetration_m = pen
                    if first_collision is None:
                        first_collision = {
                            "kind": "corridor",
                            "obstacle_index": ob_idx,
                            "t": round(pt["t"], 3),
                            "s": round(pt["s"], 4),
                            "d": round(pt["d"], 4),
                            "h": round(pt["h"], 4),
                            "vehicle_box_sdh": [
                                [round(v, 4) for v in veh_min],
                                [round(v, 4) for v in veh_max],
                            ],
                            "penetration_m": round(pen, 4),
                        }

        if world_aabbs:
            cw, sw = math.cos(pt["yaw"]), math.sin(pt["yaw"])
            dx_vals = [cx * cw - cy * sw for cx, cy in corners_local]
            dy_vals = [cx * sw + cy * cw for cx, cy in corners_local]
            z_ref = pt["z"]
            z_min_v = z_ref - (pt["h"] if bottom_off_m is None else bottom_off_m)
            z_max_v = z_ref + top_off_m
            veh_min_w = (pt["x"] + min(dx_vals), pt["y"] + min(dy_vals), z_min_v)
            veh_max_w = (pt["x"] + max(dx_vals), pt["y"] + max(dy_vals), z_max_v)
            for ob_idx, ob in enumerate(world_aabbs):
                ob_min_w = (ob[0], ob[2], ob[4])
                ob_max_w = (ob[1], ob[3], ob[5])
                hit, clr, pen = _box_gap_or_penetration(veh_min_w, veh_max_w, ob_min_w, ob_max_w)
                if clr < min_clearance_m:
                    min_clearance_m = clr
                    nearest_obstacle = {"kind": "world_aabb", "obstacle_index": ob_idx, "t": round(pt["t"], 3), "clearance_m": round(clr, 4)}
                if hit:
                    collision_frames.add(frame_idx)
                    if pen > max_penetration_m:
                        max_penetration_m = pen
                    if first_collision is None:
                        first_collision = {
                            "kind": "world_aabb",
                            "obstacle_index": ob_idx,
                            "t": round(pt["t"], 3),
                            "x": round(pt["x"], 4),
                            "y": round(pt["y"], 4),
                            "z": round(pt["z"], 4),
                            "penetration_m": round(pen, 4),
                        }

        if parsed_obbs:
            veh_axes = _rpy_axes(pt["yaw"], pt["pitch_rad"], pt["roll_rad"])
            bot = pt["h"] if bottom_off_m is None else bottom_off_m
            off_x = 0.5 * (front_m - rear_m)
            off_z = 0.5 * (top_off_m - bot)
            veh_half = (0.5 * (front_m + rear_m), half_w_m, 0.5 * (top_off_m + bot))
            veh_center = (
                pt["x"] + off_x * veh_axes[0][0] + off_z * veh_axes[2][0],
                pt["y"] + off_x * veh_axes[0][1] + off_z * veh_axes[2][1],
                pt["z"] + off_x * veh_axes[0][2] + off_z * veh_axes[2][2],
            )
            for ob_idx, (ob_c, ob_axes, ob_half) in enumerate(parsed_obbs):
                hit, clr, pen = _obb_gap_or_penetration(veh_center, veh_axes, veh_half, ob_c, ob_axes, ob_half)
                if clr < min_clearance_m:
                    min_clearance_m = clr
                    nearest_obstacle = {"kind": "world_obb", "obstacle_index": ob_idx, "t": round(pt["t"], 3), "clearance_m": round(clr, 4)}
                if hit:
                    collision_frames.add(frame_idx)
                    if pen > max_penetration_m:
                        max_penetration_m = pen
                    if first_collision is None:
                        first_collision = {
                            "kind": "world_obb",
                            "obstacle_index": ob_idx,
                            "t": round(pt["t"], 3),
                            "x": round(pt["x"], 4),
                            "y": round(pt["y"], 4),
                            "z": round(pt["z"], 4),
                            "penetration_m": round(pen, 4),
                        }

    return {
        "envelope_checked": True,
        "envelope_collision_count": len(collision_frames),
        "min_envelope_clearance_m": round(min_clearance_m, 4) if math.isfinite(min_clearance_m) else None,
        "max_envelope_penetration_m": round(max_penetration_m, 4),
        "nearest_obstacle": nearest_obstacle,
        "first_envelope_collision": first_collision,
    }


def _audit_kinodynamics(
    dedup_records: list[dict],
    *,
    max_speed_limit_mps: float | None = None,
    max_accel_mps2: float | None = None,
    max_jerk_mps3: float | None = None,
    max_yaw_rate_degps: float | None = None,
    min_window_s: float = 0.10,
) -> tuple[dict, list[str]]:
    """Compute windowed velocity, acceleration, jerk, and yaw rate to catch non-physical pose jumps."""
    warnings: list[str] = []
    vel_points: list[tuple[float, float, float, float]] = []
    yaw_rates: list[float] = []

    j = 1
    n = len(dedup_records)
    for i in range(n - 1):
        if j <= i:
            j = i + 1
        while j + 1 < n and (dedup_records[j]["t"] - dedup_records[i]["t"]) < min_window_s:
            j += 1
        dt = dedup_records[j]["t"] - dedup_records[i]["t"]
        if dt < 0.02:
            continue
        p0, p1 = dedup_records[i], dedup_records[j]
        tm = 0.5 * (p0["t"] + p1["t"])
        vx = (p1["x"] - p0["x"]) / dt
        vy = (p1["y"] - p0["y"]) / dt
        vz = (p1["z"] - p0["z"]) / dt
        vel_points.append((tm, vx, vy, vz))
        if p0["yaw_deg"] is not None and p1["yaw_deg"] is not None:
            dyaw = abs(wrap_deg(p1["yaw_deg"] - p0["yaw_deg"]))
            yaw_rates.append(dyaw / dt)

    peak_speed = max((math.sqrt(vx * vx + vy * vy + vz * vz) for _, vx, vy, vz in vel_points), default=0.0)
    acc_points: list[tuple[float, float, float, float]] = []
    m = len(vel_points)
    k = 1
    for i in range(m - 1):
        if k <= i:
            k = i + 1
        while k + 1 < m and (vel_points[k][0] - vel_points[i][0]) < min_window_s:
            k += 1
        dt = vel_points[k][0] - vel_points[i][0]
        if dt < 0.02:
            continue
        t0, vx0, vy0, vz0 = vel_points[i]
        t1, vx1, vy1, vz1 = vel_points[k]
        acc_points.append((0.5 * (t0 + t1), (vx1 - vx0) / dt, (vy1 - vy0) / dt, (vz1 - vz0) / dt))

    peak_accel = max((math.sqrt(ax * ax + ay * ay + az * az) for _, ax, ay, az in acc_points), default=0.0)

    jerks: list[float] = []
    q = 1
    na = len(acc_points)
    for i in range(na - 1):
        if q <= i:
            q = i + 1
        while q + 1 < na and (acc_points[q][0] - acc_points[i][0]) < min_window_s:
            q += 1
        dt = acc_points[q][0] - acc_points[i][0]
        if dt < 0.02:
            continue
        _, ax0, ay0, az0 = acc_points[i]
        _, ax1, ay1, az1 = acc_points[q]
        jx, jy, jz = (ax1 - ax0) / dt, (ay1 - ay0) / dt, (az1 - az0) / dt
        jerks.append(math.sqrt(jx * jx + jy * jy + jz * jz))

    peak_jerk = max(jerks, default=0.0)
    peak_yaw_rate = max(yaw_rates, default=0.0)

    if max_speed_limit_mps is not None and peak_speed > max_speed_limit_mps:
        warnings.append(
            f"kinodynamic_speed_exceeded: peak_speed_mps ({peak_speed:.3f}) > limit ({max_speed_limit_mps:.3f})"
        )
    if max_accel_mps2 is not None and peak_accel > max_accel_mps2:
        warnings.append(
            f"kinodynamic_accel_exceeded: peak_accel_mps2 ({peak_accel:.3f}) > limit ({max_accel_mps2:.3f}) — smooth velocity/pose transitions instead of step jumps"
        )
    if max_jerk_mps3 is not None and peak_jerk > max_jerk_mps3:
        warnings.append(
            f"kinodynamic_jerk_exceeded: peak_jerk_mps3 ({peak_jerk:.3f}) > limit ({max_jerk_mps3:.3f}) — apply continuous ease-in-out acceleration profile"
        )
    if max_yaw_rate_degps is not None and peak_yaw_rate > max_yaw_rate_degps:
        warnings.append(
            f"kinodynamic_yaw_rate_exceeded: peak_yaw_rate_degps ({peak_yaw_rate:.2f}) > limit ({max_yaw_rate_degps:.2f}) — interpolate yaw smoothly instead of snapping heading"
        )

    info = {
        "kinodynamic_checked": any(
            v is not None for v in (max_speed_limit_mps, max_accel_mps2, max_jerk_mps3, max_yaw_rate_degps)
        ),
        "peak_window_speed_mps": round(peak_speed, 4),
        "peak_accel_mps2": round(peak_accel, 4),
        "peak_jerk_mps3": round(peak_jerk, 4),
        "peak_yaw_rate_degps": round(peak_yaw_rate, 2),
    }
    return info, warnings


def _audit_phase_rules(raw_records: list[dict], rules: list[str]) -> tuple[dict, list[str]]:
    """Audit temporal stage ordering (`order=a>b>c`) and per-stage invariants (`stage=align:min_dur_s=0.5,max_speed_mps=0.2`)."""
    warnings: list[str] = []
    by_stage: dict[str, list[dict]] = {}
    stage_sequence: list[str] = []
    for rec in raw_records:
        st = rec.get("stage")
        if st is None:
            continue
        by_stage.setdefault(st, []).append(rec)
        if not stage_sequence or stage_sequence[-1] != st:
            stage_sequence.append(st)

    checked_rules = 0
    for spec in rules:
        spec_s = spec.strip()
        if not spec_s:
            continue
        checked_rules += 1
        if spec_s.startswith("order="):
            expected = [s.strip() for s in spec_s[len("order="):].split(">") if s.strip()]
            if len(expected) < 2:
                raise ValueError(f"--phase-rule order= requires at least 2 '>' separated stages: {spec!r}")
            missing = [s for s in expected if s not in by_stage]
            if missing:
                warnings.append(f"phase_rule_missing_stage: expected stage(s) {missing} not present in {stage_sequence}")
                continue
            first_times = [by_stage[s][0]["t"] for s in expected]
            for idx in range(len(expected) - 1):
                if first_times[idx] > first_times[idx + 1]:
                    warnings.append(
                        f"phase_rule_order_violation: stage '{expected[idx]}' (t={first_times[idx]:.3f}s) occurred after '{expected[idx + 1]}' (t={first_times[idx + 1]:.3f}s)"
                    )
        elif spec_s.startswith("stage="):
            body = spec_s[len("stage="):]
            if ":" not in body:
                raise ValueError(f"--phase-rule stage= expects 'stage=<name>:k=v,...', got {spec!r}")
            st_name, kv_part = body.split(":", 1)
            st_name = st_name.strip()
            recs = by_stage.get(st_name)
            if not recs:
                warnings.append(f"phase_rule_missing_stage: stage '{st_name}' not found in trajectory")
                continue
            dur_s = max(0.0, recs[-1]["t"] - recs[0]["t"])
            st_speeds: list[float] = []
            for r in recs:
                if r.get("speed_mps") is not None:
                    st_speeds.append(float(r["speed_mps"]))
            for idx in range(1, len(recs)):
                dt = recs[idx]["t"] - recs[idx - 1]["t"]
                if dt > 1e-4:
                    dd = math.sqrt(
                        (recs[idx]["x"] - recs[idx - 1]["x"]) ** 2
                        + (recs[idx]["y"] - recs[idx - 1]["y"]) ** 2
                        + (recs[idx]["z"] - recs[idx - 1]["z"]) ** 2
                    )
                    st_speeds.append(dd / dt)
            max_spd = max(st_speeds, default=0.0)
            min_spd = min(st_speeds, default=0.0)
            p0 = recs[0]
            max_drift = max(
                math.sqrt((r["x"] - p0["x"]) ** 2 + (r["y"] - p0["y"]) ** 2 + (r["z"] - p0["z"]) ** 2)
                for r in recs
            )
            yaws = [r["yaw_deg"] for r in recs if r["yaw_deg"] is not None]
            yaw_span = max((abs(wrap_deg(y - yaws[0])) for y in yaws), default=0.0) if yaws else 0.0
            z_min_st = min(r["z"] for r in recs)
            z_max_st = max(r["z"] for r in recs)

            for item in kv_part.split(","):
                item = item.strip()
                if not item:
                    continue
                if "=" not in item:
                    raise ValueError(f"Invalid key=value in --phase-rule {spec!r}: {item!r}")
                k, v_str = [x.strip() for x in item.split("=", 1)]
                val = float(v_str)
                if k == "min_dur_s" and dur_s < val:
                    warnings.append(f"phase_rule_violation: stage '{st_name}' duration {dur_s:.3f}s < min_dur_s {val:.3f}s")
                elif k == "max_dur_s" and dur_s > val:
                    warnings.append(f"phase_rule_violation: stage '{st_name}' duration {dur_s:.3f}s > max_dur_s {val:.3f}s")
                elif k == "min_samples" and len(recs) < int(val):
                    warnings.append(f"phase_rule_violation: stage '{st_name}' samples {len(recs)} < min_samples {int(val)}")
                elif k == "max_speed_mps" and max_spd > val:
                    warnings.append(f"phase_rule_violation: stage '{st_name}' max_speed_mps {max_spd:.3f} > {val:.3f}")
                elif k == "min_speed_mps" and min_spd < val:
                    warnings.append(f"phase_rule_violation: stage '{st_name}' min_speed_mps {min_spd:.3f} < {val:.3f} (non-stop continuous motion required)")
                elif k == "max_drift_m" and max_drift > val:
                    warnings.append(f"phase_rule_violation: stage '{st_name}' max_drift_m {max_drift:.4f} > {val:.4f}")
                elif k == "max_yaw_span_deg" and yaw_span > val:
                    warnings.append(f"phase_rule_violation: stage '{st_name}' max_yaw_span_deg {yaw_span:.2f} > {val:.2f}")
                elif k == "min_z_m" and z_min_st < val:
                    warnings.append(f"phase_rule_violation: stage '{st_name}' min_z_m {z_min_st:.4f} < {val:.4f}")
                elif k == "max_z_m" and z_max_st > val:
                    warnings.append(f"phase_rule_violation: stage '{st_name}' max_z_m {z_max_st:.4f} > {val:.4f}")
                elif k not in {"min_dur_s", "max_dur_s", "min_samples", "max_speed_mps", "min_speed_mps", "max_drift_m", "max_yaw_span_deg", "min_z_m", "max_z_m"}:
                    raise ValueError(f"Unknown --phase-rule constraint key {k!r} in {spec!r}")
        else:
            raise ValueError(f"--phase-rule must start with 'order=' or 'stage=', got {spec!r}")

    return {
        "phase_rules_checked": checked_rules,
        "stages_observed": stage_sequence,
    }, warnings


def analyze_samples(
    samples: list,
    *,
    expect_3d_z: bool = False,
    max_idle_drift_m: float = 0.030,
    max_post_drift_m: float = 0.030,
    max_terminal_speed_mps: float = 0.040,
    max_tilt_peak_deg: float | None = None,
    max_tilt_end_deg: float = 1.6,
    max_cross_track_m: float = 0.080,
    max_yaw_excursion_deg: float = 5.0,
    straight_line_check: bool = True,
    min_samples: int = 5,
    min_displacement_m: float = 0.0,
    min_path_length_m: float = 0.0,
    max_reverse_drift_m: float | None = None,
    max_step_jump_m: float = 2.0,
    max_end_speed_mps: float = -1.0,
    body_extents: tuple[float, ...] | None = None,
    obstacle_corridors: list[tuple[float, ...]] | None = None,
    obstacle_aabbs: list[tuple[float, ...]] | None = None,
    obstacle_obbs: list[tuple[float, ...]] | None = None,
    kinodynamic_preset: str | None = None,
    max_speed_limit_mps: float | None = None,
    max_accel_mps2: float | None = None,
    max_jerk_mps3: float | None = None,
    max_yaw_rate_degps: float | None = None,
    phase_rules: list[str] | None = None,
) -> dict:
    warnings: list[str] = []
    raw_records = _normalize_records(samples)
    raw_count = len(raw_records)
    if raw_count < min_samples:
        msg = f"insufficient_samples: fewer than {min_samples} trajectory samples ({raw_count} < {min_samples}); check topic/source and QoS"
        return {
            "ok": False,
            "passed": False,
            "sample_count": raw_count,
            "raw_sample_count": raw_count,
            "warnings": [msg],
            "failures": [msg],
            "metrics": {},
        }

    has_phases = any(r.get("phase") in ("idle", "active", "post") for r in raw_records)
    dedup_records = _collapse_zoh_duplicates(raw_records)

    idle = [s for s in raw_records if s.get("phase") == "idle"]
    active_raw = [s for s in raw_records if s.get("phase") == "active"] or raw_records
    active_dedup = [s for s in dedup_records if s.get("phase") == "active"] or dedup_records
    post = [s for s in raw_records if s.get("phase") == "post"]

    z_vals = [float(s.get("z", 0.0)) for s in raw_records]
    z_span = max(z_vals) - min(z_vals)
    z_all_zero = all(abs(z) < 1e-6 for z in z_vals)
    if z_all_zero and expect_3d_z:
        warnings.append(
            "z_odom_flat_zero: odometry z is identically 0.0m (2D planar publisher); enable 3D odometry output if vertical posture/altitude is relevant"
        )

    idle_drift_m = 0.0
    idle_yaw_drift_deg = 0.0
    if len(idle) >= 2:
        idle_drift_m = math.hypot(idle[-1]["x"] - idle[0]["x"], idle[-1]["y"] - idle[0]["y"])
        if idle[-1]["yaw_deg"] is not None and idle[0]["yaw_deg"] is not None:
            idle_yaw_drift_deg = abs(wrap_deg(idle[-1]["yaw_deg"] - idle[0]["yaw_deg"]))
        if idle_drift_m > max_idle_drift_m or idle_yaw_drift_deg > 2.5:
            warnings.append(
                f"excessive_idle_drift: stationary robot drifted {idle_drift_m * 1000:.1f}mm / {idle_yaw_drift_deg:.2f}deg before task — inspect simulator physics <max_step_size>, contact stiffness, or zero-velocity hold"
            )

    # Path length, step jumps, and ZOH-deduplicated speed distribution
    t0, x0_all, y0_all, z0_all = dedup_records[0]["t"], dedup_records[0]["x"], dedup_records[0]["y"], dedup_records[0]["z"]
    t1, x1_all, y1_all, z1_all = dedup_records[-1]["t"], dedup_records[-1]["x"], dedup_records[-1]["y"], dedup_records[-1]["z"]
    duration_s = max(0.0, t1 - t0)
    net_3d_disp_m = math.sqrt((x1_all - x0_all) ** 2 + (y1_all - y0_all) ** 2 + (z1_all - z0_all) ** 2)

    path_len_m = 0.0
    max_step_m = 0.0
    speeds: list[float] = []
    for i in range(1, len(dedup_records)):
        p0, p1 = dedup_records[i - 1], dedup_records[i]
        step_d = math.sqrt((p1["x"] - p0["x"]) ** 2 + (p1["y"] - p0["y"]) ** 2 + (p1["z"] - p0["z"]) ** 2)
        path_len_m += step_d
        if step_d > max_step_m:
            max_step_m = step_d
        dt = p1["t"] - p0["t"]
        if dt > 1e-4:
            speeds.append(step_d / dt)

    active_speeds = [v for v in speeds if v > 0.02]
    p50_speed = statistics.median(active_speeds) if active_speeds else 0.0
    max_speed = max(speeds) if speeds else 0.0
    eff_hz = ((len(dedup_records) - 1) / duration_s) if duration_s > 1e-4 else 0.0

    # Reverse chatter along net travel axis (in active segment)
    ax0, ay0 = active_dedup[0]["x"], active_dedup[0]["y"]
    ax1, ay1 = active_dedup[-1]["x"], active_dedup[-1]["y"]
    dx_act, dy_act = ax1 - ax0, ay1 - ay0
    net_xy_m = math.hypot(dx_act, dy_act)
    reverse_drift_m = 0.0
    if net_xy_m >= 0.25:
        ux_r, uy_r = dx_act / net_xy_m, dy_act / net_xy_m
        min_proj = min((r["x"] - ax0) * ux_r + (r["y"] - ay0) * uy_r for r in active_dedup)
        reverse_drift_m = max(0.0, -min_proj)

    # Terminal speed over the last >=0.3s window of raw samples (robust to ZOH collapse)
    tail_cutoff = raw_records[-1]["t"] - 0.30
    tail_window = [r for r in raw_records if r["t"] >= tail_cutoff]
    if len(tail_window) < 2:
        tail_window = raw_records[-min(len(raw_records), 4):]
    tail_dt = tail_window[-1]["t"] - tail_window[0]["t"]
    tail_dist = sum(
        math.sqrt(
            (tail_window[i]["x"] - tail_window[i - 1]["x"]) ** 2
            + (tail_window[i]["y"] - tail_window[i - 1]["y"]) ** 2
            + (tail_window[i]["z"] - tail_window[i - 1]["z"]) ** 2
        )
        for i in range(1, len(tail_window))
    )
    end_speed_mps = (tail_dist / tail_dt) if tail_dt > 1e-4 else 0.0

    post_drift_m = 0.0
    raw_last_speed = raw_records[-1]["speed_mps"]
    terminal_speed_mps = float(raw_last_speed) if raw_last_speed is not None else end_speed_mps
    if len(post) >= 2:
        post_drift_m = math.hypot(post[-1]["x"] - post[0]["x"], post[-1]["y"] - post[0]["y"])
        p_spd = float(post[-1]["speed_mps"]) if post[-1]["speed_mps"] is not None else 0.0
        terminal_speed_mps = max(p_spd, post_drift_m / max(post[-1]["t"] - post[0]["t"], 1e-3))
        if post_drift_m > max_post_drift_m or terminal_speed_mps > max_terminal_speed_mps:
            warnings.append(
                f"unsettled_terminal_state: post-task drift {post_drift_m * 1000:.1f}mm (speed {terminal_speed_mps:.3f}m/s) — add closed-loop zero-velocity settle wait before final posture transition or task exit"
            )

    if path_len_m < min_path_length_m:
        warnings.append(
            f"path_length_m ({path_len_m:.4f}) < min_path_length_m ({min_path_length_m}): "
            "vehicle did not move or trajectory read a static anchor"
        )
    if net_3d_disp_m < min_displacement_m:
        warnings.append(f"net_displacement_m ({net_3d_disp_m:.4f}) < min_displacement_m ({min_displacement_m})")
    if max_reverse_drift_m is not None and reverse_drift_m > max_reverse_drift_m:
        warnings.append(
            f"reverse_drift_m ({reverse_drift_m:.4f}) > max_reverse_drift_m ({max_reverse_drift_m}): "
            "startup backward chatter detected"
        )
    if max_step_m > max_step_jump_m:
        warnings.append(f"max_step_jump_m ({max_step_m:.4f}) > max_step_jump_m ({max_step_jump_m})")
    if max_end_speed_mps >= 0.0 and end_speed_mps > max_end_speed_mps:
        warnings.append(f"end_speed_mps ({end_speed_mps:.4f}) > max_end_speed_mps ({max_end_speed_mps})")

    # 6-DOF attitude impulse & residual terminal tilt relative to idle baseline
    pitches = [float(s.get("pitch_deg", 0.0)) for s in raw_records]
    rolls = [float(s.get("roll_deg", 0.0)) for s in raw_records]
    base_pitch = statistics.mean(float(s.get("pitch_deg", 0.0)) for s in idle) if idle else 0.0
    base_roll = statistics.mean(float(s.get("roll_deg", 0.0)) for s in idle) if idle else 0.0
    pitch_peak_deg = max(pitches, key=abs)
    roll_peak_deg = max(rolls, key=abs)
    pitch_delta_peak_deg = max((p - base_pitch for p in pitches), key=abs)
    roll_delta_peak_deg = max((r - base_roll for r in rolls), key=abs)
    pitch_end_deg = pitches[-1]
    roll_end_deg = rolls[-1]
    pitch_delta_end_deg = pitch_end_deg - base_pitch
    roll_delta_end_deg = roll_end_deg - base_roll

    eff_max_tilt_peak_deg = (
        float(max_tilt_peak_deg)
        if max_tilt_peak_deg is not None
        else (28.0 if kinodynamic_preset == "uav" else 5.0)
    )
    if abs(pitch_delta_peak_deg) > eff_max_tilt_peak_deg or abs(roll_delta_peak_deg) > eff_max_tilt_peak_deg:
        warnings.append(
            f"attitude_impulse_peak: delta pitch={pitch_delta_peak_deg:+.2f}deg (raw {pitch_peak_deg:+.2f}deg), delta roll={roll_delta_peak_deg:+.2f}deg exceeded {eff_max_tilt_peak_deg:.1f}deg from idle baseline — ramp posture/actuator changes in small closed-loop increments instead of single-step jumps"
        )
    if abs(pitch_delta_end_deg) > max_tilt_end_deg or abs(roll_delta_end_deg) > max_tilt_end_deg:
        warnings.append(
            f"residual_terminal_tilt: final delta pitch={pitch_delta_end_deg:+.2f}deg (raw {pitch_end_deg:+.2f}deg), delta roll={roll_delta_end_deg:+.2f}deg exceeded {max_tilt_end_deg:.1f}deg from idle baseline — check posture restoration ramp and contact equilibrium"
        )

    # High-frequency second-difference chatter RMS (in mm)
    hf_jitter_vals: list[float] = []
    for i in range(1, len(active_raw) - 1):
        dt1 = active_raw[i]["t"] - active_raw[i - 1]["t"]
        dt2 = active_raw[i + 1]["t"] - active_raw[i]["t"]
        if 0.005 <= dt1 <= 0.15 and 0.005 <= dt2 <= 0.15:
            ddx = active_raw[i + 1]["x"] - 2.0 * active_raw[i]["x"] + active_raw[i - 1]["x"]
            ddy = active_raw[i + 1]["y"] - 2.0 * active_raw[i]["y"] + active_raw[i - 1]["y"]
            ddz = active_raw[i + 1]["z"] - 2.0 * active_raw[i]["z"] + active_raw[i - 1]["z"]
            hf_jitter_vals.append(math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz) * 1000.0)
    hf_jitter_rms_mm = math.sqrt(statistics.mean(v * v for v in hf_jitter_vals)) if hf_jitter_vals else 0.0

    # Straight-line cross-track & yaw excursion
    yaw0_deg = active_raw[0]["yaw_deg"]
    yaw_excursion_deg = 0.0
    if yaw0_deg is not None and all(s["yaw_deg"] is not None for s in active_raw):
        yaw_excursion_deg = max(abs(wrap_deg(s["yaw_deg"] - yaw0_deg)) for s in active_raw)

    cross_track_max_m = 0.0
    if net_xy_m > 0.15:
        ux_c, uy_c = dx_act / net_xy_m, dy_act / net_xy_m
        for s in active_raw:
            dx, dy = s["x"] - ax0, s["y"] - ay0
            perp = abs(dx * (-uy_c) + dy * ux_c)
            if perp > cross_track_max_m:
                cross_track_max_m = perp

    if straight_line_check and net_xy_m > 0.25:
        if cross_track_max_m > max_cross_track_m or yaw_excursion_deg > max_yaw_excursion_deg:
            warnings.append(
                f"lateral_swerve_or_heading_drift: cross_track_max={cross_track_max_m * 1000:.1f}mm, yaw_excursion={yaw_excursion_deg:.2f}deg — for straight-ahead motion, lock initial heading yaw0 with closed-loop linear control instead of curvature steering"
            )

    # Optional 3D full-envelope vs obstacle non-intersection check
    envelope_info: dict = {}
    corridors = obstacle_corridors or []
    aabbs = obstacle_aabbs or []
    obbs = obstacle_obbs or []
    if corridors or aabbs or obbs:
        ext = body_extents if body_extents is not None else (0.0, 0.0, 0.0, 0.0)
        envelope_info = _audit_3d_envelope(dedup_records, ext, corridors, aabbs, obbs)
        if envelope_info["envelope_collision_count"] > 0:
            fc = envelope_info["first_envelope_collision"]
            warnings.append(
                f"envelope_obstacle_overlap: 3D vehicle envelope overlapped obstacle ({envelope_info['envelope_collision_count']} colliding segment(s), "
                f"max_penetration_m={envelope_info['max_envelope_penetration_m']:.4f}, first={fc})"
            )

    # Optional kinodynamic feasibility envelope check (presets + explicit overrides)
    preset_cfg = KINODYNAMIC_PRESETS[kinodynamic_preset] if kinodynamic_preset else {}
    eff_max_spd = max_speed_limit_mps if max_speed_limit_mps is not None else preset_cfg.get("max_speed_mps")
    eff_max_acc = max_accel_mps2 if max_accel_mps2 is not None else preset_cfg.get("max_accel_mps2")
    eff_max_jrk = max_jerk_mps3 if max_jerk_mps3 is not None else preset_cfg.get("max_jerk_mps3")
    eff_max_yawr = max_yaw_rate_degps if max_yaw_rate_degps is not None else preset_cfg.get("max_yaw_rate_degps")
    kino_info, kino_warnings = _audit_kinodynamics(
        dedup_records,
        max_speed_limit_mps=eff_max_spd,
        max_accel_mps2=eff_max_acc,
        max_jerk_mps3=eff_max_jrk,
        max_yaw_rate_degps=eff_max_yawr,
    )
    warnings.extend(kino_warnings)

    # Optional declarative temporal stage/phase ordering and invariant rules
    phase_info: dict = {}
    if phase_rules:
        phase_info, phase_warnings = _audit_phase_rules(raw_records, phase_rules)
        warnings.extend(phase_warnings)

    reported_sample_count = raw_count if has_phases else len(dedup_records)
    metrics = {
        "sim_span_s": round(raw_records[-1]["t"] - raw_records[0]["t"], 3),
        "net_xy_displacement_m": round(net_xy_m, 4),
        "net_displacement_m": round(net_3d_disp_m, 4),
        "path_length_m": round(path_len_m, 4),
        "reverse_drift_m": round(reverse_drift_m, 4),
        "max_step_jump_m": round(max_step_m, 4),
        "speed_p50_mps": round(p50_speed, 4),
        "speed_max_mps": round(max_speed, 4),
        "effective_hz": round(eff_hz, 2),
        "start_xyz_m": [round(active_raw[0]["x"], 4), round(active_raw[0]["y"], 4), round(active_raw[0]["z"], 4)],
        "end_xyz_m": [round(raw_records[-1]["x"], 4), round(raw_records[-1]["y"], 4), round(raw_records[-1]["z"], 4)],
        "z_min_m": round(min(z_vals), 4),
        "z_max_m": round(max(z_vals), 4),
        "z_span_m": round(z_span, 4),
        "z_all_zero": z_all_zero,
        "idle_drift_mm": round(idle_drift_m * 1000.0, 2),
        "post_drift_mm": round(post_drift_m * 1000.0, 2),
        "terminal_speed_mps": round(terminal_speed_mps, 4),
        "cross_track_max_mm": round(cross_track_max_m * 1000.0, 2),
        "yaw_excursion_deg": round(yaw_excursion_deg, 2),
        "pitch_peak_deg": round(pitch_peak_deg, 2),
        "pitch_end_deg": round(pitch_end_deg, 2),
        "roll_peak_deg": round(roll_peak_deg, 2),
        "roll_end_deg": round(roll_end_deg, 2),
        "hf_jitter_rms_mm": round(hf_jitter_rms_mm, 3),
        **kino_info,
        **phase_info,
        **envelope_info,
    }
    ok = len(warnings) == 0
    result = {
        "ok": ok,
        "passed": ok,
        "sample_count": reported_sample_count,
        "raw_sample_count": raw_count,
        "duration_s": round(duration_s, 3),
        "effective_hz": round(eff_hz, 2),
        "start_xyz": [round(x0_all, 4), round(y0_all, 4), round(z0_all, 4)],
        "end_xyz": [round(x1_all, 4), round(y1_all, 4), round(z1_all, 4)],
        "net_displacement_m": round(net_3d_disp_m, 4),
        "path_length_m": round(path_len_m, 4),
        "reverse_drift_m": round(reverse_drift_m, 4),
        "max_step_jump_m": round(max_step_m, 4),
        "speed_p50_mps": round(p50_speed, 4),
        "speed_max_mps": round(max_speed, 4),
        "end_speed_mps": round(end_speed_mps, 4),
        "warnings": warnings,
        "failures": warnings,
        "metrics": metrics,
    }
    result.update(envelope_info)
    return result


def audit_trajectory(
    samples: list,
    min_samples: int = 5,
    min_displacement_m: float = 0.0,
    min_path_length_m: float = 0.05,
    max_reverse_drift_m: float = 0.08,
    max_step_jump_m: float = 2.0,
    max_end_speed_mps: float = -1.0,
    body_extents: tuple[float, ...] | None = None,
    obstacle_corridors: list[tuple[float, ...]] | None = None,
    obstacle_aabbs: list[tuple[float, ...]] | None = None,
    obstacle_obbs: list[tuple[float, ...]] | None = None,
    straight_line_check: bool = False,
    kinodynamic_preset: str | None = None,
    phase_rules: list[str] | None = None,
) -> dict:
    return analyze_samples(
        samples,
        straight_line_check=straight_line_check,
        min_samples=min_samples,
        min_displacement_m=min_displacement_m,
        min_path_length_m=min_path_length_m,
        max_reverse_drift_m=max_reverse_drift_m,
        max_step_jump_m=max_step_jump_m,
        max_end_speed_mps=max_end_speed_mps,
        body_extents=body_extents,
        obstacle_corridors=obstacle_corridors,
        obstacle_aabbs=obstacle_aabbs,
        obstacle_obbs=obstacle_obbs,
        kinodynamic_preset=kinodynamic_preset,
        phase_rules=phase_rules,
    )


def load_records(path: Path) -> list[dict]:
    records = []
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line:
            continue
        item = _extract_record(json.loads(line))
        if item is not None:
            records.append(item)
    return records


def load_samples(path: Path) -> list[tuple[float, float, float, float]]:
    return [(r["t"], r["x"], r["y"], r["z"]) for r in load_records(path)]


def run_live_ros_audit(args: argparse.Namespace) -> tuple[list[dict], int]:
    import rclpy
    from rclpy.node import Node
    from rclpy.qos import qos_profile_sensor_data
    from nav_msgs.msg import Odometry

    rclpy.init()
    node = Node("loom_motion_auditor")
    samples: list[dict] = []
    phase = "idle"
    t_origin: float | None = None

    def on_odom(msg: Odometry) -> None:
        nonlocal t_origin
        stamp = msg.header.stamp.sec + msg.header.stamp.nanosec * 1e-9
        if stamp <= 0.0:
            stamp = time.monotonic()
        if t_origin is None:
            t_origin = stamp
        p = msg.pose.pose.position
        q = msg.pose.pose.orientation
        v = msg.twist.twist.linear
        roll, pitch, yaw = quat_to_rpy_deg(q.x, q.y, q.z, q.w)
        speed = math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z)
        samples.append({
            "t": round(stamp - t_origin, 4),
            "phase": phase,
            "x": round(p.x, 5),
            "y": round(p.y, 5),
            "z": round(p.z, 5),
            "roll_deg": round(roll, 3),
            "pitch_deg": round(pitch, 3),
            "yaw_deg": round(yaw, 3),
            "speed_mps": round(speed, 4),
        })

    node.create_subscription(Odometry, args.odom_topic, on_odom, qos_profile_sensor_data)

    wait_deadline = time.monotonic() + args.topic_timeout_sec
    while time.monotonic() < wait_deadline and not samples:
        rclpy.spin_once(node, timeout_sec=0.05)
    if not samples:
        rclpy.shutdown()
        return [], 3

    idle_end = time.monotonic() + args.idle_sec
    while time.monotonic() < idle_end:
        rclpy.spin_once(node, timeout_sec=0.02)

    cmd_rc = 0
    if args.cmd:
        phase = "active"
        proc = subprocess.Popen(["bash", "-c", args.cmd])
        start_cmd = time.monotonic()
        while proc.poll() is None:
            if time.monotonic() - start_cmd > args.cmd_timeout_sec:
                proc.terminate()
                time.sleep(1.0)
                proc.kill()
                cmd_rc = 124
                break
            rclpy.spin_once(node, timeout_sec=0.02)
        if cmd_rc == 0:
            cmd_rc = proc.returncode or 0

    phase = "post"
    post_end = time.monotonic() + args.post_sec
    while time.monotonic() < post_end:
        rclpy.spin_once(node, timeout_sec=0.02)

    rclpy.shutdown()
    return samples, cmd_rc


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Cross-platform 6-DOF motion quality, smoothness & 3D envelope clearance auditor"
    )
    parser.add_argument("trajectory", nargs="?", type=Path, help="Optional positional path to trajectory JSONL file")
    parser.add_argument("--odom-topic", help="ROS 2 nav_msgs/msg/Odometry ground-truth topic")
    parser.add_argument("--cmd", help="Shell command that triggers and waits for the task under test")
    parser.add_argument("--trace", type=Path, help="Existing JSONL trace file for offline analysis")
    parser.add_argument("--out", help="Optional path to save recorded JSONL samples")
    parser.add_argument("--idle-sec", type=float, default=2.5, help="Pre-task stationary observation seconds")
    parser.add_argument("--post-sec", type=float, default=2.0, help="Post-task settle observation seconds")
    parser.add_argument("--topic-timeout-sec", type=float, default=15.0)
    parser.add_argument("--cmd-timeout-sec", type=float, default=120.0)
    parser.add_argument("--expect-3d-z", action="store_true", help="Flag warning if odometry z is identically 0.0")
    parser.add_argument("--curved-path", action="store_true", help="Disable straight-line cross-track/yaw warning")
    parser.add_argument("--straight-line", action="store_true", help="Enable straight-line cross-track/yaw check in positional trajectory mode")
    parser.add_argument("--max-idle-drift-m", type=float, default=0.030)
    parser.add_argument("--max-post-drift-m", type=float, default=0.030)
    parser.add_argument("--max-tilt-peak-deg", type=float, default=None)
    parser.add_argument("--max-tilt-end-deg", type=float, default=1.6)
    parser.add_argument("--min-samples", type=int, default=5)
    parser.add_argument("--min-displacement-m", type=float, default=0.0)
    parser.add_argument("--min-path-length-m", type=float, default=None)
    parser.add_argument("--max-reverse-drift-m", type=float, default=None)
    parser.add_argument("--max-step-jump-m", type=float, default=2.0)
    parser.add_argument("--max-end-speed-mps", type=float, default=-1.0)
    parser.add_argument(
        "--body-extents",
        type=str,
        default=None,
        help="Vehicle 3D extents relative to reference point: front_m,rear_m,half_width_m,top_offset_m[,bottom_offset_m]",
    )
    parser.add_argument(
        "--obstacle-corridor",
        action="append",
        default=[],
        help="Obstacle 3D box in path frame: s_min,s_max,d_min,d_max,h_min,h_max (repeatable)",
    )
    parser.add_argument(
        "--obstacle-aabb",
        action="append",
        default=[],
        help="Obstacle 3D AABB in world frame: xmin,xmax,ymin,ymax,zmin,zmax (repeatable)",
    )
    parser.add_argument(
        "--obstacle-obb",
        action="append",
        default=[],
        help="Obstacle 3D OBB in world frame: cx,cy,cz,sx,sy,sz,yaw_deg[,pitch_deg,roll_deg] (sx,sy,sz full lengths; yaw_deg CCW around +Z; repeatable)",
    )
    parser.add_argument(
        "--kinodynamic-preset",
        choices=sorted(KINODYNAMIC_PRESETS.keys()),
        default=None,
        help="Vehicle kinodynamic feasibility envelope preset (uav|car|boat|dog)",
    )
    parser.add_argument("--max-speed-limit-mps", type=float, default=None)
    parser.add_argument("--max-accel-mps2", type=float, default=None)
    parser.add_argument("--max-jerk-mps3", type=float, default=None)
    parser.add_argument("--max-yaw-rate-degps", type=float, default=None)
    parser.add_argument(
        "--phase-rule",
        action="append",
        default=[],
        help="Temporal stage rule: 'order=a>b>c' or 'stage=<name>:min_dur_s=...,max_speed_mps=...,max_drift_m=...,max_yaw_span_deg=...' (repeatable)",
    )
    parser.add_argument("--strict", action="store_true", help="Exit with code 2 when motion quality warnings exist")
    args = parser.parse_args()

    positional_mode = args.trajectory is not None and args.trace is None and not args.odom_topic
    trace_path = args.trace or args.trajectory
    if trace_path is None and not args.odom_topic:
        parser.error("Provide a trajectory JSONL path (positional or --trace) or --odom-topic (live ROS 2)")

    try:
        extents = _parse_csv_floats(args.body_extents, (4, 5), "--body-extents") if args.body_extents else None
        corridors = [_parse_csv_floats(c, (6,), "--obstacle-corridor") for c in args.obstacle_corridor]
        aabbs = [_parse_csv_floats(b, (6,), "--obstacle-aabb") for b in args.obstacle_aabb]
        obbs = [_parse_csv_floats(o, (7, 8, 9), "--obstacle-obb") for o in args.obstacle_obb]
    except ValueError as exc:
        msg = str(exc)
        print(json.dumps({"ok": False, "passed": False, "warnings": [msg], "failures": [msg]}))
        return 2

    cmd_rc = 0
    if trace_path is not None:
        if not trace_path.is_file():
            msg = f"file not found: {trace_path}"
            print(json.dumps({"ok": False, "passed": False, "warnings": [msg], "failures": [msg]}))
            return 2
        raw_lines = trace_path.read_text(encoding="utf-8").splitlines()
        samples = [json.loads(line) for line in raw_lines if line.strip()]
    else:
        samples, cmd_rc = run_live_ros_audit(args)
        if args.out and samples:
            out_path = Path(args.out)
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(
                "".join(json.dumps(s, ensure_ascii=False) + "\n" for s in samples),
                encoding="utf-8",
            )

    min_path_len = args.min_path_length_m if args.min_path_length_m is not None else (0.05 if positional_mode else 0.0)
    max_rev_drift = args.max_reverse_drift_m if args.max_reverse_drift_m is not None else (0.08 if positional_mode else None)
    straight_check = args.straight_line if positional_mode else (not args.curved_path)

    try:
        report = analyze_samples(
            samples,
            expect_3d_z=args.expect_3d_z,
            max_idle_drift_m=args.max_idle_drift_m,
            max_post_drift_m=args.max_post_drift_m,
            max_tilt_peak_deg=args.max_tilt_peak_deg,
            max_tilt_end_deg=args.max_tilt_end_deg,
            straight_line_check=straight_check,
            min_samples=args.min_samples,
            min_displacement_m=args.min_displacement_m,
            min_path_length_m=min_path_len,
            max_reverse_drift_m=max_rev_drift,
            max_step_jump_m=args.max_step_jump_m,
            max_end_speed_mps=args.max_end_speed_mps,
            body_extents=extents,
            obstacle_corridors=corridors,
            obstacle_aabbs=aabbs,
            obstacle_obbs=obbs,
            kinodynamic_preset=args.kinodynamic_preset,
            max_speed_limit_mps=args.max_speed_limit_mps,
            max_accel_mps2=args.max_accel_mps2,
            max_jerk_mps3=args.max_jerk_mps3,
            max_yaw_rate_degps=args.max_yaw_rate_degps,
            phase_rules=args.phase_rule,
        )
    except ValueError as exc:
        msg = str(exc)
        print(json.dumps({"ok": False, "passed": False, "warnings": [msg], "failures": [msg]}))
        return 2
    report["cmd_exit_code"] = cmd_rc
    if cmd_rc != 0:
        report["ok"] = False
        report["passed"] = False
        report["warnings"].insert(0, f"task_command_failed: --cmd exited with status {cmd_rc}")

    print(json.dumps(report, ensure_ascii=False, indent=2 if not positional_mode else None))
    if cmd_rc != 0:
        return cmd_rc
    if args.strict and not report["ok"]:
        return 2
    if positional_mode and not report["passed"]:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
