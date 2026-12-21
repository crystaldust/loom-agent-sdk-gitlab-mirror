#!/usr/bin/env python3
"""Tier-1 offline AST control anti-pattern static linter for hardware skills (<0.1s).

Detects deterministic runtime & container pitfalls before starting any simulator:
  Errors (fail default & --strict):
    - blocking_call_in_control_loop: high-latency calls (LiDAR pull, full entity HTTP
      list, scene-form, subprocess) inside a <=0.10s high-frequency control loop
    - unreleased_stream_lease: enabling UDP pose/image stream (>0 Hz) without a
      `try ... finally:` block resetting the rate to 0
    - ephemeral_tmp_model_uri: writing/referencing 3D asset files (.glb/.urdf/.sdf/...)
      under container-private `/tmp/` (invisible to isolated simulator containers)
    - hardcoded_sim_ip: literal simulator IP/endpoint (`172.29.x.x`, `127.0.0.1:8021/8022`)
      outside `os.environ.get(..., default)` / `os.getenv(..., default)`
  Warnings (advisory by default; fail under --strict):
    - actuator_without_finally_stop: continuous velocity/manual/lowcmd actuation loop
      without a `try ... finally:` safety stop handler
    - unwrapped_angle_diff: raw yaw/heading subtraction without trig/modulo/wrap helper
"""
from __future__ import annotations

import argparse
import ast
import json
from pathlib import Path
import re
import sys
from typing import Iterable


BLOCKING_ATTR_CALLS = {
    "get_entity_lidar_state",
    "get_entities_http",
    "create_entity_http",
    "destroy_entity_http",
    "set_entity_mavros_arming_http",
    "set_entity_mavros_mode_http",
}
BLOCKING_QUALIFIED_CALLS = {
    ("subprocess", "run"),
    ("subprocess", "call"),
    ("subprocess", "check_call"),
    ("subprocess", "check_output"),
    ("subprocess", "Popen"),
    ("os", "system"),
}
LEASE_CALLS = {
    "set_entity_pose_publish_rate",
    "set_image_publish_rate",
}
ACTUATOR_CALLS = {
    "set_entity_velocity",
    "set_entity_manual_control",
    "publish_dog_lowcmd",
}
ASSET_TMP_RE = re.compile(r"^/tmp/[^\s\"']*\.(?:glb|gltf|obj|stl|dae|urdf|sdf|world)\b", re.IGNORECASE)
HARDCODED_SIM_RE = re.compile(
    r"(?:\b172\.29\.\d{1,3}\.\d{1,3}\b|(?:127\.0\.0\.1|localhost):(?:8021|8022)\b)"
)
ANGLE_TOKEN_RE = re.compile(r"(?:^|_)(?:yaw|heading|theta|psi|course)(?:_|$)", re.IGNORECASE)
SAFE_ANGLE_WRAPPERS = {"sin", "cos", "tan", "atan2", "fmod", "remainder"}


def _call_name(node: ast.Call) -> tuple[str | None, str]:
    fn = node.func
    if isinstance(fn, ast.Name):
        return None, fn.id
    if isinstance(fn, ast.Attribute):
        owner = fn.value.id if isinstance(fn.value, ast.Name) else None
        return owner, fn.attr
    return None, ""


def _const_number(node: ast.AST | None, local_consts: dict[str, float]) -> float | None:
    if node is None:
        return None
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
        return float(node.value)
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
        inner = _const_number(node.operand, local_consts)
        return -inner if inner is not None else None
    if isinstance(node, ast.Name) and node.id in local_consts:
        return local_consts[node.id]
    return None


def _is_zero_number(node: ast.AST | None, local_consts: dict[str, float]) -> bool:
    val = _const_number(node, local_consts)
    return val is not None and abs(val) <= 1e-9


def _collect_local_float_consts(fn_node: ast.AST) -> dict[str, float]:
    consts: dict[str, float] = {}
    for stmt in getattr(fn_node, "body", []):
        if isinstance(stmt, ast.Assign) and len(stmt.targets) == 1 and isinstance(stmt.targets[0], ast.Name):
            val = _const_number(stmt.value, consts)
            if val is not None:
                consts[stmt.targets[0].id] = val
    return consts


def _iter_child_stmts_no_nested_defs(node: ast.AST) -> Iterable[ast.AST]:
    for child in ast.iter_child_nodes(node):
        if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            continue
        yield child
        yield from _iter_child_stmts_no_nested_defs(child)


