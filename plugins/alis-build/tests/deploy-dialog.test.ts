import { describe, expect, test, tier } from 'claude-code/testing'

import { classicState } from '../hooks/mod/classic'
import { cliGateClassic } from '../hooks/mod/cli-gate-classic'
import { ABORT_REASON, approvalKeyOf, approvalNotes, approvedCalls, ASK_OPTIONS, buildLabelOf, confirmDeploy, deployCallOf, deployReasonOf, environmentsOf, forgetApprovals, nativeQuestions, questionOf, REAPPROVAL_WINDOW_MS, REMIND_MS, shippingOf } from '../hooks/mod/deploy-dialog'
import { fakeHost, type Run } from './fixtures/fake-host'

tier('user')

const ENVS = JSON.stringify({
  environments: [
    { id: 'dev1', displayName: 'Development', production: false, status: 'ACTIVE', allowedBranches: [] },
    { id: 'prod1', displayName: 'Production', production: true, status: 'ACTIVE', allowedBranches: [] },
  ],
})
const answerEnvs = (run: Run) => (run.argv[1] === 'environment' ? { exitCode: 0, stdout: ENVS, stderr: '' } : { exitCode: 0, stdout: '', stderr: '' })
const envelope = (command: string) => ({ tool: 'Bash', tool_use_id: 't1', command })
const PROD = 'alis deploy acme.sm.hello.v1 -e prod1 --version 1.2.3 --json --confirm-production'
const SHA = '6a0705b75d1c2e3f4a5b6c7d8e9f0a1b2c3d4e5f'
const TIP = '99887766554433221100ffeeddccbbaa99887766'
const BUILD = `alis --cwd /r/alis.build/acme/build/sm/hello/v1 build acme.sm.hello.v1 --branch master --commit ${SHA} --deploy -e prod1 --confirm-production --json --async`

type GitAnswers = { head?: string; tip?: string | null; onRemote?: boolean; localHead?: string; localPushed?: boolean; me?: string; log?: string }
/** Answers `alis environment list` and the git questions shippingOf asks. */
const answerGit = (git: GitAnswers) => (run: Run) => {
  const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '' })
  const fail = { exitCode: 1, stdout: '', stderr: '' }
  if (run.argv[0] === 'alis') return run.argv[1] === 'environment' ? ok(ENVS) : ok('')
  const args = run.argv.slice(3)
  if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return git.head ? ok(git.head + '\n') : fail
  if (args[0] === 'rev-parse' && args[1] === '--verify') return git.tip ? ok(git.tip + '\n') : fail
  if (args[0] === 'rev-parse') return git.localHead ? ok(git.localHead + '\n') : fail
  if (args[0] === 'merge-base') return (args[2] === git.localHead ? git.localPushed : git.onRemote) === false ? fail : ok('')
  if (args[0] === 'config') return git.me ? ok(git.me + '\n') : fail
  if (args[0] === 'log') return git.log ? ok(git.log) : fail
  return fail
}
const LOG = ['aaa1111\tme@acme.test\tfix the shelf', 'bbb2222\tthem@acme.test\tfeat: a load balancer for the Microsoft tenant that has a very long subject line indeed', 'ccc3333\tother@acme.test\tchore: pin'].join('\n')

