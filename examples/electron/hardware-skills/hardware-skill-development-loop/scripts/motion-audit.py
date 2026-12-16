#!/usr/bin/env python3
"""Platform-agnostic trajectory ground-truth, smoothness & 3D envelope clearance auditor.

Reads a JSONL trajectory file (each line containing timestamp `t`/`time`/`timestamp`
and coordinates `x`, `y`[, `z`], plus optional `yaw`/`yaw_rad`, `progress_m`/`s`,
`lateral_m`/`d`, `body_height_m`/`height_m`) and checks for:
  1. Static-anchor / zero-motion illusion (net displacement & total path length)
  2. Startup reverse chatter / backward drift along initial->final travel vector
  3. Step-to-step teleport jumps or severe velocity spikes / stalls
  4. Clean terminal settle speed (optional `--max-end-speed-mps`)
  5. Optional 3D vehicle bounding-box vs obstacle non-intersection (`--body-extents`
     with `--obstacle-corridor` and/or `--obstacle-aabb`), catching nose/roof/tail
     clipping even in simulators where dynamic obstacles lack rigid-body colliders.
"""

import argparse
import json
import math
import statistics
import sys
from pathlib import Path


def _extract_record(obj: dict):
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

    raw_yaw = obj.get("yaw_rad", obj.get("yaw"))
    yaw = float(raw_yaw) if raw_yaw is not None else None
    raw_s = obj.get("progress_m", obj.get("s"))
    s_val = float(raw_s) if raw_s is not None else None
    raw_d = obj.get("lateral_m", obj.get("d"))
    d_val = float(raw_d) if raw_d is not None else None
    raw_h = obj.get("body_height_m", obj.get("height_m"))
    h_val = float(raw_h) if raw_h is not None else None

    return {
        "t": float(t),
        "x": float(src["x"]),
        "y": float(src["y"]),
        "z": float(src.get("z", obj.get("z", 0.0))),
        "yaw": yaw,
        "s": s_val,
        "d": d_val,
        "h": h_val,
    }


def _extract_sample(obj: dict):
    rec = _extract_record(obj)
    if rec is None:
        return None
    return (rec["t"], rec["x"], rec["y"], rec["z"])


def _normalize_records(samples: list) -> list:
    out = []
    for item in samples:
        if isinstance(item, dict):
            out.append(item)
        else:
            out.append(
                {
                    "t": float(item[0]),
                    "x": float(item[1]),
                    "y": float(item[2]),
                    "z": float(item[3]),
                    "yaw": None,
                    "s": None,
                    "d": None,
                    "h": None,
                }
            )
    return out


def _collapse_zoh_duplicates(samples: list, stationary_hold_s: float = 0.45) -> list:
    """Collapse Zero-Order-Hold cached duplicate poses when polling faster than simulator publish rate."""
    if len(samples) <= 2:
        return list(samples)
    is_dict = isinstance(samples[0], dict)

    def xyz_t(s):
        if is_dict:
            return s["t"], s["x"], s["y"], s["z"], s.get("h")
        return s[0], s[1], s[2], s[3], None

    dedup = [samples[0]]
    for i in range(1, len(samples)):
        cur = samples[i]
        prev_keep = dedup[-1]
        ct, cx, cy, cz, ch = xyz_t(cur)
        pt, px, py, pz, ph = xyz_t(prev_keep)
        same_pose = (
            abs(cx - px) <= 1e-9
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


def _parse_csv_floats(spec: str, expected_lens: tuple, flag_name: str) -> tuple:
    parts = [p.strip() for p in spec.split(",") if p.strip()]
    if len(parts) not in expected_lens:
        raise ValueError(f"{flag_name} expects {expected_lens} comma-separated numbers, got {spec!r}")
    vals = tuple(float(p) for p in parts)
    if not all(math.isfinite(v) for v in vals):
        raise ValueError(f"{flag_name} contains non-finite number: {spec!r}")
    return vals


def _box_gap_or_penetration(a_min: tuple, a_max: tuple, b_min: tuple, b_max: tuple) -> tuple:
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


def _audit_3d_envelope(records: list, body_extents: tuple, corridors: list, world_aabbs: list) -> dict:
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
        return {"t": rec["t"], "x": rec["x"], "y": rec["y"], "z": rec["z"], "s": s, "d": d, "h": h, "yaw": yaw}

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

    # Sub-step interpolate between consecutive frames so discrete packets cannot tunnel past obstacle edges
    eval_points = []
    sub_steps = 8
    for i, cur in enumerate(enriched):
        if i == 0:
            eval_points.append((0, cur))
            continue
        prev = enriched[i - 1]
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
            }
            eval_points.append((i, pt))

    collision_frames = set()
    min_clearance_m = float("inf")
    max_penetration_m = 0.0
    first_collision = None

    corners_local = (
        (front_m, half_w_m),
        (front_m, -half_w_m),
        (-rear_m, half_w_m),
        (-rear_m, -half_w_m),
    )

    for frame_idx, pt in eval_points:
        # 1) Corridor checks in path-aligned (s, d, h)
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

        # 2) World-frame AABB checks in (x, y, z)
        if world_aabbs:
            cw, sw = math.cos(pt["yaw"]), math.sin(pt["yaw"])
            dx_vals = [cx * cw - cy * sw for cx, cy in corners_local]
            dy_vals = [cx * sw + cy * cw for cx, cy in corners_local]
            z_ref = pt["z"]
            z_min_v = (z_ref - (pt["h"] if bottom_off_m is None else bottom_off_m))
            z_max_v = z_ref + top_off_m
            veh_min_w = (pt["x"] + min(dx_vals), pt["y"] + min(dy_vals), z_min_v)
            veh_max_w = (pt["x"] + max(dx_vals), pt["y"] + max(dy_vals), z_max_v)
            for ob_idx, ob in enumerate(world_aabbs):
                ob_min_w = (ob[0], ob[2], ob[4])
                ob_max_w = (ob[1], ob[3], ob[5])
                hit, clr, pen = _box_gap_or_penetration(veh_min_w, veh_max_w, ob_min_w, ob_max_w)
                if clr < min_clearance_m:
                    min_clearance_m = clr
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

    return {
        "envelope_checked": True,
        "envelope_collision_count": len(collision_frames),
        "min_envelope_clearance_m": round(min_clearance_m, 4) if math.isfinite(min_clearance_m) else None,
        "max_envelope_penetration_m": round(max_penetration_m, 4),
        "first_envelope_collision": first_collision,
    }


