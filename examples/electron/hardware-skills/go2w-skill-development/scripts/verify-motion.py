#!/usr/bin/env python3
"""Submit a new GO2-W capability and independently verify its Gazebo motion."""
import argparse
import json
import math
import re
import time
from pathlib import Path
from statistics import median
from uuid import uuid4
from xml.etree import ElementTree as ET

import rclpy
from agent_interfaces.msg import AgentState
from agent_interfaces.srv import CancelTask, ExecuteTask
from nav_msgs.msg import Odometry
from rclpy.node import Node
from rclpy.qos import DurabilityPolicy, QoSProfile, qos_profile_sensor_data
from sensor_msgs.msg import JointState

from sim_support import gz_service, sample_pose, stamp, wait_for

SUCCESS = {"succeeded", "success", "completed"}
TERMINAL = SUCCESS | {"failed", "failure", "aborted", "canceled", "cancelled"}
# Bounds in the standard GO2-W model, including the front head cylinder.
FRONT = 0.36
REAR = 0.23
POSTURE_JOINTS = tuple(f"{leg}_{part}_joint" for leg in ("FL", "FR", "RL", "RR")
                       for part in ("hip", "thigh", "calf"))
REPLAY_JOINTS = POSTURE_JOINTS + tuple(f"{leg}_foot_joint" for leg in ("FL", "FR", "RL", "RR"))


def roof_bounds(path, target):
    model_name, link_name, collision_name = target.split("/")
    root = ET.parse(path).getroot()
    model = next((m for m in root.findall("./world/model") if m.get("name") == model_name), None)
    link = next((l for l in model.findall("link") if l.get("name") == link_name), None) if model is not None else None
    collision = next((c for c in link.findall("collision") if c.get("name") == collision_name), None) if link is not None else None
    if collision is None or model.findtext("static") not in ("1", "true"):
        raise ValueError("Roof must identify a collision on a static model in the active SDF")
    poses = [[float(v) for v in element.findtext("pose", "0 0 0 0 0 0").split()]
             for element in (model, link, collision)]
    if any(len(pose) != 6 or any(pose[3:]) for pose in poses) or any(
            (element.find("pose") is not None and element.find("pose").get("relative_to"))
            for element in (model, link, collision)):
        raise ValueError("Roof must be axis-aligned with ordinary model/link/collision poses")
    size = [float(v) for v in collision.findtext("geometry/box/size", "").split()]
    if len(size) != 3 or not all(math.isfinite(v) and v > 0 for v in size):
        raise ValueError("Roof collision must be a box with positive finite dimensions")
    cx, cy, cz = [sum(values) for values in zip(*poses)][:3]
    if not all(math.isfinite(v) for v in (cx, cy, cz)):
        raise ValueError("Roof pose must be finite")
    dx, dy, dz = size
    return {"entry_x": cx-dx/2, "exit_x": cx+dx/2, "min_y": cy-dy/2, "max_y": cy+dy/2,
            "clearance": cz-dz/2, "collision": target}


def upper_body(sample):
    # Conservative projection for the standard base box and fixed head cylinder.
    pitch, roll = abs(math.sin(sample["pitch"])), abs(math.sin(sample["roll"]))
    return sample["z"] + max(0.057 + 0.1881*pitch + 0.047*roll, 0.055 + 0.345*pitch + 0.060*roll)


def stopped(samples, args, duration):
    if len(samples) < 3 or samples[-1]["t"] - samples[0]["t"] < duration:
        return False
    if any(b["t"] - a["t"] > 0.15 for a, b in zip(samples, samples[1:])):
        return False
    return all(p["speed"] <= args.max_stop_speed and abs(p["wz"]) <= 0.05 for p in samples)


