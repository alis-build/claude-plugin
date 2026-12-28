// The /alis slash command: `status` answers without a model turn, `handoff`
// hands the session to a workstation. Output is `key: value` lines, which
// alis-render.tsx draws as a column; the same text reaches the model.
import type { CommandSpec } from 'claude-code'

import { balanceOf, creditsLines, readCredits } from './credits'
import type { Host } from './host'
import { handoffStateOf, openHandoffPane } from './handoff-pane'
import { PLUGIN_VERSION } from './meta'
import { toggleSessionPane } from './session-pane'
import { shareSession } from './share'
import { sendSkillFeedback, usedSkills } from './skills-used'
import { COVERS } from './tag'

export const COMMAND_SPEC: CommandSpec = {
  name: 'alis',
  description: 'AlisX: status, this session, credits, skill feedback, send this session, or hand it to a workstation',
  argumentHint: 'status | session | credits | feedback [skill] <message> | share [note] | handoff [alias]',
}

const USAGE = [
  'usage: status | session | credits | feedback [skill] <message> | share [note] | handoff [alias]',
  'status: CLI, workspace, module, skills and handoff state',
  'session: open or close the pane showing what AlisX holds about this session',
  'credits: your AlisX credits, and how to earn more',
  'feedback [skill] <message>: tell a skill\'s owner how it went',
  'share [note]: send this session to the AlisX build team, after you confirm what is sent; a useful one earns credits',
  'handoff [alias]: continue this session on an enrolled workstation',
].join('\n')

export async function runAlisCommand(host: Host, args: string): Promise<{ text: string }> {
  const [verb, ...rest] = args.trim().split(/\s+/).filter(Boolean)
  switch (verb ?? 'status') {
    case 'status':
      return { text: await status(host) }
    case 'session':
      return { text: await toggleSessionPane(host) }
    case 'credits':
      return { text: await creditsLines(host) }
    case 'feedback':
      return { text: await sendSkillFeedback(host, rest) }
    case 'share':
      return { text: await shareSession(host, rest.join(' ')) }
    case 'handoff':
      return { text: await handoff(host, rest[0]) }
    default:
      return { text: USAGE }
  }
}

async function status(host: Host): Promise<string> {
  const [version, cwd, sid, home, credits] = await Promise.all([
    host.run(['alis', 'version', '--json'], { timeoutMs: 5_000 }).then(
      r => (r.exitCode === 0 ? String(JSON.parse(r.stdout)?.version ?? '?') : null),
      () => null,
    ),
    host.cwd().catch(() => ''),
    host.sessionId().catch(() => ''),
    host.home(),
    readCredits(host),
  ])
  const workspace = await resolveWorkspace(host, cwd)
  const claimed = home && sid ? await host.exists(`${home}/.alis/handoff-sessions/${sid}.claim`).catch(() => false) : false
  return [
    'status: ' + new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
    `cli: ${version ? `v${version}` : 'not found on PATH'}`,
    `workspace: ${workspace ? `${workspace.org} ${workspace.side} ${workspace.relpath}${workspace.pkg ? ` (${workspace.pkg})` : ''}${workspace.worktree ? `, worktree of ${workspace.worktree.main}` : ''}` : 'none (not inside alis.build)'}`,
    `plugin: v${PLUGIN_VERSION}, function hooks serving ${COVERS.join(', ')}`,
    ...(usedSkills().length > 0 ? [`skills: ${usedSkills().map(skill => skill.name).join(', ')}`] : []),
    ...(credits ? [`credits: ${balanceOf(credits)}`] : []),
    `handoff: ${claimed ? 'this session is claimed' : 'no claim'}`,
  ].join('\n')
}

async function handoff(host: Host, alias: string | undefined): Promise<string> {
  const sid = await host.sessionId().catch(() => '')
  if (!sid) return 'handoff: error\nerror: this session has no id to hand off'
  const argv = ['alis', 'workstation', 'handoff', '--session', sid, '--json', '--no-progress', ...(alias ? ['--to', alias] : [])]
  try {
    const run = await host.run(argv, { timeoutMs: 60_000 })
    const state = run.exitCode === 0 ? handoffStateOf(run.stdout) : null
    if (state) {
      await openHandoffPane(host, state).catch(error => host.debug(`handoff pane: could not open: ${String(error)}`))
      return `handoff: started\ntarget: ${state.target}\nphase: ${state.phase}\npane: progress is in the Alis handoff pane; keep the laptop open until it says it is safe to close`
    }
    const said = summarize(run.stdout) ?? summarize(run.stderr) ?? (run.exitCode === 0 ? 'started' : `exit ${run.exitCode}`)
    return `handoff: ${run.exitCode === 0 ? 'started' : 'failed'}\n${run.exitCode === 0 ? 'result' : 'error'}: ${said}`
  } catch (error) {
    return `handoff: failed\nerror: ${String(error)}`
  }
}

/** One line from what the CLI printed: a JSON message, error or status, else its last line. */
function summarize(text: string): string | undefined {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  try {
    const json = JSON.parse(trimmed)
    if (json && typeof json === 'object') {
      for (const key of ['message', 'error', 'status', 'name']) {
        const value = (json as Record<string, unknown>)[key]
        if (typeof value === 'string' && value) return value
      }
    }
  } catch {
    // Not JSON: the CLI's own text.
  }
  return trimmed.split('\n').at(-1)?.slice(0, 300)
}

