#!/usr/bin/env bash
# The CLI owns payload parsing, policy and native replies. Older CLIs leave
# optional decisions to the host; check-cli.sh reports the required upgrade.
# The payload (a tool result of any size) streams straight to the CLI: nothing
# cheaper can tell whether it holds a secret.
set -eu
# A helper session the alis CLI starts for itself (skill clarify and the like).
[ "${ALIS_HELPER-}" = 1 ] && exit 0
hook_dir=$(cd "$(dirname "$0")" && pwd)
alis hooks run --protocol 1 --harness claude --handler secrets --plugin-root "$hook_dir/.." 2>/dev/null || true
