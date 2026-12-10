"""One stock QYWX SITL launcher, one request and an owned process tree."""
import argparse
import ctypes
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time

clock = time.monotonic


def save(path, value):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n")
    tmp.replace(path)


def current_tree():
    # A subreaper retains even children detached by the launcher's setsid.
    tree = {}
    for path in Path("/proc").glob("[0-9]*/stat"):
        try:
            fields = path.read_text().rsplit(")", 1)[1].split()
            tree.setdefault(int(fields[1]), []).append((int(path.parent.name), fields[0]))
        except (OSError, ValueError, IndexError):
            continue
    queue, live = [os.getpid()], []
    while queue:
        parent = queue.pop()
        for pid, state in tree.get(parent, []):
            if state != "Z":
                live.append(pid)
                queue.append(pid)
    return live


def stop_tree(process):
    for sig, grace in [(signal.SIGINT, 2), (signal.SIGTERM, 2), (signal.SIGKILL, 2)]:
        for pid in reversed(current_tree()):
            try:
                os.kill(pid, sig)
            except ProcessLookupError:
                pass
        until = clock() + grace
        while clock() < until:
            process.poll()
            if not current_tree():
                # Reap adopted processes. The supervisor owns no unrelated children.
                try:
                    while os.waitpid(-1, os.WNOHANG)[0]:
                        pass
                except ChildProcessError:
                    pass
                if not current_tree():
                    return
            time.sleep(.1)
    raise RuntimeError(f"Stack cleanup incomplete: {current_tree()}")


def prearm(path):
    try:
        info = json.loads(path.read_text())
        return info["ready"] is True and 0 <= clock() - info["t_mono_s"] < 4
    except (OSError, ValueError, KeyError, TypeError):
        return False


