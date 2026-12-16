#!/usr/bin/env bash
# SW-E1.2 (interface I2): resolve paths from kit.config.yaml into dist/paths.env.
#
# Reads the frozen-schema `paths` section of kit.config.yaml (default: the file
# next to this script, override with --config <path> or KIT_CONFIG) and writes
# generated dist/paths.env with the full key set:
#
#   paths.root          -> KIT_ROOT
#   paths.nginx_prefix  -> NGINX_PREFIX
#   paths.logs_dir      -> LOGS_DIR
#   paths.dist_dir      -> DIST_DIR
#
# Config values are relative paths (enforced here, mirroring kit.schema.json:
# no leading slash/backslash, no drive letter, no '..' segment, no whitespace,
# no IPv4 address). They are resolved against the kit root (the directory
# containing the config file) to absolute paths at runtime. No absolute paths
# or IP addresses are hardcoded in this script; every value comes from the
# config. dist/paths.env is a generated artifact: never commit real values
# (see dist/paths.env.example for the committed name-only example).
#
# Prerequisites: an nginx executable must be available -- `nginx` on PATH or
# KIT_NGINX_BIN (--nginx-bin <path>). If nginx (or the config, or a required
# paths.* key) is missing, the script prints a clear error naming the missing
# input, removes any stale paths.env so it cannot be mistaken for valid
# output, and exits != 0. On success it writes the file and exits 0.
# Consume with:  set -a; . dist/paths.env; set +a
#
# Usage: ./resolve-env.sh [--config <path>] [--nginx-bin <path>]
set -u

CONFIG="${KIT_CONFIG:-}"
NGINX_BIN="${KIT_NGINX_BIN:-nginx}"
TARGET_PATH=""

fail() {
    printf 'resolve-env: error: %s\n' "$1" >&2
    # A stale paths.env must never look valid after a failed run.
    if [ -n "$TARGET_PATH" ] && [ -f "$TARGET_PATH" ]; then
        rm -f -- "$TARGET_PATH"
    fi
    exit 1
}

while [ $# -gt 0 ]; do
    case "$1" in
        --config) [ $# -ge 2 ] || fail "--config requires a value"; CONFIG="$2"; shift 2 ;;
        --nginx-bin) [ $# -ge 2 ] || fail "--nginx-bin requires a value"; NGINX_BIN="$2"; shift 2 ;;
        -h|--help) printf 'Usage: %s [--config <path>] [--nginx-bin <path>]\n' "$0"; exit 0 ;;
        *) fail "unknown argument: $1 (usage: resolve-env.sh [--config <path>] [--nginx-bin <path>])" ;;
    esac
done

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)" || fail "cannot determine script directory"
if [ -z "$CONFIG" ]; then
    CONFIG="$SCRIPT_DIR/kit.config.yaml"
