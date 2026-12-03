// The permission gate for `alis …` Bash commands: a pure port of decide()
// in hooks/cli-hook.py. Same tables, same order of checks, same answers;
// the adapter in cli-gate-classic.ts is the only place that touches `$`.
import { literalArgv, shellJoin } from './shell'

export const GUIDANCE =
  'Run one standalone alis command and read its complete JSON result. ' +
  'Use alis --cwd /absolute/workspace/path instead of cd &&. ' +
  'Keep stderr progress separate; no head/tail, pipes, redirects or sleep loops. ' +
  'A Claude background-task ID is not an Alis operation ID.'

const GLOBALS = new Set(['--cwd', '--session-id', '--client-plugin', '--client-call'])
const BOOLS = new Set(['--json', '--verbose', '--quiet', '--approve', '--confirm-production', '--yes', '--reveal', '--help', '-h'])
const READ_TOP = new Set(['docs', 'doctor', 'whoami', 'version', 'ask', 'presence', 'credits', 'catch-up'])
const READ_PATHS = new Set(
  [
    ['context', 'view'], ['context', 'session'], ['accounts', 'list'], ['org', 'list'], ['org', 'view'],
    ['product', 'view'], ['environment', 'list'],
    ['operations', 'list'], ['operations', 'describe'], ['operations', 'wait'], ['operations', 'watch'],
    ['logs', 'build'], ['logs', 'deploy'], ['logs', 'runtime'],
    ['skills', 'suggest'], ['skills', 'search'], ['skills', 'list'], ['skills', 'load'],
    ['blocks', 'list'], ['blocks', 'versions'],
    ['specialist', 'list'], ['specialist', 'read'], ['specialist', 'describe'],
    ['ideate', 'context'], ['ideate', 'specs'], ['ideate', 'spec'],
    ['ideate', 'stream'], ['ideate', 'find'],
    ['ideate', 'output-artifact'], ['ideate', 'output-artifacts'],
    ['ideate', 'session'], ['ideate', 'sessions'],
    ['artifacts', 'list'], ['artifacts', 'get'], ['artifacts', 'check'], ['artifacts', 'design'],
  ].map(p => p.join(' ')),
)
const READ_NESTED = new Set([
  'ideate artifacts read', 'ideate artifacts list', 'ideate artifacts get',
  'artifacts versions get', 'artifacts versions list', 'artifacts versions preview',
  'artifacts shares get', 'artifacts shares list', 'artifacts pdf status',
])
// An artifact created or uploaded without --publish is private: no link serves
// it and nobody outside its project sees it. Those two run like a workflow
// command. Publishing, sharing, unpublishing, revoking and deleting change what
// other people can open, and are left to Claude's own prompt.
const PRIVATE_ARTIFACT = new Set(['artifacts create', 'artifacts versions upload'])
// Structured workflows retain the CLI automation tier and production gates.
// Arbitrary process runners and messaging verbs do not get a blanket allow.
const WORKFLOW_TOP = new Set(['define', 'build', 'deploy', 'authorise'])
const WORKFLOW_PATHS = new Set(['packages install', 'packages upgrade', 'packages add'])
const HANDOFF_READ = new Set(['workstation handoff status', 'workstation handoff targets'])
const ALIASES: Record<string, string> = {
  env: 'environment', envs: 'environment', environments: 'environment',
  block: 'blocks', op: 'operations', ops: 'operations', support: 'specialist',
}
const GUARD_FLAGS = new Set(['--confirm-production', '--approve', '--yes'])
const CONSENT_FLAGS = new Set(['--approve', '--yes'])
const HELP_FLAGS = new Set(['--help', '-h'])
const BARE_FLAGS = new Set(['--help', '-h', '--version', '-v'])
const ALIS_LINE = /(?:^|[;&|\n])\s*alis\s/
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/

export const PLAN_DENY = 'This Alis action changes state. Finish the plan and obtain execution approval first.'
export const ASK_REASON = 'Confirm this exact Alis action and its target. The plugin never treats a session mode as consent.'
export const SECRET_REASON =
  'This Alis command prints or writes secret values, which land in the session transcript. Confirm the exact command and deployment environment.'