def audit_trajectory(
    samples: list,
    min_samples: int = 5,
    min_displacement_m: float = 0.0,
    min_path_length_m: float = 0.05,
    max_reverse_drift_m: float = 0.08,
    max_step_jump_m: float = 2.0,
    max_end_speed_mps: float = -1.0,
    body_extents: tuple = None,
    obstacle_corridors: list = None,
    obstacle_aabbs: list = None,
) -> dict:
    failures = []
    raw_records = _normalize_records(samples)
    raw_count = len(raw_records)
    if raw_count < min_samples:
        return {
            "passed": False,
            "sample_count": raw_count,
            "raw_sample_count": raw_count,
            "failures": [f"insufficient trajectory samples ({raw_count} < {min_samples})"],
        }

    records = _collapse_zoh_duplicates(raw_records)

    t0, x0, y0, z0 = records[0]["t"], records[0]["x"], records[0]["y"], records[0]["z"]
    t1, x1, y1, z1 = records[-1]["t"], records[-1]["x"], records[-1]["y"], records[-1]["z"]
    duration_s = max(0.0, t1 - t0)
    dx_total, dy_total, dz_total = x1 - x0, y1 - y0, z1 - z0
    net_disp_m = math.sqrt(dx_total ** 2 + dy_total ** 2 + dz_total ** 2)

    path_len_m = 0.0
    max_step_m = 0.0
    speeds = []
    for i in range(1, len(records)):
        p0, p1 = records[i - 1], records[i]
        step_d = math.sqrt((p1["x"] - p0["x"]) ** 2 + (p1["y"] - p0["y"]) ** 2 + (p1["z"] - p0["z"]) ** 2)
        path_len_m += step_d
        if step_d > max_step_m:
            max_step_m = step_d
        dt = p1["t"] - p0["t"]
        if dt > 1e-4:
            speeds.append(step_d / dt)

    # Reverse chatter along net travel axis (when net horizontal displacement >= 0.25m)
    reverse_drift_m = 0.0
    horiz_norm = math.hypot(dx_total, dy_total)
    if horiz_norm >= 0.25:
        ux, uy = dx_total / horiz_norm, dy_total / horiz_norm
        min_proj = min((r["x"] - x0) * ux + (r["y"] - y0) * uy for r in records)
        reverse_drift_m = max(0.0, -min_proj)

    # Compute terminal speed over the last >=0.3s window of raw samples (robust to ZOH collapse)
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

    active_speeds = [v for v in speeds if v > 0.02]
    p50_speed = statistics.median(active_speeds) if active_speeds else 0.0
    max_speed = max(speeds) if speeds else 0.0
    eff_hz = ((len(records) - 1) / duration_s) if duration_s > 1e-4 else 0.0

    if path_len_m < min_path_length_m:
        failures.append(
            f"path_length_m ({path_len_m:.4f}) < min_path_length_m ({min_path_length_m}): "
            "vehicle did not move or trajectory read a static anchor"
        )
    if net_disp_m < min_displacement_m:
        failures.append(f"net_displacement_m ({net_disp_m:.4f}) < min_displacement_m ({min_displacement_m})")
    if reverse_drift_m > max_reverse_drift_m:
        failures.append(
            f"reverse_drift_m ({reverse_drift_m:.4f}) > max_reverse_drift_m ({max_reverse_drift_m}): "
            "startup backward chatter detected"
        )
    if max_step_m > max_step_jump_m:
        failures.append(f"max_step_jump_m ({max_step_m:.4f}) > max_step_jump_m ({max_step_jump_m})")
    if max_end_speed_mps >= 0.0 and end_speed_mps > max_end_speed_mps:
        failures.append(f"end_speed_mps ({end_speed_mps:.4f}) > max_end_speed_mps ({max_end_speed_mps})")

    envelope_info = {}
    corridors = obstacle_corridors or []
    aabbs = obstacle_aabbs or []
    if corridors or aabbs:
        ext = body_extents if body_extents is not None else (0.0, 0.0, 0.0, 0.0)
        envelope_info = _audit_3d_envelope(records, ext, corridors, aabbs)
        if envelope_info["envelope_collision_count"] > 0:
            fc = envelope_info["first_envelope_collision"]
            failures.append(
                f"3D vehicle envelope overlapped obstacle ({envelope_info['envelope_collision_count']} colliding segment(s), "
                f"max_penetration_m={envelope_info['max_envelope_penetration_m']:.4f}, first={fc})"
            )

    result = {
        "passed": len(failures) == 0,
        "sample_count": len(records),
        "raw_sample_count": raw_count,
        "duration_s": round(duration_s, 3),
        "effective_hz": round(eff_hz, 2),
        "start_xyz": [round(x0, 4), round(y0, 4), round(z0, 4)],
        "end_xyz": [round(x1, 4), round(y1, 4), round(z1, 4)],
        "net_displacement_m": round(net_disp_m, 4),
        "path_length_m": round(path_len_m, 4),
        "reverse_drift_m": round(reverse_drift_m, 4),
        "max_step_jump_m": round(max_step_m, 4),
        "speed_p50_mps": round(p50_speed, 4),
        "speed_max_mps": round(max_speed, 4),
        "end_speed_mps": round(end_speed_mps, 4),
        "failures": failures,
    }
    result.update(envelope_info)
    return result


