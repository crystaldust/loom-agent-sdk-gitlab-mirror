#!/usr/bin/env python3
"""Read-only QYWX, PX4 and Gazebo cross-check. No ROS imports, no process launch."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
from statistics import median
import sys


def require(condition, message):
    if not condition:
        raise ValueError(message)


def circle(points):
    # Least squares x²+y² = 2cx*x + 2cy*y + constant, in centered coordinates.
    n = len(points)
    x0, y0 = (sum(a) / n for a in zip(*points))
    xy = [(x - x0, y - y0) for x, y in points]
    xx = sum(x*x for x, y in xy)
    yy = sum(y*y for x, y in xy)
    cross = sum(x*y for x, y in xy)
    det = xx*yy - cross*cross
    require(det > 1e-9, "degenerate turn")
    a = sum(x*(x*x+y*y) for x, y in xy) / 2
    b = sum(y*(x*x+y*y) for x, y in xy) / 2
    dx, dy = (a*yy-b*cross)/det, (b*xx-a*cross)/det
    phases = [math.atan2(y-dy, x-dx) for x, y in xy]
    net = [0.]
    for p, q in zip(phases, phases[1:]):
        net.append(net[-1] + math.remainder(q-p, 2*math.pi))
    return math.sqrt((xx + yy)/n + dx*dx + dy*dy), net


def poses(raw):
    # Omitted scalar fields in protobuf text encode zero. Ignore incomplete last pose.
    model = re.compile(r'^pose \{\n  name: "x500_0"\n.*?^\}', re.S | re.M)
    for frame in raw.decode().split("header {\n")[1:]:
        stamp = re.search(r"stamp \{(.*?)\}", frame, re.S)
        hit = model.search(frame)
        if not hit or not stamp:
            continue
        parts = dict(re.findall(r"\b(sec|nsec): (\d+)", stamp[1]))
        t = int(parts.get("sec", 0)) + int(parts.get("nsec", 0)) / 1e9
        pos = re.search(r"position \{(.*?)\}", hit[0], re.S)
        fields = dict(re.findall(r"\b([xyz]): (\S+)", pos[1])) if pos else {}
        xyz = tuple(float(fields.get(axis, 0.)) for axis in "xyz")
        require(all(map(math.isfinite, xyz)), "non-finite pose")
        yield t, xyz


def summarize(rows, window, entry):
    require(len(rows) >= 30, "insufficient Gazebo samples")
    gaps = [b[0]-a[0] for a, b in zip(rows, rows[1:])]
    require(min(gaps) >= 0 and max(gaps) <= .25, "clock reset or sampling gap")
    require(rows[-1][0]-rows[0][0] >= window + .5, "trace too short")
    origin = tuple(median(col) for col in zip(*(p for t, p in rows if t-rows[0][0] <= .5)))
    rel = [(t, (x-origin[0], y-origin[1], z-origin[2])) for t, (x,y,z) in rows]
    last = max(i for i, (t, _) in enumerate(rel) if t <= rel[-1][0]-window)
    tail = [p for t,p in rel[last:]]
    require(len(tail) >= 5, "sparse final window")
    dist = lambda p: math.hypot(*p[:2])
    metrics = dict(samples=len(rows), sim_s=rows[-1][0]-rows[0][0], max_gap_s=max(gaps),
                   peak_m=max(p[2] for _,p in rel), final_m=tail[-1][2],
                   final_offset_m=dist(tail[-1]), max_offset_m=max(dist(p) for _,p in rel),
                   final_diameter_m=max(math.dist(a,b) for a in tail for b in tail))
    index = next((i for i, (_,p) in enumerate(rel) if dist(p) >= entry), None)
    if index is not None and last-index >= 12:
        segment = [p for _,p in rel[index:last+1]]
        z = segment[0][2]
        high = z
        drop = 0.
        for p in segment:
            high = max(high, p[2])
            drop = max(drop, high-p[2])
        metrics.update(entry_m=z, rise_m=segment[-1][2]-z, max_drop_m=drop)
        try:
            radius, angles = circle([p[:2] for p in segment])
        except ValueError:  # Straight paths have no meaningful circle.
            return metrics
        mid = next(i for i,v in enumerate(angles) if abs(v) >= abs(angles[-1])/2)
        metrics.update(fit_radius_m=radius, signed_net_deg=math.degrees(angles[-1]),
                       mid_turn_rise_m=segment[mid][2]-z)
    return metrics


def recheck(args):
    root = args.output
    hashes = {}

    def read(name):
        data = (root / name).read_bytes()
        hashes[name] = hashlib.sha256(data).hexdigest()
        return data

    result = json.loads(read("qywx-result.json" if (root / "qywx-result.json").exists()
                             else "spiral-result.json"))
    submission = result.get("submission", {})
    require(submission.get("accepted") is True, "missing or rejected submission")
    request = json.loads(read("qywx-request.json"))
    identity = request["mission_id"]
    require(identity and result["mission_id"] == submission["mission_id"] == identity,
            "mission identity mismatch")
    if (root / "requested.json").exists():
        require(json.loads(read("requested.json")) == request, "request mismatch")
    require(result["passed"] is True and result["states"][-1]["status"] == "Succeeded",
            "task did not succeed")
    require(result["step_ids"] == [s["step_id"] for s in request["steps"]], "step mismatch")
    flight = json.loads(read("flight-result.json"))
    require(flight["passed"] is True, "flight failed")
    raw = read("ground-truth.log")
    cutoff = result.get("terminal_truth_bytes")
    if cutoff is not None:
        require(0 <= result["start_truth_bytes"] < cutoff <= len(raw), "invalid truth boundaries")
        require(-1 <= result["truth_age_s"] <= 2, "stale Gazebo samples")
        raw = raw[:cutoff]
    else:
        require(not (root / "requested.json").exists(), "missing terminal boundary")
    rows = list(poses(raw))
    if cutoff is not None:
        prior = list(poses(raw[:result["start_truth_bytes"]]))
        if prior:
            rows = [row for row in rows if row[0] >= prior[-1][0] - .5]
    metrics = summarize(rows, args.window_s, args.entry_xy_m)
    checks = {}
    if args.end:
        state = json.loads(read("telemetry.jsonl").splitlines()[-1])
        airborne = args.end == "airborne"
        checks["end_state"] = (state["landed_state"] == (2 if airborne else 1)
                               and state["fcu"]["armed"] is airborne and state["fcu"]["connected"] is True)
    for key, threshold in (("final_diameter_m", args.max_diameter_m),
                           ("final_offset_m", args.max_end_offset_m), ("max_drop_m", args.max_drop_m)):
        if threshold is not None:
            checks[key] = key in metrics and metrics[key] <= threshold
    for key, bounds in (("entry_m", args.entry_z_m), ("fit_radius_m", args.radius_m)):
        if bounds is not None:
            checks[key] = key in metrics and bounds[0] <= metrics[key] <= bounds[1]
    if args.min_turn_deg is not None:
        checks["net_turn"] = ("signed_net_deg" in metrics and
                              abs(metrics["signed_net_deg"]) >= args.min_turn_deg)
    if args.min_rise_m is not None:
        checks["rise"] = "rise_m" in metrics and metrics["rise_m"] >= args.min_rise_m
        if args.min_turn_deg is not None:
            checks["mid_turn_climb"] = metrics.get("mid_turn_rise_m", 0) > 0
    return dict(mission_id=identity, scope="selected checks" if checks else "evidence only",
                window_end="task terminal" if cutoff is not None else "legacy log end",
                thresholds={k:v for k,v in vars(args).items() if k != "output" and v is not None},
                metrics=metrics, checks=checks, passed=all(checks.values()), sha256=hashes)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="one case directory")
    parser.add_argument("--end", choices=["airborne", "landed"])
    parser.add_argument("--window-s", type=float, default=1.)
    parser.add_argument("--entry-xy-m", type=float, default=.1)
    for option in ("--min-rise-m", "--min-turn-deg", "--max-diameter-m",
                   "--max-end-offset-m", "--max-drop-m"):
        parser.add_argument(option, type=float)
    for option in ("--entry-z-m", "--radius-m"):
        parser.add_argument(option, type=float, nargs=2, metavar=("LOW", "HIGH"))
    args = parser.parse_args()
    try:
        for value in vars(args).values():
            if isinstance(value, float):
                require(math.isfinite(value) and value >= 0, "invalid threshold")
            if isinstance(value, list):
                require(all(map(math.isfinite, value)) and value[0] <= value[1], "invalid bounds")
        require(0 < args.window_s <= 60 and args.entry_xy_m > 0, "invalid window or entry")
        report = recheck(args)
    except (OSError, ValueError, TypeError, KeyError, IndexError, AttributeError, ArithmeticError) as exc:
        report = dict(passed=False, error=str(exc))
    print(json.dumps(report, ensure_ascii=False, allow_nan=False))
    return int(not report["passed"])


if __name__ == "__main__":
    sys.exit(main())
