#!/bin/bash
# Only ALIS_SUGGEST_ALWAYS=1 permits the suggestion hook to call the CLI.
# With no setting, handle explicit wake phrases here using fixed hints. Never
# match on the cwd, session metadata or a quoted mention inside the prompt.
# A helper session the alis CLI starts for itself (skill clarify and the like)
# gets no hint, and its prompt goes nowhere.
[ "${ALIS_HELPER-}" = 1 ] && exit 0
payload="$(cat 2>/dev/null)" || exit 0
# Function-hooks handshake: the module lists the jobs it serves in
# alis_module; when "suggest" is among them this script has nothing to do.
alis_module_re='"alis_module"[[:space:]]*:[[:space:]]*"([^"]* )?suggest( [^"]*)?"'
[[ $payload =~ $alis_module_re ]] && exit 0
if [ "${ALIS_SUGGEST_ALWAYS-}" != 1 ]; then
  [ -z "${ALIS_SUGGEST_ALWAYS-}" ] || exit 0
  route="$(printf '%s' "$payload" | jq -er '
    .prompt | strings | ascii_downcase |
    if test("^\\s*(capture|save|record) this as a skill\\b") then "capture"
    elif test("^\\s*alis[,:]") then "discover"
    else empty end' 2>/dev/null)" || exit 0
  case "$route" in
    discover|capture) hint="Use the alis:$route skill for this request." ;;
    *) exit 0 ;;
  esac
  jq -nc --arg hint "$hint" '{hookSpecificOutput:{hookEventName:"UserPromptSubmit",additionalContext:$hint}}' 2>/dev/null
  exit 0
fi
command -v alis >/dev/null 2>&1 || exit 0
# Send only the fields used for suggestions.
payload="$(printf '%s' "$payload" | jq -ec '
  select(type == "object") | select(.prompt | type == "string" and length > 0)
  | {hook_event_name:"UserPromptSubmit", session_id, cwd, permission_mode, prompt, alis_hook_timeout_ms:6000}
  | with_entries(select(.value | type == "string" or type == "number"))' 2>/dev/null)" || exit 0
[ -n "$payload" ] || exit 0
# Swallow every CLI failure (an older alis that rejects --hook exits 1).
out="$(printf '%s' "$payload" | alis skills suggest --hook 2>/dev/null)" || exit 0
ambient_re='"additionalContext"[[:space:]]*:[[:space:]]*"Possibly relevant Alis skill'
[[ $out =~ $ambient_re ]] && exit 0
[ -n "$out" ] && printf '%s\n' "$out"
exit 0
