#!/usr/bin/env bash
# Local lifecycle adapter. The CLI owns session state and the transfer worker.
# Older CLIs gracefully skip registration; active handoff claims fail closed.
# Runs on every tool call, so stay in bash (3.2-compatible): no python or jq.
#
# Because it runs on every tool call, two things end it before the CLI is
# started, both read from the first 1 KiB of the payload so a large tool
# result is never loaded:
#   1. the function-hooks module serves handoff for this session (its marker,
#      exactly as the CLI itself would decide);
#   2. a tool event in a turn the CLI has already recorded as running, with no
#      handoff claim on the session. The coordinator learns nothing new from
#      it: the prompt that opened the turn set the same state, and the Stop
#      that ends it is always relayed. A claim, a session a handoff started
#      (ALIS_HANDOFF_ID), a waiting or ended session, and a registration older
#      than five minutes are all relayed as before.
# The fail-closed fence is untouched: a claimed session never takes
# shortcut 2, and ALIS_HANDOFF_EVERY_EVENT=1 turns shortcut 2 off.

# A helper session the alis CLI starts for itself (skill clarify and the like)
# is never handed off and never registered.
[ "${ALIS_HELPER-}" = 1 ] && exit 0

sid_re='^[A-Za-z0-9_-]{1,128}$'
sessions="$HOME/.alis/handoff-sessions"

# Whether the module's per-session marker says it serves handoff. PreToolUse
# cannot carry the alis_module tag (see hooks/mod/classic.ts): the module
# keeps the marker instead, trusted for an hour.
module_serves() {
  local marker="$HOME/.alis/claude-module-sessions/$1"
  [ -f "$marker" ] && [ -n "$(find "$marker" -mmin -60 2>/dev/null)" ] \
    && grep -qE '(^| )handoff( |$)' "$marker"
}

IFS= read -r -d '' -n 1024 head 2>/dev/null || true

# The fast paths trust only a session id that opens the payload and an event
# name that comes before any tool input, where nothing a tool wrote can sit.
fast_sid=""; fast_event=""
lead_re='^[[:space:]]*\{[[:space:]]*"session_id"[[:space:]]*:[[:space:]]*"([^"]*)"'
if [[ $head =~ $lead_re ]]; then
  fast_sid="${BASH_REMATCH[1]}"
  lead="${head%%\"tool_input\"*}"; lead="${lead%%\"tool_response\"*}"; lead="${lead%%\"prompt\"*}"
  event_re='"hook_event_name"[[:space:]]*:[[:space:]]*"([A-Za-z]+)"'
  [[ $lead =~ $event_re ]] && fast_event="${BASH_REMATCH[1]}"
fi
if [[ $fast_sid =~ $sid_re ]]; then
  module_serves "$fast_sid" && exit 0
  case "$fast_event" in
    PreToolUse|PostToolUse)
      reg="$sessions/$fast_sid.json"
      if [ "${ALIS_HANDOFF_EVERY_EVENT-}" != 1 ] && [ -z "${ALIS_HANDOFF_ID-}" ] \
         && [ ! -e "$sessions/$fast_sid.claim" ] && [ -f "$reg" ] \
         && [ -n "$(find "$reg" -mmin -5 2>/dev/null)" ]; then
        entry=""; { entry=$(<"$reg"); } 2>/dev/null || entry=""
        case "$entry" in
          *'"ended":true'*) ;;
          *'"state":"running"'*) exit 0 ;;
        esac
      fi ;;
  esac
fi

payload="$head$(cat 2>/dev/null)"

# New CLIs parse and translate this event natively; retain the old CLI fence
# while the person upgrades. No Python is used on either path.
if out=$(printf '%s' "$payload" | alis hooks run --protocol 1 --harness claude --handler handoff 2>/dev/null); then
  [ -z "$out" ] || printf '%s\n' "$out"
  exit 0
fi

# Function-hooks handshake: the module lists the jobs it serves in
# alis_module; when "handoff" is among them this script has nothing to do.
alis_module_re='"alis_module"[[:space:]]*:[[:space:]]*"([^"]* )?handoff( [^"]*)?"'
[[ $payload =~ $alis_module_re ]] && exit 0

# The first "<name>":"…" in the payload (the top-level fields come first).
flat=$(printf '%s' "$payload" | tr '\n\r' '  ')
field() {
  local re="\"$1\"[[:space:]]*:[[:space:]]*\"([^\"]*)\""
  FIELD=""
  [[ $flat =~ $re ]] && FIELD="${BASH_REMATCH[1]}"
  return 0
}
field session_id; sid="$FIELD"
if [[ $sid =~ $sid_re ]] && module_serves "$sid"; then
  exit 0
fi

if command -v alis >/dev/null 2>&1; then
  if out=$(printf '%s' "$payload" | alis workstation handoff _hook 2>/dev/null); then
    [ -n "$out" ] && printf '%s\n' "$out"
    exit 0
  fi
fi

# Coordinator unavailable: fail closed only for sessions with a handoff claim.
[[ $sid =~ $sid_re ]] || exit 0
[ -e "$sessions/$sid.claim" ] || exit 0

reason="This session has a handoff claim, but its coordinator is unavailable. Check alis workstation handoff status before continuing locally."
field hook_event_name
case "$FIELD" in
  PreToolUse)
    printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"%s"}}\n' "$reason" ;;
  UserPromptSubmit|Stop)
    printf '{"continue":false,"stopReason":"%s"}\n' "$reason" ;;
esac
exit 0
