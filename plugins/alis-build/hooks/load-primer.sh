#!/usr/bin/env bash
# SessionStart hook: inject the Alis Build DBD primer into the session.
#
# Workspace-gated: the full primer (context/dbd-primer.md — mental model,
# skills contract, execution contract) is for sessions doing DBD work, i.e.
# running inside an alis.build workspace (same gate as
# inject-service-context.sh). Outside a workspace, a machine with the alis CLI
# installed still gets the compressed digest (context/dbd-digest.md) so
# wake-word skill routing has minimal context; a machine with neither emits
# nothing — zero tokens for unrelated projects.
#
# Source-aware: resume and compact get the digest even inside a workspace —
# those sessions already carried the full primer once, so a short refresher is
# enough and saves tokens.
#
# ALIS_PRIMER overrides the gate: full | digest | off. ALIS_HELPER=1 (set by
# the alis CLI for the helper sessions it starts itself) emits nothing.
#
# A missing digest falls back to the full primer; a missing primer emits
# nothing. Either way we exit 0 so the session proceeds unmodified (graceful
# degradation, like the sibling hooks). Claude Code sets CLAUDE_PLUGIN_ROOT
# for plugin hooks.
set -euo pipefail

primer="${CLAUDE_PLUGIN_ROOT:-}/context/dbd-primer.md"
digest="${CLAUDE_PLUGIN_ROOT:-}/context/dbd-digest.md"

# A helper session the alis CLI starts for itself (skill clarify and the like).
[ "${ALIS_HELPER-}" = 1 ] && exit 0

payload="$(cat 2>/dev/null || true)"
# The session's directory is the payload's cwd (what the module reads), and a
# git worktree of a workspace checkout counts as that workspace.
dir="${CLAUDE_PROJECT_DIR:-$PWD}"
# shellcheck source=lib-workspace.sh
if . "$(dirname "$0")/lib-workspace.sh" 2>/dev/null; then
  alis_session_dir "$payload"
  alis_resolve_workspace "$ALIS_DIR" || true
  dir="$ALIS_VDIR"
fi
in_workspace=0
case "$dir" in */alis.build/*|*/alis.build) in_workspace=1 ;; esac
has_cli=0
command -v alis >/dev/null 2>&1 && has_cli=1

case "${ALIS_PRIMER:-}" in
  off) exit 0 ;;
  full) in_workspace=1 ;;
  digest) in_workspace=0; has_cli=1 ;;
esac

if [ "$in_workspace" -eq 0 ] && [ "$has_cli" -eq 0 ]; then
  exit 0
fi

# Function-hooks handshake: the module lists the jobs it serves in
# alis_module; when "primer" is among them this script has nothing to do.
alis_module_re='"alis_module"[[:space:]]*:[[:space:]]*"([^"]* )?primer( [^"]*)?"'
[[ $payload =~ $alis_module_re ]] && exit 0
want=full
if printf '%s' "$payload" \
  | grep -qE '"source"[[:space:]]*:[[:space:]]*"(resume|compact)"'; then
  want=digest
fi
# Outside a workspace the digest is the ceiling.
[ "$in_workspace" -eq 0 ] && want=digest
# Explicit overrides win over both workspace and lifecycle defaults.
case "${ALIS_PRIMER:-}" in full|digest) want="$ALIS_PRIMER" ;; esac

# After a resume or a compaction the summary may have lost which operations
# the session started. The CLI keeps a local record of those (no network), so
# name the last two this session's transcript mentions. Silent without jq, the
# record or the transcript. The module's liveState() prints the same text.
emit_live_state() {
  local ops="$HOME/.alis/operations.json" transcript mine lines
  local re='"transcript_path"[[:space:]]*:[[:space:]]*"(/[^"\\]*)"'
  [ -f "$ops" ] && command -v jq >/dev/null 2>&1 || return 0
  [[ $payload =~ $re ]] || return 0
  transcript="${BASH_REMATCH[1]}"
  [ -f "$transcript" ] || return 0
  mine="$(jq -r '.[-40:][]? | .name // empty' "$ops" 2>/dev/null | grep -oF -f /dev/stdin "$transcript" 2>/dev/null)" || return 0
  [ -n "$mine" ] || return 0
  lines="$(jq -r --arg mine "$mine" '
    ($mine | split("\n")) as $m
    | [.[] | select(.name as $n | $m | index($n))] | .[-2:][]
    | "  \(.type // "operation") \(.target // "")"
      + (if .version then " \(.version)" else "" end)
      + (if (.environments | type) == "array" and (.environments | length) > 0 then " to \(.environments | join(", "))" else "" end)
      + ": \(.outcome // "not finished when last recorded") (\(.name))"' "$ops" 2>/dev/null)" || return 0
  [ -n "$lines" ] || return 0
  printf '\nAlis operations this session started earlier (`alis operations describe <name> --json` gives the current state):\n%s\n' "$lines"
}

is_refresh=0
if printf '%s' "$payload" \
  | grep -qE '"source"[[:space:]]*:[[:space:]]*"(resume|compact)"'; then
  is_refresh=1
fi

if [ "$want" = digest ] && [ -f "$digest" ]; then
  cat "$digest"
  [ "$is_refresh" -eq 1 ] && emit_live_state
  exit 0
fi

[ -f "$primer" ] && cat "$primer"
[ "$is_refresh" -eq 1 ] && emit_live_state
exit 0
