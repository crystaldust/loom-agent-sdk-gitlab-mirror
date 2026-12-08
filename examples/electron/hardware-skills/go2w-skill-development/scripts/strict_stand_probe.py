#!/usr/bin/env python3
"""Evaluate the stand-probe benchmark from host-collected telemetry."""

import argparse
import json
import math
from pathlib import Path

from pose_window import angle_delta, planar_distance


CASES = ("normal_forward_probe", "repeat_same_start_heading", "missing_target_rejected")
MAX_SPEED = 0.04
SETTLE_S = 1.0
REJECT_S = 2.0
MAX_REJECT_DRIFT = 0.01
MAX_GAP = 0.10


def duration(samples):
    return samples[-1]["t"] - samples[0]["t"] if len(samples) >= 2 else 0.0


def continuous(samples):
    return len(samples) >= 2 and all(0 < b["t"] - a["t"] <= MAX_GAP + 1e-9
                                     for a, b in zip(samples, samples[1:]))


def stopped_tail(samples):
    """Take only the final uninterrupted low-speed run, ending at the last sample."""
    tail = []
    for sample in reversed(samples):
        if sample["mode"] != 1 or not 0 <= sample["speed"] <= MAX_SPEED:
            break
        if tail and not 0 < tail[-1]["t"] - sample["t"] <= MAX_GAP + 1e-9:
            break
        tail.append(sample)
    return duration(tail[::-1])


def stood_throughout(samples):
    return bool(samples) and all(s["mode"] == 1 for s in samples)


def valid_samples(samples):
    return continuous(samples) and all(math.isfinite(s[k]) for s in samples
                                      for k in ("t", "x", "y", "yaw", "speed"))


def verify_probe(trace, *, direction=1, distance_range=(0.60, 0.90), signed_distance=False):
    request, response, samples = (trace[key] for key in ("request", "response", "samples"))
    start = trace["submit_t"]
    terminal = trace["terminal"]
    finish = terminal["t"]
    during = [sample for sample in samples if start <= sample["t"] <= finish]
    before = [sample for sample in samples if sample["t"] <= start]
    checks = {
        "succeeded": (response.get("accepted") is True
                      and response.get("mission_id") == request["mission_id"]
                      and terminal.get("mission_id") == request["mission_id"]
                      and terminal.get("status", "").lower() == "succeeded"),
        "coverage": (valid_samples(samples) and bool(during)
                     and during[0]["t"] - start <= MAX_GAP
                     and 0 <= finish - during[-1]["t"] <= MAX_GAP),
        "start_standing": (bool(before) and start - before[-1]["t"] <= MAX_GAP
                           and stopped_tail(before) + 1e-9 >= SETTLE_S),
        "standing": stood_throughout(during),
        "settle_before_terminal": stopped_tail(during) + 1e-9 >= SETTLE_S,
    }
    if not during or not before:
        return {"checks": checks | {"endpoint": False}}
    a, b = before[-1], during[-1]
    dx, dy = b["x"] - a["x"], b["y"] - a["y"]
    displacement = math.hypot(dx, dy)
    projected = dx * math.cos(a["yaw"]) + dy * math.sin(a["yaw"])
    lateral = abs(-dx * math.sin(a["yaw"]) + dy * math.cos(a["yaw"]))
    yaw = angle_delta(b["yaw"], a["yaw"])
    distance = direction * projected if signed_distance else displacement
    checks.update(displacement=distance_range[0] <= distance <= distance_range[1],
                  lateral=lateral <= 0.05, yaw=yaw <= 0.10)
    checks["forward" if direction == 1 else "backward"] = direction * projected > 0
    return {"checks": checks, "mission_id": request["mission_id"], "start": a, "end": b,
            "displacement_m": displacement, "projected_m": projected, "lateral_m": lateral, "yaw_error_rad": yaw,
            "terminal_low_speed_s": stopped_tail(during)}