def _loop_sleep_dt(loop_node: ast.AST, local_consts: dict[str, float]) -> float | None:
    min_dt: float | None = None
    for node in _iter_child_stmts_no_nested_defs(loop_node):
        if not isinstance(node, ast.Call):
            continue
        owner, name = _call_name(node)
        if name == "sleep" and owner in (None, "time", "asyncio", "rate", "loop_rate"):
            if owner in ("rate", "loop_rate") and not node.args:
                dt = 0.05
            elif node.args:
                dt = _const_number(node.args[0], local_consts)
            else:
                dt = None
            if dt is not None and dt >= 0.0:
                min_dt = dt if min_dt is None else min(min_dt, dt)
    return min_dt


def _is_decimated_or_fallback_guard(test: ast.AST) -> bool:
    # Recognize `if i % N == 0:` decimation or `if not c:` / `if pose is None:` fallback guards
    for sub in ast.walk(test):
        if isinstance(sub, ast.Mod):
            return True
        if isinstance(sub, ast.UnaryOp) and isinstance(sub.op, ast.Not):
            return True
        if isinstance(sub, ast.Compare) and any(isinstance(op, (ast.Is, ast.Eq)) for op in sub.ops):
            if any(isinstance(c, ast.Constant) and c.value is None for c in sub.comparators):
                return True
    return False


def _is_env_default_arg(target: ast.AST, parents: dict[int, ast.AST]) -> bool:
    cur = target
    while id(cur) in parents:
        par = parents[id(cur)]
        if isinstance(par, ast.Call):
            owner, name = _call_name(par)
            if name in ("get", "getenv", "setdefault"):
                if len(par.args) >= 2 and (cur is par.args[1] or _is_descendant(cur, par.args[1], parents)):
                    return True
                for kw in par.keywords:
                    if kw.arg == "default" and (cur is kw.value or _is_descendant(cur, kw.value, parents)):
                        return True
        if isinstance(par, ast.BoolOp) and isinstance(par.op, ast.Or) and len(par.values) >= 2:
            first = par.values[0]
            if not (cur is first or _is_descendant(cur, first, parents)):
                if any(
                    (isinstance(n, ast.Name) and n.id in ("environ", "getenv"))
                    or (isinstance(n, ast.Attribute) and n.attr in ("environ", "getenv"))
                    for n in ast.walk(first)
                ):
                    return True
        cur = par
    return False


def _is_descendant(node: ast.AST, ancestor: ast.AST, parents: dict[int, ast.AST]) -> bool:
    cur = node
    while id(cur) in parents:
        if cur is ancestor:
            return True
        cur = parents[id(cur)]
    return cur is ancestor


def _string_text(node: ast.AST) -> str | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.JoinedStr):
        parts = []
        for v in node.values:
            if isinstance(v, ast.Constant) and isinstance(v.value, str):
                parts.append(v.value)
            else:
                parts.append("{}")
        return "".join(parts)
    return None


def _expr_has_angle_ident(node: ast.AST) -> bool:
    for sub in ast.walk(node):
        if isinstance(sub, ast.Name) and ANGLE_TOKEN_RE.search(sub.id):
            return True
        if isinstance(sub, ast.Attribute) and ANGLE_TOKEN_RE.search(sub.attr):
            return True
        if (
            isinstance(sub, ast.Subscript)
            and isinstance(sub.slice, ast.Constant)
            and isinstance(sub.slice.value, str)
            and ANGLE_TOKEN_RE.search(sub.slice.value)
        ):
            return True
    return False


def _has_angle_wrap_ancestor(node: ast.AST, parents: dict[int, ast.AST]) -> bool:
    cur = node
    while id(cur) in parents:
        par = parents[id(cur)]
        if isinstance(par, ast.BinOp) and isinstance(par.op, ast.Mod):
            return True
        if isinstance(par, ast.Call):
            _, cname = _call_name(par)
            low = cname.lower()
            if cname in SAFE_ANGLE_WRAPPERS or "wrap" in low or "norm" in low or "angle_diff" in low or "ang_diff" in low:
                return True
        if isinstance(par, (ast.Assign, ast.AugAssign, ast.AnnAssign, ast.Return, ast.Expr, ast.If, ast.While)):
            break
        cur = par
    return False


