#!/usr/bin/env bash
# T1 · 命令 --help 矩阵：每个保留命令的 --help 必须不 panic 且零退出码
set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ICODE_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$ICODE_DIR"

# 战役保留命令清单（24 个）
COMMANDS=(
  "init" "help" "compact" "config" "mcp" "memory" "skills" "resume"
  "cost" "usage" "status" "clear" "login" "logout" "theme" "model"
  "doctor" "session" "diff" "keybindings" "vim" "context" "copy" "hooks"
)

FAIL=0
PASS=0
echo "=== T1 help matrix ==="

# 顶层 --help 和 --version
for flag in --help --version; do
  if bun run ./src/bootstrap-entry.ts $flag > /dev/null 2>&1; then
    PASS=$((PASS+1)); echo "  [PASS] $flag"
  else
    FAIL=$((FAIL+1)); echo "  [FAIL] $flag"
  fi
done

# 每个保留命令的 --help
for cmd in "${COMMANDS[@]}"; do
  if bun run ./src/bootstrap-entry.ts "$cmd" --help > /dev/null 2>&1; then
    PASS=$((PASS+1)); echo "  [PASS] $cmd --help"
  else
    FAIL=$((FAIL+1)); echo "  [FAIL] $cmd --help"
  fi
done

echo "=== total: pass=$PASS, fail=$FAIL ==="
exit $FAIL
