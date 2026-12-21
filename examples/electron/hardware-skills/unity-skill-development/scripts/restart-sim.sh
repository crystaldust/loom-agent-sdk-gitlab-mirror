#!/usr/bin/env bash
set -euo pipefail

PLATFORM="${1:-dog}"
if [[ "$PLATFORM" == "-h" || "$PLATFORM" == "--help" ]]; then
  echo "Usage: $0 [uav|car|dog|boat]"
  exit 0
fi

TARGET_IP="${SIMU_TARGET_IP:-172.29.10.10}"
LAUNCHER_URL="${SIMU_LAUNCHER_URL:-http://${TARGET_IP}:8021}"

SPEC="$(python3 - "$PLATFORM" <<'PY'
import json, os, sys
platform = sys.argv[1]
specs = {
    "uav": {
        "entity_name": "uav_01", "entity_id": 1, "entity_type": "uav",
        "control_mode": "pose", "initial_pose_kind": "geodetic",
        "model": {"kind": "builtin", "model-id": int(os.environ.get("SIMU_UAV_MODEL_ID", "0"))},
        "position": {"longitude_deg": 120.0, "latitude_deg": 30.0, "altitude_m": 12.0},
        "orientation": {"pitch": 0, "yaw": 0, "roll": 0},
    },
    "car": {
        "entity_name": "car_01", "entity_id": 1, "entity_type": "car",
        "control_mode": "control", "initial_pose_kind": "geodetic",
        "model": {"kind": "builtin", "model-id": 1},
        "position": {"longitude_deg": 120.0, "latitude_deg": 30.0, "altitude_m": 8.3},
        "orientation": {"pitch": 0, "yaw": 0, "roll": 0},
    },
    "dog": {
        "entity_name": "dog_01", "entity_id": 1, "entity_type": "dog",
        "control_mode": "control", "initial_pose_kind": "geodetic",
        "model": {"kind": "builtin", "model-id": 1},
        "position": {"longitude_deg": 120.0, "latitude_deg": 30.0, "altitude_m": 8.45},
        "orientation": {"pitch": 0, "yaw": 0, "roll": 0},
    },
    "boat": {
        "entity_name": "boat_01", "entity_id": 1, "entity_type": "boat",
        "control_mode": "control", "initial_pose_kind": "geodetic",
        "model": {"kind": "builtin", "model-id": 1},
        "position": {"longitude_deg": 119.90418234, "latitude_deg": 30.27205044, "altitude_m": 82.0},
        "orientation": {"pitch": 0, "yaw": 0, "roll": 0},
    },
}
if platform not in specs:
    print(f"unsupported platform: {platform}", file=sys.stderr)
    sys.exit(2)
print(json.dumps(specs[platform]))
PY
)"

python3 - "$LAUNCHER_URL" "$PLATFORM" "$SPEC" <<'PY'
import json, sys, time, urllib.request
launcher_url, platform, spec_json = sys.argv[1], sys.argv[2], sys.argv[3]
payload = {
    "scene_id": f"baseline-{platform}",
    "ptz_base": False,
    "origin_gps": (
        {"longitude_deg": 119.90418234, "latitude_deg": 30.27205044, "altitude_m": 3.2}
        if platform == "boat"
        else {"longitude_deg": 120.0, "latitude_deg": 30.0, "altitude_m": 8.0}
    ),
    "entities": [json.loads(spec_json)],
    "dry_run": False,
}
if platform == "boat":
    payload["source"] = {"type": "b3dm", "uri": "/home/zll/Work/zll/MapData/zjsys/Data/tileset.json"}
req = urllib.request.Request(
    launcher_url.rstrip("/") + "/api/v1/simulation/scene-form",
    data=json.dumps(payload).encode("utf-8"),
    headers={"Content-Type": "application/json"},
    method="POST",
)
with urllib.request.urlopen(req, timeout=120) as resp:
    res = json.loads(resp.read().decode("utf-8"))
if not res.get("ok"):
    print(json.dumps(res, ensure_ascii=False), file=sys.stderr)
    sys.exit(1)
deadline = time.monotonic() + 30.0
status = {}
while time.monotonic() < deadline:
    with urllib.request.urlopen(launcher_url.rstrip("/") + "/api/v1/simulation/status", timeout=5) as resp:
        status = json.loads(resp.read().decode("utf-8"))
    if status.get("state") == "ready":
        break
    time.sleep(0.5)
if status.get("state") != "ready":
    print(json.dumps(status, ensure_ascii=False), file=sys.stderr)
    sys.exit(1)
if platform == "dog":
    time.sleep(1.0)
print(json.dumps({"ok": True, "platform": platform, "scene_id": payload["scene_id"], "state": status.get("state")}))
PY
