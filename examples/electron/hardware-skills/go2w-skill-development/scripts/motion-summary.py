#!/usr/bin/env python3
"""Summarize saved GO2-W odometry and task states without running ROS."""
import argparse
import json
import math
from pathlib import Path
import re
from statistics import median

from pose_window import with_position_speed


def split_samples(samples, max_gap, max_wall_gap):
    segments = [[]]
    intervals = []
    wall_intervals = []
    gaps = rollbacks = duplicates = 0
    for sample in samples:
        if not all(math.isfinite(sample[key]) for key in ("t", "x", "y", "z", "speed")):
            raise ValueError("Odometry contains a non-finite sample")
        if segments[-1]:
            previous = segments[-1][-1]
            delta = sample["t"] - previous["t"]
            if delta == 0:
                duplicates += 1
                continue
            wall_delta = None
            if "wall" in sample and "wall" in previous:
                wall_delta = sample["wall"] - previous["wall"]
                if not math.isfinite(wall_delta):
                    raise ValueError("Odometry contains a non-finite receipt time")
                wall_intervals.append(wall_delta)
            if delta > 0:
                intervals.append(delta)
            if delta < 0 or (wall_delta is not None and wall_delta < 0):
                rollbacks += 1
                segments.append([])
            elif delta > max_gap or (wall_delta is not None and wall_delta > max_wall_gap):
                gaps += 1
                segments.append([])
        segments[-1].append(sample)
    return [with_position_speed(segment) for segment in segments], {
        "count": len(samples), "gaps": gaps, "rollbacks": rollbacks, "duplicate_stamps": duplicates,
        "median_sim_interval_s": median(intervals) if intervals else None,
        "max_sim_interval_s": max(intervals, default=None),
        "max_wall_interval_s": max(wall_intervals, default=None),
    }


def pose_window(segments, target, tolerance, max_speed, hold):
    first = None
    longest = None
    for segment in segments:
        begin = None
        for sample in segment:
            in_band = abs(sample["z"] - target) <= tolerance
            if in_band and first is None:
                first = sample["t"]
            if not in_band or sample["speed"] > max_speed:
                begin = None
                continue
            if begin is None:
                begin = sample["t"]
            duration = sample["t"] - begin
            if longest is None or duration > longest["sim_s"]:
                longest = {"start_sim": begin, "end_sim": sample["t"], "sim_s": duration}
    return {"target_z_m": target, "first_height_match_sim": first, "longest_stable_window": longest,
            "hold_reached": longest is not None and longest["sim_s"] + 1e-9 >= hold}


def summarize(trace, args):
    samples = trace["samples"]
    if len(samples) < 2:
        raise ValueError("Expected at least two odometry samples")
    result = trace.get("result") or {}
    states = trace.get("states") or []
    terminal = trace.get("terminal") or {}
    states_start = next((state for state in states if state.get("sim") is not None), {})
    clock = "wall" if states_start.get("wall") is not None and all("wall" in sample for sample in samples) else "sim"
    key = "wall" if clock == "wall" else "t"
    begin, end = states_start.get(clock), terminal.get(clock)
    segments, stats = split_samples(samples, args.max_gap_s, args.max_wall_gap_s)
    remaining = [[sample for sample in segment if (begin is None or sample[key] >= begin)
                  and (end is None or sample[key] <= end)] for segment in segments]
    standing = result.get("standing_z")
    standing = samples[0]["z"] if standing is None else standing
    low_z = args.target_z if args.target_z is not None else min(
        (sample["z"] for segment in remaining for sample in segment), default=standing)
    low = restored = None
    if standing - low_z >= args.min_drop_m:
        low = pose_window(remaining, low_z, args.z_tolerance, args.max_speed, args.hold_s)
        reached = next(((i, j) for i, segment in enumerate(remaining) for j, sample in enumerate(segment)
                        if abs(sample["z"] - low_z) <= args.z_tolerance), None)
        if reached is not None:
            i, j = reached
            after_low = [remaining[i][j:], *remaining[i + 1:]]
            restored = pose_window(after_low, standing, args.z_tolerance, args.max_speed, args.hold_s)
    return {
        "mission_id": trace.get("mission_id"), "states": states, "terminal": terminal, "trace_error": trace.get("error"),
        "failed_checks": [name for name, passed in result.get("checks", {}).items() if passed is False],
        "timing": stats, "task_interval_clock": clock, "standing_z_m": standing, "low_reference_z_m": low_z,
        "low_reference": "caller" if args.target_z is not None else "observed minimum",
        "low": low, "standing_after_low": restored,
        "thresholds": {"max_sample_gap_sim_s": args.max_gap_s, "max_receive_gap_wall_s": args.max_wall_gap_s,
                       "hold_sim_s": args.hold_s,
                       "z_tolerance_m": args.z_tolerance, "max_speed_mps": args.max_speed,
                       "min_drop_m": args.min_drop_m},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("trace", type=Path, help="motion.json from verify-motion.py")
    parser.add_argument("--executor-log", type=Path, help="Optional log for the same task")
    parser.add_argument("--target-z", type=float, help="Expected low body height in meters")
    parser.add_argument("--hold-s", type=float, default=.5)
    parser.add_argument("--z-tolerance", type=float, default=.02)
    parser.add_argument("--max-speed", type=float, default=.04)
    parser.add_argument("--max-gap-s", type=float, default=.2)
    parser.add_argument("--max-wall-gap-s", type=float, default=1.)
    parser.add_argument("--min-drop-m", type=float, default=.06)
    args = parser.parse_args()
    thresholds = [args.hold_s, args.z_tolerance, args.max_speed, args.max_gap_s, args.max_wall_gap_s, args.min_drop_m]
    if any(not math.isfinite(value) or value <= 0 for value in thresholds):
        parser.error("Window, gap, tolerance, speed and minimum drop must be finite and positive")
    if args.target_z is not None and not math.isfinite(args.target_z):
        parser.error("Target height must be finite")
    try:
        report = summarize(json.loads(args.trace.read_text()), args)
        if args.executor_log:
            pattern = re.compile(r"Crawl.*(?:window|timeout|stabl|reset|expired)", re.IGNORECASE)
            with args.executor_log.open(errors="replace") as stream:
                report["executor_lines"] = [line.strip() for line in stream if pattern.search(line)][-12:]
        print(json.dumps(report, ensure_ascii=False, allow_nan=False))
    except (OSError, ValueError, KeyError, TypeError) as error:
        parser.exit(2, f"{error}\n")


if __name__ == "__main__":
    main()
