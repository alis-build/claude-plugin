#!/usr/bin/env bash
# The CLI owns payload parsing, policy and native replies. Older CLIs leave
# optional decisions to the host; check-cli.sh reports the required upgrade.
#
# This runs before every Bash call, and the CLI's gate only answers for a
# command with an `alis` word in it (`alis` then whitespace, as the payload's
# JSON spells it), so every other call ends here without starting the CLI.
set -eu
hook_dir=$(cd "$(dirname "$0")" && pwd)
payload=$(cat 2>/dev/null || true)
case $payload in
  *'alis '*|*'alis\n'*|*'alis\t'*|*'alis\r'*|*'alis\f'*) ;;
  *) exit 0 ;;
esac
printf '%s' "$payload" | alis hooks run --protocol 1 --harness claude --handler permission --plugin-root "$hook_dir/.." 2>/dev/null || true
