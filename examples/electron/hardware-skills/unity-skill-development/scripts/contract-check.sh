#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORKSPACE=""
REQUIRE_PLUGIN=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --workspace) WORKSPACE="${2:?missing workspace path}"; shift 2 ;;
    --require-plugin) REQUIRE_PLUGIN=1; shift ;;
    -h|--help)
      echo "Usage: $0 [--workspace <workspace_root>] [--require-plugin]"
      exit 0 ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

if [[ -z "$WORKSPACE" ]]; then
  d="$SCRIPT_DIR"
  while [[ "$d" != "/" ]]; do
    if [[ -f "$d/capabilities_manifest.json" || -f "$d/sim/unity/executor.py" ]]; then
      WORKSPACE="$d"; break
    fi
    d="$(dirname "$d")"
  done
fi
if [[ -z "$WORKSPACE" || ! -f "$WORKSPACE/capabilities_manifest.json" ]]; then
  echo "contract-check: cannot locate workspace containing capabilities_manifest.json (pass --workspace)" >&2
  exit 2
fi
cd "$WORKSPACE"

SIMU_SDK_PYTHON="${SIMU_SDK_PYTHON:-/opt/simu-launcher/python}"
python3 -B - "$WORKSPACE" "$REQUIRE_PLUGIN" "$SCRIPT_DIR" <<'PY'
import ast, importlib.util, json, os, py_compile, subprocess, sys
from pathlib import Path

ws0 = Path(sys.argv[1])
for rel in ("sim/unity/executor.py", "sim/unity/dog_lowlevel.py"):
    py_compile.compile(str(ws0 / rel), doraise=True)

ws = Path(sys.argv[1])
require_plugin = sys.argv[2] == "1"
script_dir = Path(sys.argv[3]).resolve()
lint_warnings = []
for cand in (
    script_dir.parents[1] / "hardware-skill-development-loop" / "scripts" / "code-lint.py",
    script_dir.parents[2] / "common" / "hardware-skill-development-loop" / "scripts" / "code-lint.py",
):
    if cand.is_file():
        spec = importlib.util.spec_from_file_location("code_lint", cand)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        lint_rep = mod.lint_paths([ws / "sim/unity"])
        assert lint_rep["error_count"] == 0, f"AST control anti-pattern error(s): {json.dumps(lint_rep['errors'], ensure_ascii=False)}"
        lint_warnings = lint_rep["warnings"]
        break
manifest = json.loads((ws / "capabilities_manifest.json").read_text(encoding="utf-8"))
caps = manifest.get("capabilities") or []
assert manifest.get("agent_id"), "manifest missing agent_id"
assert caps, "manifest has no capabilities"

executor_src = (ws / "sim/unity/executor.py").read_text(encoding="utf-8")
tree = ast.parse(executor_src)
handler_ids = set()
for node in ast.walk(tree):
    if isinstance(node, ast.Assign) and any(
        isinstance(t, ast.Name) and t.id == "HANDLERS" for t in node.targets
    ) and isinstance(node.value, ast.Dict):
        handler_ids = {
            k.value for k in node.value.keys
            if isinstance(k, ast.Constant) and isinstance(k.value, str)
        }

sys.path.insert(0, str(ws / "sim/unity"))
sys.path.insert(0, os.environ.get("SIMU_SDK_PYTHON", "/opt/simu-launcher/python"))
import executor

ids = []
for cap in caps:
    cid = cap.get("id")
    assert cid and cap.get("name") and cap.get("platforms"), f"invalid capability entry: {cap}"
    ids.append(cid)
    assert cid in handler_ids or cid in getattr(executor, "HANDLERS", {}), f"capability '{cid}' not registered in HANDLERS"
    assert callable(getattr(executor, "HANDLERS", {}).get(cid)), f"HANDLERS['{cid}'] is not callable"
    for pname, spec in (cap.get("params") or {}).items():
        ptype = spec.get("type")
        assert ptype in ("number", "integer", "boolean", "string"), f"{cid}.{pname}: bad type {ptype}"
        if "default" not in spec:
            assert not spec.get("required"), f"{cid}.{pname}: required param needs default or explicit handling"
        if ptype in ("number", "integer") and "default" in spec:
            v = spec["default"]
            if "min" in spec:
                assert v >= spec["min"], f"{cid}.{pname}: default < min"
            if "max" in spec:
                assert v <= spec["max"], f"{cid}.{pname}: default > max"
assert len(ids) == len(set(ids)), "duplicate capability ids"

listed = subprocess.run(
    ["bash", str(ws / "sim/unity/in_container.sh"), "list"],
    capture_output=True, text=True, timeout=10,
)
assert listed.returncode == 0, f"list failed: {listed.stderr}"
listed_ids = [c["id"] for c in json.loads(listed.stdout).get("capabilities", [])]
assert listed_ids == ids, f"list mismatch: {listed_ids} != {ids}"

# Offline negative-parameter rejection check (validation happens before any device call).
bad_cap, bad_param, bad_val = None, None, None
for cap in caps:
    for pname, spec in (cap.get("params") or {}).items():
        if spec.get("type") in ("number", "integer") and "min" in spec:
            bad_cap, bad_param = cap["id"], pname
            bad_val = spec["min"] - (1 if spec["type"] == "integer" else 0.5)
            break
    if bad_cap:
        break
if bad_cap:
    out = executor.execute_task(bad_cap, {bad_param: bad_val})
    assert out.get("accepted") is False and out.get("status") == "Rejected", f"negative param not rejected: {out}"

# Optional external plugin check: tolerate no plugin in built-in-only workspaces.
plugin_dirs = [ws / "sim/unity/plugins", ws / "plugins"]
sos = [p for d in plugin_dirs if d.is_dir() for p in sorted(d.glob("*.so"))]
if require_plugin:
    assert sos, "no external plugin .so found but --require-plugin was given"
for so in sos:
    with open(so, "rb") as f:
        assert f.read(4) == b"\x7fELF", f"{so} is not an ELF shared object"
    nm = subprocess.run(["nm", "-D", "--defined-only", str(so)], capture_output=True, text=True)
    assert nm.returncode == 0 and nm.stdout.strip(), f"{so} exports no dynamic symbols"
print(json.dumps({
    "ok": True,
    "capabilities": len(ids),
    "handlers_checked": len(handler_ids),
    "plugins_checked": len(sos),
    "lint_warnings": len(lint_warnings),
}, ensure_ascii=False))
PY
