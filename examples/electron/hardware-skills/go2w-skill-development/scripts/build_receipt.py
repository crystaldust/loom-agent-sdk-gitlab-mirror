"""Write the actual build result alongside the CMake logs."""
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import re
import sys
from uuid import uuid4


def write_record(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{uuid4().hex}")
    try:
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def main():
    directory, library, started, stage, raw_code = sys.argv[1:]
    directory, library = Path(directory), Path(library)
    started, code = int(started), int(raw_code)
    logs = [directory / "configure.log"]
    if stage != "configure":
        logs.append(directory / "build.log")
    artifact = None
    if code == 0:
        if library.is_file() and library.stat().st_size:
            stat = library.stat()
            artifact = {"path": str(library), "size": stat.st_size, "mtime_ns": stat.st_mtime_ns,
                        "sha256": sha256(library.read_bytes()).hexdigest(), "rebuilt": stat.st_mtime_ns >= started}
        else:
            stage, code = "artifact", 1
    first_error = None
    if code:
        for log in logs:
            with log.open(errors="replace") as stream:
                first_error = next((line.strip() for line in stream if re.search(
                    r"CMake Error|(?:fatal )?error:|undefined reference|(?:^|\s)Error [0-9]|no such file", line,
                    re.IGNORECASE)), None)
            if first_error:
                break
        if stage == "artifact":
            first_error = f"Missing build artifact: {library}"
        elif not first_error:
            first_error = f"{stage} exited with {code}"

    receipt = directory / "receipt.json"
    record = {
        "started_at": datetime.fromtimestamp(started / 1e9, timezone.utc).isoformat(timespec="milliseconds"),
        "stage": stage, "exit_code": code, "first_error": first_error,
        "logs": [str(log) for log in logs], "artifact": artifact,
    }
    write_record(receipt, record)
    print(f"Build receipt: {receipt}")
    if first_error:
        print(first_error, file=sys.stderr)
    return code


if __name__ == "__main__":
    raise SystemExit(main())
