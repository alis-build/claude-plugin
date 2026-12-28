# Alis Build — Define, Build, Deploy (DBD)

Work on Alis Build is **Define** (protobuf contract → generated packages), **Build**
(a pushed commit → a service version) and **Deploy** (that version → a deployment
environment, via the service's `infra/` Terraform). Run it through the `alis` CLI.
`alis docs` and `alis <cmd> --help` are the source of truth and win over this primer.

## Running `alis`

- **One standalone `alis` command per Bash call**, with `--json`. For another folder use
  `alis --cwd /absolute/path <command>`, never `cd … &&`. No pipes, `head`, `tail`,
  redirects, `env`/`VAR=…` prefixes: they hide failures and the call is no longer recognised.
- **Read the whole result.** stdout is one final JSON object or an error envelope (follow
  its `retry`/`agent` fields). The Bash tool shows stderr progress lines above it; `--quiet`
  drops them. `alis docs output`, `alis docs exit-codes`.
- **Long work: `--async`, then the `next` command** (`alis operations wait <op> --json
  --quiet`). A build+deploy takes 4–8 minutes: say one line, run the wait as a background
  task. Never `sleep`-poll a DBD operation. `done: true` + `status: succeeded` is finished;
  a deployment `state: RUNNING` means live. Make targets and organisation operations have
  no wait: run those as background tasks.
- Commands: `alis define <pkg> --install --json` (waits; no `--async`) ·
  `alis build <pkg> --deploy -e <env> --async --quiet --json` ·
  `alis deploy <pkg> --version <v> -e <env> --async --json` ·
  `alis packages install|upgrade|add <pkg> --json`. `<pkg>` is e.g. `alis.os.cli.v1`.

## Build and deploy

- **Build runs from a pushed commit, never the working tree.** Commit and push first.
  Never start a build in the same message as the push: confirm the push landed, then pass
  `--branch <pushed branch> --commit <pushed sha>`. In an agent worktree the local branch
  is not on origin, so `--branch` is required.
- **Environments come from the platform, not a guess.** Before asking which one, run
  `alis environment list <org>.<product> --json` and offer the options with their
  production flag and allowed branches.
- **Say what else ships, before deploying.** From a shared branch, list the commits
  between what is live and the target that are not the person's.
- **Production is gated.** When the person named production for this target in this
  conversation, pass `--confirm-production` on the first call: the confirmation dialog is
  the approval, so do not also ask in chat; say a dialog is waiting. If no dialog appeared
  and nobody approved, ask in chat. Otherwise run without the flag (exit 3 says how to
  retry). Never invent the flag or change the target. `alis docs safety`.
- **`APPROVAL_REQUIRED`:** run DBD commands without `--approve` first. If the CLI still
  asks, add it only when the person explicitly asked for that action on that target;
  otherwise ask in chat, naming the command. A refusal or policy denial means stop.
- **A frontend change headed for production:** see it rendered first (`alis:frontend-preview`
  or a Development deploy), at phone/tablet width when the change is responsive. If it was
  not seen, say so plainly.
- **After a bare "push to master":** name the affected package and offer the build+deploy.
  For "commit, push and deploy" use `alis:ship`.
- **Release steps outside DBD** (hand-published images, pins): read the service's
  README/Makefile once; after doing it by hand, offer `alis:capture`.

## Packages and dependencies

- **Never hand-edit pins or registry settings** (`sed` on `go.mod`, `GOPROXY`, `.npmrc`).
  `alis packages install` refreshes credentials and runs the package managers;
  `alis packages upgrade` bumps Alis-defined dependencies.
- **Fresh checkout or worktree:** run `alis packages install --language <go|node> --json`
  first; plain `pnpm`/`go` fails with 401/404. Do not symlink `node_modules` or skip
  checks for missing dependencies. It can tidy manifests: check `git status` afterwards.
- A defined package `<org>.<product>.<service>.<vN>` imports in Go as
  `alis.build/<org>/<product>/<service>/<vN>`. `internal.<product>.<org>.services/protobuf/…`
  is deprecated: do not copy it; offer the `dbd-migrate-to-neuron-protos` skill.
- Use generated stubs and typed APIs, never proto reflection; stale types mean
  `alis packages upgrade`.

## When something fails

- **Diagnose before re-running.** Failed build: `alis logs build <op> --json` first, before
  any local rerun. Then `alis operations describe <op>`, `alis doctor --json`,
  `alis context view --json`. Identical failure after a fix: compare the built commit.
- **Auth:** exit code 4 → the person runs `alis login`. A git auth failure on an Alis
  remote → `alis authorise <org>.<product> --json` once, then retry. Never edit stored
  credentials or git auth config.
- **Platform-side failure** (e.g. `invalid_grant`): not fixable in the repo. Report it and
  offer the envelope's `share` command. Unexpected CLI/skill/platform breakage you worked
  around: report once (`alis docs friction`).
- `alis environment refresh` writes real values to a file: delete it when done, never
  commit it. `--reveal` prints values into the transcript: only when the task needs one.
- `alis operations cancel <op> --json` stops a build; confirm `stopped: true`.

## Skills

`alis:discover` routes platform-shaped work to registry skills, quietly. Generic coding
(Makefiles, bugs, tests, git, logs) and direct DBD commands on a known target need no
skill. `alis docs skills`.

## Reference, on demand

- A referenced conversation (`tickets/<id>` or a title): read it before proposing changes →
  `alis docs specialist`.
- An Ideate project (`ideas/<id>`): `alis ideate context <id>` first → `alis docs ideate`.
- Sharing a page or file as a link is `alis artifacts`, not a deployment → `alis docs artifacts`.
- What teammates worked on or shipped: `alis catch-up --days 5 --json` before `git log`.
- Offering a service to other build environments: `alis service release --help`.
- Layout and context resolution → `alis docs context`; recipes → `alis docs dbd`.
- `.playground/` (generated end-to-end tests) is hidden and git-ignored: search it with
  `rg --hidden --no-ignore`.
