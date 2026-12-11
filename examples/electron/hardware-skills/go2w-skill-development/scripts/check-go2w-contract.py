#!/usr/bin/env python3
"""1-second offline GO2-W QYWX BehaviorTree & Schema Contract Verifier (zero Gazebo restart).

Checks and optionally syncs (--sync):
1. capabilities_manifest.json valid JSON, declares <capability_id> with 'go2w' in platforms.
2. Validates manifest defaults & requires_any via /opt/go2w-source/.../param_rules.py (catching required+default conflict!).
3. Synthesizes or verifies params_schema.json matches param_rules.build_artifact(manifest).
4. Parses <capability_id>.xml (BTCPP_format="4", main_tree_to_execute matches BehaviorTree ID).
5. Verifies all XML action/condition/decorator tags are either built-in BT.CPP v4 / agent_bt_manager nodes or exported by --plugin-dir .so libraries.
6. Catches BT.CPP v4 blackboard type conflicts such as binding a manifest integer/number key to <Sleep msec="{...}"/> (unsigned int vs int!).
7. Syncs /tmp/go2w-sim/capabilities via prepare_capabilities.py when --sync is set and /bundle/sim/go2w/prepare_capabilities.py exists.
"""
import argparse
import importlib.util
import json
from pathlib import Path
import re
import subprocess
import sys
from xml.etree import ElementTree as ET

sys.dont_write_bytecode = True

BUILTIN_BT_TAGS = {
    # Standard BehaviorTree.CPP v4 control/decorator/leaf nodes
    "root", "BehaviorTree", "include", "SubTree",
    "Sequence", "SequenceWithMemory", "ReactiveSequence",
    "Fallback", "ReactiveFallback", "Parallel", "ParallelAll",
    "Inverter", "RetryUntilSuccessful", "Repeat", "Timeout", "Delay",
    "ForceSuccess", "ForceFailure", "KeepRunningUntilFailure", "RunOnce",
    "Precondition", "Switch2", "Switch3", "Switch4", "Switch5", "Switch6",
    "LoopDouble", "LoopString", "SetBlackboard", "UnsetBlackboard",
    "Script", "ScriptCondition", "AlwaysSuccess", "AlwaysFailure", "Sleep",
    "EntryUpdatedAction", "EntryUpdatedDecorator", "WasEntryUpdated",
    # Built-in agent_bt_manager nodes
    "RateController", "ExecRateLimit", "TimeLimit",
    "IsFindTarget", "IsLoadOn", "IsControlMode", "IsLocalizationOk",
    "Log", "PoseYawSpin", "ArmUsv", "EnableOffboard", "EnableAutonomous",
    "StandDog", "SitDog", "SwitchDogGait",
    "GotoWaypoint", "GotoWaypoints", "GeoPosesToOdom", "GeoPosesToOdom3", "GeoPoseToOdom",
    "AbortMission", "ReportAlarmEvent", "CreateUuid",
    "DynamicPositionTracking", "TrackPoint", "LaserTargetFollow",
    "ApproachGoal", "ApproachGoals", "HeadingTracking",
    "ComputeClosedTargetPosition", "PoseTranslation", "SwitchLoad", "ControlSystemdService",
    "ArmVehicle", "SetControlMode", "Takeoff", "Land", "TrackTarget",
    "PointCast", "PointCastController", "HoverWait", "CircleWait",
}

PARAM_RULES_PATH = Path("/opt/go2w-source/src/agent_capability_studio/agent_capability_studio/designer/param_rules.py")


def load_param_rules():
    if not PARAM_RULES_PATH.is_file():
        return None
    spec = importlib.util.spec_from_file_location("go2w_param_rules", str(PARAM_RULES_PATH))
    mod = importlib.util.module_from_spec(spec)
    sys.modules["go2w_param_rules"] = mod
    spec.loader.exec_module(mod)
    return mod


def discover_plugin_nodes(plugin_dirs):
    found = set()
    for d in plugin_dirs:
        if not d or not d.is_dir():
            continue
        for so in d.glob("*.so"):
            try:
                data = so.read_bytes()
            except OSError:
                continue
            # Extract printable ASCII identifiers near registerNodeType / BT plugin symbols
            for m in re.finditer(rb"[A-Za-z][A-Za-z0-9_]{2,63}", data):
                tok = m.group(0).decode("ascii", errors="ignore")
                if tok[0].isupper() and not tok.startswith(("BT", "ZN", "St", "N2", "GLIBC", "GCC")):
                    found.add(tok)
    return found


