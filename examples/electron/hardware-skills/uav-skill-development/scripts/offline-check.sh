#!/usr/bin/env bash
set -euo pipefail
dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="${1:-${SDK_ROOT:-$(pwd)}}"
for setup in /opt/ros/humble/setup.bash "${WORKSPACE_INSTALL:-/workspace/install}/setup.bash"; do
  if [ -f "$setup" ]; then
    set +u
    # shellcheck disable=SC1090
    source "$setup" >/dev/null 2>&1 || true
    set -u
  fi
done
exec python3 "$dir/offline-check.py" "$root"
