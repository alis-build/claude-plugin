// What the session learns at start (load-primer.sh, inject-service-context.sh)
// and the catalog refresh that runs beside it (sync-skills.sh), served from
// the module: the classic SessionStart dispatch answers with the same text
// the shell hooks printed, as additionalContext, so the engine keeps its
// re-injection after compaction.
import { resolveWorkspace, workspaceDirOf } from './alis-command'
import { cliPathOf, observe } from './health'
import type { Host } from './host'

export const SYNC_HEALTH_FILE = 'claude-skills-sync-health.json'
const SYNC_TIMEOUT_MS = 20_000

type PrimerMode = 'full' | 'digest' | 'off' | undefined

/**
 * The DBD primer for this session, or null: the full primer inside an
 * alis.build workspace, the digest on resume/compact and on a machine with
 * the CLI but outside a workspace, nothing otherwise; ALIS_PRIMER overrides.
 */
export async function primerContext(host: Host, cwd: string, source: string): Promise<string | null> {
  const override = (await host.primerMode()) as PrimerMode
  if (override === 'off') return null
  // A git worktree of a workspace checkout counts as that workspace.
  const dir = await workspaceDirOf(host, cwd)
  let inWorkspace = dir.includes('/alis.build/') || dir.endsWith('/alis.build')
  let hasCli = (await cliPathOf(host)) !== ''
  if (override === 'full') inWorkspace = true
  if (override === 'digest') {
    inWorkspace = false
    hasCli = true
  }
  if (!inWorkspace && !hasCli) return null
  let want: 'full' | 'digest' = source === 'resume' || source === 'compact' ? 'digest' : 'full'
  if (!inWorkspace) want = 'digest'
  if (override === 'full' || override === 'digest') want = override
  const root = await host.pluginRoot()
  if (!root) return null
  const read = (name: string) => host.readFile(`${root}/context/${name}`).catch(() => null)
  if (want === 'digest') {
    const digest = await read('dbd-digest.md')
    if (digest !== null) return digest
  }
  return read('dbd-primer.md')
}

/**
 * The pointer a session gets when it opens inside an alis.build service
 * folder, or in a git worktree of one: the product and package ids, the
 * folder to hand `alis --cwd`, the service's counterpart half (definitions
 * from the build side, the implementation from the define side) and what a
 * deploy from here needs to know. The text inject-service-context.sh prints;
 * all of it is local. Null elsewhere.
 */
export async function serviceContext(host: Host, cwd: string): Promise<string | null> {
  const ws = await resolveWorkspace(host, cwd)
  if (!ws) return null
  const lines: string[] = []
  const ids = () => {
    if (ws.worktree) lines.push(`  Git worktree of ${ws.worktree.main}; the paths below are this worktree's.`)
    lines.push(`  Product ID:  ${ws.product}`)
    lines.push(ws.pkg ? `  Package ID:  ${ws.pkg}` : `  Package IDs follow the folder path: <service>/<vN> is ${ws.product}.<service>.<vN>.`)
  }
  if (ws.side === 'build') {
    lines.push('This Claude session is inside an Alis Build service implementation (build) directory.')
    ids()
    if (ws.pkg) lines.push(`  Service root (pass it to \`alis --cwd\`):  ${ws.buildDir}`)
    if (await host.exists(ws.defineDir)) {
      lines.push('  The protobuf definitions (the API contract — the DBD "Define" step) are available here:', `    ${ws.defineDir}`)
      const protos = await protosOf(host, ws.defineDir)
      if (protos) lines.push(protos)
    } else {
      lines.push(`  Expected definitions at ${ws.defineDir} (not found on disk).`)
    }
    const unpushed = await unpushedBranchOf(host, ws.worktree)
    if (unpushed) {
      lines.push(
        `  This worktree's branch (${unpushed}) is not on origin, and a build runs from a pushed commit: push to a branch the deployment environment allows, then pass \`--branch <that branch> --commit <pushed sha>\` to \`alis build\`.`,
      )
    }
    lines.push(`  Deployment environments: run \`alis environment list ${ws.product} --json\` (IDs, production flag, allowed branches) before asking which one.`)
    const service = ws.pkg ? ws.buildDir : cwd
    for (const dir of [service, `${service}/app`]) {
      if ((await host.exists(`${dir}/package.json`)) && !(await host.exists(`${dir}/node_modules`))) {
        lines.push(
          `  Node dependencies are not installed (${dir} has no node_modules): run \`alis --cwd ${service} packages install --language node --json\`, which refreshes the registry credentials a plain pnpm install fails without (401). Never symlink another checkout's node_modules: Vite refuses files outside the project.`,
        )
        break
      }
    }
  } else {
    lines.push('This Claude session is inside an Alis Build definitions (define) directory — the protobuf API contract.')
    ids()
    const protos = await protosOf(host, cwd)
    if (protos) lines.push(protos)
    if (await host.exists(ws.buildDir)) {
      lines.push('  The implementation (the DBD "Build" step) is available here:', `    ${ws.buildDir}`)
    } else {
      lines.push('  This contract has no corresponding build/ implementation directory yet.')
    }
  }
  return lines.join('\n') + '\n'
}