def assess(before, moving, after, roof, args, terminal):
    start = before[-1]
    baseline = median(row["z"] for row in before)
    track = before[-1:] + moving + after
    forward = lambda row: (row["x"]-start["x"])*math.cos(start["yaw"]) + (row["y"]-start["y"])*math.sin(start["yaw"])
    lower = [row for row in track if row["z"] <= baseline - args.min_drop]
    low_start = forward(lower[0]) if lower else 0.0
    progress = max((forward(row) - low_start for row in lower), default=0.0)
    advanced_at = next((row["t"] for row in lower if forward(row) - low_start >= args.min_advance), math.inf)
    roof_checks = {}
    during = lower
    clear_at = advanced_at
    entry_gap = exit_gap = vertical_gap = None
    if roof:
        a, b = roof["entry_x"], roof["exit_x"]
        overlap = [row for row in track if a-FRONT <= row["x"] <= b+REAR]
        during = [row for row in track if a <= row["x"] <= b]
        clear_at = max(advanced_at, next((row["t"] for row in track if row["x"] > b+REAR), math.inf))
        worst = max(map(upper_body, overlap), default=None)
        entry_gap = a - FRONT - start["x"]
        vertical_gap = roof["clearance"] - worst if worst is not None else None
        roof_checks = {
            "standing_exceeds_clearance": upper_body(start) > roof["clearance"],
            "entered_and_exited": len(during) >= 3 and min(p["x"] for p in during) <= a+0.06
                                 and max(p["x"] for p in during) >= b-0.06,
            "fitted_under_roof": worst is not None and worst <= roof["clearance"],
            "remained_low_under_roof": bool(overlap) and all(row["z"] <= baseline - args.min_drop
                                                            and roof["min_y"] < row["y"] < roof["max_y"]
                                                            for row in overlap),
            "fully_clear_at_finish": track[-1]["x"] > b+REAR,
        }
    else:
        worst = None

    floor = median(row["z"] for row in during) if during else baseline
    # Look for recovery only after low forward travel and, for a roof, full exit.
    rise = next((p for p in track if p["t"] > clear_at and p["z"] >= floor + 0.025), None) if during else None
    if roof and rise:
        previous = next((p for p in reversed(track) if p["t"] < rise["t"]), rise)
        exit_gap = previous["x"] - roof["exit_x"] - REAR
    settle = []
    best = []
    for row in track:
        if not rise or row["t"] >= rise["t"]:
            break
        if row["t"] < clear_at or rise["t"] - row["t"] > 1.4:
            continue
        if row["speed"] > args.max_stop_speed or abs(row["wz"]) > 0.05:
            settle = []
            continue
        if settle and row["t"] - settle[-1]["t"] > 0.15:
            settle = []
        settle.append(row)
        if rise["t"] - row["t"] <= 0.55 and stopped(settle, args, args.stop_window):
            best = settle[:]

    settled_at_end = [row for row in after if after[-1]["t"] - row["t"] <= 0.5] if after else []
    checks = {
        "task_succeeded": terminal.lower() in SUCCESS,
        "lowered_body": bool(lower),
        "advanced_while_low": progress >= args.min_advance,
        **roof_checks,
        "stopped_before_rise": bool(best),
        "stood_up": bool(after) and after[-1]["z"] >= baseline - 0.035,
        "stopped_at_finish": stopped(settled_at_end, args, 0.3),
    }
    for name, required, measured in (
        ("entry_gap_ok", args.min_entry_gap, entry_gap),
        ("exit_gap_ok", args.min_exit_gap, exit_gap),
        ("vertical_gap_ok", args.min_vertical_gap, vertical_gap),
    ):
        if required is not None:
            checks[name] = measured is not None and measured >= required
    return {
        "passed": all(checks.values()), "checks": checks, "wall_seconds": None,
        "standing_z": baseline, "lowest_z": min(p["z"] for p in track),
        "median_z_under_roof": floor if roof and during else None,
        "max_body_top_under_roof": worst, "under_roof_samples": len(during) if roof else None,
        "forward_distance": forward(track[-1]), "low_forward_distance": progress,
        "final_z": track[-1]["z"], "pre_rise_stop_max_speed": max((p["speed"] for p in best), default=None),
        "entry_gap_m": entry_gap, "exit_gap_m": exit_gap, "min_vertical_gap_m": vertical_gap,
        "standing_start": start, "rise_sample": rise, "standing_finish": track[-1],
        "settle_window": [best[0]["t"], best[-1]["t"]] if best else None,
    }


