#!/usr/bin/env bash
# Shared by load-primer.sh, inject-service-context.sh and subagent-context.sh
# (sourced, never run): where the session is, and which alis.build workspace,
# product and service that is.
#
# A session often runs in a git worktree of a workspace checkout (an agent
# worktree such as ~/alis.build/worktrees/agent-<id>, whose main checkout is
# ~/alis.build/<org>/build/<product>), where the path alone says nothing.
# One local `git rev-parse` maps it back to the main checkout's layout. Bash
# 3.2-compatible; every failure leaves the directory as it was.

# alis_session_dir <payload>: sets ALIS_DIR to the payload's cwd when it names
# a directory (what the module reads), else CLAUDE_PROJECT_DIR, else PWD.
alis_session_dir() {
  local re='"cwd"[[:space:]]*:[[:space:]]*"(/[^"\\]*)"'
  ALIS_DIR=""
  [[ ${1-} =~ $re ]] && ALIS_DIR="${BASH_REMATCH[1]}"
  [ -n "$ALIS_DIR" ] && [ -d "$ALIS_DIR" ] || ALIS_DIR="${CLAUDE_PROJECT_DIR:-$PWD}"
}

# alis_resolve_workspace <dir>: sets
#   ALIS_VDIR      the directory in the main checkout's layout (<dir> itself
#                  outside a linked worktree)
#   ALIS_WT_TOP    the worktree's top level, or "" outside a linked worktree
#   ALIS_WT_MAIN   the main checkout the worktree belongs to, or ""
#   ALIS_WT_BRANCH the worktree's branch ("HEAD" when detached), or ""
alis_resolve_workspace() {
  ALIS_VDIR="$1"; ALIS_WT_TOP=""; ALIS_WT_MAIN=""; ALIS_WT_BRANCH=""
  command -v git >/dev/null 2>&1 || return 0
  local out top common branch prefix main
  out="$(git -C "$1" rev-parse --show-toplevel --git-common-dir --abbrev-ref HEAD --show-prefix 2>/dev/null)" || return 0
  { IFS= read -r top; IFS= read -r common; IFS= read -r branch; IFS= read -r prefix || true; } <<EOF2
$out
EOF2
  # A linked worktree's common directory is absolute and is not its own .git.
  case "$common" in /*/.git) ;; *) return 0 ;; esac
  main="${common%/.git}"
  [ -n "$top" ] && [ "$main" != "$top" ] || return 0
  case "$main" in
    */alis.build/*/build|*/alis.build/*/build/*|*/alis.build/*/define|*/alis.build/*/define/*) ;;
    *) return 0 ;;
  esac
  prefix="${prefix%/}"
  ALIS_WT_TOP="$top"; ALIS_WT_MAIN="$main"; ALIS_WT_BRANCH="$branch"
  ALIS_VDIR="$main${prefix:+/$prefix}"
}

# alis_workspace_facts <dir>: resolves <dir> (through a worktree) and sets
#   ALIS_SIDE       build | define
#   ALIS_ORG        the build environment (organisation) id
#   ALIS_PRODUCT    <org>.<product>
#   ALIS_PKG        the package id, or "" above a version folder
#   ALIS_RELPATH    <product>/<path…> up to the version folder
#   ALIS_BUILD_DIR  the implementation folder (the worktree's own, in one)
#   ALIS_DEFINE_DIR the definitions folder (the worktree's own, in one)
# Returns 1, setting nothing useful, outside a workspace or at its root.
#
# Layout: build  = <root>/alis.build/<org>/build/<product>/<path...>
#         define = <root>/alis.build/<org>/define/<org>/<product>/<path...>
alis_workspace_facts() {
  ALIS_SIDE=""; ALIS_ORG=""; ALIS_PRODUCT=""; ALIS_PKG=""; ALIS_RELPATH=""; ALIS_BUILD_DIR=""; ALIS_DEFINE_DIR=""
  alis_resolve_workspace "$1" || true
  case "$ALIS_VDIR" in */alis.build/*) ;; *) return 1 ;; esac
  local root="${ALIS_VDIR%%/alis.build/*}/alis.build" rest="${ALIS_VDIR#*/alis.build/}"
  local parts segs svc s found_version=0 sibling below IFS_was="$IFS"
  IFS='/' read -ra parts <<< "$rest"
  IFS="$IFS_was"
  local org="${parts[0]:-}" side="${parts[1]:-}"
  [ -n "$org" ] && [ -n "$side" ] || return 1
  # Path segments below the side (and below the nested <org> on the define side).
  segs=()
  case "$side" in
    build)  segs=("${parts[@]:2}") ;;
    define) [ "${parts[2]:-}" = "$org" ] || return 1   # skip vendored google/lf symlinks
            segs=("${parts[@]:3}") ;;
    *)      return 1 ;;
  esac
  # Resolve up to the service version (vN) root; drop empty segments. The
  # ${arr[@]+"${arr[@]}"} form expands to nothing for an empty array, which
  # bash 3.2 (macOS) otherwise rejects under `set -u`.
  svc=()
  for s in ${segs[@]+"${segs[@]}"}; do
    [ -n "$s" ] || continue
    svc+=("$s")
    if [[ "$s" =~ ^v[0-9]+$ ]]; then found_version=1; break; fi
  done
  [ "${#svc[@]}" -gt 0 ] || return 1   # at org/side root: nothing specific to say
  local relpath dotted
  relpath="$(IFS=/; printf '%s' "${svc[*]}")"
  dotted="$(IFS=.; printf '%s' "${svc[*]}")"
  ALIS_SIDE="$side"; ALIS_ORG="$org"; ALIS_RELPATH="$relpath"
  ALIS_PRODUCT="$org.${svc[0]}"
  [ "$found_version" -eq 1 ] && ALIS_PKG="$org.$dotted"
  ALIS_DEFINE_DIR="$root/$org/define/$org/$relpath"
  ALIS_BUILD_DIR="$root/$org/build/$relpath"
  [ -n "$ALIS_WT_TOP" ] || return 0
  # In a worktree the folders to work in are the worktree's own: the same path
  # below its top level, and the sibling <worktree>-define (or the build
  # worktree beside a -define one) when that holds the service.
  if [ "$side" = "build" ]; then
    case "$ALIS_BUILD_DIR" in
      "$ALIS_WT_MAIN"/*) ALIS_BUILD_DIR="$ALIS_WT_TOP${ALIS_BUILD_DIR#"$ALIS_WT_MAIN"}" ;;
      *) ALIS_BUILD_DIR="$ALIS_WT_TOP" ;;
    esac
    if [ -d "$ALIS_WT_TOP-define/$org/$relpath" ]; then ALIS_DEFINE_DIR="$ALIS_WT_TOP-define/$org/$relpath"; fi
  else
    case "$ALIS_DEFINE_DIR" in
      "$ALIS_WT_MAIN"/*) ALIS_DEFINE_DIR="$ALIS_WT_TOP${ALIS_DEFINE_DIR#"$ALIS_WT_MAIN"}" ;;
      *) ALIS_DEFINE_DIR="$ALIS_WT_TOP" ;;
    esac
    case "$ALIS_WT_TOP" in
      *-define)
        sibling="${ALIS_WT_TOP%-define}"; below="${relpath#*/}"
        [ "$below" != "$relpath" ] || below=""
        if [ -d "$sibling${below:+/$below}" ]; then ALIS_BUILD_DIR="$sibling${below:+/$below}"; fi ;;
    esac
  fi
  return 0
}