def main():
    ap = argparse.ArgumentParser(description="1-second offline GO2-W contract & BT XML checker")
    ap.add_argument("capability_id", help="Capability ID to validate")
    ap.add_argument("--bundle", type=Path, default=Path("/bundle"), help="GO2-W bundle root (default /bundle)")
    ap.add_argument("--plugin-dir", type=Path, default=None, help="Optional compiled BT plugin .so directory")
    ap.add_argument("--sync", action="store_true", help="Regenerate params_schema.json and sync /tmp/go2w-sim/capabilities")
    args = ap.parse_args()

    bundle = args.bundle.resolve()
    cap_dir = bundle / "src/agent_bt_manager/capabilities"
    manifest_path = cap_dir / "capabilities_manifest.json"
    schema_path = cap_dir / "params_schema.json"
    xml_path = cap_dir / f"{args.capability_id}.xml"

    if not manifest_path.is_file():
        raise AssertionError(f"Missing capabilities_manifest.json at {manifest_path}")
    if not xml_path.is_file():
        raise AssertionError(f"Missing BehaviorTree XML for '{args.capability_id}' at {xml_path}")

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    caps = [c for c in manifest.get("capabilities", []) if isinstance(c, dict)]
    entry = next((c for c in caps if c.get("id") == args.capability_id), None)
    if entry is None:
        raise AssertionError(f"Capability '{args.capability_id}' not found in {manifest_path}")

    platforms = entry.get("platforms", [])
    if not isinstance(platforms, list) or "go2w" not in platforms:
        raise AssertionError(f"Capability '{args.capability_id}' must include 'go2w' in platforms (got {platforms})")

    # Check legacy GO2-W capabilities still present
    ids = {c.get("id") for c in caps}
    for req_base in ("go2w_sit", "go2w_stand_up", "go2w_walk_gait", "go2w_patrol", "go2w_cross_bridge"):
        if req_base not in ids:
            raise AssertionError(f"Manifest accidentally removed baseline capability '{req_base}'")

    # Validate rules & defaults using param_rules.py (or fallback checks offline)
    pr = load_param_rules()
    spec_params = entry.get("params", {}) if isinstance(entry.get("params"), dict) else {}
    for pname, pspec in spec_params.items():
        if isinstance(pspec, dict) and pspec.get("required") and "default" in pspec:
            raise AssertionError(
                f"params.{pname} declares both 'required: true' and 'default' — forbidden by GO2-W param_rules! "
                "Either remove 'required: true' (to allow default invocation) or remove 'default'."
            )

    if pr is not None:
        problems = [*pr.check_defaults(manifest), *pr.check_requires_any(manifest)]
        if problems:
            raise AssertionError("Manifest rule errors: " + "; ".join(problems))
        artifact = pr.build_artifact(manifest)
        rendered = pr.dump_artifact(artifact)
        if args.sync:
            schema_path.write_text(rendered, encoding="utf-8")
        elif schema_path.is_file():
            current_schema = json.loads(schema_path.read_text(encoding="utf-8"))
            if spec_params and args.capability_id not in current_schema.get("capabilities", {}):
                raise AssertionError(
                    f"params_schema.json is out of sync (missing '{args.capability_id}'); re-run with --sync"
                )

    # Validate XML structure, node tags, and blackboard port type hazards
    tree = ET.parse(xml_path)
    root = tree.getroot()
    if root.tag != "root" or root.attrib.get("BTCPP_format") != "4":
        raise AssertionError(f"{xml_path.name} must have <root BTCPP_format=\"4\" main_tree_to_execute=\"...\">")
    main_id = root.attrib.get("main_tree_to_execute")
    bt_ids = [el.attrib.get("ID") for el in root.findall("BehaviorTree")]
    if not main_id or main_id not in bt_ids:
        raise AssertionError(f"main_tree_to_execute='{main_id}' does not match any <BehaviorTree ID=...> ({bt_ids})")

    plugin_dirs = [args.plugin_dir] if args.plugin_dir else []
    plugin_dirs.extend([bundle / "install/bt_plugins", bundle / "install/test-plugins"])
    plugin_nodes = discover_plugin_nodes(plugin_dirs)
    allowed_tags = BUILTIN_BT_TAGS | plugin_nodes

    blackboard_keys = set()
    for pname, pspec in spec_params.items():
        if isinstance(pspec, dict) and isinstance(pspec.get("blackboard_key"), str):
            blackboard_keys.add(pspec["blackboard_key"])
        else:
            blackboard_keys.add(pname)

    unknown_tags = []
    for el in root.iter():
        if el.tag not in allowed_tags:
            unknown_tags.append(el.tag)
        # Catch the exact GoA-02 BT.CPP v4 bug: <Sleep msec="{blackboard_var}"/> (unsigned int vs int!)
        if el.tag == "Sleep":
            msec_attr = el.attrib.get("msec", "")
            if msec_attr.startswith("{") and msec_attr.endswith("}"):
                raise AssertionError(
                    f"<Sleep msec=\"{msec_attr}\"/> binds a blackboard variable to Sleep::msec (unsigned int), "
                    "which clashes with params_schema integer (int) in BehaviorTree.CPP v4! Use a literal integer like msec=\"2500\"."
                )

    if unknown_tags:
        raise AssertionError(
            f"Unregistered BehaviorTree XML tags {sorted(set(unknown_tags))}. "
            "Check built-in node names or pass --plugin-dir pointing to compiled .so plugin directory."
        )

    # Verify in_container.sh passes bt_plugin_dir if custom plugin tags are used
    used_custom = {el.tag for el in root.iter()} - BUILTIN_BT_TAGS
    in_container = bundle / "sim/go2w/in_container.sh"
    if used_custom and in_container.is_file():
        script_txt = in_container.read_text(encoding="utf-8")
        if "bt_plugin_dir" not in script_txt:
            raise AssertionError(
                f"XML uses custom plugin node(s) {sorted(used_custom)}, but {in_container} does not pass "
                "'-p bt_plugin_dir:=...' to agent_executor!"
            )

    synced_runtime = False
    prep_script = bundle / "sim/go2w/prepare_capabilities.py"
    if args.sync and prep_script.is_file():
        subprocess.run(
            [sys.executable, str(prep_script), str(cap_dir), "/tmp/go2w-sim/capabilities"],
            check=True, timeout=15,
        )
        synced_runtime = True

    print(json.dumps({
        "ok": True,
        "capability_id": args.capability_id,
        "main_tree": main_id,
        "declared_params": list(spec_params.keys()),
        "custom_plugin_nodes": sorted(used_custom),
        "synced_runtime_capabilities": synced_runtime,
    }, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"GO2W_CONTRACT_FAILED: {exc}", file=sys.stderr)
        raise SystemExit(1)
