// The deploy confirmation: before a Bash call runs `alis deploy`, `alis
// release` or `alis build --deploy` with --confirm-production (the flag the
// CLI says to pass only after explicit user approval), the engine's own
// question dialog asks the person, naming the target, what is deployed (a
// version, or for a build its branch and commit) and each environment with
// its production flag. For a build it also says, from the local git checkout,
// whether that commit is on the remote branch and whose commits ship with it.
// Approve lets the call run and counts as the person's confirmation for the
// permission gate, so the native prompt does not ask a second time; Abort
// or a dismissed dialog refuses it. Where nothing draws (a -p run, or a
// session another client runs and shows its own cards for), the native
// prompt is the confirmation, and it asks with this dialog's question. A
// production deploy without the flag needs no question: the CLI refuses it
// (exit 3).
//
// The person is told a confirmation is waiting (a native notification when
// the dialog opens, and again every few minutes), since a build that ends
// while they are away would otherwise wait unseen. An approval is remembered
// for the same target and environments for a short while, so a retry after a
// failed operation does not ask again; anything else does. What they
// answered, and when, reaches the model as a line of context with the call.
//
// Why the engine's dialog and not a pane: in the fullscreen layout every
// pane docks as a tab, focus is only a request the composer may refuse, and
// Esc then interrupts the turn instead of the pane. A confirmation has to be
// modal, and `$.ui.ask` is; its wait is a `$` call, free of the hook budget.
import { resolveWorkspace } from './alis-command'
import { commandPath } from './cli-gate'
import type { Host } from './host'
import { literalArgv } from './shell'

export const ABORT_REASON = 'Deploy aborted by the person in the alis confirmation dialog.'
export const ASK_OPTIONS = ['Abort', 'Approve'] as const
const LIST_TIMEOUT_MS = 10_000
/** How long an approval stands for a retry of the same target and environments. */
export const REAPPROVAL_WINDOW_MS = 15 * 60_000
/** How often a waiting confirmation is announced again. */
export const REMIND_MS = 5 * 60_000
/** Each git question, and all of them together: the dialog never waits on a slow checkout. */
const GIT_TIMEOUT_MS = 2_000
const GIT_BUDGET_MS = 5_000
/** How far back "what ships" looks, and how many of the others' commits it names. */
const SHIP_LOG = 20
const SHIP_NAMED = 5
const SUBJECT_MAX = 60
const PACKAGE_ID = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){2,}$/

export type DeployCall = {
  /** `deploy`, `release`, or `build` (only with --deploy). */
  verb: 'deploy' | 'release' | 'build'
  target: string | null
  environments: string[]
  version: string | null
  /** A build's --branch and --commit, when given. */
  branch: string | null
  commit: string | null
  /** The --cwd the command runs in, when given. */
  cwd: string | null
  confirmProduction: boolean
  planOnly: boolean
}

/**
 * Reads a literal `alis deploy …`, `alis release …` or `alis build … --deploy`
 * command line; null for anything else, a build that deploys nothing included.
 */
export function deployCallOf(command: unknown): DeployCall | null {
  if (typeof command !== 'string') return null
  const argv = literalArgv(command)
  if (!argv) return null
  const verb = commandPath(argv, 2)[0]
  if (verb !== 'deploy' && verb !== 'release' && verb !== 'build') return null
  const call: DeployCall = { verb, target: null, environments: [], version: null, branch: null, commit: null, cwd: null, confirmProduction: false, planOnly: false }
  const positional: string[] = []
  let deploys = verb !== 'build'
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i] as string
    if (token === '--') break
    const [flag, inline] = token.includes('=') ? [token.slice(0, token.indexOf('=')), token.slice(token.indexOf('=') + 1)] : [token, undefined]
    const value = () => inline ?? argv[++i]
    switch (flag) {
      case '-e': case '--environment': {
        const v = value()
        if (v) call.environments.push(...v.split(',').map(s => s.trim()).filter(Boolean))
        break
      }
      case '--version': call.version = value() ?? null; break
      case '--branch': call.branch = value() ?? null; break
      case '--commit': call.commit = value() ?? null; break
      case '--cwd': call.cwd = value() ?? null; break
      case '--deploy': if (inline !== 'false') deploys = true; break
      case '--confirm-production': call.confirmProduction = true; break
      case '--plan-only': call.planOnly = true; break
      case '--session-id': case '--client-plugin': case '--client-call': case '--timeout': case '--poll-interval':
      case '--build-path': case '--retag-path': case '--definition-version': value(); break
      default:
        if (!token.startsWith('-')) positional.push(token)
    }
  }
  if (!deploys) return null
  // The word after the verb, when it reads as a package id (an unknown
  // flag's value does not).
  const named = positional[1]
  call.target = named && PACKAGE_ID.test(named) ? named : null
  return call
}

