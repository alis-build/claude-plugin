#!/usr/bin/env bash
# Startup-only capability check; plugin upgrades may precede CLI upgrades.
# A machine without the CLI is told to install it, not to upgrade it.
set -eu
notice() {
  printf '{"systemMessage":"%s","hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"%s"}}\n' "$1" "$1"
}
if ! command -v alis >/dev/null 2>&1; then
  notice 'alis: the Alis CLI is not installed or not on PATH, so the Alis hooks are off. Install it from https://alis.build, run `alis login`, then restart this coding agent.'
  exit 0
fi
if alis hooks capabilities 2>/dev/null | grep -qE '"protocol"[[:space:]]*:[[:space:]]*1([,}[:space:]])'; then
  exit 0
fi
notice 'alis: this plugin requires a newer Alis CLI. Run `alis upgrade`, then restart this coding agent to enable all Alis hooks.'
