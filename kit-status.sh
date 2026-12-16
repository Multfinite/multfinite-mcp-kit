#!/usr/bin/env bash
# SW-E2.3 (interface I5 part 3): kit-status wrapper. All logic lives in
# kit-status.mjs (single implementation, no drift between shells); this
# wrapper only forwards arguments. Usage: ./kit-status.sh [--config <path>]
#   [--out-dir <path>] [--generator <path>] [--output <path>]
#   [--generated-at <ISO-8601>] [--check-only] [--serve [--host <name>] [--port <n>]]
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)"
exec node "$SCRIPT_DIR/kit-status.mjs" "$@"