export type EnvironmentInfo = { id: string; displayName: string; production: boolean; status: string }

/** `alis environment list <org.product> --json`, or [] when it cannot be read. */
export async function environmentsOf(host: Host, product: string): Promise<EnvironmentInfo[]> {
  try {
    const run = await host.run(['alis', 'environment', 'list', product, '--json'], { timeoutMs: LIST_TIMEOUT_MS })
    if (run.exitCode !== 0) return []
    const raw = JSON.parse(run.stdout)
    const list = raw && typeof raw === 'object' ? (raw as { environments?: unknown }).environments : null
    if (!Array.isArray(list)) return []
    return list.flatMap(item => {
      if (!item || typeof item !== 'object') return []
      const env = item as Record<string, unknown>
      if (typeof env['id'] !== 'string') return []
      return [{
        id: env['id'],
        displayName: typeof env['displayName'] === 'string' ? env['displayName'] : env['id'],
        production: env['production'] === true,
        status: typeof env['status'] === 'string' ? env['status'] : '',
      }]
    })
  } catch (error) {
    host.debug(`deploy: could not list environments of ${product}: ${String(error)}`)
    return []
  }
}

export type DeployPrompt = {
  target: string
  version: string
  environments: EnvironmentInfo[]
  unresolved: string[]
  /** `Build and deploy` for a build; `Deploy` when absent. */
  action?: string
  /** Lines under the question: what ships, and what to check first. */
  notes?: string[]
}

/**
 * The question the dialog asks, short enough to read on a phone. It says
 * "production" of every target that is or may be one: the AlisX console looks
 * for that word to ask a second time.
 */
export function questionOf(prompt: DeployPrompt): string {
  const envs = [
    ...prompt.environments.map(env => {
      const notes = [
        ...(env.production && !/\bproduction\b/i.test(env.displayName) ? ['production'] : []),
        ...(env.status && env.status !== 'ACTIVE' ? [env.status] : []),
      ]
      return notes.length > 0 ? `${env.displayName} (${notes.join(', ')})` : env.displayName
    }),
    ...prompt.unresolved.map(id => `${id} (not in the product's environment list, may be production)`),
  ]
  const where = envs.length > 0 ? envs.join(' and ') : 'the environment the CLI picks (may be production)'
  const question = `${prompt.action ?? 'Deploy'} ${prompt.target} ${prompt.version} to ${where}?`
  return prompt.notes && prompt.notes.length > 0 ? `${question}\n\n${prompt.notes.join('\n')}` : question
}

const shortOf = (commit: string) => (/^[0-9a-f]{12,40}$/i.test(commit) ? commit.slice(0, 10) : commit)
const clip = (text: string) => (text.length > SUBJECT_MAX ? text.slice(0, SUBJECT_MAX - 1) + '…' : text)

/** What a build deploys, as the dialog names it: `master @ 6a0705b75d`. */
export function buildLabelOf(call: Pick<DeployCall, 'branch' | 'commit'>, branch: string | null): string {
  const b = call.branch ?? branch
  if (call.commit) return b ? `(${b} @ ${shortOf(call.commit)})` : `(commit ${shortOf(call.commit)})`
  return b ? `(latest pushed commit on ${b})` : '(latest pushed commit)'
}

/** What allowing the native prompt means, said in it: there is no dialog to say it. */
export const NATIVE_APPROVAL = 'Allowing this command is the production approval.'

/**
 * The native prompt's words for a production deploy, read from the command
 * alone: the action, the target, what is deployed and the environments as
 * the command names them. The CLI's own gate answers with the same words
 * (internal/pluginhooks), so keep the two in step.
 */
export function deployReasonOf(call: DeployCall): string {
  const what = call.verb === 'build' ? 'build and deploy' : 'deploy'
  const target = call.target ?? 'the package of the current directory'
  const version = call.verb === 'build' ? buildLabelOf(call, null) : (call.version ?? '(latest build)')
  const where = call.environments.length === 0 ? 'the environment the CLI picks' : `${call.environments.length > 1 ? 'environments' : 'environment'} ${call.environments.join(' and ')}`
  return `Production deploy: ${what} ${target} ${version} to ${where}. ${NATIVE_APPROVAL} The plugin never treats a session mode as consent.`
}

