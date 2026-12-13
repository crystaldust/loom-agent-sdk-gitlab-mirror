#!/usr/bin/env bash
# Safely start, stop, restart, or check the GO2-W Gazebo simulation inside the container
# without killing container PID 1 (/bin/sleep).
set -euo pipefail

# Container Bash tool sandboxes use a read-only HOME; ensure writable HOME=/tmp for gz sim FileLogger
if [[ -z "${HOME:-}" || ! -w "${HOME:-}" ]]; then
  export HOME="/tmp"
fi

mode="${1:-status}"
bundle="${QYWX_WORKSPACE:-/bundle}"
entry="$bundle/sim/go2w/in_container.sh"
log="/tmp/go2w-start.log"

stop_sim() {
  # Terminate existing in_container.sh and its simulation child processes (never PID 1)
  local pids=()
  for p in /proc/[0-9]*; do
    local pid="${p#/proc/}"
    [[ "$pid" == "1" || "$pid" == "$$" ]] && continue
    local cmd
    cmd="$(tr '\0' ' ' < "$p/cmdline" 2>/dev/null || true)"
    if [[ "$cmd" == *"sim/go2w/in_container.sh"* || "$cmd" == *"gz sim"* || "$cmd" == *"parameter_bridge"* || "$cmd" == *"sim/go2w/transport.py"* || "$cmd" == *"agent_executor"* || "$cmd" == *"nav2.launch.py"* || "$cmd" == *"bt_navigator"* || "$cmd" == *"controller_server"* || "$cmd" == *"planner_server"* || "$cmd" == *"behavior_server"* || "$cmd" == *"smoother_server"* || "$cmd" == *"waypoint_follower"* || "$cmd" == *"velocity_smoother"* || "$cmd" == *"lifecycle_manager"* ]]; then
      pids+=("$pid")
    fi
  done
  if (( ${#pids[@]} > 0 )); then
    kill -TERM "${pids[@]}" 2>/dev/null || true
    for _ in $(seq 1 25); do
      local alive=0
      for pid in "${pids[@]}"; do
        if [[ -d "/proc/$pid" ]]; then alive=1; break; fi
      done
      (( alive == 0 )) && break
      sleep 0.2
    done
    kill -KILL "${pids[@]}" 2>/dev/null || true
  fi
}

start_sim() {
  rm -f "$log" /tmp/go2w-sim/*.log
  setsid bash "$entry" >"$log" 2>&1 < /dev/null &
  local owner=$!
  for _ in $(seq 1 65); do
    if ! kill -0 "$owner" 2>/dev/null; then
      tail -n 30 "$log" >&2 || true
      exit 1
    fi
    if grep -q "GO2-W Gazebo started" "$log" 2>/dev/null \
       && grep -q "Agent executor ready" /tmp/go2w-sim/executor.log 2>/dev/null \
       && grep -q "Managed nodes are active" /tmp/go2w-sim/nav2.log 2>/dev/null; then
      echo "GO2-W simulation ready (owner_pid=$owner)"
      return 0
    fi
    sleep 1
  done
  tail -n 30 "$log" /tmp/go2w-sim/executor.log >&2 2>/dev/null || true
  echo "Timed out waiting for GO2-W simulation startup" >&2
  exit 1
}

case "$mode" in
  stop)
    stop_sim
    echo "GO2-W simulation stopped"
    ;;
  start)
    start_sim
    ;;
  restart)
    stop_sim
    sleep 0.5
    start_sim
    ;;
  status)
    if pgrep -f "agent_executor" >/dev/null 2>&1 && pgrep -f "gz sim" >/dev/null 2>&1; then
      echo "GO2-W simulation running"
    else
      echo "GO2-W simulation not running"
      exit 1
    fi
    ;;
  *)
    echo "Usage: go2w-sim-ctl.sh start|stop|restart|status" >&2
    exit 2
    ;;
esac
