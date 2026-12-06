#!/usr/bin/env python3
"""Keep compact, atomic progress and evidence references inside the current Bundle."""
import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import sys
import tempfile


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def read_record(path):
    if not path.exists():
        return {"stage": "not started", "cases": {}, "evidence": []}
    record = json.loads(path.read_text())
    if not isinstance(record, dict) or not isinstance(record.get("cases"), dict):
        raise ValueError(f"Invalid progress record: {path}")
    return record


def write_record(path, record):
    path.parent.mkdir(parents=True, exist_ok=True)
    record["updated_at"] = utc_now()
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as stream:
        temporary = Path(stream.name)
        try:
            json.dump(record, stream, ensure_ascii=False, indent=2, allow_nan=False)
            stream.write("\n")
            stream.flush()
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)


@contextmanager
def lock_record(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.with_name(f".{path.stem}.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def in_workspace(workspace, value):
    target = Path(value)
    resolved = (workspace / target).resolve()
    resolved.relative_to(workspace)
    return resolved


def pointers(workspace, items):
    result = []
    for item in items:
        path = in_workspace(workspace, item)
        if not path.exists():
            raise ValueError(f"Evidence path does not exist: {path}")
        result.append(str(path.relative_to(workspace)))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("show", "record"))
    parser.add_argument("--workspace", type=Path, default=Path.cwd())
    parser.add_argument("--file", default="delivery/acceptance/progress.json")
    parser.add_argument("--stage")
    parser.add_argument("--next", dest="next_action")
    parser.add_argument("--evidence", action="append", default=[])
    args = parser.parse_args()
    workspace = args.workspace.resolve()
    try:
        path = in_workspace(workspace, args.file)
        if args.action == "show":
            data = read_record(path)
        else:
            if not (args.stage or args.next_action or args.evidence):
                parser.error("record requires --stage, --next or --evidence")
            with lock_record(path):
                data = read_record(path)
                if args.stage:
                    data["stage"] = args.stage
                if args.next_action:
                    data["next"] = args.next_action
                data["evidence"] = list(dict.fromkeys(data["evidence"] + pointers(workspace, args.evidence)))
                write_record(path, data)
        print(json.dumps(data, ensure_ascii=False, indent=2))
    except (OSError, ValueError) as error:
        print(error, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
