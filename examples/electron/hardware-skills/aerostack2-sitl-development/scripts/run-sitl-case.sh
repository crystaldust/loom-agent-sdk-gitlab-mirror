#!/usr/bin/env bash
# Run only in the isolated Linux SITL profile, never against a networked vehicle.
set -eo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ "${1:-}" == --help || $# -lt 2 ]]; then
  exec python3 -B "$here/sitl_case.py" "$@"
fi
[[ "${AEROSTACK2_SITL_TEST:-}" == 1 && "${ROS_LOCALHOST_ONLY:-}" == 1 ]] ||
  { echo 'Isolated SITL profile required' >&2; exit 2; }
source /opt/ros/humble/setup.bash
source "${WORKSPACE_INSTALL:-${QYWX_WORKSPACE:-/workspace}/install}/setup.bash"
export GZ_IP=127.0.0.1 PYTHONUNBUFFERED=1
# Exclude two invocations on the same SITL ports, even if their output paths differ.
exec 9>"/tmp/loom-as2-case-$UID.lock"
flock -n 9 || { echo 'Another case is still running' >&2; exit 3; }
ulimit -c 0
exec python3 -B "$here/sitl_case.py" "$@"
