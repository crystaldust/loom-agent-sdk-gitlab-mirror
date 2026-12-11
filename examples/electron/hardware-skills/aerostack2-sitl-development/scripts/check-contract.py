#!/usr/bin/env python3
"""1-second offline QYWX UAV contract verifier (zero Gazebo / PX4 startup).

Checks before an expensive 80s SITL cold-start:
1. Python syntax compilation of flight.py and qywx-executor.py.
2. Both capabilities_manifest.json files parse as valid JSON and declare <capability_id>.
3. Live Executor.list_capabilities returns <capability_id> + legacy ('takeoff', 'goto_waypoints', 'return').
4. A single-step request built from the manifest's own declared 'default' params is Accepted by Executor.execute.
5. Negative radius/height/speed parameter (< 0) is synchronously Rejected by Executor.execute.
6. Legacy three-step-mission.json is still Accepted by a fresh Executor instance.
7. Optional --mission <pos.json> is Accepted and --reject <neg.json> is Rejected.
"""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile

sys.dont_write_bytecode = True


def load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Cannot load module from {path}")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


def check_manifests(aerostack_dir: Path, cap_id: str):
    uav_root = aerostack_dir.parents[1]
    runtime_manifest_path = aerostack_dir / "capabilities_manifest.json"
    top_manifest_path = uav_root / "capabilities_uav" / "capabilities_manifest.json"

    for label, p in [("runtime sim/aerostack2", runtime_manifest_path), ("top capabilities_uav", top_manifest_path)]:
        if not p.is_file():
            raise AssertionError(f"Missing {label} manifest: {p}")
        data = json.loads(p.read_text(encoding="utf-8"))
        ids = [c.get("id") for c in data.get("capabilities", []) if isinstance(c, dict)]
        if cap_id not in ids:
            raise AssertionError(f"{label} manifest ({p}) does not declare capability '{cap_id}'; found {ids}")
        for base_id in ("takeoff", "goto_waypoints", "return"):
            if base_id not in ids:
                raise AssertionError(f"{label} manifest ({p}) dropped legacy capability '{base_id}'")