/**
 * Where no dialog draws (a session run by another client, which shows the
 * native prompt as its own card), the question the dialog would have asked,
 * by call: the permission gate asks with it in place of its fixed words.
 */
export const nativeQuestions = new Map<string, string>()
const NATIVE_QUESTIONS_MAX = 32

export type Shipping = { branch: string | null; notes: string[] }

/**
 * What a build would ship, read from the local git checkout and nothing
 * else: no fetch, so every line about the remote says it is as of the last
 * fetch. Best effort inside a short budget; a question git cannot answer
 * adds no line. It cannot see which commit is live, so the others' commits
 * it names are the recent ones on the branch, and it says so.
 */
export async function shippingOf(host: Host, call: DeployCall, now: () => number = Date.now): Promise<Shipping> {
  const deadline = now() + GIT_BUDGET_MS
  const dir = call.cwd ?? (await host.cwd().catch(() => ''))
  const git = async (...args: string[]): Promise<{ code: number; out: string } | null> => {
    if (!dir || now() >= deadline) return null
    try {
      const run = await host.run(['git', '-C', dir, ...args], { timeoutMs: GIT_TIMEOUT_MS })
      return { code: run.exitCode, out: run.stdout.trim() }
    } catch {
      return null
    }
  }
  const notes: string[] = []
  const head = await git('rev-parse', '--abbrev-ref', 'HEAD')
  const local = head && head.code === 0 && head.out && head.out !== 'HEAD' ? head.out : null
  const branch = call.branch ?? local
  if (!branch) return { branch: null, notes }

  const remote = `origin/${branch}`
  const tip = await git('rev-parse', '--verify', '--quiet', `${remote}^{commit}`)
  if (!tip) return { branch, notes }
  if (tip.code !== 0 || !tip.out) {
    notes.push(`Check first: ${branch} is not on origin (as of the last fetch), so there is nothing pushed to build.`)
    return { branch, notes }
  }
  if (call.commit) {
    const on = await git('merge-base', '--is-ancestor', call.commit, remote)
    if (on && on.code === 1) notes.push(`Check first: commit ${shortOf(call.commit)} is not on ${remote} (as of the last fetch).`)
  } else {
    notes.push(`No --commit: the CLI builds the latest pushed commit on ${branch}, which is ${shortOf(tip.out)} as of the last fetch.`)
    const mine = await git('rev-parse', 'HEAD')
    if (mine && mine.code === 0 && mine.out && mine.out !== tip.out) {
      const pushed = await git('merge-base', '--is-ancestor', mine.out, remote)
      if (pushed && pushed.code === 1) notes.push(`Check first: the local commit ${shortOf(mine.out)} is not on ${remote}, so it will not ship. Push it first.`)
    }
  }
  const me = await git('config', 'user.email')
  const log = await git('log', '-n', String(SHIP_LOG), '--format=%h%x09%ae%x09%s', call.commit ?? remote)
  if (me && me.code === 0 && me.out && log && log.code === 0 && log.out) {
    const others = log.out.split('\n').map(line => line.split('\t')).filter(row => row.length >= 3 && row[1] !== me.out)
    if (others.length > 0) {
      notes.push(`By others, among the last ${SHIP_LOG} commits of ${call.commit ? shortOf(call.commit) : remote} (some may already be live): ${others.length}`)
      for (const row of others.slice(0, SHIP_NAMED)) notes.push(`  ${row[0]} ${clip(row.slice(2).join('\t'))}`)
      if (others.length > SHIP_NAMED) notes.push(`  and ${others.length - SHIP_NAMED} more`)
    }
  }
  return { branch, notes }
}

/** Calls (by tool_use_id) the person approved in the dialog; the gate reads one once. */
export const approvedCalls = new Set<string>()

/** For an approved call, the line the gate hands the model with it (cli-gate-classic.ts). */
export const approvalNotes = new Map<string, string>()

/** `14:05 UTC`. */
export function clockOf(at: number): string {
  return new Date(at).toISOString().slice(11, 16) + ' UTC'
}

/** Marks a call as confirmed by the person, with the line that says so. */
export function approveCall(toolUseId: unknown, note: string): void {
  if (typeof toolUseId !== 'string') return
  approvedCalls.add(toolUseId)
  approvalNotes.set(toolUseId, note)
}

/**
 * Tells the person a confirmation is waiting, now and every REMIND_MS until
 * the returned function is called.
 */
export function announceWaiting(host: Host, text: string): () => void {
  host.notify(text, 'Alis')
  return host.every(REMIND_MS, () => host.notify(text, 'Alis'))
}

