#!/usr/bin/env bash
# Build in the current workspace or verify loading in the active executor's log.
set -euo pipefail

usage() {
    cat <<'EOF'
Usage:
  build-plugin.sh build <source-dir> <build-dir> <plugin-dir> <library.so>
  build-plugin.sh verify <plugin-dir> <library.so> <executor-log>

Source the same ROS and executor overlays that the simulator uses first.
Use an out-of-tree build directory. Executor loading is checked separately
after the simulator has started with bt_plugin_dir pointing to plugin-dir.
EOF
}

case ${1:-} in
    build) [[ $# == 5 ]] || { usage; exit 2; } ;;
    verify) [[ $# == 4 ]] || { usage; exit 2; } ;;
    help|-h|--help|'') usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
esac

if [[ $1 == build ]]; then
    source_dir=$(realpath -e -- "$2")
    build_dir=$(realpath -m -- "$3")
    plugin_dir=$(realpath -m -- "$4")
    library=$5
else
    plugin_dir=$(cd -- "$2" && pwd -P)
    library=$3
    executor_log=$4
fi
[[ $library != */* && $library == *.so ]] || { echo 'Expected a .so basename.' >&2; exit 2; }
plugin="$plugin_dir/$library"

if [[ $1 == build ]]; then
    workspace=$(realpath -e -- "${QYWX_WORKSPACE:-$PWD}")
    for directory in "$source_dir" "$build_dir" "$plugin_dir"; do
        case "$directory/" in
            "$workspace/"*) ;;
            *) echo "Use a path inside the current workspace: $directory" >&2; exit 2 ;;
        esac
    done
    [[ $source_dir != "$build_dir" ]] || { echo 'Use an out-of-tree build directory.' >&2; exit 2; }
    mkdir -p -- "$build_dir" "$plugin_dir"
    [[ -w $build_dir && -w $plugin_dir ]] || { echo 'Build and plugin directories must be writable.' >&2; exit 2; }
    # A root-owned ccache directory can make CMake's compiler/Threads probe fail.
    export CCACHE_DISABLE=${CCACHE_DISABLE:-1}
    cmake -S "$source_dir" -B "$build_dir" "-DCMAKE_LIBRARY_OUTPUT_DIRECTORY=$plugin_dir" 2>&1 |
        tee "$build_dir/configure.log"
    cmake --build "$build_dir" --parallel "${GO2W_BUILD_JOBS:-2}" 2>&1 | tee "$build_dir/build.log"
    [[ -s $plugin ]] || { echo "Build output missing: $plugin" >&2; exit 1; }
    printf 'Built %s\nConfigure the simulator executor with bt_plugin_dir=%s, restart, then verify.\n' "$plugin" "$plugin_dir"
else
    [[ -s $plugin && -r $executor_log ]] || { echo 'Missing plugin or active executor log.' >&2; exit 1; }
    # A log retained from before the build is not evidence that this build loaded.
    [[ ! $plugin -nt $executor_log ]] || { echo "Executor log predates $plugin. Restart the owning simulator." >&2; exit 1; }
    awk -v plugin="$plugin" '
        index($0, "bt plugin loaded: ") {
            found = index($0, "bt plugin loaded: " plugin) > 0 ? 1 : found
            if (index($0, "bt plugin loaded: " plugin)) line = $0
        }
        /bt plugin register failed.*already registered/ { duplicate = $0 }
        /Agent executor ready/ {
            ready = found
            active_duplicate = duplicate
            found = 0
            duplicate = ""
        }
        END {
            if (active_duplicate) { print active_duplicate > "/dev/stderr"; exit 1 }
            if (!ready) exit 1
            print line
        }
    ' "$executor_log" || {
        echo "Executor has not confirmed loading $plugin without a duplicate registration in its current startup." >&2
        exit 1
    }
fi
