---
name: ship
description: >-
  Commit, push and deploy an Alis service's change in one pass: rebase onto the
  environment's allowed branch, push, build from the pushed commit with
  --deploy, wait, and report the version, what else shipped and whether it was
  seen. Use when the user asks to ship work that is not yet pushed or
  deployed. NOT for a plain commit or push with no deploy, a deploy of an
  already-built version (`alis deploy` directly), or Define.
when_to_use: >-
  Trigger on "ship it", "commit and deploy to prod", "push to master and
  deploy", "commit, push and deploy to dev", and on "deploy to prod" when
  there are uncommitted or unpushed changes. Not on "commit and push" alone.
allowed-tools:
  - "Bash(alis environment list *)"
  - "Bash(alis context view *)"
  - "Bash(alis operations wait *)"
  - "Bash(alis logs build *)"
---

# Ship: commit, push, build and deploy

One pass, in this order. Every `alis` command runs alone in its Bash call with
`--json`; use `alis --cwd <service folder>` rather than `cd`. Stop and say why
on any refusal; never work around one.

## 1. Resolve the target

1. The package (`<org>.<product>.<service>.<vN>`): from the session's service
   context, else `alis --cwd <service folder> context view --json`. If the
   change touches several services, name them and ask which to ship.
2. `alis environment list <org>.<product> --json`. Match the environment the
   user named; if they named none, offer the list with each one's production
   flag and allowed branches, and ask once.
3. The branch to ship from is one of that environment's `allowedBranches`
   (usually `master`). An agent worktree's own branch is not on origin.

## 2. Commit, rebase, push

1. `git status`: commit only this task's files, with a message that says what
   changed. Leave unrelated changes alone and say so.
2. `git fetch origin`, then rebase onto `origin/<branch>`. On a conflict, stop
   and show it.
3. If the rebase brought in other commits that touch this service, re-run the
   checks you ran before (tests, type-check, lint). Missing dependencies:
   `alis packages install --language <lang> --json` first; do not skip checks.
4. `git push origin HEAD:<branch>`. If it is rejected because the remote
   moved, fetch, rebase and push again (at most three times).
5. Read the pushed sha from the push output or `git rev-parse HEAD`, and
   confirm `git rev-parse origin/<branch>` is the same. **Do not start the
   build in the same message as the push.**

## 3. Say what ships, before the build

`git log --format='%h %an %s' <last deployed commit>..<pushed sha>` when the
last deployed commit is known (a previous deploy in this session, or the
environment's current version); otherwise the commits the rebase brought in.
Tell the user in one or two lines which commits are not theirs and what they
touch. For a production target, also say whether the change was seen rendered
(`alis:frontend-preview`) when it changes a web frontend; if not, say so.

## 4. Build and deploy

```
alis --cwd <service folder> build <pkg> --deploy -e <environment id> --branch <branch> --commit <pushed sha> --async --quiet --json
```

- Add `--confirm-production` only when the environment is production **and**
  the user named production for this target in this conversation. The
  confirmation dialog that follows is the approval: do not also ask in chat,
  and tell the user a dialog is waiting. If the user did not name production,
  run without the flag and relay the CLI's refusal.
- Never change the target, the environment or the version to get past a gate.

## 5. Wait

Run the `next` command from the result
(`alis operations wait <op> --json --quiet`) as a background task and say one
line ("Building and deploying; about five minutes."). Never poll with `sleep`.
`done: true` with `status: succeeded` is finished.

On failure: `alis logs build <op> --json` first, report the failing step and
lines, and fix forward only what this change caused.

## 6. Report

One short message: the version, the environment and that it is live
(`live: true` or `state: RUNNING`), the log link, the commits from others that
shipped with it, and whether the change was seen in a browser. If the service
has release steps outside Build and Deploy (images, pins), name what is still
outstanding.
