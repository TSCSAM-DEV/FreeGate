#!/bin/sh
# FreeGate launcher: runs the bundled Node runtime with the app entry.
set -eu
ROOT="$(cd "$(dirname "$0")" && pwd)"
NODE="$ROOT/runtime/node/bin/node"
if [ ! -x "$NODE" ]; then NODE="$(command -v node || true)"; fi
if [ -z "$NODE" ]; then echo "FreeGate runtime is missing" >&2; exit 1; fi
export FREEGATE_ROOT="$ROOT"
export FREEGATE_AUTOSTART_EXEC="$ROOT/launch.sh"
exec "$NODE" "$ROOT/src/entry.cjs" "$@"