describe('deploy-dialog', () => {
  test('deployCallOf reads target, environments, version and flags', () => {
    expect(deployCallOf(PROD)).toEqual({ verb: 'deploy', target: 'acme.sm.hello.v1', environments: ['prod1'], version: '1.2.3', branch: null, commit: null, cwd: null, confirmProduction: true, planOnly: false })
    expect(deployCallOf('alis --cwd /x deploy --environment=dev1 -e prod1,dev1 --plan-only --json')).toEqual({
      verb: 'deploy', target: null, environments: ['dev1', 'prod1', 'dev1'], version: null, branch: null, commit: null, cwd: '/x', confirmProduction: false, planOnly: true,
    })
    expect(deployCallOf('alis release acme.sm.hello.v1 --json')?.target).toBe('acme.sm.hello.v1')
    expect(deployCallOf('alis deploy x && echo')).toBe(null)
    // The value of a flag this reader does not know is not the target.
    expect(deployCallOf('alis deploy --some-flag value -e prod1')?.target).toBe(null)
  })

  test('deployCallOf reads a build that deploys, with its branch and commit, and no other build', () => {
    expect(deployCallOf(BUILD)).toEqual({
      verb: 'build', target: 'acme.sm.hello.v1', environments: ['prod1'], version: null, branch: 'master', commit: '6a0705b75d1c2e3f4a5b6c7d8e9f0a1b2c3d4e5f', cwd: '/r/alis.build/acme/build/sm/hello/v1', confirmProduction: true, planOnly: false,
    })
    expect(deployCallOf('alis build --deploy --branch=master --commit=abc1234 -e prod1 --plan-only --confirm-production')).toMatchObject({ verb: 'build', target: null, branch: 'master', commit: 'abc1234', planOnly: true })
    expect(deployCallOf('alis build acme.sm.hello.v1 --json')).toBe(null)
    expect(deployCallOf('alis build acme.sm.hello.v1 --deploy=false --confirm-production')).toBe(null)
    expect(deployCallOf('alis build acme.sm.hello.v1 --retag --build-path worker --deploy -e prod1')?.target).toBe('acme.sm.hello.v1')
  })

  test('environmentsOf reads the listing and is empty on failure', async () => {
    const host = fakeHost({ answer: answerEnvs })
    expect((await environmentsOf(host, 'acme.sm')).map(e => [e.id, e.production])).toEqual([['dev1', false], ['prod1', true]])
    expect(host.runs[0]?.argv).toEqual(['alis', 'environment', 'list', 'acme.sm', '--json'])
    expect(await environmentsOf(fakeHost({ answer: () => new Error('ENOENT') }), 'acme.sm')).toEqual([])
    expect(await environmentsOf(fakeHost({ answer: () => ({ exitCode: 0, stdout: 'junk', stderr: '' }) }), 'acme.sm')).toEqual([])
  })

  test('questionOf names the target, version and every environment', () => {
    expect(questionOf({ target: 'acme.sm.hello.v1', version: '1.2.3', unresolved: ['ghost'], environments: [{ id: 'prod1', displayName: 'Production', production: true, status: 'ACTIVE' }] })).toBe(
      "Deploy acme.sm.hello.v1 1.2.3 to Production and ghost (not in the product's environment list, may be production)?",
    )
    expect(questionOf({ target: 'x', version: '(latest build)', unresolved: [], environments: [] })).toContain('the environment the CLI picks (may be production)')
    expect(questionOf({ target: 'x', version: '1.0.0', unresolved: [], environments: [{ id: 'p', displayName: 'Live', production: true, status: 'UPDATING' }] })).toBe('Deploy x 1.0.0 to Live (production, UPDATING)?')
  })

  test('calls without --confirm-production and plans pass straight through', async () => {
    forgetApprovals()
    for (const command of ['alis build acme.sm.hello.v1 --json', 'alis deploy acme.sm.hello.v1 -e prod1 --plan-only --confirm-production', 'alis deploy acme.sm.hello.v1 -e prod1 --json']) {
      const host = fakeHost({ answer: answerEnvs })
      expect(await confirmDeploy(host, envelope(command), async () => ({ result: 'ran' }))).toEqual({ result: 'ran' })
      expect(host.asks).toEqual([])
    }
  })

  test('where nothing draws, the native prompt asks with the question the dialog would have asked', async () => {
    forgetApprovals()
    nativeQuestions.clear()
    classicState.permissionMode = 'auto'
    const headless = fakeHost({ answer: answerGit({ head: 'master', tip: TIP, onRemote: true }) })
    headless.drawn = null
    const call = { tool: 'Bash', tool_use_id: 'n1', command: BUILD.replace('--deploy -e prod1 --confirm-production', '--deploy=true --environment=prod1 --confirm-production=true') }
    expect(await confirmDeploy(headless, call, async () => ({ result: 'ran' }))).toEqual({ result: 'ran' })
    expect(headless.asks).toEqual([])
    const asked = await cliGateClassic(headless, call, async () => ({}))
    expect(asked).toMatchObject({ ask: expect.stringMatching(/^Production deploy\. Build and deploy acme\.sm\.hello\.v1 \(master @ 6a0705b75d\) to Production\?/) })
    expect((asked as { ask: string }).ask).toContain('Allowing this command is the production approval.')
    expect(nativeQuestions.size).toBe(0)

    // With no question kept for the call, the gate still names what the command says.
    expect(await cliGateClassic(headless, { ...call, tool_use_id: 'n2' }, async () => ({}))).toMatchObject({
      ask: 'Production deploy: build and deploy acme.sm.hello.v1 (master @ 6a0705b75d) to environment prod1. Allowing this command is the production approval. The plugin never treats a session mode as consent.',
    })
  })

  test('deployReasonOf reads the action, target, version and environments off the command', () => {
    const reason = (command: string) => deployReasonOf(deployCallOf(command)!)
    expect(reason('alis deploy acme.sm.hello.v1 --confirm-production --json')).toBe('Production deploy: deploy acme.sm.hello.v1 (latest build) to the environment the CLI picks. Allowing this command is the production approval. The plugin never treats a session mode as consent.')
    expect(reason('alis release -e a,b --version 1.2.3 --confirm-production')).toContain('deploy the package of the current directory 1.2.3 to environments a and b.')
    expect(reason('alis build acme.sm.hello.v1 --deploy -e prod --confirm-production')).toContain('build and deploy acme.sm.hello.v1 (latest pushed commit) to environment prod.')
    expect(reason('alis build acme.sm.hello.v1 --deploy --commit abc1234 --confirm-production')).toContain('(commit abc1234)')
  })

  test('a confirmed production deploy asks, runs only on Approve, and the gate then allows that call once', async () => {
    forgetApprovals()
    const host = fakeHost({ answer: answerEnvs })
    host.askAnswer = 'Approve'
    let ran = 0
    expect(await confirmDeploy(host, envelope(PROD), async () => ({ result: `ran ${++ran}` }))).toEqual({ result: 'ran 1' })
    expect(host.asks).toEqual([{ question: 'Deploy acme.sm.hello.v1 1.2.3 to Production?', options: { options: ASK_OPTIONS, header: 'Deploy' } }])
    expect(approvedCalls.has('t1')).toBe(true)

    classicState.permissionMode = 'default'
    const gate = fakeHost()
    const first = await cliGateClassic(gate, { tool: 'Bash', tool_use_id: 't1', command: PROD }, async () => ({}))
    expect(first).toMatchObject({ allow: true, updatedInput: { command: expect.stringContaining('--approve') } })
    // What the person answered, and when, travels to the model with the call.
    expect(first.additionalContext).toEqual([expect.stringMatching(/^Production deploy approved by the person in the Alis dialog at \d\d:\d\d UTC\./)])
    expect(approvedCalls.has('t1')).toBe(false)
    expect(approvalNotes.has('t1')).toBe(false)
    const second = await cliGateClassic(gate, { tool: 'Bash', tool_use_id: 't1', command: PROD }, async () => ({}))
    expect(second).toMatchObject({ ask: expect.any(String) })
  })

  test('Abort, a dismissed dialog, or any other answer refuses the call', async () => {
    forgetApprovals()
    let ran = 0
    const run = async () => ({ result: `ran ${++ran}` })
    for (const askAnswer of ['Abort', 'something typed under Other', new Error('dismissed')]) {
      const host = fakeHost({ answer: answerEnvs })
      host.askAnswer = askAnswer
      expect(await confirmDeploy(host, envelope(PROD), run)).toEqual({ deny: expect.stringMatching(/^Deploy aborted by the person in the alis confirmation dialog\. Refused at \d\d:\d\d UTC\. Do not retry/) })
      expect(ABORT_REASON).toContain('aborted by the person')
    }
    expect(ran).toBe(0)
    expect(approvedCalls.has('t1')).toBe(false)
  })

  test('the target comes from the workspace when the command omits it, and an unresolved environment is named', async () => {
    forgetApprovals()
    const host = fakeHost({ answer: answerEnvs })
    host.dir = '/r/alis.build/acme/build/sm/hello/v1'
    await confirmDeploy(host, envelope('alis deploy -e nope --json --confirm-production'), async () => ({ result: 'ran' }))
    // The workspace lookup may ask git first (a linked worktree maps back to its main checkout).
    expect(host.runs.find(run => run.argv[0] === 'alis')?.argv).toEqual(['alis', 'environment', 'list', 'acme.sm', '--json'])
    expect(host.asks[0]?.question).toBe("Deploy acme.sm.hello.v1 (latest build) to nope (not in the product's environment list, may be production)?")
  })

  test('a production build and deploy gets the named dialog, with its branch, commit and what ships', async () => {
    forgetApprovals()
    const host = fakeHost({ answer: answerGit({ head: 'agent/x', tip: TIP, onRemote: true, me: 'me@acme.test', log: LOG }) })
    host.askAnswer = 'Approve'
    expect(await confirmDeploy(host, envelope(BUILD), async () => ({ result: 'ran' }))).toEqual({ result: 'ran' })
    expect(host.asks[0]?.options).toEqual({ options: ASK_OPTIONS, header: 'Deploy' })
    expect(host.asks[0]?.question.split('\n')).toEqual([
      'Build and deploy acme.sm.hello.v1 (master @ 6a0705b75d) to Production?',
      '',
      'By others, among the last 20 commits of 6a0705b75d (some may already be live): 2',
      '  bbb2222 feat: a load balancer for the Microsoft tenant that has a v…',
      '  ccc3333 chore: pin',
    ])
    // Git runs in the command's own --cwd, by argv, each call bounded.
    const gits = host.runs.filter(run => run.argv[0] === 'git')
    expect(gits.every(run => run.argv[1] === '-C' && run.argv[2] === '/r/alis.build/acme/build/sm/hello/v1' && run.init?.timeoutMs === 2000)).toBe(true)
    expect(gits.some(run => run.argv.includes('fetch') || run.argv.includes('push'))).toBe(false)
    expect(approvedCalls.delete('t1')).toBe(true)
  })

  test('the dialog warns about a commit that is not pushed, a missing --commit, and a branch that is not on origin', async () => {
    const call = (command: string) => deployCallOf(command)!
    const notPushed = await shippingOf(fakeHost({ answer: answerGit({ head: 'master', tip: TIP, onRemote: false }) }), call(BUILD))
    expect(notPushed.notes).toEqual(['Check first: commit 6a0705b75d is not on origin/master (as of the last fetch).'])

    // No --commit: the stale-master race. The local commit is not on origin, so it would not ship.
    const noCommit = 'alis build acme.sm.hello.v1 --branch master --deploy -e prod1 --confirm-production'
    const stale = await shippingOf(fakeHost({ answer: answerGit({ head: 'master', tip: TIP, localHead: SHA, localPushed: false }) }), call(noCommit))
    expect(stale).toEqual({ branch: 'master', notes: [
      'No --commit: the CLI builds the latest pushed commit on master, which is 9988776655 as of the last fetch.',
      'Check first: the local commit 6a0705b75d is not on origin/master, so it will not ship. Push it first.',
    ] })
    const pushed = await shippingOf(fakeHost({ answer: answerGit({ head: 'master', tip: TIP, localHead: TIP }) }), call(noCommit))
    expect(pushed.notes).toHaveLength(1)

    // An agent worktree's branch was never pushed: there is nothing to build.
    const worktree = await shippingOf(fakeHost({ answer: answerGit({ head: 'agent/x', tip: null }) }), call('alis build acme.sm.hello.v1 --deploy -e prod1 --confirm-production'))
    expect(worktree).toEqual({ branch: 'agent/x', notes: ['Check first: agent/x is not on origin (as of the last fetch), so there is nothing pushed to build.'] })
    expect(buildLabelOf(call(noCommit), null)).toBe('(latest pushed commit on master)')
    expect(buildLabelOf({ branch: null, commit: 'abc1234' }, null)).toBe('(commit abc1234)')
  })

  test('git that fails, hangs or is missing adds nothing, and the dialog still asks', async () => {
    forgetApprovals()
    for (const answer of [() => new Error('ENOENT git'), (run: Run) => (run.argv[0] === 'git' ? { exitCode: 128, stdout: '', stderr: 'not a git repository' } : { exitCode: 0, stdout: ENVS, stderr: '' })]) {
      const host = fakeHost({ answer })
      host.askAnswer = 'Abort'
      await confirmDeploy(host, envelope(BUILD), async () => ({ result: 'ran' }))
      expect(host.asks[0]?.question.startsWith('Build and deploy acme.sm.hello.v1 (master @ 6a0705b75d) to ')).toBe(true)
      expect(host.asks[0]?.question).not.toContain('By others')
    }
    // Past the budget, no further git question is asked.
    let clock = 0
    const slow = fakeHost({ answer: answerGit({ head: 'master', tip: TIP, onRemote: true, me: 'me@acme.test', log: LOG }) })
    const before = slow.answer
    slow.answer = run => {
      clock += 3000
      return before(run)
    }
    const late = await shippingOf(slow, deployCallOf(BUILD)!, () => clock)
    expect(late.notes).toEqual([])
    expect(slow.runs.length).toBeLessThanOrEqual(2)
  })

  test('the person is told a confirmation is waiting, and again until they answer', async () => {
    forgetApprovals()
    const host = fakeHost({ answer: answerEnvs })
    host.askAnswer = 'Approve'
    await confirmDeploy(host, envelope(PROD), async () => ({ result: 'ran' }))
    expect(host.notifications).toEqual([{ title: 'Alis', text: 'Waiting for you: Deploy acme.sm.hello.v1 1.2.3 to Production?' }])
    expect(host.timers).toHaveLength(1)
    expect(host.timers[0]).toMatchObject({ ms: REMIND_MS, cancelled: true })
    approvedCalls.delete('t1')
  })

  test('an approval stands for a retry of the same target and environments for a while, and for nothing else', async () => {
    forgetApprovals()
    let clock = Date.UTC(2026, 11, 28, 20, 58)
    const now = () => clock
    const host = fakeHost({ answer: answerEnvs })
    host.askAnswer = 'Approve'
    const run = async () => ({ result: 'ran' })
    const call = (id: string, command: string) => confirmDeploy(host, { tool: 'Bash', tool_use_id: id, command }, run, now)

    await call('a1', PROD)
    expect(host.asks).toHaveLength(1)
    // The retry eleven minutes later, another version of the same service: not asked again, and the model is told why.
    clock += 11 * 60_000
    expect(await call('a2', 'alis deploy acme.sm.hello.v1 -e prod1 --version 1.2.4 --json --confirm-production')).toEqual({ result: 'ran' })
    expect(await call('a3', 'alis build acme.sm.hello.v1 --deploy -e prod1 --commit abc1234 --confirm-production')).toEqual({ result: 'ran' })
    expect(host.asks).toHaveLength(1)
    expect(approvalNotes.get('a2')).toBe('This production deploy of acme.sm.hello.v1 runs on the approval the person gave in the Alis dialog at 20:58 UTC for the same target and environments; they were not asked again.')
    expect(approvedCalls.has('a2') && approvedCalls.has('a3')).toBe(true)

    // Another service, one more environment, or an environment left to the CLI: asked.
    await call('b1', 'alis deploy acme.sm.other.v1 -e prod1 --confirm-production')
    await call('b2', 'alis deploy acme.sm.hello.v1 -e prod1 -e prod2 --confirm-production')
    await call('b3', 'alis deploy acme.sm.hello.v1 --confirm-production')
    expect(host.asks).toHaveLength(4)
    await call('b4', 'alis deploy acme.sm.hello.v1 --confirm-production')
    expect(host.asks).toHaveLength(5)

    // Past the window (from the approval, not from the retry): asked again.
    clock += REAPPROVAL_WINDOW_MS
    await call('c1', PROD)
    expect(host.asks).toHaveLength(6)

    // A refusal forgets the approval at once.
    host.askAnswer = 'Abort'
    clock += REAPPROVAL_WINDOW_MS
    expect(await call('d1', PROD)).toMatchObject({ deny: expect.any(String) })
    host.askAnswer = 'Approve'
    await call('d2', PROD)
    expect(host.asks).toHaveLength(8)

    expect(approvalKeyOf('a.b.c.v1', ['p', 'd', 'p'])).toBe(approvalKeyOf('a.b.c.v1', ['d', 'p']))
    expect(approvalKeyOf(null, ['p'])).toBe(null)
    expect(approvalKeyOf('a.b.c.v1', [])).toBe(null)
    for (const id of ['a1', 'a2', 'a3', 'b1', 'b2', 'b3', 'b4', 'c1', 'd2']) {
      approvedCalls.delete(id)
      approvalNotes.delete(id)
    }
    forgetApprovals()
  })
})
