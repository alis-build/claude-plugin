#!/usr/bin/env bash
# SessionStart hook: when a session opens inside an Alis Build workspace
# (~/alis.build/<org>/{build,define}/...), or in a git worktree of one (an
# agent worktree such as ~/alis.build/worktrees/agent-<id>), inject a short
# pointer: the product and package ids, the folder to hand `alis --cwd`, the
# service's counterpart half (definitions from the build side, implementation
# from the define side), and what a deploy from here needs to know.
#
# Layout (verified, parsed in lib-workspace.sh):
#   build      = <root>/alis.build/<org>/build/<product>/<path...>
#   define     = <root>/alis.build/<org>/define/<org>/<product>/<path...>
#   Product id = <org>.<product>
#   Package id = <org>.<path-with-/-as-.>   (e.g. alis.os.cli.v1)
#   Worktree   = any linked git worktree whose main checkout is in that
#                layout; definitions then come from the sibling
#                <worktree>-define when it holds the service.
#
# Everything here is local (path tests and at most two `git` calls): nothing
# asks the network at session start, so deployment environments are named by
# the command that lists them. Plain stdout is added to the session context
# (and re-injected after /compact), exactly like load-primer.sh. Any non-match
# emits nothing and exits 0 so the session proceeds unmodified (graceful
# degradation, like the sibling hooks). The module's serviceContext()
# (hooks/mod/session-context.ts) prints the same text.
set -euo pipefail

# A helper session the alis CLI starts for itself (skill clarify and the like).
[ "${ALIS_HELPER-}" = 1 ] && exit 0

payload="$(cat 2>/dev/null || true)"
# Function-hooks handshake: the module lists the jobs it serves in
# alis_module; when "service" is among them this script has nothing to do.
alis_module_re='"alis_module"[[:space:]]*:[[:space:]]*"([^"]* )?service( [^"]*)?"'
[[ $payload =~ $alis_module_re ]] && exit 0

# shellcheck source=lib-workspace.sh
. "$(dirname "$0")/lib-workspace.sh" 2>/dev/null || exit 0
alis_session_dir "$payload"
dir="$ALIS_DIR"
alis_workspace_facts "$dir" || exit 0
side="$ALIS_SIDE"; product="$ALIS_PRODUCT"; pkg="$ALIS_PKG"
builddir="$ALIS_BUILD_DIR"; definedir="$ALIS_DEFINE_DIR"

emit_protos() {  # list top-level *.proto basenames in $1, if any
  local d="$1" f names=() out
  for f in "$d"/*.proto; do [ -e "$f" ] && names+=("${f##*/}"); done
  if [ "${#names[@]}" -gt 0 ]; then
    printf -v out '%s, ' "${names[@]}"
    printf '  Proto files: %s\n' "${out%, }"
  fi
  return 0
}

emit_ids() {
  if [ -n "$ALIS_WT_TOP" ]; then
    printf "  Git worktree of %s; the paths below are this worktree's.\n" "$ALIS_WT_MAIN"
  fi
  printf '  Product ID:  %s\n' "$product"
  if [ -n "$pkg" ]; then
    printf '  Package ID:  %s\n' "$pkg"
  else
    printf '  Package IDs follow the folder path: <service>/<vN> is %s.<service>.<vN>.\n' "$product"
  fi
  return 0
}

emit_branch() {  # a worktree branch that origin does not have cannot be built
  [ -n "$ALIS_WT_TOP" ] && [ -n "$ALIS_WT_BRANCH" ] || return 0
  if [ "$ALIS_WT_BRANCH" != "HEAD" ] \
     && git -C "$ALIS_WT_TOP" show-ref --verify --quiet "refs/remotes/origin/$ALIS_WT_BRANCH" 2>/dev/null; then
    return 0
  fi
  printf "  This worktree's branch (%s) is not on origin, and a build runs from a pushed commit: push to a branch the deployment environment allows, then pass \`--branch <that branch> --commit <pushed sha>\` to \`alis build\`.\n" "$ALIS_WT_BRANCH"
}

emit_deps() {  # a web frontend whose dependencies are not installed
  local d
  for d in "$1" "$1/app"; do
    if [ -f "$d/package.json" ] && [ ! -d "$d/node_modules" ]; then
      printf "  Node dependencies are not installed (%s has no node_modules): run \`alis --cwd %s packages install --language node --json\`, which refreshes the registry credentials a plain pnpm install fails without (401). Never symlink another checkout's node_modules: Vite refuses files outside the project.\n" "$d" "$1"
      return 0
    fi
  done
  return 0
}

if [ "$side" = "build" ]; then
  printf 'This Claude session is inside an Alis Build service implementation (build) directory.\n'
  emit_ids
  if [ -n "$pkg" ]; then printf '  Service root (pass it to `alis --cwd`):  %s\n' "$builddir"; fi
  if [ -d "$definedir" ]; then
    printf '  The protobuf definitions (the API contract — the DBD "Define" step) are available here:\n    %s\n' "$definedir"
    emit_protos "$definedir"
  else
    printf '  Expected definitions at %s (not found on disk).\n' "$definedir"
  fi
  emit_branch
  printf '  Deployment environments: run `alis environment list %s --json` (IDs, production flag, allowed branches) before asking which one.\n' "$product"
  if [ -n "$pkg" ]; then emit_deps "$builddir"; else emit_deps "$dir"; fi
else  # define side
  printf 'This Claude session is inside an Alis Build definitions (define) directory — the protobuf API contract.\n'
  emit_ids
  emit_protos "$dir"
  if [ -d "$builddir" ]; then
    printf '  The implementation (the DBD "Build" step) is available here:\n    %s\n' "$builddir"
  else
    printf '  This contract has no corresponding build/ implementation directory yet.\n'
  fi
fi
exit 0