fi
case "$CONFIG" in
    /*) ;;
    *) CONFIG="$(pwd -P)/$CONFIG" ;;
esac
[ -f "$CONFIG" ] || fail "config file not found: $CONFIG (pass --config <path> or set KIT_CONFIG)"
KIT_BASE="$(dirname -- "$CONFIG")"

# --- Parse the `paths:` section (simple key: value lines only) ---------------
PARSED="$(awk '
    /^[[:space:]]*#/ { next }
    /^paths:[[:space:]]*(#.*)?$/ { inpaths=1; next }
    /^[^[:space:]]/ { inpaths=0 }
    inpaths && /^[[:space:]]+(root|nginx_prefix|logs_dir|dist_dir):/ {
        line = $0
        sub(/^[[:space:]]+/, "", line)
        key = line; sub(/:.*$/, "", key)
        val = substr(line, length(key) + 2)
        sub(/^[[:space:]]+/, "", val)
        sub(/[[:space:]]+#.*$/, "", val)
        sub(/[[:space:]]+$/, "", val)
        if ((substr(val, 1, 1) == "\"" && substr(val, length(val), 1) == "\"") || \
            (substr(val, 1, 1) == "\047" && substr(val, length(val), 1) == "\047")) {
            val = substr(val, 2, length(val) - 2)
        }
        print key "=" val
    }
' "$CONFIG")" || fail "cannot read $CONFIG"

get_path_value() {
    # Validates paths.$1 and assigns it to the variable named by $2.
    # NOTE: must NOT be called via $(...) -- `fail`/`exit` inside a command
    # substitution would exit only the subshell and the main script would
    # continue with an empty value. Errors are printed here, return 1 on
    # failure, and the caller exits in the main shell.
    gv_out=""
    gv_count=0
    while IFS= read -r gv_line; do
        [ -n "$gv_line" ] || continue
        gv_key="${gv_line%%=*}"
        if [ "$gv_key" = "$1" ]; then
            gv_count=$((gv_count + 1))
            gv_out="${gv_line#*=}"
        fi
    done <<EOF
$PARSED
EOF
    if [ "$gv_count" -gt 1 ]; then
        printf 'resolve-env: error: duplicate paths.%s entry in %s\n' "$1" "$CONFIG" >&2
        return 1
    fi
    if [ "$gv_count" -eq 0 ]; then
        printf 'resolve-env: error: paths.%s is missing in %s (required by kit.schema.json); dist/paths.env cannot be generated\n' "$1" "$CONFIG" >&2
        return 1
    fi
    gv_val="$gv_out"
    case "$gv_val" in
        "") printf 'resolve-env: error: paths.%s is empty in %s; set a non-empty relative path (see kit.schema.json)\n' "$1" "$CONFIG" >&2; return 1 ;;
        *[[:space:]]*) printf 'resolve-env: error: paths.%s %s contains whitespace; config paths must be relative paths without whitespace\n' "$1" "'$gv_val'" >&2; return 1 ;;
        /*|\\*|*:/*|[A-Za-z]:*) printf 'resolve-env: error: paths.%s %s is absolute; config paths must be relative (absolute paths are resolved only into generated dist/paths.env)\n' "$1" "'$gv_val'" >&2; return 1 ;;
    esac
    gv_rest="$gv_val"
    while :; do
        case "$gv_rest" in
            */*) gv_seg="${gv_rest%%/*}"; gv_rest="${gv_rest#*/}" ;;
            *) gv_seg="$gv_rest"; gv_rest="" ;;
        esac
        if [ "$gv_seg" = ".." ]; then
            printf 'resolve-env: error: paths.%s %s contains a .. segment; config paths must stay inside the kit root\n' "$1" "'$gv_val'" >&2
            return 1
        fi
        [ -z "$gv_rest" ] && break
    done
    case "$gv_val" in
        *[!0-9.:]*|*.*.*.*.*) ;;
        *)
            gv_rest="$gv_val"
            gv_n=0
            gv_ok=1
            while :; do
                case "$gv_rest" in
                    *.*) gv_seg="${gv_rest%%.*}"; gv_rest="${gv_rest#*.}"; gv_n=$((gv_n + 1)) ;;
                    *) gv_seg="$gv_rest"; gv_n=$((gv_n + 1)); gv_rest="" ;;
                esac
                case "$gv_seg" in
                    ''|*[!0-9]*) gv_ok=0 ;;
                    *) [ "${#gv_seg}" -le 3 ] || gv_ok=0 ;;
                esac
                [ -z "$gv_rest" ] && break
            done
            if [ "$gv_ok" -eq 1 ] && [ "$gv_n" -eq 4 ]; then
                printf 'resolve-env: error: paths.%s %s looks like an IPv4 address; config paths must be relative paths, not IP addresses\n' "$1" "'$gv_val'" >&2
                return 1
            fi
            ;;
    esac
    printf -v "$2" '%s' "$gv_val"
}

get_path_value root ROOT_VALUE || exit 1
get_path_value nginx_prefix NGINX_PREFIX_VALUE || exit 1
get_path_value logs_dir LOGS_DIR_VALUE || exit 1
get_path_value dist_dir DIST_DIR_VALUE || exit 1