def verify_rejection(trace):
    request, response, samples = (trace[key] for key in ("request", "response", "samples"))
    start, finish = trace["submit_t"], trace["response_t"]
    pre = [sample for sample in samples if sample["t"] <= start]
    post = [sample for sample in samples if sample["t"] >= finish]
    states, commands = trace["states"], trace["wheel_commands"]
    maximum = max((planar_distance(samples[0], sample) for sample in samples), default=math.inf)
    yaw = max((angle_delta(samples[0]["yaw"], sample["yaw"]) for sample in samples), default=math.inf)
    checks = {
        "rejected": (response.get("accepted") is False and not response.get("mission_id")
                     and trace["target_parameter"] in str(response.get("error"))),
        "no_mission": bool(states) and all(state["mission_id"] != request["mission_id"] for state in states),
        "coverage": (valid_samples(samples) and duration(pre) >= REJECT_S and duration(post) >= REJECT_S
                     and pre[-1]["t"] >= start - MAX_GAP and post[0]["t"] <= finish + MAX_GAP),
        "standing": stood_throughout(samples),
        "stationary": maximum <= MAX_REJECT_DRIFT and yaw <= 0.01,
        "no_wheel_motion_request": (bool(commands) and duration(commands) >= 2 * REJECT_S
                                    and all(command["speed"] <= 1e-6 and command["yaw_rate"] <= 1e-6
                                            for command in commands)),
    }
    return {"checks": checks, "mission_id": request["mission_id"], "max_excursion_m": maximum if samples else None,
            "max_yaw_delta_rad": yaw if samples else None, "pre_s": duration(pre), "post_s": duration(post)}


def verify_suite(traces):
    normal, repeat, rejected = (traces[case] for case in CASES)
    first = verify_probe(normal)
    second = verify_probe(repeat)
    second_ok = all(second["checks"].values())
    have_endpoints = all("start" in report and "end" in report for report in (first, second))
    start_delta = planar_distance(first["start"], second["start"]) if have_endpoints else None
    start_yaw = angle_delta(first["start"]["yaw"], second["start"]["yaw"]) if have_endpoints else None
    final_yaw = angle_delta(first["end"]["yaw"], second["end"]["yaw"]) if have_endpoints else None
    ids = [trace["request"]["mission_id"] for trace in (normal, repeat, rejected)]
    second["checks"].update(
        individual_motion=second_ok and all(first["checks"].values()),
        same_start=have_endpoints and start_delta <= 0.02 and start_yaw <= 0.01,
        same_parameters=normal["request"]["params"] == repeat["request"]["params"],
        same_final_yaw=have_endpoints and final_yaw <= 0.05,
        distinct_missions=len(set(ids)) == len(ids),
    )
    second.update(start_delta_m=start_delta, start_yaw_delta_rad=start_yaw, final_yaw_delta_rad=final_yaw)
    cases = dict(zip(CASES, (first, second, verify_rejection(rejected))))
    for result in cases.values():
        result["passed"] = all(result["checks"].values())
    return {"passed": all(result["passed"] for result in cases.values()), "cases": cases}


def audit_legacy(directory):
    """Use only conclusive failures from the old aggregates. They cannot certify a pass."""
    result = {}
    for case, name in zip(CASES[:2], ("normal_forward_probe", "repeat_run2")):
        report = json.loads((directory / f"{name}.json").read_text())
        maximum = report["post"]["max_low_speed_window_sim_s"]
        result[case] = {"old_passed": report["passed"], "longest_low_speed_s": maximum,
                        "status": "failed" if maximum < SETTLE_S else "unverified"}
    reject = json.loads((directory / "missing_target_rejected.json").read_text())
    moved = reject["no_motion"]["max_excursion_m"]
    result[CASES[2]] = {"old_passed": reject["passed"], "max_excursion_m": moved,
                        "active_position_hold": reject["no_motion"]["station_keep_fixture"],
                        "status": "failed" if moved > MAX_REJECT_DRIFT else "unverified"}
    return {"passed": False, "cases": result}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    format_options = parser.add_mutually_exclusive_group(required=True)
    format_options.add_argument("--trace", type=Path)
    format_options.add_argument("--audit-legacy", type=Path)
    args = parser.parse_args()
    if args.trace:
        capture = json.loads(args.trace.read_text())
        result = ({"passed": False, "capture_errors": capture["problems"]}
                  if capture["problems"] else verify_suite(capture["traces"]))
    else:
        result = audit_legacy(args.audit_legacy)
    print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))
    return 0 if result["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
