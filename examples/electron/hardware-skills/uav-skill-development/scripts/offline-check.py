#!/usr/bin/env python3
"""Fast offline contract check for the UAV capabilities workspace (<1s)."""
import importlib.util
import json
from pathlib import Path
import py_compile
import sys
import xml.etree.ElementTree as ET


def main(root):
    root = Path(root).resolve()
    checks = []
    skipped = []

    def check(name, condition, detail=""):
        checks.append({"name": name, "passed": bool(condition), "detail": detail})

    cap_dirs = {
        "capabilities": root / "capabilities_uav/capabilities_manifest.json",
        "adapter": root / "sim/aerostack2/capabilities_manifest.json",
    }
    manifests = {}
    for label, path in cap_dirs.items():
        if not path.is_file():
            check(f"{label}_manifest_present", False, str(path))
            continue
        try:
            manifests[label] = json.loads(path.read_text())
            check(f"{label}_manifest_json", True)
        except ValueError as exc:
            check(f"{label}_manifest_json", False, str(exc))

    for label, data in manifests.items():
        caps = data.get("capabilities")
        ok = isinstance(caps, list) and all(isinstance(c, dict) and c.get("id") for c in caps)
        check(f"{label}_capability_ids", ok)
        if not ok:
            continue
        for cap in caps:
            params = cap.get("params", {})
            missing = [k for k, v in params.items()
                       if not isinstance(v, dict) or "type" not in v
                       or ("default" not in v and not v.get("required") and not cap.get("requires_any"))]
            check(f"{label}_{cap['id']}_defaults", not missing, ",".join(missing))
            if label == "capabilities":
                xml = root / "capabilities_uav" / f"{cap['id']}.xml"
                valid = xml.is_file()
                if valid:
                    try:
                        ET.parse(xml)
                    except ET.ParseError as exc:
                        valid = False
                        detail = str(exc)
                    else:
                        detail = ""
                else:
                    detail = str(xml)
                check(f"capabilities_{cap['id']}_xml", valid, detail if not valid else "")

    if "capabilities" in manifests and "adapter" in manifests:
        cap_ids = {c["id"] for c in manifests["capabilities"].get("capabilities", [])}
        adapter_ids = {c["id"] for c in manifests["adapter"].get("capabilities", [])}
        check("adapter_subset_of_capabilities", adapter_ids <= cap_ids,
              str(sorted(adapter_ids - cap_ids)))

    sim_dir = root / "sim/aerostack2"
    py_ok = True
    if sim_dir.is_dir():
        for script in sorted(sim_dir.glob("*.py")):
            try:
                py_compile.compile(str(script), doraise=True)
            except py_compile.PyCompileError as exc:
                py_ok = False
                check(f"compile_{script.name}", False, str(exc))
        check("python_syntax", py_ok)
        here = Path(__file__).resolve().parent
        for cand in (
            here.parents[1] / "hardware-skill-development-loop" / "scripts" / "code-lint.py",
            here.parents[2] / "common" / "hardware-skill-development-loop" / "scripts" / "code-lint.py",
        ):
            if cand.is_file():
                lspec = importlib.util.spec_from_file_location("code_lint", cand)
                lmod = importlib.util.module_from_spec(lspec)
                lspec.loader.exec_module(lmod)
                lrep = lmod.lint_paths([sim_dir])
                check(
                    "control_code_ast_lint",
                    lrep["error_count"] == 0,
                    json.dumps(lrep["errors"], ensure_ascii=False) if lrep["errors"] else "",
                )
                break

    executor = sim_dir / "qywx-executor.py"
    if not executor.is_file():
        skipped.append("executor absent; runtime contract checks skipped")
    elif "adapter" not in manifests:
        skipped.append("adapter manifest absent; runtime contract checks skipped")
    else:
        try:
            sys.path.insert(0, str(sim_dir))
            spec = importlib.util.spec_from_file_location("qywx_executor", executor)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
        except Exception as exc:  # ROS/interface environment not available
            skipped.append(f"executor import skipped: {exc}")
        else:
            adapter_caps = manifests["adapter"].get("capabilities", [])
            listed = set(getattr(module, "CAPABILITIES", ()))
            check("executor_lists_adapter_capabilities",
                  {c["id"] for c in adapter_caps} <= listed,
                  str(sorted({c["id"] for c in adapter_caps} - listed)))
            base_mission = sim_dir / "three-step-mission.json"
            baseline_ids = set()
            if base_mission.is_file():
                try:
                    mission = json.loads(base_mission.read_text())
                    baseline_ids = {s["capability_id"] for s in mission["steps"]}
                    parsed = module.parse_mission(json.dumps(mission), mission["agent_id"])
                    check("baseline_mission_accepted", parsed is not None)
                except Exception as exc:
                    check("baseline_mission_accepted", False, str(exc))
            for cap in adapter_caps:
                cap_id = cap["id"]
                if cap_id in baseline_ids:
                    continue
                params = cap.get("params", {})
                if not params or any("default" not in v for v in params.values()):
                    continue
                mission = {"mission_id": f"contract-{cap_id}", "agent_id": "uav1",
                           "steps": [{"step_id": "step", "capability_id": cap_id, "params": {}}]}
                try:
                    module.parse_mission(json.dumps(mission), "uav1")
                    check(f"single_step_{cap_id}_accepted", True)
                except Exception as exc:
                    check(f"single_step_{cap_id}_accepted", False, str(exc))
                    continue
                numeric = next((k for k, v in params.items() if v.get("type") == "number"), None)
                if numeric:
                    bad = {"mission_id": "bad", "agent_id": "uav1", "steps": [
                        {"step_id": "step", "capability_id": cap_id, "params": {numeric: -1}}]}
                    try:
                        module.parse_mission(json.dumps(bad), "uav1")
                        check(f"invalid_{cap_id}_rejected", False, f"{numeric}=-1 accepted")
                    except ValueError:
                        check(f"invalid_{cap_id}_rejected", True)
                unknown = {"mission_id": "bad", "agent_id": "uav1", "steps": [
                    {"step_id": "step", "capability_id": cap_id,
                     "params": {"__unknown_param__": 1}}]}
                try:
                    module.parse_mission(json.dumps(unknown), "uav1")
                    check(f"unknown_param_{cap_id}_rejected", False)
                except ValueError:
                    check(f"unknown_param_{cap_id}_rejected", True)

    passed = all(item["passed"] for item in checks)
    print(json.dumps({"passed": passed, "checks": checks, "skipped": skipped},
                     ensure_ascii=False, indent=2))
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1] if len(sys.argv) > 1 else "."))
