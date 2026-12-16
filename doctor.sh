#!/usr/bin/env bash
# SW-E5.1 (interface I7 part 1): doctor report generator -> dist/doctor-report.json.
#
# Thin POSIX wrapper over doctor.mjs (same Node core as doctor.ps1). Reads
# kit.config.yaml, validates it against kit.schema.json, probes every
# configured machine/service, and writes dist/doctor-report.json. An invalid
# config fails with an error naming the section/field and exit != 0; an
# unreachable machine is a report entry with status "error", never skipped.
# With --check-only the exit code is 0 only when all checks passed (CI gate
# SW-E7.1c). Node is found via --node-bin, KIT_NODE_BIN, or PATH; if missing,
# the wrapper fails naming node. secrets/ is never read; no absolute paths
# or IP addresses are hardcoded (see doctor.mjs header).
#
# Usage: ./doctor.sh [--config <path>] [--schema <path>] [--paths-env <path>]
#        [--upstreams <path>] [--output <path>] [--timeout-ms <n>]
#        [--node-bin <path>] [--check-only]
set -u

NODE_BIN="${KIT_NODE_BIN:-node}"
NODE_ARGS=()

fail() {
    printf 'doctor: error: %s\n' "$1" >&2
    exit 1
}

while [ $# -gt 0 ]; do
    case "$1" in
        --config)       [ $# -ge 2 ] || fail "--config requires a value";       NODE_ARGS+=(--config "$2"); shift 2 ;;
        --schema)       [ $# -ge 2 ] || fail "--schema requires a value";       NODE_ARGS+=(--schema "$2"); shift 2 ;;
        --paths-env)    [ $# -ge 2 ] || fail "--paths-env requires a value";    NODE_ARGS+=(--paths-env "$2"); shift 2 ;;
        --upstreams)    [ $# -ge 2 ] || fail "--upstreams requires a value";    NODE_ARGS+=(--upstreams "$2"); shift 2 ;;
        --output)       [ $# -ge 2 ] || fail "--output requires a value";       NODE_ARGS+=(--output "$2"); shift 2 ;;
        --timeout-ms)   [ $# -ge 2 ] || fail "--timeout-ms requires a value";   NODE_ARGS+=(--timeout-ms "$2"); shift 2 ;;
        --node-bin)     [ $# -ge 2 ] || fail "--node-bin requires a value";     NODE_BIN="$2"; shift 2 ;;
        --restart-gateway) NODE_ARGS+=(--restart-gateway); shift ;;
        --restart-timeout-ms) [ $# -ge 2 ] || fail "--restart-timeout-ms requires a value"; NODE_ARGS+=(--restart-timeout-ms "$2"); shift 2 ;;
        --check-only)   NODE_ARGS+=(--check-only); shift ;;
        -h|--help)      printf 'Usage: %s [--config <path>] [--check-only]\n' "$0"; exit 0 ;;
        *) fail "unknown argument: $1 (usage: doctor.sh [--config <path>] [--check-only])" ;;
    esac
done

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)" || fail "cannot determine script directory"

case "$NODE_BIN" in
    */*) [ -x "$NODE_BIN" ] || fail "node executable '$NODE_BIN' not found (required to run doctor.mjs): install Node.js so node is on PATH, or set KIT_NODE_BIN / --node-bin to its location" ;;
    *) command -v "$NODE_BIN" >/dev/null 2>&1 || fail "node executable '$NODE_BIN' not found (required to run doctor.mjs): install Node.js so node is on PATH, or set KIT_NODE_BIN / --node-bin to its location" ;;
esac

exec "$NODE_BIN" "$SCRIPT_DIR/doctor.mjs" "${NODE_ARGS[@]}"
