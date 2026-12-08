#!/usr/bin/env python3
"""Collect evidence with ROS clients owned by the host benchmark."""

import json
import math
from pathlib import Path
import subprocess
import sys
from uuid import uuid4

import rclpy
from agent_interfaces.msg import AgentState
from agent_interfaces.srv import CancelTask, ExecuteTask, ListCapabilities
from geometry_msgs.msg import Twist
from nav_msgs.msg import Odometry
from rclpy.node import Node
from rclpy.qos import DurabilityPolicy, QoSProfile, qos_profile_sensor_data
from rosgraph_msgs.msg import Clock
from unitree_go.msg import SportModeState

from sim_support import sample_pose, stamp, wait_for
from strict_stand_probe import CASES, stopped_tail


AGENT = "go2w_sim"
CAPABILITY = "go2w_stand_probe"
CONTROLLER = "/opt/loom-desktop/go2w-sim.py"
EXECUTOR_LOG = Path("/tmp/go2w-sim/executor.log")
TERMINALS = {"succeeded", "failed", "cancelled", "canceled", "aborted"}


class Capture(Node):
    def __init__(self, agent=AGENT):
        super().__init__("loom_host_stand_probe_" + uuid4().hex[:8])
        self.agent = agent
        self.clock = None
        self.mode = None
        self.samples = []
        self.states = []
        self.commands = []
        self.create_subscription(Clock, "/clock", self.on_clock, qos_profile_sensor_data)
        self.create_subscription(Odometry, f"/{agent}/gazebo/odom", self.on_odom, qos_profile_sensor_data)
        self.create_subscription(SportModeState, f"/{agent}/sport/state", self.on_mode, qos_profile_sensor_data)
        self.create_subscription(Twist, f"/{agent}/gazebo/wheel_cmd", self.on_command, qos_profile_sensor_data)
        self.create_subscription(AgentState, f"/agent/{agent}/agent_state", self.on_state,
                                 QoSProfile(depth=100, durability=DurabilityPolicy.TRANSIENT_LOCAL))
        self.execute = self.create_client(ExecuteTask, f"/agent/{agent}/execute_task")
        self.cancel = self.create_client(CancelTask, f"/agent/{agent}/cancel_task")
        self.catalog = self.create_client(ListCapabilities, f"/agent/{agent}/list_capabilities")

    def on_clock(self, msg):
        self.clock = stamp(msg.clock)

    def on_odom(self, msg):
        sample = sample_pose(msg)
        sample["mode"] = self.mode[1] if self.mode and abs(sample["t"] - self.mode[0]) <= 0.20 else None
        if not self.samples or sample["t"] != self.samples[-1]["t"]:
            self.samples.append(sample)

    def on_mode(self, msg):
        if self.clock is not None:
            self.mode = (self.clock, msg.mode)

    def on_command(self, msg):
        if self.clock is not None:
            self.commands.append({"t": self.clock, "speed": math.hypot(msg.linear.x, msg.linear.y),
                                  "yaw_rate": abs(msg.angular.z)})

    def on_state(self, msg):
        self.states.append({"t": stamp(msg.stamp), "observed_clock": self.clock,
                            "mission_id": msg.mission_id, "status": msg.status, "error_code": msg.error_code})

    def wait(self, predicate, timeout, label):
        value = wait_for(self, predicate, timeout)
        if value is None:
            raise TimeoutError(label)
        return value

    def call(self, client, request, label):
        if not client.wait_for_service(timeout_sec=30):
            raise TimeoutError(f"{label} service unavailable")
        future = client.call_async(request)
        self.wait(future.done, 15, label)
        return future.result()


def cold_start():
    for command in ("stop", "start"):
        subprocess.run([sys.executable, CONTROLLER, command], check=True,
                       stdout=sys.stderr, timeout=20)


def target_contract(start):
    location = Path("/tmp/go2w-sim/capabilities/params_schema.json")
    entry = json.loads(location.read_text())["capabilities"][CAPABILITY]
    params = entry["params"]
    yaw = start["yaw"]
    ahead = {"x": start["x"] + 0.75 * math.cos(yaw),
             "y": start["y"] + 0.75 * math.sin(yaw), "yaw": yaw}
    if "target_pose" in params:
        name, target = "target_pose", ahead
        if params[name].get("type") == "pose3d":
            target["z"] = 0.0
    elif "probe_targets" in params:
        name, target = "probe_targets", [{**ahead, "z": 0.0}]
    else:
        raise ValueError("Active schema has no supported explicit stand-probe target parameter")
    motion_params = {name: target}
    if "approach_speed_mps" in params:
        motion_params["approach_speed_mps"] = 0.15
    return name, motion_params


