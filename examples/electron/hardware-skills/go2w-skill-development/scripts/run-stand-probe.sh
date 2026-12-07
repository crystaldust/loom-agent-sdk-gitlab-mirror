#!/usr/bin/env bash
set -eo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
if [[ ${1:-} == survey ]]; then
    shift
    exec python3 "$script_dir/stand_probe_survey.py" "$@"
fi
if [[ ${1:-} == summary ]]; then
    shift
    exec python3 "$PWD/.qywx/development/go2w/hardware-skill-development-loop/scripts/checkpoint.py" "$@" report
fi
before=$(date +%s%N)
source /opt/ros/humble/setup.bash
source /opt/go2w-install/local_setup.bash
source /opt/go2w-release/local_setup.bash
export ROS_LOCALHOST_ONLY=1 GZ_PARTITION=go2w-simulator
export GO2W_ROS_SETUP_MS=$(( ($(date +%s%N) - before) / 1000000 ))
exec python3 "$script_dir/stand_probe_accept.py" "$@"
