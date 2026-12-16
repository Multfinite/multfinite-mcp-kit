#!/usr/bin/env bash
# SW-E3.1 (interface I3): resolve upstream hosts into dist/upstreams.conf.
#
# Reads kit.config.yaml (default: the file next to this script, override with
# --config <path> or KIT_CONFIG) and writes generated dist/upstreams.conf in
# the frozen format of reference/upstreams-format.md (SW-E1.3): one
# `upstream <machine> <service> host=... port=... path=... enabled=... source=...`
# line per (machine, service) from the `machines:` section.
#
# Host resolution order per (machine, service) -- first hit wins, and the
# winning step is recorded as `source`:
#   1. env      Environment override:
#                 KIT_HOST_<MACHINE>_<SERVICE>, then KIT_HOST_<MACHINE>
#                 (<MACHINE>/<SERVICE> uppercased, '-' -> '_').
#   2. mdns     mDNS result: KIT_MDNS_HOST_<MACHINE>_<SERVICE>, then
#                 KIT_MDNS_HOST_<MACHINE> (injected by the SW-E3.2 gateway
#                 integration), or, with --mdns-lookup, a live probe of
#                 "<machine>.local" via getent hosts.
#   3. specific machines[].host from kit.config.yaml.
#   4. fallback KIT_FALLBACK_HOST_<MACHINE>_<SERVICE>,
#                 KIT_FALLBACK_HOST_<MACHINE>, then KIT_FALLBACK_HOST.
#
# A host candidate must be a hostname or an IPv4 token without whitespace;
# an invalid candidate is warned about and skipped (next step is tried).
# A numeric address from the runtime environment is written only into the
# generated dist/ file, never into tracked files (reference/upstreams-format.md S3).
#
# Missing entry = warning, not an error: if no step yields a host, or the
# service has no valid `port` in the config (the format requires a port on
# every entry, reference/upstreams-format.md S2/S3), the (machine, service) pair is
# omitted with a `resolve-hosts: warning: ...` line on stderr and the run
# still exits 0. A missing config, a malformed machines: section, or a
# duplicate (machine, service) pair exits != 0 and removes any stale
# upstreams.conf so it cannot be mistaken for valid output.
#
# Output directory: --dist-dir if given, else DIST_DIR from dist/paths.env
# (SW-E1.2, I2) when that generated file exists, else paths.dist_dir from
# the config resolved against the kit root. The file is written atomically
# (temp file + rename) with LF line endings. dist/upstreams.conf is a
# generated artifact: never commit it (see upstreams.example.conf).
#
# Usage: ./resolve-hosts.sh [--config <path>] [--dist-dir <path>] [--mdns-lookup]
set -u

CONFIG="${KIT_CONFIG:-}"
DIST_DIR_ARG=""
MDNS_LOOKUP=0
TARGET_PATH=""

fail() {
    printf 'resolve-hosts: error: %s\n' "$1" >&2
    # A stale upstreams.conf must never look valid after a failed run.
    if [ -n "$TARGET_PATH" ] && [ -f "$TARGET_PATH" ]; then
        rm -f -- "$TARGET_PATH"
    fi
    exit 1
}

warn() {
    printf 'resolve-hosts: warning: %s\n' "$1" >&2
}

while [ $# -gt 0 ]; do
    case "$1" in
        --config) [ $# -ge 2 ] || fail "--config requires a value"; CONFIG="$2"; shift 2 ;;
        --dist-dir) [ $# -ge 2 ] || fail "--dist-dir requires a value"; DIST_DIR_ARG="$2"; shift 2 ;;
        --mdns-lookup) MDNS_LOOKUP=1; shift ;;
        -h|--help) printf 'Usage: %s [--config <path>] [--dist-dir <path>] [--mdns-lookup]\n' "$0"; exit 0 ;;
        *) fail "unknown argument: $1 (usage: resolve-hosts.sh [--config <path>] [--dist-dir <path>] [--mdns-lookup])" ;;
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

