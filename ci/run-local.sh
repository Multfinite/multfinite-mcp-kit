#!/bin/sh
# Local CI entry point (SW-E7.1a, I8 part 1). See ci/README.md.
set -eu
cd "$(dirname "$0")/.."
exec node ci/run-local.mjs "$@"
