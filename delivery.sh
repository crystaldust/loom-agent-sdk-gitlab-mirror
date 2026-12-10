#!/usr/bin/env bash
set -euo pipefail

repo_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
bun_install_dir=${BUN_INSTALL:-"$HOME/.bun"}

if ! command -v bun >/dev/null 2>&1 && [[ -x "$bun_install_dir/bin/bun" ]]; then
  export BUN_INSTALL="$bun_install_dir"
  export PATH="$BUN_INSTALL/bin:$PATH"
fi

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  cat <<'USAGE'
Usage: ./delivery.sh [--bump <patch|minor|major|x.y.z> | --allow-same-version]

Build and validate the @loom/agent-sdk delivery tarball under dist/delivery/.
For a new release, pass --bump to advance and synchronize the package version.
--allow-same-version is intended only for local rebuilds of the current version.
USAGE
  exit 0
fi

cd "$repo_root"

# Avoid a broken or root-owned user npm cache preventing `npm pack`.
npm_cache_dir=$(mktemp -d "${TMPDIR:-/tmp}/loom-agent-sdk-npm-cache.XXXXXX")
trap 'rm -rf "$npm_cache_dir"' EXIT
export npm_config_cache="$npm_cache_dir"

# Runtime sources have a separate Bun dependency tree from the SDK's npm
# dependencies. Prepare the same local protocol links documented in
# runtime/icode/README.md before invoking the delivery builder.
(
  cd "$repo_root/runtime/icode"
  bun install --frozen-lockfile
  mkdir -p node_modules/@loom ../packages/node_modules
  protocol_link=node_modules/@loom/host-protocol
  zod_link=../packages/node_modules/zod
  if [[ ! -e "$protocol_link" && ! -L "$protocol_link" ]]; then
    ln -s ../../../packages/loom-host-protocol "$protocol_link"
  fi
  if [[ ! -e "$zod_link" && ! -L "$zod_link" ]]; then
    ln -s ../../icode/node_modules/zod "$zod_link"
  fi
  [[ -e "$protocol_link" ]] || { echo "Invalid Runtime protocol link: $protocol_link" >&2; exit 1; }
  [[ -e "$zod_link" ]] || { echo "Invalid Runtime zod link: $zod_link" >&2; exit 1; }
)

npm run pack:delivery -- "$@"
