#!/usr/bin/env python3
"""Check a running GO2-W Gazebo instance without submitting a task."""
import argparse
import json
import math
import re
import time
from collections import defaultdict, deque

import rclpy
from agent_interfaces.srv import ExecuteTask, ListCapabilities
from lifecycle_msgs.srv import GetState
from nav_msgs.msg import Odometry
from rclpy.node import Node
from rclpy.qos import qos_profile_sensor_data
from rosgraph_msgs.msg import Clock
from sensor_msgs.msg import JointState, LaserScan
from unitree_go.msg import SportModeState

from pose_window import with_position_speed
from sim_support import gz_service, sample_pose, stamp, wait_for
from strict_stand_probe import SETTLE_S, stopped_tail


def motion_readiness(clocks, poses, now, stop_wall_s):
    if len(clocks) >= 2:
        elapsed = clocks[-1][0] - clocks[0][0]
        rtf = (clocks[-1][1] - clocks[0][1]) / elapsed if elapsed >= 2 and now - clocks[-1][0] <= 1 else None
    else:
        elapsed, rtf = 0.0, None
    quiet = stopped_tail(with_position_speed(poses)) if poses and now - poses[-1]["wall"] <= 1 else 0.0
    estimated_wait = rtf * stop_wall_s if rtf is not None and stop_wall_s is not None else None
    return {
        "rtf": rtf, "clock_wall_s": elapsed, "standing_quiet_sim_s": quiet,
        "stop_wall_s": stop_wall_s, "estimated_wait_sim_s": estimated_wait,
        "stop_budget_warning": estimated_wait is not None and estimated_wait < SETTLE_S * 1.5,
    }


