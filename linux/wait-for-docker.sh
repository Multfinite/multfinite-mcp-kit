#!/usr/bin/env bash
# User-level boot gate: the kit's Docker services start only after the daemon
# accepts commands. Docker restores containers and buildkit state at boot, so
# `docker info` can stay unavailable for several minutes.
set -euo pipefail
HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=linux/docker-common.sh
source "$HERE/docker-common.sh"
export MCPKIT_DOCKER_WAIT_SECONDS="${MCPKIT_DOCKER_WAIT_SECONDS:-900}"
mcpkit_require_docker