def lint_source(source: str, filename: str = "<string>") -> dict:
    errors: list[dict] = []
    warnings: list[dict] = []

    try:
        tree = ast.parse(source, filename=filename)
    except SyntaxError as exc:
        errors.append({
            "rule": "syntax_error",
            "file": filename,
            "line": exc.lineno or 1,
            "message": f"Python syntax error: {exc.msg}",
        })
        return {"ok": False, "errors": errors, "warnings": warnings}

    parents: dict[int, ast.AST] = {}
    for parent in ast.walk(tree):
        for child in ast.iter_child_nodes(parent):
            parents[id(child)] = parent

    # 1. File-wide string checks: /tmp 3D model paths & hardcoded simulator IPs
    seen_str_nodes: set[int] = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.Constant, ast.JoinedStr)):
            if id(node) in parents and isinstance(parents[id(node)], ast.JoinedStr):
                continue
            if id(node) in seen_str_nodes:
                continue
            seen_str_nodes.add(id(node))
            txt = _string_text(node)
            if not txt:
                continue
            if ASSET_TMP_RE.search(txt.strip()):
                errors.append({
                    "rule": "ephemeral_tmp_model_uri",
                    "file": filename,
                    "line": getattr(node, "lineno", 1),
                    "message": f"3D asset path {txt!r} points to container-private /tmp; write shared runtime assets under /workspace/... so the simulator container can read them",
                })
            if HARDCODED_SIM_RE.search(txt) and not _is_env_default_arg(node, parents):
                errors.append({
                    "rule": "hardcoded_sim_ip",
                    "file": filename,
                    "line": getattr(node, "lineno", 1),
                    "message": f"Hardcoded simulator address {txt!r}; read SIMU_TARGET_IP / SIMU_LAUNCHER_URL / SIMU_BRIDGE_URL via os.environ.get(...)",
                })

    # 2. Per-function control-loop, stream-lease, actuator-cleanup, and angle-wrap checks
    fn_nodes = [n for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))]
    for fn in fn_nodes:
        local_consts = _collect_local_float_consts(fn)
        try_finally_nodes = [
            n for n in _iter_child_stmts_no_nested_defs(fn)
            if isinstance(n, ast.Try) and bool(n.finalbody)
        ]

        # 2a. Unreleased stream lease check
        for node in _iter_child_stmts_no_nested_defs(fn):
            if not isinstance(node, ast.Call):
                continue
            _, cname = _call_name(node)
            if cname in LEASE_CALLS and node.args and not _is_zero_number(node.args[0], local_consts):
                cleaned = False
                for tf in try_finally_nodes:
                    for fnode in ast.walk(tf):
                        if isinstance(fnode, ast.Call) and _call_name(fnode)[1] == cname:
                            if fnode.args and _is_zero_number(fnode.args[0], local_consts):
                                if any(_is_descendant(fnode, fb, parents) for fb in tf.finalbody):
                                    cleaned = True
                if not cleaned:
                    errors.append({
                        "rule": "unreleased_stream_lease",
                        "file": filename,
                        "line": getattr(node, "lineno", 1),
                        "function": fn.name,
                        "message": f"{cname}(>0) in {fn.name}() lacks a `try ... finally: {cname}(0)` cleanup block",
                    })

        # 2b. High-frequency control loop checks
        has_actuation_loop = False
        actuation_line = fn.lineno
        for loop in _iter_child_stmts_no_nested_defs(fn):
            if not isinstance(loop, (ast.While, ast.For)):
                continue
            dt = _loop_sleep_dt(loop, local_consts)
            if dt is None or dt > 0.105:
                continue

            for sub in _iter_child_stmts_no_nested_defs(loop):
                if not isinstance(sub, ast.Call):
                    continue
                owner, cname = _call_name(sub)

                # Track continuous actuation inside fast loop
                if cname in ACTUATOR_CALLS:
                    non_zero = True
                    if cname == "set_entity_velocity" and len(sub.args) >= 3:
                        if _is_zero_number(sub.args[1], local_consts) and _is_zero_number(sub.args[2], local_consts):
                            non_zero = False
                    if non_zero:
                        has_actuation_loop = True
                        actuation_line = getattr(sub, "lineno", fn.lineno)

                # Check blocking calls unless guarded by decimation/fallback if
                is_blocking = (
                    cname in BLOCKING_ATTR_CALLS
                    or (owner, cname) in BLOCKING_QUALIFIED_CALLS
                    or (
                        cname in ("http_json", "urlopen", "Request")
                        and any(
                            isinstance(a, ast.Constant) and isinstance(a.value, str) and "scene-form" in a.value
                            for a in sub.args
                        )
                    )
                )
                if not is_blocking:
                    continue

                guarded = False
                cur = sub
                while id(cur) in parents and cur is not loop:
                    par = parents[id(cur)]
                    if isinstance(par, ast.If) and _is_decimated_or_fallback_guard(par.test):
                        if any(cur is b or _is_descendant(cur, b, parents) for b in par.body):
                            guarded = True
                            break
                    cur = par
                if not guarded:
                    errors.append({
                        "rule": "blocking_call_in_control_loop",
                        "file": filename,
                        "line": getattr(sub, "lineno", 1),
                        "function": fn.name,
                        "message": f"Blocking call `{cname}` inside {dt:.3f}s high-frequency control loop in {fn.name}(); cache or decimate outside the >=10Hz loop",
                    })

        if has_actuation_loop and not try_finally_nodes:
            warnings.append({
                "rule": "actuator_without_finally_stop",
                "file": filename,
                "line": actuation_line,
                "function": fn.name,
                "message": f"Continuous actuation loop in {fn.name}() has no `try ... finally:` zero-command safety stop on exception",
            })

        # 2c. Unwrapped angle subtraction check
        for sub in _iter_child_stmts_no_nested_defs(fn):
            if isinstance(sub, ast.BinOp) and isinstance(sub.op, ast.Sub):
                if _expr_has_angle_ident(sub.left) and _expr_has_angle_ident(sub.right):
                    if not _has_angle_wrap_ancestor(sub, parents):
                        warnings.append({
                            "rule": "unwrapped_angle_diff",
                            "file": filename,
                            "line": getattr(sub, "lineno", 1),
                            "function": fn.name,
                            "message": f"Angle/yaw subtraction in {fn.name}() is not wrapped to [-180,180] or [-pi,pi]; wrap heading errors to prevent +-180deg spin",
                        })

    return {
        "ok": len(errors) == 0,
        "errors": errors,
        "warnings": warnings,
    }