# --- Parse paths.root/dist_dir + machines: (simple key: value YAML only) -----
# Emits tab-separated records:
#   PATH<TAB>key<TAB>value
#   MACHINE<TAB>name<TAB>host
#   SERVICE<TAB>machine<TAB>name<TAB>port<TAB>enabled
PARSED="$(awk '
    function clean(v) {
        sub(/[[:space:]]+#.*$/, "", v)
        sub(/^[[:space:]]+/, "", v); sub(/[[:space:]]+$/, "", v)
        if ((substr(v,1,1)=="\"" && substr(v,length(v),1)=="\"") || \
            (substr(v,1,1)=="\047" && substr(v,length(v),1)=="\047")) v = substr(v,2,length(v)-2)
        return v
    }
    function flush_service() {
        if (nsvc > 0 && svc_name != "") \
            print "SERVICE|" svc_mach "|" svc_name "|" svc_port "|" svc_enabled
    }
    function flush_machine() {
        if (mach_name != "") print "MACHINE|" mach_name "|" mach_host
        mach_name = ""; mach_host = ""
    }
    /^[[:space:]]*#/ { next }
    /^paths:[[:space:]]*(#.*)?$/ { flush_service(); flush_machine(); section="paths"; inservices=0; next }
    /^machines:[[:space:]]*(#.*)?$/ { section="machines"; inservices=0; next }
    /^[^[:space:]]/ { flush_service(); flush_machine(); section=""; inservices=0; mach_name=""; svc_name=""; next }
    section == "paths" && /^[[:space:]]+(root|dist_dir):/ {
        line=$0; sub(/^[[:space:]]+/,"",line); key=line; sub(/:.*$/,"",key)
        print "PATH|" key "|" clean(substr(line, length(key)+2))
        next
    }
    section != "machines" { next }
    /^[[:space:]]*-[[:space:]]+name:/ {
        # List-item indent distinguishes levels: machine items sit at the
        # `machines:` indent, service items deeper under `services:`.
        ind = $0; sub(/-[[:space:]]+name:.*$/, "", ind)
        nm = clean($0); sub(/^[[:space:]]*-[[:space:]]+name:[[:space:]]*/,"",nm)
        if (inservices && length(ind) > 2 && mach_name != "") {
            flush_service(); svc_mach=mach_name; svc_name=nm; svc_port=""; svc_enabled=""; nsvc++
        } else {
            flush_service(); flush_machine()
            mach_name=nm; mach_host=""; nmach++; nsvc=0; svc_name=""; inservices=0
        }
        next
    }
    /^[[:space:]]+services:[[:space:]]*(#.*)?$/ { inservices=1; next }
    !inservices && /^[[:space:]]+host:/ {
        line=$0; sub(/^[[:space:]]+host:[[:space:]]*/,"",line); mach_host=clean(line); next
    }
    inservices && /^[[:space:]]+(port|enabled):/ {
        line=$0; sub(/^[[:space:]]+/,"",line); key=line; sub(/:.*$/,"",key)
        v = clean(substr(line, length(key)+2))
        if (key == "port") svc_port=v; else svc_enabled=v
        next
    }
    END { flush_service(); flush_machine() }
' "$CONFIG")" || fail "cannot read $CONFIG"

ROOT_VALUE=""
DIST_VALUE=""
MACHINES_LIST=""   # newline-separated "name<TAB>host"
SERVICES_LIST=""   # newline-separated "machine<TAB>service<TAB>port<TAB>enabled"
while IFS="$(printf '|')" read -r rec a b c d e; do
    case "$rec" in
        PATH)
            case "$a" in
                root) [ -z "$ROOT_VALUE" ] || fail "duplicate paths.root entry in $CONFIG"; ROOT_VALUE="$b" ;;
                dist_dir) [ -z "$DIST_VALUE" ] || fail "duplicate paths.dist_dir entry in $CONFIG"; DIST_VALUE="$b" ;;
            esac
            ;;
        MACHINE) MACHINES_LIST="${MACHINES_LIST}${a}"$'|'"${b}"$'\n' ;;
        SERVICE) SERVICES_LIST="${SERVICES_LIST}${a}"$'|'"${b}"$'|'"${c}"$'|'"${d}"$'\n' ;;
        "") ;;
    esac
done <<EOF
$PARSED
EOF

