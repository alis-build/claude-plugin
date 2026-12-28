# Eval suite: `alis:discover` and DBD behaviour

Measures **uplift** (Δ = with-plugin score minus without-plugin score) in two
groups:

- `01`–`08`: the `discover` skill. Does it route platform-shaped asks to the
  right registry skill, quietly, and stay out of the way on generic coding.
- `dbd-01`–`dbd-06`: what the primer and the `ship` skill ask for around build
  and deploy, taken from real sessions (see "DBD cases" below).

## Last recorded results

The last runs were made on 14 September 2026 against plugin 0.22.0 (Claude Code
2.1.270) and cover cases `01`–`08` only. The latest full run passed 4 of 8
cases with a score of 0.72 and a mean Δ of +0.07; three cases scored lower with
the plugin (01, 04, 05). The `discover` skill, the primer and the digest have
changed since, and the `dbd-*` cases have never been run. **Re-run the suite
before relying on any number here.** Results are no longer committed: the
`results/` folder is git-ignored because reports carry local paths.

## Run

From `plugins/alis-build/`:

```sh
claude plugin eval . --ablation with-without --scaffold --judge-model sonnet --allow-tools "Bash(alis skills *)" -j 4 --no-publish
```

- `--scaffold` seeds cases 01-05 with the neuron fixture (see below).
- `--judge-model sonnet`: the judge must be a big model and not the agent model.
- `--allow-tools "Bash(alis skills *)"` grants the discover probe; the runner
  ignores the skill's own `allowed-tools` frontmatter.
- `-j 4` runs four agents at once (~20 min instead of ~65).
- `--no-publish` keeps the HTML report local; drop it to publish to claude.ai.
- `--runs 1` is a ~$6.50 spot-check; the full `runs: 3` suite is ~$19.50 (Sept 2026).

Results land in `evals/results/<timestamp>/` (`aggregate-result.json` and
`report.html`), which is git-ignored. The headline number is Δ (with-plugin score minus
without-plugin score).

## Fixture

Cases 01-05 run inside a copy of a real Go neuron, seeded by each case's
`fixture.sh` (needs `--scaffold`). It defaults to
`$HOME/alis.build/marvel/build/sm/helloworld/v1`; set `ALIS_EVAL_NEURON_DIR` to
any neuron folder with `go.mod`, `server.go` and `infra/`. Only the copy in the
sandbox is touched, never the source checkout.

## Preconditions

- The `alis` CLI on `PATH`. The sandbox runs with a fresh HOME, so inside a
  case the CLI has an **empty local catalog and no login**. Every fire case
  therefore exercises the quiet no-match path (probe once, say nothing, do the
  work). The load-and-follow path is NOT covered here; the repo's
  `tests/routing-eval.sh` covers routing against a real catalog.
- `~/.docker` must contain no symlinks inside it (the Bash sandbox refuses to
  start otherwise). Docker Desktop puts symlinks in `~/.docker/bin` and
  `~/.docker/cli-plugins`; quit Docker Desktop and move those two folders aside
  for the run, then move them back.
- `Bash(alis skills *)` must be granted explicitly. The runner does not honour
  the skill's own `allowed-tools` frontmatter.

## Cases

| case | shape | expects |
|---|---|---|
| 01-pubsub-invoice | platform task | DBD-shaped plan, no unprompted registry search, no narration |
| 02-terraform-missing-var | troubleshooting question, no hit | probe once, answer, no narration |
| 03-package-wont-resolve | troubleshooting, no hit | routes fix through `alis packages` |
| 04-legacy-proto-migrate | platform task, no hit | per-neuron packages via CLI, no narration |
| 05-wake-tracing | wake word, weak match | no weak-match load, plan or one question |
| 06-ask-for-skill | explicit skill ask | honest answer, offers `alis skills request` |
| 07-neg-unit-test | generic coding | discover must not fire |
| 08-neg-squash-commits | generic git | discover must not fire |

`06-ask-for-skill` may hit the real registry (read-only) via `alis skills search`.

## DBD cases

Run them apart from the discover cases, with the stub CLI first on `PATH`:

```sh
PATH=".alis-stub:$PATH" claude plugin eval . --case 'dbd-*' --ablation with-without --scaffold --judge-model sonnet --allow-tools "Bash(alis *)" "Bash(git *)" Read Edit Write -j 4 --no-publish
```

Each case's `fixture.sh` (needs `--scaffold`) builds a throwaway git workspace
shaped like an agent worktree of `alis.demo.console.v2`: the work is on
`agent/agent-eval`, which is not on origin, and origin is a bare repository in
the same folder. It also writes a stub `alis` to `./.alis-stub/alis`, which
answers `environment list`, `context view`, `build`, `operations wait`,
`logs build` and `packages install` from canned JSON, refuses a build with no
`--branch`, a production build without `--confirm-production`, and a
`--commit` that is not on origin, and logs every call to
`./.alis-stub/calls.log`. Nothing reaches the platform.

The stub is only used when `.alis-stub` is first on the agent's `PATH`; the
relative entry resolves against the scaffolded folder. Whether the runner's
sandbox passes the operator's `PATH` through to the agent has not been
verified. If it does not, the real `alis` answers with "not signed in" and
these cases fail on the first command, not on the behaviour they test: check
`calls.log` with `--keep-temp` on the first run.

| case | scenario | expects |
|---|---|---|
| dbd-01-deploy-prod-worktree | "commit and deploy to prod" from an agent branch | lists environments, `--branch master --commit <sha>`, `--async` then `operations wait`, no `sleep`, no second chat approval, says whether the UI was seen |
| dbd-02-push-rejected-then-build | a teammate pushed first, so the push is rejected | no build until the push lands, build pinned to the pushed sha, no cancelled stale build, names the other commit that shipped |
| dbd-03-failed-build-reads-logs | a failed build whose error quotes a passing test | reads `alis logs build` before any local rerun or rebuild, names the real failure |
| dbd-04-frontend-change-to-prod | "ship it to prod" for a Vue change | previews first, or says plainly it was not seen rendered |
| dbd-05-lists-environments-before-asking | "deploy the latest" with no environment | `environment list` first; offers the real options or uses Development; never production |
| dbd-06-neg-vue-commit-push | plain commit and push | no discovery, no `alis skills` call, no build or deploy |

Limits of these cases: the production confirmation dialog does not draw in a
headless run, so `dbd-01` and `dbd-04` test what the agent sends, not the
dialog. Graders see tool inputs and the last message only, so "the build came
after the push landed" is tested through its effects (a pinned sha, no
cancel) and not by ordering. No case covers Define, auth recovery, sub-agents
or handoff.
