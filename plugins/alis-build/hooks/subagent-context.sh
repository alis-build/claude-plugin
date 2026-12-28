#!/usr/bin/env bash
# SubagentStart hook: a sub-agent starts without the session's primer or
# service pointer, so inside an Alis Build workspace (or a git worktree of
# one) it is told, in a few lines, which product and package it is in, where
# the two halves of the service are, and how the alis CLI is run. Not the
# primer: a sub-agent that needs more reads `alis docs`.
#
# SubagentStart takes its context as hookSpecificOutput.additionalContext
# (plain stdout is not added), so the answer is built with jq; without jq, or
# outside a workspace, nothing is printed and the sub-agent starts as before.
set -euo pipefail

# A helper session the alis CLI starts for itself (skill clarify and the like).
[ "${ALIS_HELPER-}" = 1 ] && exit 0
command -v jq >/dev/null 2>&1 || exit 0

payload="$(cat 2>/dev/null || true)"
# shellcheck source=lib-workspace.sh
. "$(dirname "$0")/lib-workspace.sh" 2>/dev/null || exit 0
alis_session_dir "$payload"
alis_workspace_facts "$ALIS_DIR" || exit 0

root="$ALIS_BUILD_DIR"; [ "$ALIS_SIDE" = "build" ] || root="$ALIS_DEFINE_DIR"
text="Alis Build workspace (${ALIS_SIDE} side). Product ID: ${ALIS_PRODUCT}."
if [ -n "$ALIS_PKG" ]; then
  text="$text Package ID: ${ALIS_PKG}."
else
  text="$text Package IDs follow the folder path: <service>/<vN> is ${ALIS_PRODUCT}.<service>.<vN>."
fi
text="$text
  Implementation: ${ALIS_BUILD_DIR}"
[ -d "$ALIS_DEFINE_DIR" ] && text="$text
  Definitions (protobuf): ${ALIS_DEFINE_DIR}"
text="$text
  The alis CLI runs as one standalone command per Bash call, \`alis --cwd ${root} <command> --json\`: no pipes, redirects, \`cd … &&\` or sleep loops, and read the whole JSON result. \`alis docs\` is its manual."

jq -nc --arg text "$text" '{hookSpecificOutput:{hookEventName:"SubagentStart",additionalContext:$text}}' 2>/dev/null || true
exit 0
