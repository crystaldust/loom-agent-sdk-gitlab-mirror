#!/usr/bin/env python3
"""Inventory the configured inputs for stand-probe development without starting Gazebo."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile


def record_plan(root, plan):
    target = root / "delivery/module-development/plan.json"
    target.resolve().relative_to(root)
    target.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=target.parent, mode="w", encoding="utf-8", delete=False) as output:
        temporary = Path(output.name)
        try:
            json.dump(plan, output, ensure_ascii=False, indent=2)
            output.write("\n")
            output.flush()
            os.fsync(output.fileno())
            try:
                os.link(temporary, target)
            except FileExistsError:
                current = json.loads(target.read_text())
                if current.get("cases") != plan["cases"] or current.get("matrix") != plan["matrix"]:
                    raise ValueError("Existing plan disagrees with the matrix")
                if current.get("matrix_sha256", plan["matrix_sha256"]) != plan["matrix_sha256"]:
                    raise ValueError("Existing plan has a different matrix hash")
        finally:
            temporary.unlink(missing_ok=True)
    return str(target.relative_to(root))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write-plan", action="store_true", help="Record the matrix-derived stage handoff")
    args = parser.parse_args()
    root = Path.cwd()
    fixture = Path("sim/go2w/acceptance/matrix.json")
    directory = Path("src/agent_bt_manager/capabilities")
    manifest_path = directory / "capabilities_manifest.json"
    schema_path = directory / "params_schema.json"
    profile = Path(".qywx/products/go2w/profiles/gazebo/profile.yaml")
    plugin = Path("install/bt_plugins/libgo2w_odom_stop.so")
    projection = Path("/opt/go2w-source/src/agent_capability_studio/agent_capability_studio/designer/param_rules.py")
    matrix_bytes = (root / fixture).read_bytes()
    matrix = json.loads(matrix_bytes)
    capability = matrix["capability"]
    tree = directory / f"{capability}.xml"
    manifest = json.loads((root / manifest_path).read_text())["capabilities"]
    json.loads((root / schema_path).read_text())["capabilities"]
    cases = [case["id"] for case in matrix["cases"]]
    if not cases or len(cases) != len(set(cases)):
        raise ValueError("Expected unique matrix case IDs")
    if not (root / profile).is_file() or not (root / plugin).is_file() or not projection.is_file():
        raise FileNotFoundError("Expected the GO2-W profile, existing plugin and schema projection source")
    plan = {"cases": cases, "matrix": str(fixture), "matrix_sha256": sha256(matrix_bytes).hexdigest()}
    report = {
        "plan": plan,
        "fixture": {"world": matrix["world"], "agent": matrix["agent"], "profile": str(profile)},
        "capability": {"id": capability, "xml": str(tree), "xml_exists": (root / tree).is_file(),
                       "manifest": str(manifest_path), "listed": any(item["id"] == capability for item in manifest),
                       "schema": str(schema_path), "projection_source": str(projection)},
        "plugin": str(plugin),
        "implementation": "bash sim/go2w/acceptance/run-stand-probe.sh implementation",
    }
    if args.write_plan:
        report["handoff"] = {"stage": "survey", "outcome": "complete", "path": record_plan(root, plan)}
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