def collect_python_files(targets: list[Path]) -> list[Path]:
    files: list[Path] = []
    skip_parts = {"__pycache__", ".git", ".venv", "node_modules", "build", "install", "log"}
    for t in targets:
        if t.is_file():
            files.append(t)
        elif t.is_dir():
            for p in sorted(t.rglob("*.py")):
                if not (set(p.parts) & skip_parts):
                    files.append(p)
    return files


def lint_paths(paths: list[Path], *, strict: bool = False) -> dict:
    files = collect_python_files(paths)
    all_errors: list[dict] = []
    all_warnings: list[dict] = []
    for f in files:
        rep = lint_source(f.read_text(encoding="utf-8"), filename=str(f))
        all_errors.extend(rep["errors"])
        all_warnings.extend(rep["warnings"])
    ok = len(all_errors) == 0 and (not strict or len(all_warnings) == 0)
    return {
        "ok": ok,
        "passed": ok,
        "files_checked": len(files),
        "error_count": len(all_errors),
        "warning_count": len(all_warnings),
        "errors": all_errors,
        "warnings": all_warnings,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Offline AST control anti-pattern static linter (<0.1s)")
    parser.add_argument("paths", nargs="+", type=Path, help="Python file(s) or directory(ies) to lint")
    parser.add_argument("--strict", action="store_true", help="Treat warnings as failures (exit code 2)")
    args = parser.parse_args(argv)

    missing = [str(p) for p in args.paths if not p.exists()]
    if missing:
        rep = {
            "ok": False,
            "passed": False,
            "files_checked": 0,
            "error_count": len(missing),
            "warning_count": 0,
            "errors": [{"rule": "path_not_found", "file": m, "line": 0, "message": "Target path does not exist"} for m in missing],
            "warnings": [],
        }
        print(json.dumps(rep, ensure_ascii=False, indent=2))
        return 1

    rep = lint_paths(args.paths, strict=args.strict)
    print(json.dumps(rep, ensure_ascii=False, indent=2))
    if rep["error_count"] > 0:
        return 1
    if args.strict and rep["warning_count"] > 0:
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