def load_records(path: Path) -> list:
    records = []
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line:
            continue
        item = _extract_record(json.loads(line))
        if item is not None:
            records.append(item)
    return records


def load_samples(path: Path) -> list:
    return [(r["t"], r["x"], r["y"], r["z"]) for r in load_records(path)]


def main() -> int:
    parser = argparse.ArgumentParser(description="Audit trajectory JSONL for real motion, smoothness, and 3D clearance.")
    parser.add_argument("trajectory", type=Path, help="Path to trajectory JSONL file")
    parser.add_argument("--min-samples", type=int, default=5)
    parser.add_argument("--min-displacement-m", type=float, default=0.0)
    parser.add_argument("--min-path-length-m", type=float, default=0.05)
    parser.add_argument("--max-reverse-drift-m", type=float, default=0.08)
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
    args = parser.parse_args()

    if not args.trajectory.is_file():
        print(json.dumps({"passed": False, "failures": [f"file not found: {args.trajectory}"]}))
        return 2

    try:
        extents = _parse_csv_floats(args.body_extents, (4, 5), "--body-extents") if args.body_extents else None
        corridors = [_parse_csv_floats(c, (6,), "--obstacle-corridor") for c in args.obstacle_corridor]
        aabbs = [_parse_csv_floats(b, (6,), "--obstacle-aabb") for b in args.obstacle_aabb]
    except ValueError as exc:
        print(json.dumps({"passed": False, "failures": [str(exc)]}))
        return 2

    report = audit_trajectory(
        load_records(args.trajectory),
        min_samples=args.min_samples,
        min_displacement_m=args.min_displacement_m,
        min_path_length_m=args.min_path_length_m,
        max_reverse_drift_m=args.max_reverse_drift_m,
        max_step_jump_m=args.max_step_jump_m,
        max_end_speed_mps=args.max_end_speed_mps,
        body_extents=extents,
        obstacle_corridors=corridors,
        obstacle_aabbs=aabbs,
    )
    print(json.dumps(report, ensure_ascii=False))
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