class Trial(Node):
    def __init__(self, args):
        super().__init__("go2w_skill_motion_verify")
        prefix = f"/agent/{args.agent_id}"
        ns = "/" + args.namespace.strip("/")
        self.samples = []
        self.joint_samples = []
        self.states = []
        self.mission = f"sim_skill_{uuid4().hex[:12]}"
        self.started = None
        self.terminal = None
        self.create_subscription(Odometry, args.odom or f"{ns}/gazebo/odom", self.on_odom,
                                 qos_profile_sensor_data)
        self.create_subscription(AgentState, f"{prefix}/agent_state", self.on_state,
                                 QoSProfile(depth=10, durability=DurabilityPolicy.TRANSIENT_LOCAL))
        if args.joints:
            self.create_subscription(JointState, args.joints, self.on_joints, qos_profile_sensor_data)
        self.execute = self.create_client(ExecuteTask, f"{prefix}/execute_task")
        self.cancel = self.create_client(CancelTask, f"{prefix}/cancel_task")

    def on_state(self, msg):
        if msg.mission_id == self.mission:
            state = {"status": msg.status, "error_code": msg.error_code, "wall": time.monotonic(),
                     "sim": self.samples[-1]["t"] if self.samples else None}
            if not self.states or self.states[-1]["status"] != msg.status:
                self.states.append(state)
            if msg.status.lower() in TERMINAL:
                self.terminal = state

    def on_odom(self, msg):
        p = sample_pose(msg)
        if all(math.isfinite(v) for v in p.values()) and p["t"] > 0:
            if not self.samples or p["t"] > self.samples[-1]["t"]:
                self.samples.append({**p, "wall": time.monotonic()})

    def on_joints(self, msg):
        when = stamp(msg.header.stamp)
        if when <= 0 or (self.joint_samples and when - self.joint_samples[-1]["t"] < 0.018):
            return
        joints = dict(zip(msg.name, msg.position))
        if not all(name in joints and math.isfinite(joints[name]) for name in REPLAY_JOINTS):
            return
        self.joint_samples.append({"t": when, "wall": time.monotonic(),
                                   "positions_rad": {name: joints[name] for name in REPLAY_JOINTS}})


def joint_recovery(samples, before, after):
    def median_pose(odometry):
        if not odometry:
            return None
        window = [sample for sample in samples if odometry[0]["t"] - .04 <= sample["t"] <= odometry[-1]["t"] + .04]
        if len(window) < 3:
            return None
        return {name: median(sample["positions_rad"][name] for sample in window)
                for name in POSTURE_JOINTS}

    stand, finish = median_pose(before), median_pose(after)
    if stand is None or finish is None:
        return {"start_rad": stand, "finish_rad": finish, "max_error_rad": None}
    return {"start_rad": stand, "finish_rad": finish,
            "max_error_rad": max(abs(stand[name] - finish[name]) for name in POSTURE_JOINTS)}