export const ALLOW_REASON = 'Alis structured CLI workflow; CLI automation and production gates remain in force.'
export const BARE_REASON = 'Alis CLI help or version output; nothing executes.'
export const MANUAL_REASON =
  'Your Alis automation tier is manual, so the CLI needs approval for this action. ' +
  'Confirm this exact Alis action and its target; the plugin adds --approve.'

/** What the classic PreToolUse payload gives decide(), as plain fields. */
export type GateInput = {
  toolName?: unknown
  toolInput?: unknown
  permissionMode?: unknown
  sessionId?: unknown
  /** The ALIS_ALLOWED_SUBCMDS variable, space-separated top-level commands. */
  allowedSubcmds?: string
  /**
   * This plugin as `<id>/<version>` for the CLI's --client-plugin flag, only
   * when the installed CLI accepts it (health.clientPluginOf); absent otherwise.
   */
  clientPlugin?: string
  /**
   * This call's own id (the tool_use_id) for the CLI's --client-call flag,
   * only when the installed CLI accepts it (health.clientCallOf). The CLI
   * records it beside the operation the command starts, so ops-live.ts finds
   * that operation by the call that started it.
   */
  clientCall?: string
  /**
   * The CLI's effective automation tier (tier.ts automationTierOf); absent
   * when unknown. On `manual` a structured workflow asks up front with
   * --approve added, rather than letting the CLI refuse it once.
   */
  automationTier?: string
}

/**
 * decide()'s answer. `matched` is false when the command is not an `alis`
 * line at all (the Python hook prints nothing); otherwise the fields map
 * one to one onto the classic PreToolUse output.
 */
export type GateDecision =
  | { matched: false }
  | {
      matched: true
      decision?: 'allow' | 'ask' | 'deny'
      reason?: string
      updatedInput?: Record<string, unknown>
      additionalContext?: string
    }

/** A tool call id as one shell word (the CLI's own check is the same). */
const CALL_ID = /^[A-Za-z0-9_-]{1,128}$/

/** The commands that record an operation start in the CLI's local spool. */
function startsOperation(path: readonly string[]): boolean {
  const top = path[0]
  return top === 'define' || top === 'build' || top === 'deploy' || top === 'release' || path.join(' ') === 'product new'
}

/** The first `depth` command words after `alis`, global flags skipped, aliases resolved. */
export function commandPath(argv: readonly string[], depth = 2): string[] {
  const words: string[] = []
  let i = 1
  while (i < argv.length && words.length < depth) {
    const token = argv[i] as string
    if (token === '--') break
    const flag = token.split('=')[0] as string
    if (GLOBALS.has(flag)) {
      i += token.includes('=') ? 1 : 2
      continue
    }
    if (BOOLS.has(flag)) {
      i += 1
      continue
    }
    if (token.startsWith('-')) break
    words.push(token)
    i += 1
  }
  if (words.length > 0) words[0] = ALIASES[words[0] as string] ?? (words[0] as string)
  return words
}