def check(node, args):
    ns = "/" + args.namespace.strip("/")
    prefix = f"/agent/{args.agent_id}"
    names = {
        "clock": (args.clock, Clock),
        "odom": (args.odom or f"{ns}/gazebo/odom", Odometry),
        "joints": (args.joints or f"{ns}/joint_states", JointState),
        "sport": (f"{ns}/sport/state", SportModeState),
    }
    if args.nav2:
        names["lidar"] = (args.scan or f"{ns}/sensor/scan", LaserScan)

    messages = {}
    stamps = defaultdict(set)
    clocks = deque(maxlen=1600)
    poses = deque(maxlen=120)
    sport_received = None

    def receive(key, msg):
        nonlocal sport_received
        messages[key] = msg
        if key == "sport":
            sport_received = time.monotonic()
        if key == "clock":
            current = stamp(msg.clock)
            stamps[key].add(current)
            if args.motion:
                if clocks and current < clocks[-1][1]:
                    clocks.clear()
                    poses.clear()
                if not clocks or current > clocks[-1][1]:
                    now = time.monotonic()
                    clocks.append((now, current))
                    while len(clocks) > 1 and now - clocks[0][0] > 4:
                        clocks.popleft()
        elif key in ("odom", "joints"):
            stamps[key].add(stamp(msg.header.stamp))
            if args.motion and key == "odom":
                pose = sample_pose(msg)
                sport = messages.get("sport")
                now = time.monotonic()
                mode = sport.mode if sport and sport_received is not None and now - sport_received <= 1 else None
                if all(math.isfinite(v) for v in pose.values()):
                    if poses and pose["t"] < poses[-1]["t"]:
                        poses.clear()
                    if not poses or pose["t"] > poses[-1]["t"]:
                        poses.append({**pose, "wall": now, "mode": mode})

    for key, (topic, cls) in names.items():
        node.create_subscription(cls, topic, lambda msg, k=key: receive(k, msg),
                                 qos_profile_sensor_data)
    task = node.create_client(ExecuteTask, f"{prefix}/execute_task")
    catalog = node.create_client(ListCapabilities, f"{prefix}/list_capabilities")
    nav = node.create_client(GetState, f"{ns}/bt_navigator/get_state") if args.nav2 else None

    worlds = []
    world_error = None
    next_world_probe = 0.0

    def world_ready():
        nonlocal worlds, world_error, next_world_probe
        if args.world in worlds:
            return True
        if time.monotonic() < next_world_probe:
            return False
        try:
            result = gz_service("/gazebo/worlds", "gz.msgs.Empty", "gz.msgs.StringMsg_V")
            worlds = re.findall(r'^\s*data:\s*"([^"]+)"', result, flags=re.M)
            world_error = None
        except (OSError, RuntimeError) as exc:
            world_error = str(exc)
        next_world_probe = time.monotonic() + 1.0
        return args.world in worlds

    def data():
        odom = sample_pose(messages["odom"]) if "odom" in messages else None
        joint_count = len(messages["joints"].name) if "joints" in messages else 0
        sport = messages.get("sport")
        checks = {
            "clock_advancing": len(stamps["clock"]) >= 2,
            "odometry_samples": len(stamps["odom"]) >= 2 and odom is not None
                                and all(math.isfinite(v) for v in odom.values()),
            "posture_state": sport is not None,
            "executor_services": task.service_is_ready() and catalog.service_is_ready(),
        }
        if args.require_3d:
            checks["body_odometry_3d"] = odom is not None and odom["z"] > 0.05
        if args.require_joints:
            checks["joint_feedback"] = len(stamps["joints"]) >= 2 and joint_count >= 12
        if args.nav2:
            lidar = messages.get("lidar")
            checks["lidar"] = lidar is not None and any(math.isfinite(x) and x > 0 for x in lidar.ranges)
        return checks, odom, joint_count, sport

    future = None
    nav_state = None

    def catalog_ready():
        nonlocal future
        if not args.capability:
            return True
        if future is None and catalog.service_is_ready():
            future = catalog.call_async(ListCapabilities.Request())
        return future is not None and future.done()

    nav_future = None

    def nav_ready():
        nonlocal nav_future, nav_state
        if nav is None:
            return True
        if nav_future is not None and nav_future.done():
            response = nav_future.result()
            nav_state = response.current_state.label if response else None
            nav_future = None
        if nav_state == "active":
            return True
        if nav_future is None and nav.service_is_ready():
            nav_future = nav.call_async(GetState.Request())
        return False

    def ready():
        world = world_ready()
        active = nav_ready()
        listed = catalog_ready()
        if not (world and active and listed and all(data()[0].values())):
            return False
        if not args.motion:
            return True
        motion = motion_readiness(clocks, poses, time.monotonic(), args.stop_wall_s)
        return motion["rtf"] is not None and motion["rtf"] > 0 and motion["standing_quiet_sim_s"] + 1e-9 >= SETTLE_S

    wait_for(node, ready, args.timeout)
    checks, odom, joint_count, sport = data()
    checks["gazebo_world"] = args.world in worlds
    report = {
        "ready": False, "checks": checks, "worlds": worlds, "world_error": world_error,
        "home": __import__("os").environ.get("HOME"),
        "topics": {key: {"name": topic, "publishers": node.count_publishers(topic)}
                   for key, (topic, _) in names.items()},
        "odom": odom, "joint_count": joint_count, "sport_mode": sport.mode if sport else None,
    }
    if args.capability:
        response = future.result() if future is not None and future.done() else None
        checks["capability_listed"] = response is not None and all(cap in response.capability_ids for cap in args.capability)
    if args.nav2:
        checks["nav2_active"] = nav_state == "active"
        report["nav2_state"] = nav_state
    if args.motion:
        motion = motion_readiness(clocks, poses, time.monotonic(), args.stop_wall_s)
        checks["rtf_measured"] = motion["rtf"] is not None and motion["rtf"] > 0
        checks["standing_still"] = motion["standing_quiet_sim_s"] + 1e-9 >= SETTLE_S
        report["motion"] = motion
    report["ready"] = all(checks.values())
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--world", default="go2w_training")
    parser.add_argument("--namespace", default="/go2w_sim")
    parser.add_argument("--agent-id", default="go2w_sim")
    parser.add_argument("--clock", default="/clock")
    parser.add_argument("--odom")
    parser.add_argument("--joints")
    parser.add_argument("--scan")
    parser.add_argument("--require-3d", action="store_true")
    parser.add_argument("--require-joints", action="store_true")
    parser.add_argument("--nav2", action="store_true")
    parser.add_argument("--capability", action="append", help="Require this ID in the live executor catalog; repeat for multiple IDs")
    parser.add_argument("--motion", action="store_true", help="Measure the actual RTF and wait for a continuous standing window")
    parser.add_argument("--stop-wall-s", type=float, help="Report the estimated sim-time budget of the active wall-clock stop wait")
    parser.add_argument("--timeout", type=float, default=15, help="Wall-clock readiness wait in seconds")
    args = parser.parse_args()
    if not math.isfinite(args.timeout) or args.timeout <= 0:
        parser.error("--timeout must be a positive finite value")
    if args.stop_wall_s is not None and (not math.isfinite(args.stop_wall_s) or args.stop_wall_s <= 0):
        parser.error("--stop-wall-s must be a positive finite value")
    args.motion = args.motion or args.stop_wall_s is not None
    rclpy.init(args=[])
    node = Node("go2w_skill_preflight")
    try:
        result = check(node, args)
        print(json.dumps(result, ensure_ascii=False))
        return 0 if result["ready"] else 1
    finally:
        node.destroy_node()
        rclpy.shutdown()


if __name__ == "__main__":
    raise SystemExit(main())