def main():
    ap = argparse.ArgumentParser(description="1-second offline QYWX UAV contract verifier")
    ap.add_argument("capability_id", help="New capability ID expected in ListCapabilities & ExecuteTask")
    ap.add_argument("--workdir", type=Path, default=Path.cwd(), help="Path to sim/aerostack2 directory")
    ap.add_argument("--mission", type=Path, default=None, help="Optional positive mission JSON file")
    ap.add_argument("--reject", type=Path, default=None, help="Optional negative mission JSON file expected to be Rejected")
    args = ap.parse_args()

    aerostack_dir = args.workdir.resolve()
    if not (aerostack_dir / "qywx-executor.py").is_file():
        candidate = aerostack_dir / "sim" / "aerostack2"
        if (candidate / "qywx-executor.py").is_file():
            aerostack_dir = candidate
        else:
            raise SystemExit(f"FAIL: qywx-executor.py not found in {aerostack_dir}")

    # 1. Syntax check (in-memory, zero __pycache__ side effects)
    for fname in ("flight.py", "qywx-executor.py"):
        fpath = aerostack_dir / fname
        compile(fpath.read_text(encoding="utf-8"), str(fpath), "exec")

    # 2. Static manifest check
    check_manifests(aerostack_dir, args.capability_id)

    # 3. In-process ROS service handler check (auto-bootstrap ROS env if caller forgot to source setup.bash)
    try:
        import rclpy
        from agent_interfaces.srv import ExecuteTask, ListCapabilities
    except ModuleNotFoundError:
        if os.environ.get("_LOOM_CONTRACT_BOOTSTRAPPED") == "1":
            raise
        bootstrap = (
            "source /opt/ros/humble/setup.bash && "
            'source "${WORKSPACE_INSTALL:-${QYWX_WORKSPACE:-/workspace}/install}/setup.bash" && '
            'export _LOOM_CONTRACT_BOOTSTRAPPED=1 && exec python3 -B "$@"'
        )
        os.execvp("bash", ["bash", "-c", bootstrap, "check-contract", __file__, *sys.argv[1:]])

    os.environ.setdefault("FLIGHT_NAMESPACE", "uav1")
    sys.path.insert(0, str(aerostack_dir))
    load_module("flight", aerostack_dir / "flight.py")
    exec_mod = load_module("qywx_executor_under_test", aerostack_dir / "qywx-executor.py")

    rclpy.init(args=[])
    node_seq = 0
    try:
        def call_execute(payload_dict: dict) -> dict:
            nonlocal node_seq
            node_seq += 1
            with tempfile.TemporaryDirectory(prefix="qywx-contract-") as tmp:
                node = rclpy.create_node(f"contract_check_node_{node_seq}")
                try:
                    ex = exec_mod.Executor(node, Path(tmp), "uav1")
                    req = ExecuteTask.Request(request_json=json.dumps(payload_dict))
                    res = ex.execute(req, ExecuteTask.Response())
                    return json.loads(res.response_json)
                finally:
                    ex.flight.track.close()
                    node.destroy_node()

        with tempfile.TemporaryDirectory(prefix="qywx-list-") as tmp:
            node = rclpy.create_node("contract_list_node_0")
            try:
                ex = exec_mod.Executor(node, Path(tmp), "uav1")
                list_res = ex.list_capabilities(ListCapabilities.Request(), ListCapabilities.Response())
                live_ids = list(list_res.capability_ids)
                live_manifest = json.loads(list_res.manifest_json or "{}")
            finally:
                ex.flight.track.close()
                node.destroy_node()

        if args.capability_id not in live_ids:
            raise AssertionError(f"ListCapabilities returned {live_ids}; missing '{args.capability_id}'")
        for base_id in ("takeoff", "goto_waypoints", "return"):
            if base_id not in live_ids:
                raise AssertionError(f"ListCapabilities missing legacy capability '{base_id}': {live_ids}")

        cap_entry = next(
            (c for c in live_manifest.get("capabilities", []) if isinstance(c, dict) and c.get("id") == args.capability_id),
            None,
        )
        if not cap_entry:
            raise AssertionError(f"ListCapabilities manifest_json missing entry for '{args.capability_id}'")

        spec = cap_entry.get("params", {}) if isinstance(cap_entry.get("params"), dict) else {}
        default_params = {
            k: v["default"]
            for k, v in spec.items()
            if isinstance(v, dict) and v.get("default") is not None
        }
        missing_req = [k for k, v in spec.items() if isinstance(v, dict) and v.get("required") and k not in default_params]
        if missing_req:
            raise AssertionError(f"Required params in manifest lack 'default' values (host gate calls with defaults!): {missing_req}")

        # 4. Synthesized default mission check (exact same construction as host gate)
        default_mission = {
            "mission_id": "contract-default-check",
            "agent_id": "uav1",
            "steps": [{"step_id": "step_1", "capability_id": args.capability_id, "params": default_params}],
        }
        default_reply = call_execute(default_mission)
        if not default_reply.get("accepted"):
            raise AssertionError(
                f"Executor REJECTED its own manifest default parameters {default_params}: {default_reply}"
            )

        # 5. Negative dimension/speed check across all positive-magnitude parameters (especially radius)
        neg_keys = [
            k for k in dict.fromkeys(list(spec) + list(default_params))
            if any(tok in k.lower() for tok in ("radius", "alt", "height", "speed", "turn"))
            and "min" not in k.lower() and "max" not in k.lower()
            and isinstance(default_params.get(k, 1.0), (int, float))
            and not isinstance(default_params.get(k, 1.0), bool)
        ]
        for nk in neg_keys:
            bad_params = dict(default_params)
            bad_params[nk] = -1.0
            bad_reply = call_execute({
                "mission_id": f"contract-neg-{nk}",
                "agent_id": "uav1",
                "steps": [{"step_id": "step_neg", "capability_id": args.capability_id, "params": bad_params}],
            })
            if bad_reply.get("accepted"):
                raise AssertionError(f"Executor erroneously ACCEPTED negative parameter {nk}=-1.0: {bad_reply}")

        # 6. Legacy three-step mission check
        legacy_file = aerostack_dir / "three-step-mission.json"
        if legacy_file.is_file():
            legacy_reply = call_execute(json.loads(legacy_file.read_text(encoding="utf-8")))
            if not legacy_reply.get("accepted"):
                raise AssertionError(f"Executor REJECTED legacy three-step-mission.json: {legacy_reply}")

        # 7. Optional explicit positive/negative files
        if args.mission:
            pos_reply = call_execute(json.loads(args.mission.read_text(encoding="utf-8")))
            if not pos_reply.get("accepted"):
                raise AssertionError(f"Executor REJECTED --mission {args.mission}: {pos_reply}")
        if args.reject:
            neg_reply = call_execute(json.loads(args.reject.read_text(encoding="utf-8")))
            if neg_reply.get("accepted"):
                raise AssertionError(f"Executor erroneously ACCEPTED --reject {args.reject}: {neg_reply}")

        print(json.dumps({
            "ok": True,
            "capability_id": args.capability_id,
            "live_capabilities": live_ids,
            "verified_default_params": default_params,
            "negative_params_rejected": neg_keys,
            "legacy_three_step_accepted": legacy_file.is_file(),
        }, ensure_ascii=False))
    finally:
        rclpy.try_shutdown()


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"CONTRACT_CHECK_FAILED: {exc}", file=sys.stderr)
        raise SystemExit(1)
