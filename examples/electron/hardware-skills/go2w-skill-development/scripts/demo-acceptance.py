#!/usr/bin/env python3
"""Smoke-test, execute, or audit a planar forward/backward Gazebo demonstration."""
import argparse
import ast
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from pose_window import angle_delta, with_position_speed
from strict_stand_probe import MAX_GAP, SETTLE_S, stopped_tail, verify_probe

DIRECTIONS = {"forward": 1, "backward": -1}
CAPABILITIES = {"forward": "go2w_stand_probe", "backward": "go2w_stand_backtrack"}
TERMINALS = {"succeeded", "failed", "aborted", "cancelled", "canceled"}


def audit(trace, direction, distance, tolerance):
    trace = {**trace, "samples": with_position_speed(trace["samples"])}
    report = verify_probe(trace, direction=direction, signed_distance=True,
                          distance_range=(distance - tolerance, distance + tolerance))
    report["mission_id"] = trace["request"]["mission_id"]
    target = trace["request"]["params"]["target_pose"]
    start = report.get("start")
    if start:
        dx, dy = target["x"] - start["x"], target["y"] - start["y"]
        yaw = start["yaw"]
        report["checks"]["requested_target"] = (
            abs(direction * (dx * math.cos(yaw) + dy * math.sin(yaw)) - distance) <= 0.05
            and abs(-dx * math.sin(yaw) + dy * math.cos(yaw)) <= 0.05
            and angle_delta(target["yaw"], yaw) <= 0.05
        )
    else:
        report["checks"]["requested_target"] = False
    report["checks"]["driver_exit"] = trace["driver_exit"] == 0
    report["passed"] = all(report["checks"].values())
    return report


def audit_pair(traces, distance, tolerance):
    cases = {name: audit(traces[name], direction, distance, tolerance)
             for name, direction in DIRECTIONS.items()}
    distinct = len({case["mission_id"] for case in cases.values()}) == len(DIRECTIONS)
    return {"distance_m": distance, "tolerance_m": tolerance, "distinct_missions": distinct,
            "passed": distinct and all(case["passed"] for case in cases.values()), "cases": cases}


def request_receipt(stdout, capability):
    rows = []
    for line in stdout.splitlines():
        if not line.startswith("{"):
            continue
        data = json.loads(line)
        if data.get("kind") == "submitted":
            rows.append(data)
    if len(rows) != 1 or rows[0].get("capability") != capability:
        raise ValueError(f"Driver must emit one submitted receipt for {capability}")
    row = rows[0]
    mission = row["mission"]
    params = row["params"]
    if not isinstance(mission, str) or not mission or not isinstance(params.get("target_pose"), dict):
        raise ValueError("Driver receipt must contain a mission ID and explicit target_pose")
    return {"mission_id": mission, "params": params}, row["response"]


def fixture(direction, distance, mission):
    target = {"x": direction * distance, "y": 0.0, "yaw": 0.0}
    track = []
    for i in range(73):
        t = i / 20
        position = target["x"] * min(1.0, max(0.0, (t - 1.2) / 1.2))
        track.append({"t": t, "x": position, "y": 0.0, "yaw": 0.0, "mode": 1, "speed": 0.0})
    return {"request": {"mission_id": mission, "params": {"target_pose": target}},
            "response": {"accepted": True, "mission_id": mission}, "samples": track,
            "terminal": {"status": "Succeeded", "t": 3.6, "mission_id": mission},
            "submit_t": 1.2, "driver_exit": 0}


def smoke(driver, distance, tolerance):
    if driver:
        source = driver.read_text(encoding="utf-8")
        compile(source, str(driver), "exec")
        for node in ast.walk(ast.parse(source)):
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "dumps":
                if any(keyword.arg == "flush" for keyword in node.keywords):
                    raise ValueError("Set flush on print(), not json.dumps()")
    traces = {name: fixture(direction, distance, name) for name, direction in DIRECTIONS.items()}
    trace = traces["forward"]
    receipt = json.dumps({"kind": "submitted", "capability": CAPABILITIES["forward"],
                          "mission": "forward", "params": trace["request"]["params"], "response": trace["response"]})
    checks = {"submission_receipt": request_receipt(receipt, CAPABILITIES["forward"])[0] == trace["request"],
              "positive_roundtrip": audit_pair(json.loads(json.dumps(traces)), distance, tolerance)["passed"]}
    trace["driver_exit"] = 7
    checks["failed_driver_rejected"] = not audit_pair(traces, distance, tolerance)["passed"]
    trace["driver_exit"] = 0
    trace["terminal"]["t"] = 2.55
    checks["short_stop_rejected"] = not audit_pair(traces, distance, tolerance)["passed"]
    return {"offline": True, "driver_syntax_checked": driver is not None, "checks": checks,
            "passed": all(checks.values())}