def run(node, args, roof, evidence):
    if args.place:
        x, y, z, yaw = args.place
        payload = (f'name: "{args.model}", position: {{x: {x}, y: {y}, z: {z}}}, '
                   f'orientation: {{z: {math.sin(yaw/2)}, w: {math.cos(yaw/2)}}}')
        reply = gz_service(f"/world/{args.world}/set_pose", "gz.msgs.Pose", "gz.msgs.Boolean", payload)
        if not re.search(r"\bdata:\s*true\b", reply):
            raise RuntimeError(f"Gazebo did not confirm test placement: {reply.strip()}")

    def baseline():
        if not node.samples:
            return None
        last = node.samples[-1]
        if last["z"] < 0.05:
            return None
        cutoff = last["t"] - 0.6
        window = [p for p in node.samples if p["t"] >= cutoff]
        if args.place and math.hypot(last["x"]-args.place[0], last["y"]-args.place[1]) > 0.15:
            return None
        if args.joints and (not node.joint_samples or abs(last["t"] - node.joint_samples[-1]["t"]) > .15):
            return None
        return window if stopped(window, args, 0.4) else None

    before = wait_for(node, baseline, 20)
    if not before:
        raise RuntimeError("No fresh, stationary 3D odometry baseline. Run preflight on this instance.")
    if roof and (before[-1]["x"] + FRONT >= roof["entry_x"] or abs(before[-1]["yaw"]) > 0.20):
        raise RuntimeError("Start in free space facing +x before the roof")
    if not node.execute.wait_for_service(timeout_sec=6):
        raise RuntimeError(f"Task service unavailable: {node.execute.srv_name}")
    request = ExecuteTask.Request(request_json=json.dumps({
        "mission_id": node.mission, "agent_id": args.agent_id,
        "capability_id": args.capability, "params": args.params,
    }))
    node.started = time.monotonic()
    future = node.execute.call_async(request)
    if not wait_for(node, future.done, 8):
        raise TimeoutError("Task submission timed out")
    ack = json.loads(future.result().response_json)
    evidence["submission"] = ack
    if ack.get("accepted") is False or str(ack.get("status", "")).lower() in {"rejected", "failed", "error"}:
        raise RuntimeError(f"Executor rejected task: {ack}")
    print(f"Submitted {args.capability}, mission={node.mission}", flush=True)
    terminal = wait_for(node, lambda: node.terminal, args.timeout)
    if terminal is None:
        raise TimeoutError("Task did not reach a terminal state")
    out = terminal["wall"]
    # Preserve the terminal state and still sample whether the physical posture settled.
    wait_for(node, lambda: time.monotonic() >= out + args.post_seconds, args.post_seconds + 0.2)
    moving = [p for p in node.samples if node.started <= p["wall"] <= out]
    after = [p for p in node.samples if p["wall"] > out]
    evidence["terminal"] = terminal
    result = assess(before, moving, after, roof, args, terminal["status"])
    result["wall_seconds"] = out - node.started
    sim_start, sim_end = next((state["sim"] for state in node.states if state["sim"] is not None), None), terminal["sim"]
    result["elapsed_sim_s"] = sim_end - sim_start if sim_start is not None and sim_end is not None else None
    result["real_time_factor"] = (result["elapsed_sim_s"] / result["wall_seconds"]
                                  if result["elapsed_sim_s"] is not None and result["wall_seconds"] > 0 else None)
    if args.joints:
        result["joint_recovery"] = joint_recovery(node.joint_samples, before, after[-18:])
    if args.max_stand_joint_error is not None:
        error = result["joint_recovery"]["max_error_rad"]
        result["checks"]["stand_joints_recovered"] = error is not None and error <= args.max_stand_joint_error
    if args.max_stand_height_error is not None:
        result["checks"]["stand_height_recovered"] = abs(result["final_z"] - result["standing_z"]) <= args.max_stand_height_error
    if args.max_stand_attitude_error is not None:
        a, b = result["standing_start"], result["standing_finish"]
        delta = [math.remainder(b[axis] - a[axis], 2 * math.pi) for axis in ("roll", "pitch", "yaw")]
        result["checks"]["stand_attitude_recovered"] = max(map(abs, delta)) <= args.max_stand_attitude_error
    result["passed"] = all(result["checks"].values())
    evidence["result"] = result
    return result["passed"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--capability", required=True)
    parser.add_argument("--params", type=json.loads, default={})
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--world", default="go2w_training")
    parser.add_argument("--model", default="go2w")
    parser.add_argument("--namespace", default="/go2w_sim")
    parser.add_argument("--agent-id", default="go2w_sim")
    parser.add_argument("--odom")
    parser.add_argument("--joints", help="ROS JointState topic for synchronized wheel-leg trajectory")
    parser.add_argument("--world-sdf", type=Path)
    parser.add_argument("--roof", help="Static box collision in active SDF, model/link/collision. Omit for open-space probes.")
    parser.add_argument("--place", type=float, nargs=4, metavar=("X", "Y", "Z", "YAW"),
                        help="Optional test-only Gazebo placement in world metres and yaw radians")
    parser.add_argument("--min-drop", type=float, default=0.05)
    parser.add_argument("--min-advance", type=float, default=0.15)
    parser.add_argument("--max-stop-speed", type=float, default=0.035)
    parser.add_argument("--stop-window", type=float, default=0.30)
    parser.add_argument("--min-entry-gap", type=float)
    parser.add_argument("--min-exit-gap", type=float)
    parser.add_argument("--min-vertical-gap", type=float)
    parser.add_argument("--max-stand-joint-error", type=float, help="Maximum posture-joint error in radians")
    parser.add_argument("--max-stand-height-error", type=float)
    parser.add_argument("--max-stand-attitude-error", type=float, help="Maximum error in each Euler angle, radians")
    parser.add_argument("--post-seconds", type=float, default=2.5)
    parser.add_argument("--timeout", type=float, default=90)
    args = parser.parse_args()
    bounds = (args.min_drop, args.min_advance, args.max_stop_speed, args.stop_window,
              args.post_seconds, args.timeout)
    if not all(math.isfinite(v) and v > 0 for v in bounds) or not isinstance(args.params, dict):
        parser.error("Positive finite limits and a --params JSON object are required")
    if args.place and not all(math.isfinite(v) for v in args.place):
        parser.error("--place values must be finite")
    if args.roof and (not args.world_sdf or len(args.roof.split("/")) != 3):
        parser.error("--roof requires model/link/collision and --world-sdf")
    gaps = (args.min_entry_gap, args.min_exit_gap, args.min_vertical_gap)
    stance = (args.max_stand_joint_error, args.max_stand_height_error, args.max_stand_attitude_error)
    if any(v is not None and (not math.isfinite(v) or v < 0) for v in gaps + stance):
        parser.error("Clearance and stand recovery limits must be finite and non-negative")
    if any(v is not None for v in gaps) and not args.roof:
        parser.error("Clearance limits require --roof")
    if args.max_stand_joint_error is not None and not args.joints:
        parser.error("--max-stand-joint-error requires --joints")
    roof = roof_bounds(args.world_sdf, args.roof) if args.roof else None
    args.output.parent.mkdir(parents=True, exist_ok=True)
    rclpy.init(args=[])
    node = Trial(args)
    data = {"capability": args.capability, "mission_id": node.mission, "roof": roof}
    passed = False
    try:
        passed = run(node, args, roof, data)
    except (RuntimeError, TimeoutError, KeyboardInterrupt) as exc:
        data["error"] = str(exc) or type(exc).__name__
        if node.started is not None and node.terminal is None:
            try:
                if node.cancel.wait_for_service(timeout_sec=3):
                    future = node.cancel.call_async(CancelTask.Request(agent_id=args.agent_id, mission_id=node.mission))
                    wait_for(node, future.done, 4)
                    data["cancel_ack"] = bool(future.done() and future.result() and future.result().success)
                    wait_for(node, lambda: node.terminal, 5)
                    data["cancel_terminal"] = node.terminal
            except RuntimeError as error:
                data["cancel_error"] = str(error)
    finally:
        data["states"] = node.states
        data["samples"] = node.samples
        if args.joints:
            data["joint_topic"] = args.joints
            data["joint_samples"] = node.joint_samples
        node.destroy_node()
        if rclpy.ok():
            rclpy.shutdown()
        args.output.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps({k: v for k, v in data.items() if k not in ("samples", "joint_samples")}, ensure_ascii=False))
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