/** The worktree's branch when origin does not have it (a build cannot run from it), else null. */
async function unpushedBranchOf(host: Host, worktree: { top: string; branch: string } | undefined): Promise<string | null> {
  if (!worktree || !worktree.branch) return null
  if (worktree.branch === 'HEAD') return worktree.branch
  try {
    const run = await host.run(['git', '-C', worktree.top, 'show-ref', '--verify', '--quiet', `refs/remotes/origin/${worktree.branch}`], { timeoutMs: 3_000 })
    return run.exitCode === 0 ? null : worktree.branch
  } catch {
    return worktree.branch
  }
}

const LIVE_STATE_RECENT = 40
const LIVE_STATE_SHOWN = 2
const LIVE_STATE_MAX_TRANSCRIPT = 64 * 1024 * 1024

/**
 * After a resume or a compaction the summary may have lost which operations
 * the session started. The CLI keeps a local record of those
 * (~/.alis/operations.json, no network), so this names the last two that this
 * session's transcript mentions. The text load-primer.sh prints after the
 * digest; null on any other start, without the record or the transcript.
 */
export async function liveState(host: Host, source: string, transcriptPath: unknown): Promise<string | null> {
  if (source !== 'resume' && source !== 'compact') return null
  if (typeof transcriptPath !== 'string' || !transcriptPath.startsWith('/')) return null
  try {
    const home = await host.home()
    if (!home) return null
    const record: unknown = JSON.parse(await host.readFile(`${home}/.alis/operations.json`))
    if (!Array.isArray(record)) return null
    const names = new Set(record.slice(-LIVE_STATE_RECENT).map(op => (op as Record<string, unknown> | null)?.['name']).filter((name): name is string => typeof name === 'string' && name !== ''))
    if (names.size === 0) return null
    if ((await host.stat(transcriptPath)).size > LIVE_STATE_MAX_TRANSCRIPT) return null
    const transcript = await host.readFile(transcriptPath)
    const mine = (record as Record<string, unknown>[])
      .filter(op => typeof op?.['name'] === 'string' && names.has(op['name']) && transcript.includes(op['name']))
      .slice(-LIVE_STATE_SHOWN)
    if (mine.length === 0) return null
    const lines = mine.map(op => {
      const environments = Array.isArray(op['environments']) && op['environments'].length > 0 ? ` to ${op['environments'].join(', ')}` : ''
      return `  ${op['type'] ?? 'operation'} ${op['target'] ?? ''}${op['version'] ? ` ${op['version']}` : ''}${environments}: ${op['outcome'] ?? 'not finished when last recorded'} (${op['name']})`
    })
    return ['Alis operations this session started earlier (`alis operations describe <name> --json` gives the current state):', ...lines].join('\n') + '\n'
  } catch {
    return null
  }
}

async function protosOf(host: Host, dir: string): Promise<string | null> {
  try {
    const names = (await host.list(dir)).filter(e => e.kind === 'file' && e.name.endsWith('.proto')).map(e => e.name)
    return names.length > 0 ? `  Proto files: ${names.join(', ')}` : null
  } catch {
    return null
  }
}

/**
 * Refreshes the local skill catalog on a fresh session (startup or clear),
 * off the session's critical path, and records the outcome for alis doctor.
 */
export async function syncSkills(host: Host, source: string): Promise<'success' | 'failed' | 'timeout' | 'cli-missing' | 'skipped'> {
  if (source !== 'startup' && source !== 'clear') return 'skipped'
  let status: 'success' | 'failed' | 'timeout' | 'cli-missing'
  try {
    const run = await host.run(['alis', 'skills', 'sync', '--cache-only', '--harness', 'claude'], { timeoutMs: SYNC_TIMEOUT_MS })
    status = run.exitCode === 0 ? 'success' : 'failed'
  } catch (error) {
    const text = String(error)
    status = /time/i.test(text) ? 'timeout' : /ENOENT|not found|no such/i.test(text) ? 'cli-missing' : 'failed'
  }
  await observe(host, SYNC_HEALTH_FILE, { status })
  return status
}
