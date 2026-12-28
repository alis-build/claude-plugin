import { describe, expect, test, tier } from 'claude-code/testing'

import { COMMAND_SPEC, forgetWorktrees, resolveWorkspace, runAlisCommand, workspaceDirOf, workspaceOf } from '../hooks/mod/alis-command'
import { PLUGIN_VERSION } from '../hooks/mod/meta'
import { COVERS } from '../hooks/mod/tag'
import { fakeHost, type Run } from './fixtures/fake-host'

tier('user')

const version = (run: Run) =>
  run.argv[1] === 'version' ? { exitCode: 0, stdout: '{"version":"1.144.8"}\n', stderr: '' } : { exitCode: 0, stdout: '', stderr: '' }

describe('alis-command', () => {
  test('the command is named alis with a hint', () => {
    expect(COMMAND_SPEC).toEqual({ name: 'alis', description: expect.any(String), argumentHint: 'status | session | credits | feedback [skill] <message> | share [note] | handoff [alias]' })
  })

  test('status reports the CLI, workspace, module coverage and handoff claim', async () => {
    const host = fakeHost({ answer: version, present: ['/h/.alis/handoff-sessions/session-a.claim'] })
    host.dir = '/Users/me/alis.build/acme/define/acme/sm/hello/v1'
    const lines = (await runAlisCommand(host, 'status')).text.split('\n')
    expect(lines[0]).toMatch(/^status: \d{4}-\d\d-\d\d \d\d:\d\d UTC$/)
    expect(lines.slice(1)).toEqual([
      'cli: v1.144.8',
      'workspace: acme define sm/hello/v1 (acme.sm.hello.v1)',
      `plugin: v${PLUGIN_VERSION}, function hooks serving ${COVERS.join(', ')}`,
      'handoff: this session is claimed',
    ])
    const bare = fakeHost({ answer: () => new Error('ENOENT') })
    bare.dir = '/plain'
    expect((await runAlisCommand(bare, '')).text).toContain('cli: not found on PATH')
    expect((await runAlisCommand(bare, '')).text).toContain('workspace: none')
    expect((await runAlisCommand(bare, '')).text).toContain('handoff: no claim')
  })

  test('handoff runs the CLI for this session, with an alias when given', async () => {
    const host = fakeHost({ answer: () => ({ exitCode: 0, stdout: '{"message":"Handing off to alis-acme-1"}', stderr: '' }) })
    expect((await runAlisCommand(host, 'handoff')).text).toBe('handoff: started\nresult: Handing off to alis-acme-1')
    expect(host.runs[0]?.argv).toEqual(['alis', 'workstation', 'handoff', '--session', 'session-a', '--json', '--no-progress'])
    await runAlisCommand(host, 'handoff  alis-acme-2')
    expect(host.runs[1]?.argv).toEqual(['alis', 'workstation', 'handoff', '--session', 'session-a', '--json', '--no-progress', '--to', 'alis-acme-2'])
    expect(host.runs[1]?.init?.timeoutMs).toBe(60000)
    const failing = fakeHost({ answer: () => ({ exitCode: 2, stdout: '', stderr: 'choose --to from enrolled workstation aliases: a, b' }) })
    expect((await runAlisCommand(failing, 'handoff')).text).toBe('handoff: failed\nerror: choose --to from enrolled workstation aliases: a, b')
    const missing = fakeHost({ answer: () => new Error('spawn alis ENOENT') })
    expect((await runAlisCommand(missing, 'handoff')).text).toContain('error: Error: spawn alis ENOENT')
  })

  test('anything else prints usage', async () => {
    const host = fakeHost()
    expect((await runAlisCommand(host, 'frobnicate')).text).toContain('usage: status')
    expect((await runAlisCommand(host, 'ops')).text).toContain('usage: status')
    expect(host.runs).toEqual([])
    expect(host.panes.opened).toEqual([])
  })

  test('workspaceOf follows the alis.build layout', () => {
    const dirs = { buildDir: '/r/alis.build/acme/build/sm/hello/v1', defineDir: '/r/alis.build/acme/define/acme/sm/hello/v1' }
    expect(workspaceOf('/r/alis.build/acme/build/sm/hello/v1/internal')).toEqual({ root: '/r/alis.build', org: 'acme', side: 'build', relpath: 'sm/hello/v1', pkg: 'acme.sm.hello.v1', product: 'acme.sm', ...dirs })
    expect(workspaceOf('/r/alis.build/acme/define/acme/sm/hello')).toEqual({
      root: '/r/alis.build', org: 'acme', side: 'define', relpath: 'sm/hello', pkg: null, product: 'acme.sm',
      buildDir: '/r/alis.build/acme/build/sm/hello', defineDir: '/r/alis.build/acme/define/acme/sm/hello',
    })
    // The product root: a product, no package yet.
    expect(workspaceOf('/r/alis.build/acme/build/sm')).toMatchObject({ relpath: 'sm', pkg: null, product: 'acme.sm' })
    expect(workspaceOf('/r/alis.build/acme/define/google/api')).toBe(null)
    expect(workspaceOf('/r/alis.build/acme/build')).toBe(null)
    expect(workspaceOf('/r/alis.build/acme/other/x')).toBe(null)
    expect(workspaceOf('/r/elsewhere')).toBe(null)
  })

  /** `git rev-parse` as a linked worktree of `main` answers it from `dir`. */
  const linked = (top: string, main: string, prefix: string, branch = 'agent/agent-1') => (run: Run) =>
    run.argv[0] === 'git' && run.argv[3] === 'rev-parse' ? { exitCode: 0, stdout: `${top}\n${main}/.git\n${branch}\n${prefix}\n`, stderr: '' } : { exitCode: 0, stdout: '', stderr: '' }

  test('resolveWorkspace maps a git worktree to its main checkout and keeps the worktree\'s own folders', async () => {
    forgetWorktrees()
    const tree = '/h/alis.build/worktrees/agent-1'
    const host = fakeHost({ answer: linked(tree, '/h/alis.build/acme/build/shop', 'api/v1/') })
    host.present.add(`${tree}-define/acme/shop/api/v1`)
    expect(await workspaceDirOf(host, `${tree}/api/v1`)).toBe('/h/alis.build/acme/build/shop/api/v1')
    expect(await resolveWorkspace(host, `${tree}/api/v1`)).toEqual({
      root: '/h/alis.build', org: 'acme', side: 'build', relpath: 'shop/api/v1', pkg: 'acme.shop.api.v1', product: 'acme.shop',
      buildDir: `${tree}/api/v1`, defineDir: `${tree}-define/acme/shop/api/v1`,
      worktree: { top: tree, main: '/h/alis.build/acme/build/shop', branch: 'agent/agent-1' },
    })
    // One git call per directory, however often it is asked.
    expect(host.runs.filter(r => r.argv[0] === 'git').length).toBe(1)
    expect(host.runs[0]?.argv).toEqual(['git', '-C', `${tree}/api/v1`, 'rev-parse', '--show-toplevel', '--git-common-dir', '--abbrev-ref', 'HEAD', '--show-prefix'])

    // Without the sibling the definitions are the main checkout's; the worktree's top is the product root.
    forgetWorktrees()
    const bare = fakeHost({ answer: linked(tree, '/h/alis.build/acme/build/shop', '') })
    expect(await resolveWorkspace(bare, tree)).toMatchObject({ pkg: null, product: 'acme.shop', buildDir: tree, defineDir: '/h/alis.build/acme/define/acme/shop' })

    // A -define worktree points back at the build worktree beside it.
    forgetWorktrees()
    const define = fakeHost({ answer: linked(`${tree}-define`, '/h/alis.build/acme/define', 'acme/shop/api/v1/') })
    define.present.add(`${tree}/api/v1`)
    expect(await resolveWorkspace(define, `${tree}-define/acme/shop/api/v1`)).toMatchObject({ side: 'define', pkg: 'acme.shop.api.v1', defineDir: `${tree}-define/acme/shop/api/v1`, buildDir: `${tree}/api/v1` })
  })

  test('resolveWorkspace leaves a main checkout, another repository and a failing git as the path says', async () => {
    const ws = '/r/alis.build/acme/build/x/v1'
    const answers: ((run: Run) => { exitCode: number; stdout: string; stderr: string } | Error)[] = [
      () => ({ exitCode: 0, stdout: `${ws}\n.git\nmaster\n\n`, stderr: '' }), // the main checkout: a relative common dir
      () => ({ exitCode: 0, stdout: '/elsewhere/tree\n/elsewhere/repo/.git\nside\n\n', stderr: '' }), // a worktree of some other repository
      () => ({ exitCode: 128, stdout: '', stderr: 'not a git repository' }),
      () => new Error('spawn git ENOENT'),
    ]
    for (const answer of answers) {
      forgetWorktrees()
      const host = fakeHost({ answer })
      expect(await resolveWorkspace(host, ws)).toEqual(workspaceOf(ws))
      expect(await resolveWorkspace(host, '/elsewhere/tree')).toBe(null)
    }
    forgetWorktrees()
  })
})
