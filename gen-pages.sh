#!/usr/bin/env bash
# SW-E2.2 (interface I4): gen-pages wrapper. All logic lives in gen-pages.mjs
# (single implementation, no drift between shells); this wrapper only forwards
# arguments. Usage: ./gen-pages.sh [--config <path>] [--out-dir <path>]
#                                   [--templates-dir <path>] [--generated-at <ISO-8601>]
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)"
exec node "$SCRIPT_DIR/gen-pages.mjs" "$@"
