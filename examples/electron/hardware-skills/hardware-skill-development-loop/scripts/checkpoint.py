#!/usr/bin/env python3
"""Record evidence-backed acceptance progress in the active workspace."""

import argparse
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile


PLAN = "delivery/module-development/plan.json"
PROGRESS = "delivery/module-development/progress.json"
MILESTONES = "delivery/module-development/milestones.json"


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def workspace_file(root, value):
    path = (root / value).resolve()
    path.relative_to(root)
    if not path.is_file():
        raise ValueError(f"Expected a workspace file: {value}")
    return path


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def fingerprint(root, files):
    return {str(path.relative_to(root)): digest(path)
            for path in sorted({workspace_file(root, value) for value in files})}


def verify_report_identity(data, case, mission, terminal):
    if data.get("passed") is not True:
        raise ValueError(f"Report must record a passing result: {case}")
    expected = {"case_id": case, "mission_id": mission, "terminal": terminal}
    for key, value in expected.items():
        if key in data and data[key] != value:
            raise ValueError(f"Report {key} does not match the recorded {case}")


def check(root, path):
    document = read_json(path)
    if document["version"] != 1 or fingerprint(root, document["inputs"]) != document["inputs"]:
        raise ValueError("Acceptance inputs changed. Keep the evidence and start a new record.")
    for case, entry in document["passed"].items():
        report = workspace_file(root, entry["report"])
        content = report.read_bytes()
        if hashlib.sha256(content).hexdigest() != entry["sha256"]:
            raise ValueError(f"Acceptance report changed: {entry['report']}")
        verify_report_identity(json.loads(content), case, entry["mission"], entry["terminal"])
    return document


def acceptance_summary(root, document):
    cases = read_json(workspace_file(root, PLAN))["cases"]
    passed = document["passed"]
    results = {}
    for case in cases:
        if case not in passed:
            continue
        entry = passed[case]
        data = read_json(workspace_file(root, entry["report"]))
        results[case] = {**entry, **{key: data[key] for key in
                         ("displacement_m", "pose_delta_m", "timings_ms", "checks") if key in data}}
        for window in ("pre", "post"):
            if isinstance(data.get(window), dict):
                results[case][window] = {key: data[window][key] for key in
                                         ("pose_mean", "max_speed_mps", "sim_window_s", "standing")
                                         if key in data[window]}
    pending = [case for case in cases if case not in passed]
    return {"complete": not pending, "pending": pending, "passed": results}


def save(path, document):
    with tempfile.NamedTemporaryFile(
        dir=path.parent, mode="w", encoding="utf-8", delete=False
    ) as stream:
        temporary = Path(stream.name)
        try:
            json.dump(document, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)


def milestone_status(root, path):
    if not path.exists():
        return {"exists": False, "completed": [], "stale": [], "milestones": {}}
    document = read_json(path)
    if document.get("version") != 1 or not isinstance(document.get("milestones"), dict):
        raise ValueError("Invalid milestone checkpoint format.")
    completed = []
    stale = []
    details = {}
    for step, entry in document["milestones"].items():
        inputs = entry.get("inputs") or {}
        changed = []
        for rel, recorded_sha in inputs.items():
            try:
                current_sha = digest(workspace_file(root, rel))
                if current_sha != recorded_sha:
                    changed.append(rel)
            except ValueError:
                changed.append(rel)
        valid = len(changed) == 0
        if valid:
            completed.append(step)
        else:
            stale.append(step)
        details[step] = {**entry, "valid": valid, "changed_inputs": changed}
    return {"exists": True, "completed": completed, "stale": stale, "milestones": details}


def handle_milestone(args, root):
    rel_file = MILESTONES if args.file == PROGRESS else args.file
    path = (root / rel_file).resolve()
    path.relative_to(root)
    if args.action == "status":
        return milestone_status(root, path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.with_name(f".{path.name}.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if args.action == "clear":
            path.unlink(missing_ok=True)
            return {"exists": False, "completed": [], "stale": [], "milestones": {}}
        if path.exists():
            document = read_json(path)
            if document.get("version") != 1 or not isinstance(document.get("milestones"), dict):
                raise ValueError("Invalid milestone checkpoint format.")
        else:
            document = {"version": 1, "milestones": {}}
        inputs = fingerprint(root, args.input or [])
        entry = {
            "timestamp": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "inputs": inputs,
        }
        if args.note:
            entry["note"] = args.note
        document["milestones"][args.step] = entry
        save(path, document)
    return milestone_status(root, path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, default=Path.cwd())
    parser.add_argument("--file", default=PROGRESS)
    commands = parser.add_subparsers(dest="command", required=True)
    init = commands.add_parser("init")
    init.add_argument("--input", action="append", required=True)
    commands.add_parser("show")
    commands.add_parser("report")
    record = commands.add_parser("record")
    record.add_argument("case")
    record.add_argument("--mission", required=True)
    record.add_argument("--terminal", required=True)
    record.add_argument("--report", required=True)
    milestone = commands.add_parser("milestone")
    milestone_sub = milestone.add_subparsers(dest="action", required=True)
    milestone_sub.add_parser("status")
    milestone_sub.add_parser("clear")
    mark = milestone_sub.add_parser("mark")
    mark.add_argument("step")
    mark.add_argument("--input", action="append", default=[])
    mark.add_argument("--note", default="")
    args = parser.parse_args()
    root = args.workspace.resolve()
    path = (root / args.file).resolve()
    try:
        if args.command == "milestone":
            print(json.dumps(handle_milestone(args, root), ensure_ascii=False, indent=2))
            return 0
        path.relative_to(root)
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.with_name(f".{path.name}.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            if args.command == "init":
                inputs = fingerprint(root, [PLAN, *args.input])
                if path.exists():
                    document = check(root, path)
                    if inputs != document["inputs"]:
                        raise ValueError("Input list changed. Use a new progress file.")
                else:
                    document = {"version": 1, "inputs": inputs, "passed": {}}
                    save(path, document)
            else:
                document = check(root, path)
            if args.command == "record":
                if args.case not in read_json(root / PLAN)["cases"]:
                    raise ValueError(f"Unplanned acceptance case: {args.case}")
                report = workspace_file(root, args.report)
                if report == path:
                    raise ValueError(f"Expected an acceptance report: {report}")
                content = report.read_bytes()
                verify_report_identity(json.loads(content), args.case, args.mission, args.terminal)
                entry = {"mission": args.mission, "terminal": args.terminal,
                         "report": str(report.relative_to(root)), "sha256": hashlib.sha256(content).hexdigest()}
                if args.case in document["passed"] and document["passed"][args.case] != entry:
                    raise ValueError(f"Existing passing record is immutable: {args.case}")
                document["passed"][args.case] = entry
                save(path, document)
        output = acceptance_summary(root, document) if args.command == "report" else document
        print(json.dumps(output, ensure_ascii=False, indent=2))
    except (OSError, ValueError, KeyError, AttributeError, TypeError) as error:
        print(error, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
