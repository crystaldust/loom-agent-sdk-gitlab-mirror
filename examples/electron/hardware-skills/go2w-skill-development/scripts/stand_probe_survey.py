#!/usr/bin/env python3
"""Inventory the configured inputs for stand-probe development without starting Gazebo."""

from hashlib import sha256
import json
from pathlib import Path


def main():
    root = Path.cwd()
    fixture = Path("sim/go2w/acceptance/matrix.json")
    directory = Path("src/agent_bt_manager/capabilities")
    manifest_path = directory / "capabilities_manifest.json"
    schema_path = directory / "params_schema.json"
    profile = Path(".qywx/products/go2w/profiles/gazebo/profile.yaml")
    plugin = Path("install/test-plugins/libgo2w_crawl.so")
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
    print(json.dumps({
        "plan": {"cases": cases, "matrix": str(fixture),
                 "matrix_sha256": sha256(matrix_bytes).hexdigest()},
        "fixture": {"world": matrix["world"], "agent": matrix["agent"], "profile": str(profile)},
        "capability": {"id": capability, "xml": str(tree), "xml_exists": (root / tree).is_file(),
                       "manifest": str(manifest_path), "listed": any(item["id"] == capability for item in manifest),
                       "schema": str(schema_path), "projection_source": str(projection)},
        "plugin": str(plugin),
        "implementation": "bash sim/go2w/acceptance/run-stand-probe.sh implementation",
    }, indent=2))


if __name__ == "__main__":
    main()