def transact(node, proc, args, mission, record, start):
    import rclpy
    from agent_interfaces.msg import AgentState, TaskEvent
    from agent_interfaces.srv import ExecuteTask, ListCapabilities
    from rclpy.qos import DurabilityPolicy, QoSProfile

    out = args.output
    prefix = "/agent/" + mission["agent_id"]
    execute = node.create_client(ExecuteTask, prefix + "/execute_task")
    catalog = node.create_client(ListCapabilities, prefix + "/list_capabilities")
    states, events = record["states"], record["events"]
    mission_id = mission["mission_id"]
    terminal = {"Succeeded", "Failed", "Rejected", "Canceled", "Cancelled"}
    truth = out / "ground-truth.log"

    def state(msg):
        if msg.mission_id != mission_id:
            return
        states.append(dict(status=msg.status, capability_id=msg.capability_id, error=msg.error_code))
        if msg.status in terminal and "terminal_s" not in record:
            record["terminal_s"] = clock() - start
            record["terminal_truth_bytes"] = truth.stat().st_size
            record["truth_age_s"] = time.time() - truth.stat().st_mtime

    def event(msg):
        if msg.mission_id == mission_id:
            events.append(dict(kind=msg.kind, message=msg.message, capability_id=msg.capability_id))

    node.create_subscription(AgentState, prefix + "/agent_state", state,
                             QoSProfile(depth=16, durability=DurabilityPolicy.TRANSIENT_LOCAL))
    node.create_subscription(TaskEvent, prefix + "/task_events", event, 40)

    def wait(predicate, budget, label):
        until = clock() + budget
        while not predicate():
            if proc.poll() is not None and not (out / "flight-result.json").exists():
                raise RuntimeError(f"Launcher exited during {label}, inspect launcher.log and flight.log")
            if clock() >= until:
                raise TimeoutError(label)
            rclpy.spin_once(node, timeout_sec=.1)

    def submit(body):
        future = execute.call_async(ExecuteTask.Request(request_json=json.dumps(body, allow_nan=False)))
        wait(future.done, 10, "task reply")
        return json.loads(future.result().response_json)

    wait(lambda: execute.service_is_ready() and catalog.service_is_ready()
         and prearm(out / "prearm.json") and truth.exists() and truth.stat().st_size > 0,
         args.ready_timeout, "services, prearm and Gazebo")
    query = catalog.call_async(ListCapabilities.Request())
    wait(query.done, 10, "live catalog")
    caps = sorted(query.result().capability_ids)
    record.update(ready_s=clock() - start, capabilities=caps)
    missing = {s["capability_id"] for s in mission["steps"]} - set(caps)
    if missing:
        raise RuntimeError(f"Capabilities absent: {sorted(missing)}")
    if args.reject:
        negative = json.loads(args.reject.read_text())
        if negative["mission_id"] == mission_id or negative["agent_id"] != mission["agent_id"]:
            raise ValueError("Use a separate negative mission ID for the same agent")
        reply = submit(negative)
        record["negative"] = {"request": negative, "response": reply}
        if reply.get("accepted") is not False or reply.get("status") != "Rejected":
            raise RuntimeError("Negative request was not rejected")
    if states or events:
        raise RuntimeError("Stale state for this mission before submission")
    record.update(submit_s=clock() - start, start_truth_bytes=truth.stat().st_size)
    record["submission"] = reply = submit(mission)
    if reply.get("accepted") is not True or reply.get("mission_id") != mission_id:
        raise RuntimeError(f"Request not accepted for this mission: {reply}")
    wait(lambda: states and states[-1]["status"] in terminal, args.task_timeout, "terminal state")
    if states[-1]["status"] != "Succeeded":
        raise RuntimeError(f"Mission failed: {states[-1]}")
    wait(lambda: any(e["kind"] == TaskEvent.TASK_COMPLETED for e in events)
         and (out / "flight-result.json").is_file(), 5, "completion and flight receipt")
    record["step_ids"] = [e["message"] for e in events if e["kind"] == TaskEvent.STEP_COMPLETED]
    if record["step_ids"] != [s["step_id"] for s in mission["steps"]]:
        raise RuntimeError("Step sequence mismatch")
    if json.loads((out / "qywx-request.json").read_text()) != mission:
        raise RuntimeError("Executor request mismatch")
    if json.loads((out / "flight-result.json").read_text()).get("passed") is not True:
        raise RuntimeError("Flight did not pass")
    record["passed"] = True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="new evidence directory")
    parser.add_argument("mission", type=Path, help="QYWX JSON mission")
    parser.add_argument("--reject", type=Path, help="negative JSON mission to check before the positive")
    parser.add_argument("--ready-timeout", type=int, default=120)
    parser.add_argument("--task-timeout", type=int, default=180)
    args = parser.parse_args()
    if os.environ.get("AEROSTACK2_SITL_TEST") != "1" or os.environ.get("ROS_LOCALHOST_ONLY") != "1":
        parser.error("Requires the isolated local SITL environment")
    if {p.name for p in Path("/sys/class/net").iterdir()} != {"lo"}:
        parser.error("Requires a network=none SITL container")
    work = Path(os.environ.get("QYWX_WORKSPACE", "/workspace"))
    sim = work / "src/uav_qywx/sim/aerostack2"
    mission = json.loads(args.mission.read_text())
    if mission.get("agent_id") != "uav1" or not mission.get("mission_id") or not mission.get("steps"):
        parser.error("Expected a nonempty uav1 mission")
    if not (sim / "start.sh").is_file() or min(args.ready_timeout, args.task_timeout) <= 0:
        parser.error("Check QYWX_WORKSPACE and timeouts")
    out = args.output = args.output.resolve()
    out.mkdir(parents=True, exist_ok=False)
    start = clock()
    proc = node = None
    record = dict(mission_id=mission["mission_id"], states=[], events=[], passed=False)
    save(out / "requested.json", mission)

    def cancel(signum, frame):
        raise InterruptedError(f"Signal {signum}")

    try:
        import rclpy
        from agent_interfaces.msg import AgentState, TaskEvent  # validate before launching
        from agent_interfaces.srv import ExecuteTask, ListCapabilities
        if ctypes.CDLL(None).prctl(36, 1, 0, 0, 0):  # PR_SET_CHILD_SUBREAPER
            raise RuntimeError("Linux child subreaper unavailable")
        for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            signal.signal(sig, cancel)
        rclpy.init(args=[], signal_handler_options=rclpy.signals.SignalHandlerOptions.NO)
        node = rclpy.create_node("sitl_case_observer")
        with (out / "launcher.log").open("w") as log:
            proc = subprocess.Popen(["bash", sim / "start.sh", out, "qywx"], cwd=sim,
                                    env=dict(os.environ, QYWX_EXIT_AFTER_MISSION="0"),
                                    stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
        transact(node, proc, args, mission, record, start)
    except Exception as exc:
        record["error"] = f"{type(exc).__name__}: {exc}"
    finally:
        for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            signal.signal(sig, signal.SIG_IGN)
        cleanup = clock()
        try:
            if proc is not None:
                stop_tree(proc)
            if node is not None:
                node.destroy_node()
                rclpy.try_shutdown()
        except Exception as exc:
            record.update(passed=False, cleanup_error=str(exc))
        record.update(cleanup_s=clock() - cleanup, total_s=clock() - start)
        save(out / "qywx-result.json", record)
        print(json.dumps(record, ensure_ascii=False))
    return int(not record["passed"])


if __name__ == "__main__":
    sys.exit(main())
