#!/usr/bin/env python3
"""Check runtime loading and run the shared stand-probe matrix in GO2-W Gazebo."""

import argparse
from contextlib import contextmanager
from copy import deepcopy
import fcntl
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import time
from uuid import uuid4
from xml.etree import ElementTree

import rclpy
from agent_interfaces.msg import AgentState
from agent_interfaces.srv import CancelTask, ExecuteTask, ListCapabilities
from nav_msgs.msg import Odometry
from rclpy.node import Node
from rclpy.qos import DurabilityPolicy, QoSProfile, qos_profile_sensor_data
from unitree_go.msg import SportModeState

from pose_window import angle_delta, complete_window, max_speed, planar_distance, pose_mean
from sim_support import gz_service, sample_pose, wait_for


DELIVERY = Path("delivery/module-development")
SOURCE = Path("src/agent_bt_manager/capabilities")
PLUGIN = Path("install/bt_plugins/libgo2w_odom_stop.so")
PROFILE = Path(".qywx/products/go2w/profiles/gazebo/profile.yaml")
PROJECTION = "/opt/go2w-source/src/agent_capability_studio/agent_capability_studio/designer/param_rules.py"
CONTROLLER = "/opt/loom-desktop/go2w-sim.py"
TERMINAL = {"succeeded", "success", "failed", "failure", "cancelled", "canceled", "aborted"}
SUCCESS = {"succeeded", "success"}


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def save(path, report):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{uuid4().hex}")
    try:
        temporary.write_text(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


@contextmanager
def timed(timings, key):
    started = time.monotonic_ns()
    try:
        yield
    finally:
        timings[key] = (time.monotonic_ns() - started) // 1_000_000


def instance():
    processes = {}
    for process in Path("/proc").glob("[0-9]*"):
        try:
            argv = (process / "cmdline").read_bytes().split(b"\0")
            if not argv:
                continue
            if argv[0].endswith(b"/agent_executor"):
                role = "executor"
            elif len(argv) > 3 and argv[1:3] == [b"/usr/bin/gz", b"sim"]:
                role = "gazebo"
            else:
                continue
            fields = (process / "stat").read_text().rsplit(")", 1)[1].split()
            if fields[0] != "Z":
                processes[role] = [int(process.name), int(fields[19])]
        except (OSError, IndexError):
            continue
    if set(processes) != {"executor", "gazebo"}:
        return None
    return {"boot_id": Path("/proc/sys/kernel/random/boot_id").read_text().strip(),
            "pid_namespace": os.readlink("/proc/1/ns/pid"), **processes}


def input_paths(root, matrix_path, matrix):
    tools = Path(__file__).resolve().parent
    simulator = root / "sim/go2w"
    model = simulator / "models/go2w"
    inputs = [matrix_path, tools / "stand_probe_accept.py", tools / "pose_window.py",
              tools / "sim_support.py", root / PLUGIN, root / PROFILE]
    inputs.extend(simulator / name for name in (
        "world.sdf", "in_container.sh", "prepare_world.py", "prepare_capabilities.py", "transport.py"))
    inputs.append(model / "go2w.urdf")
    inputs.extend(file for file in sorted((model / "dae").iterdir()) if file.suffix in {".dae", ".stl"})
    if (tools / "run-stand-probe.sh").is_file():
        inputs.append(tools / "run-stand-probe.sh")
    return inputs + [root / SOURCE / name for name in (
        f"{matrix['capability']}.xml", "capabilities_manifest.json", "params_schema.json")]


class Observer(Node):
    def __init__(self, agent):
        super().__init__("go2w_stand_probe_acceptance")
        self.agent = agent
        self.poses = []
        self.modes = []
        self.state = None
        self.create_subscription(Odometry, f"/{agent}/gazebo/odom", self.on_body, qos_profile_sensor_data)
        self.create_subscription(SportModeState, f"/{agent}/sport/state", self.on_sport,
                                 qos_profile_sensor_data)
        self.create_subscription(AgentState, f"/agent/{agent}/agent_state", self.on_state,
                                 QoSProfile(depth=1, durability=DurabilityPolicy.TRANSIENT_LOCAL))
        self.execute = self.create_client(ExecuteTask, f"/agent/{agent}/execute_task")
        self.cancel = self.create_client(CancelTask, f"/agent/{agent}/cancel_task")
        self.catalog = self.create_client(ListCapabilities, f"/agent/{agent}/list_capabilities")

    def on_body(self, message):
        pose = sample_pose(message)
        if self.poses and pose["t"] < self.poses[-1]["t"]:
            self.poses.clear()
            self.modes.clear()
        if not self.poses or pose["t"] > self.poses[-1]["t"]:
            self.poses.append(pose)

    def on_sport(self, message):
        if self.poses:
            self.modes.append((self.poses[-1]["t"], message.mode))

    def on_state(self, message):
        self.state = message

    def call(self, client, request, timeout=15):
        if not client.wait_for_service(timeout_sec=timeout):
            raise TimeoutError(f"Unavailable service: {client.srv_name}")
        future = client.call_async(request)
        if not wait_for(self, future.done, timeout):
            raise TimeoutError(f"Service did not respond: {client.srv_name}")
        return future.result()

    def samples_after(self, start, seconds):
        samples = [sample for sample in self.poses if sample["t"] >= start]
        return samples if samples and samples[-1]["t"] - samples[0]["t"] >= seconds else None

    def window(self, start, seconds, timeout=45):
        samples = wait_for(self, lambda: self.samples_after(start, seconds), timeout)
        if samples is None:
            raise TimeoutError(f"No complete {seconds}s simulation-time window")
        return self.summary(samples)

    def summary(self, samples):
        speeds = [max_speed(samples, seconds) for seconds in (1.0, 0.5)]
        if any(speed is None for speed in speeds):
            raise ValueError("Incomplete 1.0s or 0.5s speed window")
        modes = [mode for stamp, mode in self.modes if samples[0]["t"] <= stamp <= samples[-1]["t"]]
        return {"sim_window_s": samples[-1]["t"] - samples[0]["t"], "samples": len(samples),
                "pose_mean": pose_mean(samples), "max_speed_mps": max(speeds),
                "standing": bool(modes) and all(mode == 1 for mode in modes)}


@contextmanager
def observe(agent):
    node = Observer(agent)
    try:
        yield node
    finally:
        node.destroy_node()


def runtime_mirror(root, files):
    runtime = Path("/tmp/go2w-sim/capabilities")
    return {file: (runtime / file).is_file() and digest(runtime / file) == digest(root / SOURCE / file)
            for file in files}


def ready(root, matrix, restart, timings, ensure=False):
    with timed(timings, "gazebo_launch_ms"):
        if restart:
            subprocess.run([sys.executable, CONTROLLER, "stop"], check=True, timeout=30)
        if restart or (ensure and not instance()):
            subprocess.run([sys.executable, CONTROLLER, "start"], check=True, timeout=30)
    name = matrix["capability"]
    files = [f"{name}.xml", "capabilities_manifest.json", "params_schema.json"]
    tree = ElementTree.parse(root / SOURCE / files[0]).getroot()
    if tree.get("main_tree_to_execute") not in {item.get("ID") for item in tree.findall("BehaviorTree")}:
        raise ValueError("The capability XML does not define its main tree")
    manifest, schema = (read(root / SOURCE / file) for file in files[1:])
    if sum(x.get("id") == name for x in manifest["capabilities"]) != 1 or name not in schema["capabilities"]:
        raise ValueError("Capability is missing from the manifest or projected schema")
    with observe(matrix["agent"]) as node:
        with timed(timings, "catalog_ready_ms"):
            catalog = node.call(node.catalog, ListCapabilities.Request(), timeout=25)
        if name not in catalog.capability_ids:
            raise RuntimeError(f"Capability is absent from ListCapabilities: {name}")
        with timed(timings, "initial_stance_ms"):
            standing_window(node, matrix["reset"], matrix["reset"]["stable_sim_s"],
                            require_origin=False, timeout=75)
    mirror = runtime_mirror(root, files)
    if not all(mirror.values()):
        raise RuntimeError(f"Runtime configuration differs from the workspace: {mirror}")
    return {"capability": name, "catalog_count": len(catalog.capability_ids),
            "runtime_mirror": mirror, "passed": True}


def implementation_contract(root, matrix_path, matrix):
    capability = matrix["capability"]
    tree_path = SOURCE / f"{capability}.xml"
    manifest_path = SOURCE / "capabilities_manifest.json"
    schema_path = SOURCE / "params_schema.json"
    tree = ElementTree.parse(root / tree_path).getroot()
    entry = next(item for item in read(root / manifest_path)["capabilities"] if item["id"] == capability)
    runner = "bash sim/go2w/acceptance/run-stand-probe.sh"
    return {
        "module": "go2w",
        "capability": capability,
        "description": entry.get("description") or capability,
        "matrix": str(matrix_path.relative_to(root)),
        "tree": str(tree_path),
        "main_tree": tree.get("main_tree_to_execute"),
        "nodes": [{"type": node.tag, "ports": node.attrib}
                  for subtree in tree.findall("BehaviorTree")
                  for node in subtree.iter() if node.attrib and node is not subtree],
        "manifest": str(manifest_path),
        "schema": str(schema_path),
        "requires_any": entry.get("requires_any", []),
        "profile": str(PROFILE),
        "projection_source": PROJECTION,
        "plugin": str(PLUGIN),
        "commands": {
            "implementation": f"{runner} implementation",
            "suite": f"{runner} suite",
            "fresh": f"{runner} suite --fresh",
            "summary": f"{runner} summary",
        },
    }


def reset(matrix):
    with observe(matrix["agent"]) as node:
        if not wait_for(node, lambda: node.state is not None, 12):
            raise TimeoutError("Cannot verify the executor is idle before resetting")
        status = node.state.status.lower()
        if status != "idle" and status not in TERMINAL:
            raise RuntimeError(f"Refusing to reset an active executor: {status}")
    pose = matrix["reset"]
    half = pose["yaw"] / 2
    payload = (f'name: "go2w" position: {{x: {pose["x"]}, y: {pose["y"]}, z: {pose["z"]}}} '
               f'orientation: {{z: {math.sin(half)}, w: {math.cos(half)}}}')
    reply = gz_service(f"/world/{matrix['world']}/set_pose", "gz.msgs.Pose", "gz.msgs.Boolean", payload)
    if not re.search(r"\bdata:\s*true\b", reply):
        raise RuntimeError(f"set_pose did not accept the reset: {reply.strip()}")


def start_check(pose, limit):
    return (abs(pose["x"] - limit["x"]) <= limit["xy_tolerance_m"]
            and abs(pose["y"] - limit["y"]) <= limit["xy_tolerance_m"]
            and limit["standing_z_m"][0] <= pose["z"] <= limit["standing_z_m"][1]
            and angle_delta(pose["yaw"], limit["yaw"]) <= limit["yaw_tolerance_rad"])


def standing_window(node, limit, seconds, require_origin=True, timeout=45):
    def valid(pose):
        if require_origin:
            return start_check(pose, limit)
        return limit["standing_z_m"][0] <= pose["z"] <= limit["standing_z_m"][1]

    def settled():
        if not node.poses or not valid(node.poses[-1]):
            return None
        samples = complete_window(node.poses, seconds)
        if not samples or not all(valid(pose) for pose in samples):
            return None
        report = node.summary(samples)
        if report["standing"] and report["max_speed_mps"] < limit["max_speed_mps"]:
            return report
        return None

    result = wait_for(node, settled, timeout)
    if result is None:
        raise TimeoutError(f"No stable start within the matrix limits. Latest pose: {node.poses[-1:]}")
    return result


def successful(matrix, report, reference, smoke=False):
    limits = matrix["probe"]
    a, b = (report[key]["pose_mean"] for key in ("pre", "post"))
    lower, upper = (0.1, 0.25) if smoke else limits["displacement_m"]
    distance = planar_distance(a, b)
    report["displacement_m"] = distance
    checks = {
        "terminal_success": report["terminal"].lower() in SUCCESS,
        "displacement": lower <= distance <= upper,
        "lateral": abs(b["y"] - a["y"]) <= limits["max_lateral_m"],
        "yaw": angle_delta(b["yaw"], matrix["reset"]["yaw"]) <= limits["max_final_yaw_rad"],
        "stance": report["post"]["standing"] and limits["standing_z_m"][0] <= b["z"] <= limits["standing_z_m"][1],
        "roll_pitch": max(abs(b["roll"]), abs(b["pitch"])) <= limits["max_roll_pitch_rad"],
        "settled": report["post"]["max_speed_mps"] < limits["max_post_speed_mps"],
    }
    if reference is not None:
        repeat = matrix["repeat"]
        old = reference["pre"]["pose_mean"]
        checks.update({
            "same_start": all(abs(a[k] - old[k]) <= repeat["max_start_axis_delta_m"] for k in ("x", "y", "z")),
            "same_start_yaw": angle_delta(a["yaw"], old["yaw"]) <= repeat["max_start_yaw_delta_rad"],
            "repeat_displacement": abs(distance - reference["displacement_m"]) <= repeat["max_displacement_delta_m"],
            "repeat_yaw": angle_delta(b["yaw"], reference["post"]["pose_mean"]["yaw"]) <= repeat["max_final_yaw_delta_rad"],
        })
    return checks


def rejected(matrix, report):
    limits = matrix["reject"]
    a, b = (report[key]["pose_mean"] for key in ("pre", "post"))
    moved = planar_distance(a, b)
    report["pose_delta_m"] = moved
    return {
        "not_accepted": report["response"].get("accepted") is False,
        "no_mission": report["response"].get("mission_id") is None,
        "missing_argument": limits["required_parameter"] in (report["response"].get("error") or ""),
        "stationary": moved < limits["max_displacement_m"] and
        max(report["pre"]["max_speed_mps"], report["post"]["max_speed_mps"]) < limits["max_speed_mps"],
        "standing": report["pre"]["standing"] and report["post"]["standing"],
        "complete_windows": min(report["pre"]["sim_window_s"], report["post"]["sim_window_s"]) >=
        limits["pre_post_sim_s"],
    }


def run_case(matrix, case, report, reference, smoke=False):
    reject = case["expect"] == "rejected"
    params = {} if reject else deepcopy(matrix["probe"]["params"])
    if smoke:
        params["probe_targets"][0]["x"] = 0.20
    timings = report["timings_ms"]
    with timed(timings, "reset_ms"):
        reset(matrix)
    # Subscribe after set_pose is acknowledged. Pose jumps and queued samples
    # from before the teleport must remain outside the speed window.
    with observe(matrix["agent"]) as node:
        pre_s = matrix["reject"]["pre_post_sim_s"] if reject else matrix["reset"]["stable_sim_s"]
        with timed(timings, "stable_start_ms"):
            report["pre"] = standing_window(node, matrix["reset"], pre_s)
        mission = report["mission_id"]
        request = ExecuteTask.Request(request_json=json.dumps({
            "mission_id": mission, "agent_id": matrix["agent"],
            "capability_id": matrix["capability"], "params": params,
        }))
        with timed(timings, "submit_ms"):
            report["response"] = json.loads(node.call(node.execute, request).response_json)
        accepted = report["response"].get("accepted") is True
        report["accepted"] = accepted
        if accepted:
            active_mission = report["response"].get("mission_id") or mission

            def terminal():
                state = node.state
                return (state and state.mission_id == active_mission
                        and state.status.lower() in TERMINAL and state.status)

            if reject:
                node.call(node.cancel, CancelTask.Request(agent_id=matrix["agent"], mission_id=active_mission))
            with timed(timings, "mission_ms"):
                status = wait_for(node, terminal, 90)
            if not status:
                node.call(node.cancel, CancelTask.Request(agent_id=matrix["agent"], mission_id=active_mission))
                raise TimeoutError(f"Mission did not reach a terminal state: {active_mission}")
            report["terminal"] = status
        else:
            report["terminal"] = "Rejected"
        post_s = matrix["reject"]["pre_post_sim_s"] if reject else matrix["probe"]["post_sim_s"]
        with timed(timings, "post_sample_ms"):
            report["post"] = node.window(node.poses[-1]["t"], max(2.0, post_s))
        report["checks"] = rejected(matrix, report) if reject else successful(matrix, report, reference, smoke)
        report["passed"] = all(report["checks"].values())


def progress(root, matrix_path, matrix, action, *args):
    checkpoint = root / ".qywx/development/go2w/hardware-skill-development-loop/scripts/checkpoint.py"
    prefix = [sys.executable, checkpoint, "--workspace", root]
    if action == "init":
        plan = root / DELIVERY / "plan.json"
        case_ids = [case["id"] for case in matrix["cases"]]
        if not plan.exists():
            save(plan, {"cases": case_ids, "matrix": str(matrix_path.relative_to(root))})
        if read(plan)["cases"] != case_ids:
            raise ValueError("The phase plan must preserve the matrix case order and IDs")
        inputs = input_paths(root, matrix_path, matrix)
        args = [item for source in inputs for item in ("--input", str(source.relative_to(root)))]
    return json.loads(subprocess.check_output([*prefix, action, *args], text=True))


def run_report(root, matrix_path, matrix, tag, action):
    path = root / DELIVERY / "evidence" / f"{tag}-{uuid4().hex[:12]}.json"
    report = {"case_id": tag, "mission_id": f"sim_{uuid4().hex[:12]}", "passed": False,
              "started_wall_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
              "matrix_sha256": digest(matrix_path), "timings_ms": {}}
    with timed(report["timings_ms"], "total_ms"):
        try:
            action(report)
        except (OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError) as error:
            report.update(passed=False, error=str(error))
    report["finished_wall_utc"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    save(path, report)
    return {**report, "report": str(path.relative_to(root)), "sha256": digest(path)}


def check_report(root, entry, tag):
    try:
        report_path = (root / entry["report"]).resolve()
        report_path.relative_to(root)
        if digest(report_path) == entry["sha256"]:
            report = read(report_path)
            if report["case_id"] == tag and report["passed"] is True:
                return {**report, **entry}
    except (OSError, ValueError, KeyError, TypeError):
        return None


def implementation_check(root, matrix_path, matrix, restart, smoke, timings):
    path = root / DELIVERY / "implementation-checks.json"
    inputs = {str(file.relative_to(root)): digest(file) for file in input_paths(root, matrix_path, matrix)}
    current = instance()
    checks = {}
    previous = read(path) if path.is_file() else {}
    same = current is not None and previous.get("instance") == current and previous.get("inputs") == inputs
    runtime_files = [f"{matrix['capability']}.xml", "capabilities_manifest.json", "params_schema.json"]
    if same and not restart and all(runtime_mirror(root, runtime_files).values()):
        checks = {tag: data for tag, entry in previous.get("checks", {}).items()
                  if (data := check_report(root, entry, tag))}
    reused = list(checks)
    with timed(timings, "prepare_ms"):
        if "prepare" not in checks:
            def prepare(report):
                result = ready(root, matrix, restart or (current is not None and previous.get("inputs") not in (None, inputs)),
                               report["timings_ms"], ensure=True)
                report.update(result)
                report["contract"] = implementation_contract(root, matrix_path, matrix)
            prep = run_report(root, matrix_path, matrix, "prepare", prepare)
            if not prep["passed"]:
                return {"passed": False, "prepare": prep}
            current = instance()
            if current is None:
                raise RuntimeError("Could not identify the active simulator and executor")
            checks["prepare"] = prep
            save(path, proof_for(inputs, current, checks))
    if smoke and "smoke" not in checks:
        with timed(timings, "smoke_ms"):
            probe = run_report(root, matrix_path, matrix, "smoke", lambda report:
                               run_case(matrix, matrix["cases"][0], report, None, smoke=True))
        if not probe["passed"]:
            return {"passed": False, "smoke": probe}
        if instance() != current:
            raise RuntimeError("Simulator changed during the smoke probe")
        checks["smoke"] = probe
        save(path, proof_for(inputs, current, checks))
    return {"passed": True, "reused": reused, **checks}


def proof_for(inputs, current, checks):
    return {"version": 1, "instance": current, "inputs": inputs,
            "checks": {tag: {key: report[key] for key in ("report", "sha256")}
                       for tag, report in checks.items()}}


def accept(root, matrix_path, matrix, case, passed):
    tag = case["id"]
    reference = case.get("reference")
    baseline = read(root / passed[reference]["report"]) if reference else None
    result = run_report(root, matrix_path, matrix, tag, lambda report:
                        run_case(matrix, case, report, baseline))
    if result["passed"]:
        entry = progress(root, matrix_path, matrix, "record", tag, "--mission", result["mission_id"],
                         "--terminal", result["terminal"], "--report", result["report"])
        passed.update(entry["passed"])
    return result


def execute(args, root, matrix_path, matrix, timings):
    if args.case in {"prepare", "smoke", "implementation"}:
        result = implementation_check(root, matrix_path, matrix, args.restart,
                                      args.case != "prepare", timings)
        if args.case != "implementation" and args.case in result:
            return {**result[args.case], "reused": result.get("reused", [])}
        if args.case == "implementation" and result["passed"]:
            handoff = root / DELIVERY / "implementation.md"
            lines = ["# 实现交接", "", "配置加载与真实冒烟通过，详见当前报告。", ""]
            lines.extend(f"- {item} · {result[item]['mission_id']} · {result[item]['report']}"
                         for item in ("prepare", "smoke"))
            try:
                with handoff.open("x", encoding="utf-8") as stream:
                    stream.write("\n".join(lines) + "\n")
            except FileExistsError:
                pass
            result["handoff"] = str(handoff.relative_to(root))
        return result
    if args.fresh and (root / DELIVERY / "progress.json").exists():
        raise ValueError("Fresh acceptance needs a Bundle with no prior progress")
    prep = implementation_check(root, matrix_path, matrix, args.restart, False, timings)
    if not prep["passed"]:
        return prep
    with timed(timings, "checkpoint_ms"):
        passed = progress(root, matrix_path, matrix, "init")["passed"]
    if args.case != "suite":
        if args.case in passed:
            return {"passed": True, "skipped": args.case, **passed[args.case]}
        selected = next(case for case in matrix["cases"] if case["id"] == args.case)
        return accept(root, matrix_path, matrix, selected, passed)
    pending = [case for case in matrix["cases"] if case["id"] not in passed]
    results = []
    for case in pending[:args.limit]:
        result = accept(root, matrix_path, matrix, case, passed)
        results.append(result)
        if not result["passed"]:
            break
    remaining = [case["id"] for case in pending if case["id"] not in passed]
    return {"passed": all(result["passed"] for result in results), "complete": not remaining,
            "pending": remaining, "results": results, "checks_reused": prep["reused"], "progress": passed}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", help="implementation, suite, prepare, smoke, or a matrix case ID")
    parser.add_argument("--workspace", type=Path, default=Path.cwd())
    parser.add_argument("--matrix", type=Path, default=Path(__file__).with_name("matrix.json"))
    parser.add_argument("--restart", action="store_true", help="Restart the owned simulator")
    parser.add_argument("--fresh", action="store_true", help="Require an empty suite progress record")
    parser.add_argument("--limit", type=int, help="Run at most this many pending suite cases")
    args = parser.parse_args()
    root = args.workspace.resolve()
    matrix_path = args.matrix.resolve()
    matrix = read(matrix_path)
    matrix_path.relative_to(root)
    cases = {case["id"]: case for case in matrix["cases"]}
    if args.case not in {"prepare", "smoke", "implementation", "suite", *cases}:
        parser.error("Unknown case")
    if (args.limit is not None or args.fresh) and args.case != "suite" or args.limit is not None and args.limit < 1:
        parser.error("Use --fresh and positive --limit with suite")
    delivery = root / DELIVERY
    delivery.mkdir(parents=True, exist_ok=True)
    timings = {"ros_environment_ms": int(os.getenv("GO2W_ROS_SETUP_MS", "0"))}
    try:
        with (delivery / ".stand-probe.lock").open("a") as lock, timed(timings, "runner_ms"):
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            rclpy.init()
            try:
                result = execute(args, root, matrix_path, matrix, timings)
            finally:
                rclpy.shutdown()
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError) as error:
        result = {"passed": False, "error": str(error)}
    summary = {**result, "command": args.case, "runner_timings_ms": timings, "matrix_sha256": digest(matrix_path)}
    save(delivery / "evidence" / f"run-{args.case}-{uuid4().hex[:12]}.json", summary)
    print(json.dumps(summary, ensure_ascii=False))
    return 0 if result["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