normalize_path() {
    # Lexically collapse "/./" and a trailing "/." (no ".." reaches here:
    # config values are validated above, script/base paths are absolute).
    np_out="$1"
    while :; do
        case "$np_out" in
            */./*) np_out="$(printf '%s' "$np_out" | sed 's|/\./|/|g')" ;;
            */.) np_out="${np_out%/.}" ;;
            *) break ;;
        esac
    done
    printf '%s' "$np_out"
}

join_resolved() {
    case "$2" in
        .) normalize_path "$1" ;;
        *) normalize_path "$1/$2" ;;
    esac
}

KIT_ROOT="$(join_resolved "$KIT_BASE" "$ROOT_VALUE")"
NGINX_PREFIX_RESOLVED="$(join_resolved "$KIT_ROOT" "$NGINX_PREFIX_VALUE")"
LOGS_DIR_RESOLVED="$(join_resolved "$KIT_ROOT" "$LOGS_DIR_VALUE")"
DIST_DIR_RESOLVED="$(join_resolved "$KIT_ROOT" "$DIST_DIR_VALUE")"
TARGET_PATH="$DIST_DIR_RESOLVED/paths.env"

# --- Prerequisite: nginx executable ------------------------------------------
case "$NGINX_BIN" in
    */*) [ -x "$NGINX_BIN" ] || fail "nginx executable '$NGINX_BIN' not found (required for NGINX_PREFIX): install nginx so it is on PATH, or set KIT_NGINX_BIN / --nginx-bin to its location; dist/paths.env is NOT valid" ;;
    *) command -v "$NGINX_BIN" >/dev/null 2>&1 || fail "nginx executable '$NGINX_BIN' not found (required for NGINX_PREFIX): install nginx so it is on PATH, or set KIT_NGINX_BIN / --nginx-bin to its location; dist/paths.env is NOT valid" ;;
esac

# --- Write dist/paths.env atomically -----------------------------------------
mkdir -p -- "$DIST_DIR_RESOLVED" || fail "cannot create DIST_DIR '$DIST_DIR_RESOLVED'"

env_value() {
    case "$1" in
        *[[:space:]#\"]*)
            ev_val="$1"
            ev_val="${ev_val//\\/\\\\}"
            ev_val="${ev_val//\"/\\\"}"
            ev_val="${ev_val//\$/\\\$}"
            ev_val="${ev_val//\`/\\\`}"
            printf '"%s"' "$ev_val"
            ;;
        *) printf '%s' "$1" ;;
    esac
}

TMP_PATH="$DIST_DIR_RESOLVED/.paths.env.tmp.$$"
{
    printf '# Generated by resolve-env (SW-E1.2, interface I2) from kit.config.yaml; do not edit by hand.\n'
    printf '# Generated artifact: contains runtime absolute paths, never commit real values.\n'
    printf '# Regenerate with resolve-env.ps1 / resolve-env.sh. Keys: KIT_ROOT, NGINX_PREFIX, LOGS_DIR, DIST_DIR.\n'
    printf 'KIT_ROOT=%s\n' "$(env_value "$KIT_ROOT")"
    printf 'NGINX_PREFIX=%s\n' "$(env_value "$NGINX_PREFIX_RESOLVED")"
    printf 'LOGS_DIR=%s\n' "$(env_value "$LOGS_DIR_RESOLVED")"
    printf 'DIST_DIR=%s\n' "$(env_value "$DIST_DIR_RESOLVED")"
} > "$TMP_PATH" || { rm -f -- "$TMP_PATH"; fail "cannot write $TARGET_PATH"; }
mv -f -- "$TMP_PATH" "$TARGET_PATH" || { rm -f -- "$TMP_PATH"; fail "cannot write $TARGET_PATH"; }

KIT_ROOT="$(normalize_path "$KIT_ROOT")"
NGINX_PREFIX="$NGINX_PREFIX_RESOLVED"
LOGS_DIR="$LOGS_DIR_RESOLVED"
DIST_DIR="$DIST_DIR_RESOLVED"
export KIT_ROOT NGINX_PREFIX LOGS_DIR DIST_DIR

printf 'resolve-env: wrote %s\n' "$TARGET_PATH"
exit 0
