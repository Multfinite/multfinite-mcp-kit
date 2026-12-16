#!/usr/bin/env bash
# SW-E2.4 (interface I5): pages-mcp wrapper. All logic lives in pages-mcp.mjs
# and config-api.mjs (single implementation, no drift between shells); this
# wrapper only forwards arguments. Usage:
#   ./pages-mcp.sh [--config <path>] [--schema <path>] [--serve [--host <name>] [--port <n>]]
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)"
exec node "$SCRIPT_DIR/pages-mcp.mjs" "$@"