def capture(node, args, name, directory):
    from agent_interfaces.srv import CancelTask
    from sim_support import wait_for

    node.samples.clear()
    node.states.clear()

    def ready():
        return (node.clock is not None and node.samples and node.states
                and node.states[-1]["status"].lower() in {"idle", *TERMINALS}
                and abs(node.clock - node.samples[-1]["t"]) <= MAX_GAP
                and stopped_tail(with_position_speed(node.samples[-120:])) + 1e-9 >= SETTLE_S)

    if not wait_for(node, ready, args.ready_timeout):
        raise TimeoutError(f"{name}: no ready standing window")
    post_ready_clock = node.clock
    capability = args.forward_capability if name == "forward" else args.backward_capability
    out, err = directory / f"{name}.stdout.log", directory / f"{name}.stderr.log"
    with out.open("wb") as stdout, err.open("wb") as stderr:
        process = subprocess.Popen([sys.executable, "-u", str(args.driver.resolve()), capability,
                                    str(DIRECTIONS[name])], stdout=stdout, stderr=stderr)
        try:
            if wait_for(node, lambda: process.poll() is not None, args.timeout) is None:
                process.kill()
        finally:
            if process.poll() is None:
                process.kill()
            status = process.wait()
    request, response = request_receipt(out.read_text(encoding="utf-8"), capability)
    mission = request["mission_id"]

    def seen(predicate):
        return next((state for state in node.states if state["mission_id"] == mission
                     and state["t"] >= post_ready_clock and predicate(state)), None)

    terminal = wait_for(node, lambda: seen(lambda state: state["status"].lower() in TERMINALS), 1)
    if terminal is None:
        if response.get("accepted"):
            node.call(node.cancel, CancelTask.Request(agent_id=node.agent, mission_id=mission), "CancelTask")
        raise RuntimeError(f"{name}: no fresh terminal state for {mission} (exit {status})")
    began = seen(lambda state: state["status"].lower() == "running")
    if not began:
        raise RuntimeError(f"{name}: no running state for {mission}")
    cutoff = began["t"] - 1.25
    trace = {"request": request, "response": response, "submit_t": began["t"],
             "terminal": terminal, "samples": [s for s in node.samples if s["t"] >= cutoff],
             "driver_exit": status}
    (directory / f"{name}.json").write_text(json.dumps(trace, allow_nan=False) + "\n")
    return trace


def run(args):
    import rclpy
    from capture_stand_probe import Capture

    args.output.mkdir(parents=True, exist_ok=True)
    directory = Path(tempfile.mkdtemp(prefix="run-", dir=args.output))
    traces = {}
    rclpy.init(args=[])
    node = Capture(args.agent_id)
    try:
        for name in DIRECTIONS:
            traces[name] = capture(node, args, name, directory)
        result = audit_pair(traces, args.distance_m, args.tolerance_m)
    except (OSError, ValueError, RuntimeError, KeyError) as error:
        result = {"passed": False, "error": str(error), "completed_cases": list(traces)}
    finally:
        node.destroy_node()
        rclpy.shutdown()
    result["evidence_dir"] = str(directory)
    (directory / "verdict.json").write_text(json.dumps(result, indent=2, allow_nan=False) + "\n")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    offline = commands.add_parser("smoke")
    offline.add_argument("--driver", type=Path)
    saved = commands.add_parser("audit")
    for name in DIRECTIONS:
        saved.add_argument(f"--{name}", type=Path, required=True)
    live = commands.add_parser("run")
    live.add_argument("--driver", type=Path, required=True)
    live.add_argument("--output", type=Path, required=True)
    live.add_argument("--agent-id", default="go2w_sim")
    live.add_argument("--forward-capability", default=CAPABILITIES["forward"])
    live.add_argument("--backward-capability", default=CAPABILITIES["backward"])
    live.add_argument("--timeout", type=float, default=245)
    live.add_argument("--ready-timeout", type=float, default=60)
    for command in (offline, saved, live):
        command.add_argument("--distance-m", type=float, default=2.0)
        command.add_argument("--tolerance-m", type=float, default=0.10)
    args = parser.parse_args()
    if not 0 < args.tolerance_m < args.distance_m < math.inf:
        parser.error("Require 0 < tolerance < distance")
    try:
        if args.command == "smoke":
            result = smoke(args.driver, args.distance_m, args.tolerance_m)
        elif args.command == "audit":
            traces = {name: json.loads(getattr(args, name).read_text(encoding="utf-8")) for name in DIRECTIONS}
            result = audit_pair(traces, args.distance_m, args.tolerance_m)
        else:
            if not all(math.isfinite(v) and v > 0 for v in (args.timeout, args.ready_timeout)):
                parser.error("Timeouts must be positive finite wall seconds")
            result = run(args)
    except (OSError, ValueError, SyntaxError, KeyError) as error:
        result = {"passed": False, "error": str(error)}
    print(json.dumps(result, indent=2, allow_nan=False))
    return 0 if result["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