def executor_excerpt(mission_id):
    try:
        with EXECUTOR_LOG.open("rb") as stream:
            stream.seek(max(0, EXECUTOR_LOG.stat().st_size - 64 * 1024))
            lines = stream.read().decode("utf-8", errors="replace").splitlines()
    except OSError:
        return []
    matches = [i for i, line in enumerate(lines) if mission_id in line]
    if not matches:
        return lines[-15:]
    return lines[max(0, matches[0] - 3):matches[-1] + 8][-60:]


def record(node, case, reference):
    reject = case == CASES[2]
    node.wait(lambda: node.states and node.clock is not None and node.samples, 45, "simulator not ready")
    if node.states[-1]["status"].lower() != "idle":
        raise ValueError("Executor is not idle after cold start")

    def ready():
        samples = node.samples
        if not samples:
            return False
        return (stopped_tail(samples) >= 1.0
                and (not reject or samples[-1]["t"] - samples[0]["t"] >= 2.25))

    node.wait(ready, 45, "No low-speed standing window after cold start")
    target, params = target_contract(node.samples[-1])
    if case == CASES[1]:
        if reference is None:
            raise ValueError("Normal case did not establish the reference target")
        params = reference["request"]["params"]
    mission_id = "host_probe_" + uuid4().hex[:12]
    request = {"agent_id": AGENT, "capability_id": CAPABILITY, "mission_id": mission_id,
               "params": {} if reject else params}
    submit = node.clock
    pre = 2.25 if reject else 1.25
    if reject and node.samples[0]["t"] > submit - 2.0:
        raise ValueError("Pre-rejection sampling coverage missed at submission")
    response = json.loads(node.call(node.execute, ExecuteTask.Request(request_json=json.dumps(request)),
                                    "ExecuteTask").response_json)
    responded = node.clock
    trace = {"request": request, "target_parameter": target, "response": response,
             "submit_t": submit, "response_t": responded}
    if response.get("accepted"):
        if reject:
            node.call(node.cancel, CancelTask.Request(agent_id=AGENT, mission_id=mission_id), "CancelTask")

        def terminal():
            return next((state for state in node.states if state["mission_id"] == mission_id
                         and state["status"].lower() in TERMINALS and state["t"] >= submit
                         and state["observed_clock"] is not None
                         and abs(state["t"] - state["observed_clock"]) <= 0.10), None)

        try:
            trace["terminal"] = node.wait(terminal, 75, "No terminal executor status")
        except TimeoutError:
            node.call(node.cancel, CancelTask.Request(agent_id=AGENT, mission_id=mission_id), "CancelTask")
            trace["terminal"] = {"t": node.clock, "mission_id": mission_id, "status": "Timeout"}
    else:
        trace["terminal"] = {"t": responded, "mission_id": mission_id, "status": "Rejected"}
    until = responded + 2.25 if reject else trace["terminal"]["t"] + 0.20
    node.wait(lambda: node.samples and node.samples[-1]["t"] >= until, 24, "Missing trailing samples")
    trace["samples"] = [sample for sample in node.samples if sample["t"] >= submit - pre]
    trace["executor_excerpt"] = executor_excerpt(mission_id)
    trace["states"] = node.states
    trace["wheel_commands"] = [item for item in node.commands if item["t"] >= submit - pre]
    return trace


def main():
    rclpy.init()
    traces = {}
    problems = {}
    try:
        for case in CASES:
            node = None
            try:
                cold_start()
                node = Capture()
                ids = node.call(node.catalog, ListCapabilities.Request(), "ListCapabilities").capability_ids
                if CAPABILITY not in ids:
                    raise ValueError(f"Active executor has not loaded {CAPABILITY}")
                traces[case] = record(node, case, traces.get(CASES[0]))
            except (OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError) as error:
                problems[case] = {"message": str(error), "samples": node.samples[-1200:] if node else [],
                                  "states": node.states[-50:] if node else [],
                                  "commands": node.commands[-150:] if node else []}
            finally:
                if node is not None:
                    node.destroy_node()
        print(json.dumps({"schema": 1, "fixture": "cold-same-spawn", "traces": traces,
                          "problems": problems}, allow_nan=False))
    finally:
        rclpy.shutdown()
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
