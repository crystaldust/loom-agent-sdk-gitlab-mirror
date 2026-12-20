#!/usr/bin/env bash
set -euo pipefail
dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="${SDK_ROOT:-$(pwd)}"
stop_only=0
output=""
for arg in "$@"; do
  case "$arg" in
    --stop) stop_only=1 ;;
    *) output="$arg" ;;
  esac
done
if [ "$stop_only" = 0 ] && [ -z "$output" ]; then
  echo "usage: restart-sitl.sh [--stop] <output_dir>" >&2
  exit 2
fi
if [ ! -f "$root/sim/aerostack2/start.sh" ]; then
  echo "start.sh not found under $root/sim/aerostack2" >&2
  exit 2
fi
self_pgid="$(ps -o pgid= -p $$ | tr -d ' ')"
mapfile -t old_pgids < <(ps -eo pgid=,args= | awk -v self="$self_pgid" '
  $0 ~ /sim\/aerostack2\/start\.sh/ && $1 != self && $0 !~ /awk/ {print $1}' | sort -u)
for pgid in "${old_pgids[@]}"; do
  kill -INT -- "-$pgid" 2>/dev/null || true
done
for _ in $(seq 1 20); do
  alive=0
  for pgid in "${old_pgids[@]}"; do
    if ps -p "$pgid" >/dev/null 2>&1; then alive=1; fi
  done
  [ "$alive" = 0 ] && break
  sleep 0.5
done
for pgid in "${old_pgids[@]}"; do
  kill -TERM -- "-$pgid" 2>/dev/null || true
done
[ "$stop_only" = 1 ] && exit 0
for setup in /opt/ros/humble/setup.bash "${WORKSPACE_INSTALL:-/workspace/install}/setup.bash"; do
  if [ -f "$setup" ]; then
    set +u
    # shellcheck disable=SC1090
    source "$setup" >/dev/null 2>&1 || true
    set -u
  fi
done
mkdir -p "$output"
setsid env HOME=/tmp nohup bash -c "source /opt/ros/humble/setup.bash && source '${WORKSPACE_INSTALL:-/workspace/install}/setup.bash' && cd '$root' && exec bash sim/aerostack2/start.sh '$output' qywx" \
  > "$output.launch.log" 2>&1 < /dev/null &
echo "started launcher pid=$! output=$output"
for i in $(seq 1 60); do
  if ros2 service list 2>/dev/null | grep -q '/agent/uav1/list_capabilities'; then
    echo "executor services ready after $((i * 2))s"
    exit 0
  fi
  sleep 2
done
echo "timed out waiting for /agent/uav1/list_capabilities; see $output.launch.log" >&2
tail -20 "$output.launch.log" >&2 || true
exit 1
