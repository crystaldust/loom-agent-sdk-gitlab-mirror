#!/usr/bin/env python3
"""Run sequential, evidence-based GO2-W simulation acceptance in the current Bundle."""
import argparse
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile
import time
from xml.etree import ElementTree

from resume_record import in_workspace, lock_record, read_record, utc_now, write_record

HERE = Path(__file__).resolve().parent
DEFAULT_SETUP = ("/opt/ros/humble/setup.bash", "/opt/go2w-install/local_setup.bash",
                 "/opt/go2w-release/local_setup.bash")
LIMITS = {
    "min_entry_gap": "--min-entry-gap",
    "min_exit_gap": "--min-exit-gap",
    "min_vertical_gap": "--min-vertical-gap",
    "max_stand_joint_error": "--max-stand-joint-error",
    "max_stand_height_error": "--max-stand-height-error",
    "max_stand_attitude_error": "--max-stand-attitude-error",
}


def load_matrix(path):
    data = json.loads(path.read_text())
    if not isinstance(data, dict) or not data.get("capability") or not isinstance(data.get("cases"), list) or not data["cases"]:
        raise ValueError("Matrix requires a capability and one or more cases")
    if "roof" in data and (not isinstance(data["roof"], str) or len(data["roof"].split("/")) != 3):
        raise ValueError("roof must be model/link/collision")
    limits = data.get("limits", {})
    if set(limits) - LIMITS.keys() or any(not isinstance(x, (int, float)) or not math.isfinite(x) or x < 0 for x in limits.values()):
        raise ValueError("Unknown or invalid acceptance limit")
    names = set()
    for case in data["cases"]:
        name = case["name"]
        if not re.fullmatch(r"[a-z][a-z0-9_-]{0,62}", name) or name in names:
            raise ValueError(f"Invalid or duplicate case name: {name}")
        names.add(name)
        place = case.get("place", [])
        if len(place) != 4 or any(not math.isfinite(value) for value in place):
            raise ValueError(f"{name}: place requires four finite values")
        if not isinstance(case.get("params", {}), dict):
            raise ValueError(f"{name}: params must be an object")
        expected = case["expect"]
        if expected not in ("success", "rejection", "freeze"):
            raise ValueError(f"{name}: unknown expectation")
        if expected != "success" and not case.get("reason"):
            raise ValueError(f"{name}: expected rejections require a matching runtime reason")
        if "reason" in case:
            re.compile(case["reason"])
        if expected == "freeze":
            re.compile(case["freeze_after"])
        if case.get("posture") not in (None, "standing", "low"):
            raise ValueError(f"{name}: unknown stationary posture")
    return data


def overlay_environment(files, partition):
    initial = {**os.environ, "ROS_LOCALHOST_ONLY": "1", "GZ_PARTITION": partition,
               "PYTHONDONTWRITEBYTECODE": "1"}
    raw = subprocess.check_output(
        ["bash", "-c", 'set -e; for overlay in "$@"; do source "$overlay" >&2; done; env -0',
         "go2w-overlays", *files],
        env=initial, timeout=20,
    )
    return dict(item.decode().split("=", 1) for item in raw.split(b"\0") if item)


def evidence_command(command, log, env, timeout):
    with log.open("w") as output:
        return subprocess.run(command, stdout=output, stderr=subprocess.STDOUT, env=env,
                              timeout=timeout).returncode


def preflight(args, matrix, folder, env, *, motion=False):
    command = [sys.executable, str(HERE / "preflight.py"), "--world", args.world,
               "--namespace", args.namespace, "--agent-id", args.agent_id,
               "--odom", args.odom, "--joints", args.joints, "--require-3d", "--require-joints",
               "--capability", matrix["capability"], "--timeout", "45"]
    if args.nav2:
        command.append("--nav2")
    if motion:
        command.append("--motion")
    result = evidence_command(command, folder / "preflight.log", env, 55)
    if result:
        raise RuntimeError(f"Preflight failed; see {folder / 'preflight.log'}")
    verify = ["bash", str(HERE / "build-plugin.sh"), "verify", str(args.plugin.parent),
              args.plugin.name, args.executor_log]
    if evidence_command(verify, folder / "plugin-load.log", env, 10):
        raise RuntimeError(f"Current executor has not loaded the built plugin; see {folder / 'plugin-load.log'}")