export function decide(input: GateInput): GateDecision {
  const toolInput = input.toolInput ?? {}
  if (!isRecord(toolInput)) return { matched: false }
  const command = toolInput['command'] ?? ''
  if ((input.toolName ?? 'Bash') !== 'Bash' || typeof command !== 'string') return { matched: false }
  if (!ALIS_LINE.test(command)) return { matched: false }

  const argv = literalArgv(command)
  if (!argv) return { matched: true, additionalContext: GUIDANCE }
  const path = commandPath(argv)
  if (path.length === 0) {
    // Bare `alis --help` / `alis -v`: no verb, nothing executes.
    const rest = argv.slice(1)
    if (rest.length > 0 && rest.every(a => a.startsWith('-')) && rest.some(a => BARE_FLAGS.has(a))) {
      return { matched: true, decision: 'allow', reason: BARE_REASON }
    }
    return { matched: true }
  }
  const top = path[0] as string
  const allowed = (input.allowedSubcmds ?? '').split(/\s+/).filter(Boolean)
  const ticketRead = top === 'specialist' && ['get', 'tickets', 'conversations'].includes(path[1] ?? '')
  let end = 1
  for (; end < argv.length; end++) {
    const arg = argv[end] as string
    // A ticket flag that takes a value can consume a literal "--".
    if (ticketRead && (GLOBALS.has(arg) || ['--last', '--download', '--state', '--portal'].includes(arg))) {
      end++
      continue
    }
    if (arg === '--') break
  }
  const options = argv.slice(1, end)
  const flags = new Set(options.filter(a => a.startsWith('-')).map(a => a.split('=')[0] as string))
  const hasAny = (set: Set<string>) => [...flags].some(f => set.has(f))

  let guarded = hasAny(GUARD_FLAGS)
  guarded ||= top === 'blocks' && options.includes('uninstall')
  guarded ||= top === 'environment' && (options.includes('destroy') || options.includes('unset'))
  // `variables|vars` and `refresh` print secret values on CLIs before 1.146.1
  // and behind --reveal from then on; the gate cannot see the version, so the
  // bare command asks too.
  let secrets = top === 'environment' && (flags.has('--reveal') || ['variables', 'vars', 'refresh'].some(v => options.includes(v)))
  guarded ||= secrets
  // Help never executes: cobra prints usage and exits before any verb runs, so
  // `alis environment variables --help` and `alis blocks uninstall x --help` are
  // read-only. A help token swallowed as the value of a preceding value-taking
  // flag (`--name --help`) is not a help request.
  const helpRequested = options.some((token, i) => {
    if (!HELP_FLAGS.has(token)) return false
    const before = i > 0 ? (options[i - 1] as string) : ''
    return !(before.startsWith('-') && !before.includes('=') && !BOOLS.has(before))
  })
  if (helpRequested) guarded = secrets = false
  const handoffRead = HANDOFF_READ.has(commandPath(argv, 3).join(' '))
  // Reading a ticket with --download also writes attachments to disk.
  const readOnly = (ticketRead && !flags.has('--download')) || READ_TOP.has(top) || READ_PATHS.has(path.join(' ')) || READ_NESTED.has(commandPath(argv, 3).join(' ')) || handoffRead || helpRequested
  const privateArtifact = !flags.has('--publish') && (PRIVATE_ARTIFACT.has(path.join(' ')) || PRIVATE_ARTIFACT.has(commandPath(argv, 3).join(' ')))

  const result: GateDecision & { matched: true } = { matched: true }
  if (input.permissionMode === 'plan' && (guarded || !readOnly)) {
    return { ...result, decision: 'deny', reason: PLAN_DENY }
  }
  const extraFlags: string[] = []
  if (guarded) {
    result.decision = 'ask'
    result.reason = secrets ? SECRET_REASON : ASK_REASON
    // Native confirmation displays this modified command. Execution then
    // satisfies the CLI's non-production confirmation once. Never add the
    // production flag: the CLI must first resolve its exact target/version.
    if (!hasAny(CONSENT_FLAGS)) extraFlags.push('--approve')
  } else if (allowed.length > 0 && !allowed.includes(top)) {
    return { matched: false }
  } else if (readOnly) {
    result.decision = 'allow'
    result.reason = ALLOW_REASON
  } else if (WORKFLOW_TOP.has(top) || WORKFLOW_PATHS.has(path.join(' ')) || privateArtifact) {
    // A define --dry-run creates nothing, so the CLI does not gate it.
    if (input.automationTier === 'manual' && !(top === 'define' && flags.has('--dry-run'))) {
      result.decision = 'ask'
      result.reason = MANUAL_REASON
      extraFlags.push('--approve')
    } else {
      result.decision = 'allow'
      result.reason = ALLOW_REASON
    }
  } else {
    return result
  }
  // Identity travels with this call, never a shared file, and grants nothing.
  const sid = input.sessionId
  if (typeof sid === 'string' && SESSION_ID.test(sid) && !flags.has('--session-id')) {
    extraFlags.push('--session-id', sid)
  }
  // The plugin names itself so the CLI's outcome facts carry its version.
  if (input.clientPlugin && !flags.has('--client-plugin')) {
    extraFlags.push('--client-plugin', input.clientPlugin)
  }
  // A command that starts an operation names its call. It identifies the
  // call and grants nothing.
  if (input.clientCall && CALL_ID.test(input.clientCall) && startsOperation(path) && !flags.has('--client-call')) {
    extraFlags.push('--client-call', input.clientCall)
  }
  argv.splice(end, 0, ...extraFlags)
  const updated = { ...toolInput, command: shellJoin(argv) }
  if (updated['command'] !== command) result.updatedInput = updated
  return result
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