// Production approvals of this session, by target and environments, with
// when they were given. In memory only: a new session or a reload of the
// module asks again.
const recentApprovals = new Map<string, number>()

/** The key an approval is remembered under; null when the call does not name both its target and its environments. */
export function approvalKeyOf(target: string | null, environments: readonly string[]): string | null {
  if (!target || environments.length === 0) return null
  return `${target}\n${[...new Set(environments)].sort().join(',')}`
}

/** Forgets every remembered approval (for tests, and a refusal forgets its own). */
export function forgetApprovals(): void {
  recentApprovals.clear()
}

/** The question for one call: its environments by name, and for a build what ships. */
export async function deployQuestionOf(host: Host, call: DeployCall, target: string | null, now: () => number = Date.now): Promise<string> {
  const product = target?.split('.').slice(0, 2).join('.') ?? null
  const known = product && product.includes('.') ? await environmentsOf(host, product) : []
  const chosen = call.environments.length > 0 ? known.filter(env => call.environments.includes(env.id)) : known.length === 1 ? known : []
  const unresolved = call.environments.filter(id => !known.some(env => env.id === id))
  const shipping = call.verb === 'build' ? await shippingOf(host, call, now) : null
  return questionOf({
    target: target ?? 'the package of the current directory',
    version: shipping ? buildLabelOf(call, shipping.branch) : (call.version ?? '(latest build)'),
    environments: chosen,
    unresolved,
    ...(shipping ? { action: 'Build and deploy', notes: shipping.notes } : {}),
  })
}

/**
 * Runs the call through `next`, first asking the person when it carries
 * --confirm-production. Any other call, a plan, or a session without a
 * surface passes straight through.
 *
 * A second call for the same target and the same environments within
 * REAPPROVAL_WINDOW_MS of an approval runs on that approval: it is the retry
 * of a deploy the person just agreed to (a failed build fixed and built
 * again, so the commit or version may differ). A different target, any
 * other set of environments, or a call that leaves either to the CLI to
 * pick, always asks; so does everything after a refusal.
 */
export async function confirmDeploy<E extends object, R>(
  host: Host,
  e: E,
  next: (e: E) => Promise<R | { deny: string }>,
  now: () => number = Date.now,
): Promise<R | { deny: string }> {
  const { command, tool_use_id } = e as { command?: unknown; tool_use_id?: unknown }
  const call = deployCallOf(command)
  if (!call || call.planOnly || !call.confirmProduction) return next(e)
  const target = call.target ?? (await resolveWorkspace(host, call.cwd ?? (await host.cwd().catch(() => ''))).catch(() => null))?.pkg ?? null
  if (!(await host.surface().catch(() => null))) {
    // Nothing draws here, so the native prompt is the confirmation: give it
    // the dialog's question (environment names, what ships) to ask with.
    if (typeof tool_use_id === 'string') {
      if (nativeQuestions.size >= NATIVE_QUESTIONS_MAX) nativeQuestions.clear()
      nativeQuestions.set(tool_use_id, `Production deploy. ${await deployQuestionOf(host, call, target, now)}\n\n${NATIVE_APPROVAL}`)
    }
    return next(e)
  }

  const key = approvalKeyOf(target, call.environments)
  const approvedAt = key ? recentApprovals.get(key) : undefined
  if (key && approvedAt !== undefined) {
    if (now() - approvedAt < REAPPROVAL_WINDOW_MS) {
      approveCall(tool_use_id, `This production deploy of ${target} runs on the approval the person gave in the Alis dialog at ${clockOf(approvedAt)} for the same target and environments; they were not asked again.`)
      return next(e)
    }
    recentApprovals.delete(key)
  }

  const question = await deployQuestionOf(host, call, target, now)
  const stop = announceWaiting(host, `Waiting for you: ${question.split('\n')[0]}`)
  let answer: string
  try {
    answer = await host.ask(question, { options: ASK_OPTIONS, header: 'Deploy' })
  } catch (error) {
    host.debug(`deploy: the confirmation was dismissed: ${String(error)}`)
    answer = ''
  } finally {
    stop()
  }
  if (answer !== 'Approve') {
    if (key) recentApprovals.delete(key)
    return { deny: `${ABORT_REASON} Refused at ${clockOf(now())}. Do not retry it or work around it; ask them what to do instead.` }
  }
  if (key) recentApprovals.set(key, now())
  approveCall(tool_use_id, `Production deploy approved by the person in the Alis dialog at ${clockOf(now())}. Do not ask them again in chat for this call.`)
  return next(e)
}