def restart(args, folder, env):
    command = [sys.executable, args.supervisor]
    for action in ("stop", "start"):
        result = evidence_command(command + [action], folder / f"sim-{action}.log", env, 35)
        if result:
            raise RuntimeError(f"Simulator {action} failed; see {folder / f'sim-{action}.log'}")


def world_pause(world, paused, env):
    request = f"pause: {'true' if paused else 'false'}"
    command = ["gz", "service", "-s", f"/world/{world}/control",
               "--reqtype", "gz.msgs.WorldControl", "--reptype", "gz.msgs.Boolean",
               "--timeout", "1800", "--req", request]
    with tempfile.TemporaryDirectory(prefix="go2w-world-") as home:
        result = subprocess.run(command, env={**env, "HOME": home}, text=True,
                                capture_output=True, timeout=5)
    if result.returncode or not re.search(r"\bdata:\s*true\b", result.stdout):
        raise RuntimeError(f"Gazebo did not confirm {request}: {result.stdout or result.stderr}")


def executor_slice(path, offset):
    with path.open(errors="replace") as log:
        log.seek(offset)
        return log.read()


def stop_trial(process):
    if process.poll() is not None:
        return
    process.send_signal(signal.SIGINT)
    try:
        process.wait(timeout=14)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=5)


def run_case(args, matrix, case, folder, env):
    timeout = float(matrix.get("timeout_s", 180))
    if not math.isfinite(timeout) or timeout <= 0 or timeout > 600:
        raise ValueError("timeout_s must be in (0, 600]")
    output = folder / "motion.json"
    command = [sys.executable, str(HERE / "verify-motion.py"), "--capability", matrix["capability"],
               "--params", json.dumps(case.get("params", {})), "--output", str(output),
               "--world", args.world, "--namespace", args.namespace, "--agent-id", args.agent_id,
               "--odom", args.odom, "--joints", args.joints, "--model", args.model,
               "--timeout", str(timeout), "--post-seconds", "3", "--place", *map(str, case["place"])]
    if matrix.get("roof"):
        command.extend(["--world-sdf", args.world_sdf, "--roof", matrix["roof"]])
    for name, value in matrix.get("limits", {}).items():
        command.extend([LIMITS[name], str(value)])

    log_path = Path(args.executor_log)
    original = log_path.stat()
    offset = original.st_size
    started = time.monotonic()
    freeze_request = freeze_end = None
    paused = False
    fault = case["expect"] == "freeze"
    with (folder / "motion.log").open("w") as log:
        child = subprocess.Popen(command, env=env, stdout=log, stderr=subprocess.STDOUT)
        try:
            while child.poll() is None:
                now = time.monotonic()
                if now - started > timeout + 45:
                    raise TimeoutError(f"{case['name']}: verifier exceeded its wall limit")
                if fault and freeze_end is None:
                    progress = executor_slice(log_path, offset)
                    if not paused and re.search(case["freeze_after"], progress):
                        # The world belongs to this case's explicit partition. Resume it even if verification fails.
                        paused = True
                        freeze_request = time.monotonic()
                        world_pause(args.world, True, env)
                    if paused and (re.search(case["reason"], progress) or time.monotonic() - freeze_request > 7):
                        if re.search(case["reason"], progress):
                            freeze_end = time.monotonic()
                        world_pause(args.world, False, env)
                        paused = False
                        if freeze_end is None:
                            raise RuntimeError("Frozen world did not reach the expected bounded failure")
                time.sleep(.1 if fault else .25)
        finally:
            try:
                if paused:
                    world_pause(args.world, False, env)
            finally:
                stop_trial(child)
    current = log_path.stat()
    if original.st_ino != current.st_ino or current.st_size < offset:
        raise RuntimeError("Executor log changed while a case was running")
    executor_log = executor_slice(log_path, offset)
    (folder / "executor.log").write_text(executor_log)
    report = json.loads(output.read_text()) if output.is_file() else {}
    observed = report.get("result") or {}
    if case["expect"] == "success":
        passed = child.returncode == 0 and observed.get("passed") is True
    else:
        # Verify the declared failure branch as well as the terminal state and physical stop.
        terminal = report.get("terminal") or {}
        passed = (child.returncode == 1 and not report.get("error")
                  and terminal.get("status", "").lower() in ("failed", "failure")
                  and bool(re.search(case["reason"], executor_log))
                  and observed.get("checks", {}).get("stopped_at_finish") is True)
        posture = case.get("posture")
        if posture == "standing":
            passed = passed and observed["checks"]["stood_up"] and not observed["checks"]["lowered_body"]
        if posture == "low":
            passed = passed and observed["checks"]["lowered_body"] and not observed["checks"]["stood_up"]
        if case.get("max_forward_m") is not None:
            passed = passed and observed["forward_distance"] <= case["max_forward_m"]
        if fault:
            passed = passed and freeze_end is not None and (freeze_end - freeze_request) <= 4.0
    return {
        "pass": bool(passed), "expect": case["expect"], "mission": report.get("mission_id"),
        "terminal": (report.get("terminal") or {}).get("status"),
        "verifier_exit": child.returncode, "wall_s": round(time.monotonic() - started, 2),
        "sim_s": observed.get("elapsed_sim_s"), "real_time_factor": observed.get("real_time_factor"),
        "entry_gap_m": observed.get("entry_gap_m"), "exit_gap_m": observed.get("exit_gap_m"),
        "vertical_gap_m": observed.get("min_vertical_gap_m"),
        "standing_joint_error_rad": (observed.get("joint_recovery") or {}).get("max_error_rad"),
        "reported_error": report.get("error"),
        "freeze_to_guard_wall_s": round(freeze_end - freeze_request, 2) if freeze_end else None,
    }