export type Workspace = {
  root: string
  org: string
  side: 'build' | 'define'
  /** <product>/<path…> up to the version folder. */
  relpath: string
  pkg: string | null
  /** <org>.<product>. */
  product: string
  /** The implementation folder; in a worktree, the worktree's own. */
  buildDir: string
  /** The definitions folder; in a worktree, the worktree's own when it holds the service. */
  defineDir: string
  /** Set when the session runs in a linked git worktree of the workspace checkout. */
  worktree?: { top: string; main: string; branch: string }
}

/**
 * The workspace a directory is in, by the alis.build layout
 * (hooks/lib-workspace.sh): build = <root>/alis.build/<org>/build/<product>/<path…>,
 * define = <root>/alis.build/<org>/define/<org>/<product>/<path…>, package id
 * <org>.<path with / as .> up to the version segment. The path alone: a git
 * worktree of a workspace needs resolveWorkspace().
 */
export function workspaceOf(dir: string): Workspace | null {
  const at = dir.indexOf('/alis.build/')
  if (at === -1) return null
  const root = `${dir.slice(0, at)}/alis.build`
  const parts = dir.slice(at + '/alis.build/'.length).split('/').filter(Boolean)
  const [org, side] = parts
  if (!org || (side !== 'build' && side !== 'define')) return null
  let segs = parts.slice(2)
  if (side === 'define') {
    if (segs[0] !== org) return null
    segs = segs.slice(1)
  }
  const svc: string[] = []
  let versioned = false
  for (const s of segs) {
    svc.push(s)
    if (/^v[0-9]+$/.test(s)) {
      versioned = true
      break
    }
  }
  if (svc.length === 0) return null
  const relpath = svc.join('/')
  return {
    root,
    org,
    side,
    relpath,
    pkg: versioned ? [org, ...svc].join('.') : null,
    product: `${org}.${svc[0]}`,
    buildDir: `${root}/${org}/build/${relpath}`,
    defineDir: `${root}/${org}/define/${org}/${relpath}`,
  }
}

type Worktree = { top: string; main: string; branch: string; vdir: string }

const GIT_TIMEOUT_MS = 3_000
/** One `git rev-parse` per directory per session: the answer does not change under a session. */
const worktrees = new Map<string, Promise<Worktree | null>>()

/** Forgets what resolveWorkspace() learned (tests). */
export function forgetWorktrees(): void {
  worktrees.clear()
}

/**
 * The linked git worktree `cwd` is in when its main checkout is a workspace
 * checkout (an agent worktree such as ~/alis.build/worktrees/agent-<id>), with
 * `vdir`, the same directory in the main checkout's layout. Null anywhere
 * else, without git, and on any failure.
 */
function worktreeOf(host: Host, cwd: string): Promise<Worktree | null> {
  if (!cwd.startsWith('/')) return Promise.resolve(null)
  let known = worktrees.get(cwd)
  if (!known) {
    known = (async () => {
      try {
        const run = await host.run(['git', '-C', cwd, 'rev-parse', '--show-toplevel', '--git-common-dir', '--abbrev-ref', 'HEAD', '--show-prefix'], { timeoutMs: GIT_TIMEOUT_MS })
        if (run.exitCode !== 0) return null
        const [top = '', common = '', branch = '', prefix = ''] = run.stdout.split('\n')
        // A linked worktree's common directory is absolute and is not its own .git.
        if (!common.startsWith('/') || !common.endsWith('/.git')) return null
        const main = common.slice(0, -'/.git'.length)
        if (!top || main === top || !/\/alis\.build\/.+\/(build|define)(\/|$)/.test(main)) return null
        const below = prefix.replace(/\/$/, '')
        return { top, main, branch, vdir: below ? `${main}/${below}` : main }
      } catch {
        return null
      }
    })()
    worktrees.set(cwd, known)
  }
  return known
}

/** `cwd` in the workspace layout: itself, or its place in the main checkout when it is in a worktree of one. */
export async function workspaceDirOf(host: Host, cwd: string): Promise<string> {
  return (await worktreeOf(host, cwd))?.vdir ?? cwd
}

/**
 * workspaceOf() through a git worktree: the ids come from the main checkout's
 * place in the layout, and the folders are the worktree's own, the same path
 * below its top level and the sibling `<worktree>-define` (or the build
 * worktree beside a `-define` one) when that holds the service.
 */
export async function resolveWorkspace(host: Host, cwd: string): Promise<Workspace | null> {
  const tree = await worktreeOf(host, cwd)
  const ws = workspaceOf(tree ? tree.vdir : cwd)
  if (!ws || !tree) return ws
  const here = (path: string) => (path.startsWith(`${tree.main}/`) ? tree.top + path.slice(tree.main.length) : tree.top)
  let { buildDir, defineDir } = ws
  if (ws.side === 'build') {
    buildDir = here(buildDir)
    const sibling = `${tree.top}-define/${ws.org}/${ws.relpath}`
    if (await host.exists(sibling)) defineDir = sibling
  } else {
    defineDir = here(defineDir)
    if (tree.top.endsWith('-define')) {
      const below = ws.relpath.includes('/') ? ws.relpath.slice(ws.relpath.indexOf('/')) : ''
      const sibling = tree.top.slice(0, -'-define'.length) + below
      if (await host.exists(sibling)) buildDir = sibling
    }
  }
  return { ...ws, buildDir, defineDir, worktree: { top: tree.top, main: tree.main, branch: tree.branch } }
}