[ -n "$DIST_VALUE" ] || fail "paths.dist_dir is missing in $CONFIG; dist/upstreams.conf cannot be located"
[ -n "$MACHINES_LIST" ] || fail "no machines: entries found in $CONFIG; dist/upstreams.conf cannot be generated"
KIT_ROOT="$KIT_BASE"
case "${ROOT_VALUE:-.}" in
    .|"") ;;
    /*) KIT_ROOT="$ROOT_VALUE" ;;
    *) KIT_ROOT="$KIT_BASE/$ROOT_VALUE" ;;
esac

# --- Resolve the output directory --------------------------------------------
if [ -n "$DIST_DIR_ARG" ]; then
    case "$DIST_DIR_ARG" in
        /*) OUT_DIR="$DIST_DIR_ARG" ;;
        *) OUT_DIR="$(pwd -P)/$DIST_DIR_ARG" ;;
    esac
else
    OUT_DIR="$KIT_ROOT/$DIST_VALUE"
    if [ -f "$OUT_DIR/paths.env" ]; then
        while IFS= read -r env_line; do
            case "$env_line" in
                DIST_DIR=*)
                    dv="${env_line#DIST_DIR=}"
                    case "$dv" in
                        \"*\") dv="${dv#\"}"; dv="${dv%\"}" ;;
                    esac
                    [ -n "$dv" ] && OUT_DIR="$dv"
                    ;;
            esac
        done < "$OUT_DIR/paths.env"
    fi
fi
TARGET_PATH="$OUT_DIR/upstreams.conf"

# --- Helpers -------------------------------------------------------------------
env_segment() {
    printf '%s' "$1" | tr 'a-z-' 'A-Z_'
}

is_slug() {
    case "$1" in
        ""|*[!a-z0-9-]*|-*|*-) return 1 ;;
        *--*) return 1 ;;
        *) return 0 ;;
    esac
}

is_host_token() {
    # IPv4 token or hostname (same acceptance as the PowerShell twin).
    if printf '%s' "$1" | grep -Eq '^[0-9]{1,3}(\.[0-9]{1,3}){3}$'; then
        return 0
    fi
    printf '%s' "$1" | grep -Eq '^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+(-[a-z0-9]+)*)*$'
}

# Prints "<name>|<value>" of the first non-empty env var among "$@"; rc=1 if none.
first_env() {
    fe_name=""
    for fe_name in "$@"; do
        fe_val="${!fe_name:-}"
        fe_val="${fe_val#"${fe_val%%[![:space:]]*}"}"
        fe_val="${fe_val%"${fe_val##*[![:space:]]}"}"
        if [ -n "$fe_val" ]; then
            printf '%s|%s\n' "$fe_name" "$fe_val"
            return 0
        fi
    done
    return 1
}

service_field() {
    # $1=machine $2=service $3=field(3=port,4=enabled) -> last matching field
    printf '%s' "$SERVICES_LIST" | awk -F '|' -v m="$1" -v s="$2" -v f="$3" \
        '$1==m && $2==s { v=$f } END { print v }'
}

# --- Resolve hosts in order env -> mdns -> specific -> fallback --------------
ENTRIES=""
ENTRY_COUNT=0
SEEN=""
while IFS="$(printf '|')" read -r m_name m_host; do
    [ -n "$m_name" ] || continue
    is_slug "$m_name" || fail "machine name '$m_name' in $CONFIG is not a slug"
    m_env="$(env_segment "$m_name")"
    case "
$SERVICES_LIST" in
        *$'\n'"${m_name}"'|'*) ;;
        *) warn "machine '$m_name' has no services in $CONFIG; nothing to resolve"; continue ;;
    esac
    while IFS="$(printf '|')" read -r s_mach s_name s_port s_enabled_v; do
        [ "$s_mach" = "$m_name" ] || continue
        pair="$m_name/$s_name"
        case "$SEEN" in
            *"|${pair}|"*) fail "duplicate (machine, service) pair '$pair' in $CONFIG" ;;
        esac
        SEEN="${SEEN}|${pair}|"
        is_slug "$s_name" || fail "service name '$s_name' (machine '$m_name') in $CONFIG is not a slug"
        s_env="$(env_segment "$s_name")"

        port_ok=0
        case "$s_port" in
            ''|*[!0-9]*) ;;
            *) [ "$s_port" -ge 1 ] && [ "$s_port" -le 65535 ] && port_ok=1 ;;
        esac
        if [ "$port_ok" -ne 1 ]; then
            warn "no valid port for $pair in $CONFIG (services[].port, 1-65535, is required on every upstreams.conf entry); entry omitted"
            continue
        fi
        enabled="true"
        case "$s_enabled_v" in
            "") ;;
            true|false) enabled="$s_enabled_v" ;;
            *) warn "service $pair has invalid enabled value '$s_enabled_v'; using true" ;;
        esac

        host_value=""
        source=""
        # Step order: env -> mdns -> specific -> fallback.
        try_candidate() {
            # $1=source $2=name $3=value ; sets host_value/source on valid token
            [ -n "$3" ] || return 0
            if is_host_token "$3"; then
                host_value="$3"; source="$1"
            else
                warn "invalid host candidate '$3' from $1 ($2) for $pair; ignored"
            fi
        }
        if cand="$(first_env "KIT_HOST_${m_env}_${s_env}" "KIT_HOST_${m_env}")"; then
            try_candidate env "${cand%%|*}" "${cand#*|}"
        fi
        if [ -z "$host_value" ] && cand="$(first_env "KIT_MDNS_HOST_${m_env}_${s_env}" "KIT_MDNS_HOST_${m_env}")"; then
            try_candidate mdns "${cand%%|*}" "${cand#*|}"
        fi
        if [ -z "$host_value" ] && [ "$MDNS_LOOKUP" -eq 1 ]; then
            probe="$(getent hosts "$m_name.local" 2>/dev/null | awk 'NR==1 { print $1 }')"
            if [ -n "$probe" ] && is_host_token "$probe"; then
                host_value="$probe"; source="mdns"
            else
                warn "mDNS lookup for $pair ('$m_name.local') returned no usable address"
            fi
        fi
        if [ -z "$host_value" ] && [ -n "$m_host" ]; then
            try_candidate specific "machines[$m_name].host" "$m_host"
        fi
        if [ -z "$host_value" ] && cand="$(first_env "KIT_FALLBACK_HOST_${m_env}_${s_env}" "KIT_FALLBACK_HOST_${m_env}" "KIT_FALLBACK_HOST")"; then
            try_candidate fallback "${cand%%|*}" "${cand#*|}"
        fi
        if [ -z "$host_value" ]; then
            warn "no host resolved for $pair (env -> mdns -> specific -> fallback all empty); entry omitted"
            continue
        fi
        ENTRIES="${ENTRIES}upstream $m_name $s_name host=$host_value port=$s_port path=/$m_name/$s_name/mcp enabled=$enabled source=$source
"
        ENTRY_COUNT=$((ENTRY_COUNT + 1))
    done <<EOF2
$SERVICES_LIST
EOF2
done <<EOF3
$MACHINES_LIST
EOF3

# --- Write dist/upstreams.conf atomically (LF, format version 1) -------------
mkdir -p -- "$OUT_DIR" || fail "cannot create output directory '$OUT_DIR'"
TMP_PATH="$OUT_DIR/.upstreams.conf.tmp.$$"
{
    printf '# upstreams-format: 1\n'
    printf '# Generated by resolve-hosts (SW-E3.1, interface I3) from kit.config.yaml; do not edit by hand.\n'
    printf '# Generated artifact: never commit real values; format in reference/upstreams-format.md (SW-E1.3).\n'
    printf '# Resolution order: env -> mdns -> specific -> fallback.\n'
    printf '%s' "$ENTRIES"
} > "$TMP_PATH" || { rm -f -- "$TMP_PATH"; fail "cannot write $TARGET_PATH"; }
mv -f -- "$TMP_PATH" "$TARGET_PATH" || { rm -f -- "$TMP_PATH"; fail "cannot write $TARGET_PATH"; }

printf 'resolve-hosts: wrote %s (%s entries)\n' "$TARGET_PATH" "$ENTRY_COUNT"
exit 0