def digest(path):
    return sha256(Path(path).read_bytes()).hexdigest()


def digest_capabilities(directory):
    root = Path(directory)
    files = {path.relative_to(root).as_posix(): digest(path)
             for path in root.rglob("*") if path.is_file() and path.suffix in (".xml", ".json", ".yaml", ".yml")}
    if not files:
        raise ValueError(f"No effective capabilities at {root}")
    return sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()


def run(args, matrix):
    workspace = args.workspace.resolve()
    args.plugin = in_workspace(workspace, args.plugin)
    output = in_workspace(workspace, args.output)
    checkpoint = output / "progress.json"
    with lock_record(checkpoint):
        if args.ready:
            return ready_receipt(args, matrix, workspace, output)
        return run_suite(args, matrix, workspace, output, checkpoint)


def input_fingerprint(args, workspace):
    return {"matrix_sha256": digest(args.matrix), "plugin_sha256": digest(args.plugin),
            "world_sha256": digest(args.world_sdf),
            "capabilities_sha256": digest_capabilities(args.capabilities_dir), "workspace": str(workspace),
            "partition": args.partition, "world": args.world, "namespace": args.namespace,
            "agent_id": args.agent_id, "model": args.model, "odom": args.odom, "joints": args.joints}


def ready_receipt(args, matrix, workspace, output):
    started = time.monotonic()
    receipt = {"ready": False, "stage": "overlay", "overlays": list(args.setup or DEFAULT_SETUP)}
    try:
        env = overlay_environment(receipt["overlays"], args.partition)
        if args.restart:
            receipt["stage"] = "restart"
            restart(args, output, env)
        receipt["stage"] = "preflight"
        preflight(args, matrix, output, env, motion=True)
        receipt["stage"] = "fingerprint"
        executor = Path(args.executor_log)
        with executor.open(errors="replace") as log:
            startup = None
            for line in log:
                if "Agent executor ready" in line:
                    startup = line.strip()
        if startup is None:
            raise ValueError("Missing active executor startup")
        startup = re.sub(r"\x1b\[[0-9;]*m", "", startup)
        active_dir = re.search(r"capabilities_dir=(.+)$", startup)
        if active_dir and Path(active_dir[1].strip()).resolve() != Path(args.capabilities_dir).resolve():
            raise ValueError(f"Executor capabilities directory differs: {active_dir[1]}")
        world = ElementTree.parse(args.world_sdf)
        receipt.update(
            fingerprint=input_fingerprint(args, workspace),
            world_sdf=str(Path(args.world_sdf).resolve()),
            physics_step_s=world.findtext(".//physics/max_step_size"),
            executor_startup=startup,
            executor_log=str(executor),
            checks=json.loads((output / "preflight.log").read_text()),
            plugin_load=(output / "plugin-load.log").read_text().strip(),
            ready=True, stage="ready",
        )
    except (OSError, RuntimeError, ValueError, ElementTree.ParseError, subprocess.SubprocessError) as error:
        receipt["error"] = str(error)
    receipt["wall_s"] = round(time.monotonic() - started, 3)
    path = output / "readiness-receipt.json"
    write_record(path, receipt)
    print(json.dumps({"receipt": str(path), "ready": receipt["ready"], "stage": receipt["stage"],
                      "error": receipt.get("error")}, ensure_ascii=False), flush=True)
    return 0 if receipt["ready"] else 1


