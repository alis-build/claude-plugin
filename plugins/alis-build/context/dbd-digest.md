# Alis Build — DBD refresher

Define (protobuf contract → packages), Build (a pushed commit → a version), Deploy (a
version → an environment). Run it through the `alis` CLI; `alis docs` and
`alis <cmd> --help` are the source of truth.

- One standalone `alis` command per Bash call, with `--json`; `alis --cwd /absolute/path`
  instead of `cd`. No pipes, trimming, redirects or `VAR=…` prefixes. Read the whole result
  and follow an error envelope's `retry`/`agent` fields.
- Long work: `--async`, then the `next` command (`alis operations wait <op> --json --quiet`)
  as a background task. Never `sleep`-poll. `done: true` + `status: succeeded` is finished;
  `state: RUNNING` means live.
- Build runs from a pushed commit: confirm the push landed, then build with
  `--branch <pushed branch> --commit <pushed sha>` (required in an agent worktree). Never
  push and build in one message.
- `alis environment list <org>.<product> --json` before asking which environment. Before
  deploying a shared branch, say which other people's commits ship.
- Production: pass `--confirm-production` only when the person named production for this
  target; the confirmation dialog is the approval, so no chat question as well. If no
  dialog appeared and nobody approved, ask. On `APPROVAL_REQUIRED` add `--approve` only for
  an action the person explicitly asked for. A refusal means stop.
- Dependencies: `alis packages install --language <go|node> --json`; never hand-edit pins
  or registry settings, never symlink `node_modules`.
- Failed build: `alis logs build <op> --json` before any local rerun. Exit 4 →
  `alis login`. Git auth failure → `alis authorise <org>.<product> --json` once.
- A frontend change headed for production: see it rendered first (`alis:frontend-preview`)
  or say it was not seen.
- Skills: `alis:discover` for platform-shaped work only; `alis:ship` for "commit, push and
  deploy"; `alis:capture` after solving something new by hand. Generic coding and direct
  DBD commands need no skill.
- Referenced conversation → `alis docs specialist`. Ideate project → `alis ideate context
  <id>`. Sharing a page as a link → `alis docs artifacts`. Team activity →
  `alis catch-up --days 5 --json`.
