#!/usr/bin/env bash
set -eo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
before=$(date +%s%N)
source /opt/ros/humble/setup.bash
source /opt/go2w-install/local_setup.bash
source /opt/go2w-release/local_setup.bash
export ROS_LOCALHOST_ONLY=1 GZ_PARTITION=go2w-simulator
export GO2W_ROS_SETUP_MS=$(( ($(date +%s%N) - before) / 1000000 ))
exec python3 "$script_dir/stand_probe_accept.py" "$@"