def run_suite(args, matrix, workspace, output, checkpoint):
    progress = read_record(checkpoint)
    plan = [case["name"] for case in matrix["cases"]]
    fingerprint = input_fingerprint(args, workspace)
    prior = progress.get("fingerprint")
    if prior and (not args.resume or prior != fingerprint):
        raise ValueError("Use --resume only for the same Bundle, cases, fixture and plugin SHA-256; otherwise use a new output folder")
    progress.update(fingerprint=fingerprint, stage="preflight", next=plan[0])
    progress.setdefault("started_at", utc_now())
    write_record(checkpoint, progress)

    env = overlay_environment(args.setup or DEFAULT_SETUP, args.partition)
    preflight(args, matrix, output, env, motion=bool(matrix.get("roof")))
    for case in matrix["cases"]:
        name = case["name"]
        known = progress["cases"].get(name)
        if known and known.get("pass"):
            continue
        suffix = (known or {}).get("attempt", 0) + 1
        folder = output / f"{name}-{suffix:02d}"
        while folder.exists():
            suffix += 1
            folder = output / f"{name}-{suffix:02d}"
        folder.mkdir()
        progress.update(stage=f"running {name}", next=name)
        progress["cases"][name] = {"attempt": suffix, "directory": str(folder.relative_to(workspace))}
        write_record(checkpoint, progress)
        try:
            if case.get("restart_before"):
                restart(args, folder, env)
                preflight(args, matrix, folder, env, motion=bool(matrix.get("roof")))
            if (digest(args.plugin) != fingerprint["plugin_sha256"]
                    or digest(args.world_sdf) != fingerprint["world_sha256"]
                    or digest_capabilities(args.capabilities_dir) != fingerprint["capabilities_sha256"]):
                raise RuntimeError("Plugin, active world or effective capabilities changed during suite execution")
            result = run_case(args, matrix, case, folder, env)
        except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
            result = {"pass": False, "error": str(error)}
        progress["cases"][name].update(result)
        remaining = [value for value in plan if not progress["cases"].get(value, {}).get("pass")]
        progress.update(stage="waiting for remaining cases" if remaining else "complete",
                        next=remaining[0] if remaining else None)
        write_record(checkpoint, progress)
        print(json.dumps({"case": name, **result}, ensure_ascii=False), flush=True)
        if not result["pass"]:
            return 1
    progress.update(stage="complete", next=None)
    write_record(checkpoint, progress)
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--matrix", type=Path, required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--plan", action="store_true", help="Validate and print case names without starting a trial")
    mode.add_argument("--ready", action="store_true", help="Write a runtime readiness receipt without issuing a task")
    parser.add_argument("--restart", action="store_true", help="With --ready, restart this Bundle's managed simulator first")
    parser.add_argument("--workspace", type=Path, default=Path.cwd())
    parser.add_argument("--output", default="delivery/acceptance")
    parser.add_argument("--world-sdf", default="/tmp/go2w-sim/world.sdf")
    parser.add_argument("--executor-log", default="/tmp/go2w-sim/executor.log")
    parser.add_argument("--capabilities-dir", default="/tmp/go2w-sim/capabilities")
    parser.add_argument("--plugin", default="install/test-plugins/libgo2w_crawl.so")
    parser.add_argument("--supervisor", default="/opt/loom-desktop/go2w-sim.py")
    parser.add_argument("--setup", action="append")
    parser.add_argument("--partition", default="go2w-simulator")
    parser.add_argument("--world", default="go2w_training")
    parser.add_argument("--namespace", default="/go2w_sim")
    parser.add_argument("--agent-id", default="go2w_sim")
    parser.add_argument("--model", default="go2w")
    parser.add_argument("--odom")
    parser.add_argument("--joints")
    parser.add_argument("--nav2", action="store_true")
    parser.add_argument("--resume", action="store_true")
    args = parser.parse_args()
    if args.restart and not args.ready:
        parser.error("--restart requires --ready")
    if args.resume and args.ready:
        parser.error("--resume applies to the acceptance matrix")
    args.odom = args.odom or f"{args.namespace}/gazebo/odom"
    args.joints = args.joints or f"{args.namespace}/joint_states"
    try:
        matrix = load_matrix(args.matrix)
        if args.plan:
            print(json.dumps({case["name"]: case["expect"] for case in matrix["cases"]}, ensure_ascii=False))
            return 0
        return run(args, matrix)
    except (OSError, RuntimeError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print(error, file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
