import { describe, expect, test, tier } from 'claude-code/testing'

import { passClassic } from '../hooks/mod/classic'
import { forgetWorktrees } from '../hooks/mod/alis-command'
import { liveState, primerContext, serviceContext, syncSkills, SYNC_HEALTH_FILE } from '../hooks/mod/session-context'
import { fakeHost, type FakeHost, type Run } from './fixtures/fake-host'

tier('user')

const PRIMER = '# Alis Build — Define, Build, Deploy (DBD)\nfull text'
const DIGEST = '# Alis Build — DBD refresher\nshort text'
const WS = '/r/alis.build/acme/build/x/v1'
const which = (found: boolean) => (run: Run) =>
  run.argv[0] === '/usr/bin/which' ? { exitCode: found ? 0 : 1, stdout: found ? '/usr/local/bin/alis\n' : '', stderr: '' } : { exitCode: 0, stdout: '', stderr: '' }

function withContext(host: FakeHost, files: Partial<Record<'primer' | 'digest', string>> = { primer: PRIMER, digest: DIGEST }): FakeHost {
  if (files.primer !== undefined) host.files['/p/context/dbd-primer.md'] = files.primer
  if (files.digest !== undefined) host.files['/p/context/dbd-digest.md'] = files.digest
  return host
}

describe('session-context', () => {
  test('the primer gate matches load-primer.sh across workspace, CLI, source and override', async () => {
    // The matrix of tests/load-primer-hook-test.sh: [cwd, cli, source, ALIS_PRIMER] -> full | digest | none.
    const cases: [string, boolean, string, string | undefined, 'full' | 'digest' | 'none'][] = [
      [WS, true, 'startup', undefined, 'full'],
      [WS, false, 'startup', undefined, 'full'],
      [WS, true, 'resume', undefined, 'digest'],
      [WS, true, 'compact', undefined, 'digest'],
      [WS, true, 'clear', undefined, 'full'],
      ['/plain', true, 'startup', undefined, 'digest'],
      ['/plain', false, 'startup', undefined, 'none'],
      ['/plain', false, 'startup', 'full', 'full'],
      [WS, true, 'startup', 'digest', 'digest'],
      [WS, true, 'startup', 'off', 'none'],
      ['/plain', false, 'resume', 'digest', 'digest'],
    ]
    for (const [cwd, cli, source, mode, want] of cases) {
      const host = withContext(fakeHost({ answer: which(cli), env: { HOME: '/h', CLAUDE_PLUGIN_ROOT: '/p', ...(mode ? { ALIS_PRIMER: mode } : {}) } }))
      const got = await primerContext(host, cwd, source)
      const kind = got === null ? 'none' : got.startsWith('# Alis Build — DBD refresher') ? 'digest' : 'full'
      expect([cwd, cli, source, mode, kind]).toEqual([cwd, cli, source, mode, want])
    }
  })

  test('a missing digest falls back to the full primer; a missing primer gives nothing', async () => {
    const digestless = withContext(fakeHost({ answer: which(true) }), { primer: PRIMER })
    expect(await primerContext(digestless, WS, 'resume')).toBe(PRIMER)
    const bare = fakeHost({ answer: which(true) })
    expect(await primerContext(bare, WS, 'startup')).toBe(null)
  })

  test('serviceContext points a build folder at its definitions and a define folder at its build', async () => {
    const host = fakeHost()
    host.entries['/r/alis.build/acme/define/acme/x/v1'] = [{ name: 'x.proto', kind: 'file', size: 1 }, { name: 'y.proto', kind: 'file', size: 1 }, { name: 'README.md', kind: 'file', size: 1 }]
    expect(await serviceContext(host, WS)).toBe(
      [
        'This Claude session is inside an Alis Build service implementation (build) directory.',
        '  Product ID:  acme.x',
        '  Package ID:  acme.x.v1',
        '  Service root (pass it to `alis --cwd`):  /r/alis.build/acme/build/x/v1',
        '  The protobuf definitions (the API contract — the DBD "Define" step) are available here:',
        '    /r/alis.build/acme/define/acme/x/v1',
        '  Proto files: x.proto, y.proto',
        '  Deployment environments: run `alis environment list acme.x --json` (IDs, production flag, allowed branches) before asking which one.',
        '',
      ].join('\n'),
    )
    const orphan = fakeHost()
    expect(await serviceContext(orphan, WS)).toContain('Expected definitions at /r/alis.build/acme/define/acme/x/v1 (not found on disk).')

    const define = fakeHost()
    define.entries['/r/alis.build/acme/define/acme/x/v1'] = [{ name: 'x.proto', kind: 'file', size: 1 }]
    define.present.add('/r/alis.build/acme/build/x/v1')
    expect(await serviceContext(define, '/r/alis.build/acme/define/acme/x/v1')).toBe(
      [
        'This Claude session is inside an Alis Build definitions (define) directory — the protobuf API contract.',
        '  Product ID:  acme.x',
        '  Package ID:  acme.x.v1',
        '  Proto files: x.proto',
        '  The implementation (the DBD "Build" step) is available here:',
        '    /r/alis.build/acme/build/x/v1',
        '',
      ].join('\n'),
    )
    expect(await serviceContext(fakeHost(), '/r/alis.build/acme/define/acme/x')).toContain('has no corresponding build/ implementation directory yet')
    expect(await serviceContext(fakeHost(), '/plain')).toBe(null)
    expect(await serviceContext(fakeHost(), '/r/alis.build/acme/build')).toBe(null)
  })

  test('serviceContext names the product at its root and a frontend whose dependencies are missing', async () => {
    // The lines of tests/test_native_hooks.py test_service_context_names_product_package_and_service_root.
    const root = await serviceContext(fakeHost(), '/r/alis.build/acme/build/x')
    expect(root).toContain('  Product ID:  acme.x\n  Package IDs follow the folder path: <service>/<vN> is acme.x.<service>.<vN>.\n')
    expect(root).not.toContain('Service root')
    const host = fakeHost({ present: [`${WS}/app/package.json`] })
    const missing =
      `  Node dependencies are not installed (${WS}/app has no node_modules): run \`alis --cwd ${WS} packages install --language node --json\`, which refreshes the registry credentials a plain pnpm install fails without (401). Never symlink another checkout's node_modules: Vite refuses files outside the project.\n`
    expect((await serviceContext(host, `${WS}/app`))?.endsWith(missing)).toBe(true)
    host.present.add(`${WS}/app/node_modules`)
    expect(await serviceContext(host, WS)).not.toContain('node_modules')
  })

  test('serviceContext resolves a git worktree, with its own folders and its unpushed branch', async () => {
    // The lines of tests/test_native_hooks.py test_service_context_and_primer_resolve_a_git_worktree.
    const tree = '/h/alis.build/worktrees/agent-1'
    const main = '/h/alis.build/acme/build/shop'
    const git = (onOrigin: boolean) => (run: Run) => {
      if (run.argv[0] !== 'git') return which(true)(run)
      if (run.argv[3] === 'rev-parse') return { exitCode: 0, stdout: `${tree}\n${main}/.git\nagent/agent-1\napi/v1/\n`, stderr: '' }
      return { exitCode: onOrigin ? 0 : 1, stdout: '', stderr: '' }
    }
    forgetWorktrees()
    const host = withContext(fakeHost({ answer: git(false) }))
    host.entries[`${tree}-define/acme/shop/api/v1`] = [{ name: 'api.proto', kind: 'file', size: 1 }]
    expect(await serviceContext(host, `${tree}/api/v1`)).toBe(
      [
        'This Claude session is inside an Alis Build service implementation (build) directory.',
        `  Git worktree of ${main}; the paths below are this worktree's.`,
        '  Product ID:  acme.shop',
        '  Package ID:  acme.shop.api.v1',
        `  Service root (pass it to \`alis --cwd\`):  ${tree}/api/v1`,
        '  The protobuf definitions (the API contract — the DBD "Define" step) are available here:',
        `    ${tree}-define/acme/shop/api/v1`,
        '  Proto files: api.proto',
        "  This worktree's branch (agent/agent-1) is not on origin, and a build runs from a pushed commit: push to a branch the deployment environment allows, then pass `--branch <that branch> --commit <pushed sha>` to `alis build`.",
        '  Deployment environments: run `alis environment list acme.shop --json` (IDs, production flag, allowed branches) before asking which one.',
        '',
      ].join('\n'),
    )
    expect(host.runs.at(-1)?.argv).toEqual(['git', '-C', tree, 'show-ref', '--verify', '--quiet', 'refs/remotes/origin/agent/agent-1'])
    // The worktree is a workspace to the primer too, though its path is not.
    expect(await primerContext(host, `${tree}/api/v1`, 'startup')).toBe(PRIMER)
    forgetWorktrees()
    const pushed = fakeHost({ answer: git(true) })
    expect(await serviceContext(pushed, `${tree}/api/v1`)).not.toContain('not on origin')
    forgetWorktrees()
  })

  test('liveState names the operations this session started, after a resume or a compaction only', async () => {
    // The lines of tests/test_native_hooks.py test_a_refreshed_session_is_told_the_operations_it_started.
    const host = fakeHost()
    host.files['/h/.alis/operations.json'] = JSON.stringify([
      { name: 'operations/aaa', type: 'build', target: 'acme.shop.api.v1', version: '1.2.3', outcome: 'done' },
      { name: 'operations/bbb', type: 'deploy', target: 'acme.other.v1', outcome: 'done' },
      { name: 'operations/ccc', type: 'deploy', target: 'acme.shop.api.v1', environments: ['prod-1', 'dev-1'] },
    ])
    host.files['/t/session.jsonl'] = '{"x":"operations/aaa"}\n{"y":"started operations/ccc and operations/ccc"}\n'
    host.stats['/t/session.jsonl'] = { kind: 'file', size: 80 }
    const want = [
      'Alis operations this session started earlier (`alis operations describe <name> --json` gives the current state):',
      '  build acme.shop.api.v1 1.2.3: done (operations/aaa)',
      '  deploy acme.shop.api.v1 to prod-1, dev-1: not finished when last recorded (operations/ccc)',
      '',
    ].join('\n')
    expect(await liveState(host, 'compact', '/t/session.jsonl')).toBe(want)
    expect(await liveState(host, 'resume', '/t/session.jsonl')).toBe(want)
    expect(await liveState(host, 'startup', '/t/session.jsonl')).toBe(null)
    expect(await liveState(host, 'compact', undefined)).toBe(null)
    expect(await liveState(host, 'compact', '/t/missing.jsonl')).toBe(null)
    host.files['/t/session.jsonl'] = 'nothing here\n'
    expect(await liveState(host, 'compact', '/t/session.jsonl')).toBe(null)
    host.files['/h/.alis/operations.json'] = 'not json'
    expect(await liveState(host, 'compact', '/t/session.jsonl')).toBe(null)
    expect(await liveState(fakeHost(), 'compact', '/t/session.jsonl')).toBe(null)
  })

  test('syncSkills refreshes the catalog on startup and clear only, and records each outcome', async () => {
    const ok = fakeHost()
    expect(await syncSkills(ok, 'startup')).toBe('success')
    expect(ok.runs[0]?.argv).toEqual(['alis', 'skills', 'sync', '--cache-only', '--harness', 'claude'])
    expect(ok.runs[0]?.init?.timeoutMs).toBe(20000)
    expect(JSON.parse(ok.writes.at(-1)?.text ?? '{}')).toMatchObject({ status: 'success' })
    expect(ok.writes.at(-1)?.path).toBe(`/h/.alis/${SYNC_HEALTH_FILE}`)
    expect(await syncSkills(fakeHost({ answer: () => ({ exitCode: 1, stdout: '', stderr: '' }) }), 'clear')).toBe('failed')
    expect(await syncSkills(fakeHost({ answer: () => new Error('timed out after 20000ms') }), 'startup')).toBe('timeout')
    expect(await syncSkills(fakeHost({ answer: () => new Error('spawn alis ENOENT') }), 'startup')).toBe('cli-missing')
    const resumed = fakeHost()
    expect(await syncSkills(resumed, 'resume')).toBe('skipped')
    expect(resumed.runs).toEqual([])
  })

  test('the classic SessionStart answer carries the primer and the service pointer and starts the sync', async () => {
    const host = withContext(fakeHost({ answer: which(true) }))
    host.entries['/r/alis.build/acme/define/acme/x/v1'] = []
    const result = await passClassic(host, 'classic.SessionStart', { session_id: 'abc', hook_event_name: 'SessionStart', source: 'startup', cwd: WS }, async () => ({ additionalContext: ['beneath'] }))
    expect(result.additionalContext?.[0]).toBe('beneath')
    expect(result.additionalContext?.[1]).toBe(PRIMER)
    expect(result.additionalContext?.[2]).toContain('Package ID:  acme.x.v1')
    for (let i = 0; i < 20; i++) await Promise.resolve()
    expect(host.runs.some(r => r.argv[1] === 'skills' && r.argv[2] === 'sync')).toBe(true)
  })

  test('a compacted session gets the digest, then its operations, then the service pointer', async () => {
    const host = withContext(fakeHost({ answer: which(true) }))
    host.files['/h/.alis/operations.json'] = JSON.stringify([{ name: 'operations/aaa', type: 'build', target: 'acme.x.v1', outcome: 'done' }])
    host.files['/t/s.jsonl'] = 'operations/aaa'
    host.stats['/t/s.jsonl'] = { kind: 'file', size: 14 }
    const result = await passClassic(host, 'classic.SessionStart', { session_id: 'abc', hook_event_name: 'SessionStart', source: 'compact', cwd: WS, transcript_path: '/t/s.jsonl' }, async (): Promise<{ additionalContext?: string[] }> => ({}))
    expect(result.additionalContext?.[0]).toBe(DIGEST)
    expect(result.additionalContext?.[1]).toContain('  build acme.x.v1: done (operations/aaa)')
    expect(result.additionalContext?.[2]).toContain('Package ID:  acme.x.v1')
  })

  test('a helper session of the alis CLI gets no context, no sync and no handoff relay', async () => {
    const host = withContext(fakeHost({ answer: which(true), env: { HOME: '/h', CLAUDE_PLUGIN_ROOT: '/p', ALIS_HELPER: '1' } }))
    const result = await passClassic(host, 'classic.SessionStart', { session_id: 'abc', hook_event_name: 'SessionStart', source: 'startup', cwd: WS }, async () => ({ additionalContext: ['beneath'] }))
    expect(result.additionalContext).toEqual(['beneath'])
    await passClassic(host, 'classic.Stop', { session_id: 'abc', hook_event_name: 'Stop' }, async () => ({}))
    for (let i = 0; i < 20; i++) await Promise.resolve()
    expect(host.runs).toEqual([])
  })
})
