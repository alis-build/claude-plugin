import { describe, expect, test, tier } from 'claude-code/testing'

import { BARE_REASON, commandPath, decide, GUIDANCE, SECRET_REASON, STANDALONE_DENY } from '../hooks/mod/cli-gate'
import { alisCalls, shlexSplit } from '../hooks/mod/shell'

tier('user')

// The cases of tests/test_behavior.py PermissionTests and the two decide()
// cases of tests/test_handoff.py, one for one.
function decision(command: string, permissionMode = 'auto', sessionId = 'session-a', allowedSubcmds?: string) {
  return decide({
    toolName: 'Bash',
    permissionMode,
    sessionId,
    allowedSubcmds,
    toolInput: { command, timeout: 120000, run_in_background: true },
  })
}

describe('cli-gate', () => {
  test('the newer read commands are allowed like the older ones, plan mode included', () => {
    for (const mode of ['auto', 'default', 'plan']) {
      for (const cmd of ['alis presence --json', 'alis presence alis.os --json', 'alis context session --json', 'alis credits --json', 'alis catch-up --days 5 --json']) {
        expect(decision(cmd, mode)).toMatchObject({ matched: true, decision: 'allow' })
      }
    }
    // A sibling that writes stays out of plan mode.
    expect(decision('alis context push-session --json', 'plan')).not.toMatchObject({ decision: 'allow' })
  })

  // Mirrors TestArtifactReadsAndPrivateCreatesAreAllowed in the CLI's
  // pluginhooks package: the two tables answer alike.
  test('artifact reads and private creates run without a prompt; what others can open is still asked about', () => {
    for (const mode of ['auto', 'default', 'plan']) {
      for (const cmd of [
        'alis artifacts list --json', 'alis artifacts get a1 --json', 'alis artifacts check ./page --json', 'alis artifacts design --json',
        'alis artifacts versions get a1 v1 --json', 'alis artifacts versions list a1 --json', 'alis artifacts versions preview a1 v1 --json',
        'alis artifacts shares list a1 --json', 'alis artifacts shares get a1 s1 --json', 'alis artifacts pdf status a1 v1 --json',
      ]) {
        expect(decision(cmd, mode)).toMatchObject({ matched: true, decision: 'allow' })
      }
    }
    for (const cmd of ['alis artifacts create ./page --title Review --json', 'alis artifacts create ./page --no-brand --json', 'alis artifacts versions upload a1 ./page --json']) {
      expect(decision(cmd, 'default')).toMatchObject({ matched: true, decision: 'allow' })
      expect(decide({ toolName: 'Bash', permissionMode: 'default', sessionId: 'session-a', automationTier: 'manual', toolInput: { command: cmd } })).toMatchObject({ decision: 'ask' })
      expect(decision(cmd, 'plan')).toMatchObject({ decision: 'deny' })
    }
    for (const cmd of [
      'alis artifacts create ./page --title Review --publish --json', 'alis artifacts create ./page --publish=false --json',
      'alis artifacts versions upload a1 ./page --publish --json', 'alis artifacts publish a1 --share --json', 'alis artifacts unpublish a1 --json',
      'alis artifacts shares create a1 --json', 'alis artifacts shares revoke a1 s1 --etag e --json', 'alis artifacts delete a1 --etag e --json',
      'alis artifacts update a1 --etag e --brand none --json', 'alis artifacts select a1 --version v1 --etag e --json', 'alis artifacts pdf generate a1 v1 --json',
    ]) {
      expect(decision(cmd, 'default')).not.toMatchObject({ decision: 'allow' })
    }
    // A private create that carries its own approval is still asked about.
    expect(decision('alis artifacts create ./page --yes --json', 'default')).toMatchObject({ decision: 'ask' })
  })

  test('guarded actions ask in every execution mode', () => {
    for (const mode of ['auto', 'default', 'acceptEdits', 'bypassPermissions', 'dontAsk']) {
      for (const cmd of [
        'alis deploy example.app.api.v1 --confirm-production --json',
        'alis blocks uninstall blocks/example --json',
        'alis --json blocks uninstall blocks/example --yes',
        'alis block --json uninstall blocks/example',
        "alis --cwd '/tmp/work space' --json blocks uninstall blocks/example",
        'alis deploy example.app.api.v1 --approve=true',
      ]) {
        const result = decision(cmd, mode)
        expect(result).toMatchObject({ matched: true, decision: 'ask' })
        if (!result.matched) throw new Error('unreachable')
        const argv = shlexSplit(result.updatedInput?.['command'] as string)
        expect(argv.includes('--confirm-production')).toBe(shlexSplit(cmd).includes('--confirm-production'))
        expect(argv.includes('--approve') || argv.includes('--approve=true') || argv.includes('--yes')).toBe(true)
      }
    }
  })

  test('revealing or writing environment values asks; listing the masked names is a read', () => {
    for (const cmd of [
      'alis environment variables alis.os --reveal -e production --json',
      'alis env vars alis.os --name KEY --reveal',
      'alis environment refresh alis.os',
      'alis environment refresh alis.os --output .env',
      'alis environment refresh alis.os --reveal',
    ]) {
      const result = decision(cmd)
      expect(result).toMatchObject({ matched: true, decision: 'ask', reason: SECRET_REASON })
      if (!result.matched) throw new Error('unreachable')
      const argv = shlexSplit(result.updatedInput?.['command'] as string)
      expect(argv.includes('--approve')).toBe(true)
      expect(argv.includes('--confirm-production')).toBe(false)
    }
    expect(decision('alis environment variables alis.os --reveal', 'plan')).toMatchObject({ decision: 'deny' })
    expect(decision('alis environment list alis.os --json')).toMatchObject({ decision: 'allow' })
    // `variables` masks every value unless --reveal: names only, plan mode included.
    for (const mode of ['auto', 'default', 'plan']) {
      for (const cmd of ['alis environment variables alis.os --json', 'alis env vars alis.os', 'alis env vars alis.os -e prod --name KEY']) {
        expect(decision(cmd, mode)).toMatchObject({ matched: true, decision: 'allow' })
      }
    }
  })

  // Mirrors the CLI's shellscan_test.go: the two scans answer alike.
  test('alisCalls finds invocations, however wrapped, and never a mention', () => {
    const cases: [string, string[][]][] = [
      ['grep -n "alis preview" README.md', []],
      ['grep -rn "alis run\\|alis preview" cli/v1/docs', []],
      ["cat >> preview.go <<'EOF'\n// alis preview report.html\nEOF", []],
      ['cat <<-EOF\n\talis deploy x --confirm-production\n\tEOF\nls', []],
      ['grep -c "alis build" README.md && git log --oneline -3', []],
      ['echo alis build', []],
      ["echo 'alis deploy x' # alis deploy y", []],
      ['git commit -m "fix: alis build" > /tmp/alis', []],
      ['sudo grep alis file', []],
      ['alis build', [['alis', 'build']]],
      ['cd /tmp && alis build x 2>&1 | tail -5', [['alis', 'build', 'x']]],
      ['A=1 B=2 alis deploy x', [['alis', 'deploy', 'x']]],
      ['env A=1 alis deploy x', [['alis', 'deploy', 'x']]],
      ['command alis deploy x', [['alis', 'deploy', 'x']]],
      ['timeout 30 /usr/local/bin/alis deploy x', [['alis', 'deploy', 'x']]],
      ['echo "$(alis whoami --json)"', [['alis', 'whoami', '--json']]],
      ['echo `alis whoami`', [['alis', 'whoami']]],
      ["bash -lc 'cd x && alis deploy y --confirm-production'", [['alis', 'deploy', 'y', '--confirm-production']]],
      ['echo x | xargs -I {} alis ask {}', [['alis', 'ask', '{}']]],
      ["ls\nalis docs; alis build 'a b'", [['alis', 'docs'], ['alis', 'build', 'a b']]],
      ['cat <<EOF\ntext\nEOF\nalis build', [['alis', 'build']]],
      ['if true; then alis build; fi', [['alis', 'build']]],
      ['(alis build) &> /tmp/out', [['alis', 'build']]],
    ]
    for (const [command, want] of cases) expect([command, alisCalls(command)]).toEqual([command, want])
  })

  test('the reminder is for real calls only: not for a mention, and not for help or docs', () => {
    // The three commands one session was reminded about, none of which ran alis.
    for (const cmd of [
      'grep -n "alis run\\|alis preview" cli/v1/tui/README.md',
      "cat >> preview.go <<'EOF'\n\tLong: `alis preview report.html`,\nEOF",
      'grep -n "alis build" README.md',
    ]) {
      expect(decision(cmd)).toEqual({ matched: false })
    }
    for (const cmd of ['git log --oneline -3 && alis build --help', 'alis docs output | head -40', 'alis --help | head']) {
      expect(decision(cmd)).toEqual({ matched: true })
    }
    expect(decision('VAR=1 alis build x --json')).toEqual({ matched: true, additionalContext: GUIDANCE })
  })

  test('a guarded command wrapped in other shell syntax is refused, in every mode', () => {
    for (const cmd of [
      'cd /x && alis deploy a.b.c.v1 -e prod --confirm-production --json',
      'alis build a.b.c.v1 --deploy -e prod --confirm-production 2>&1 | tail',
      'ALIS_X=1 alis deploy a.b.c.v1 --confirm-production',
      'command alis environment variables a.b --reveal',
      '/usr/local/bin/alis blocks uninstall blocks/x',
      'echo "$(alis environment destroy dev)"',
      "bash -c 'alis environment unset dev KEY'",
      'cd /x && alis environment refresh a.b --output .env',
      'cd /x && alis build a.b.c.v1 --approve',
    ]) {
      for (const mode of ['auto', 'default', 'plan', 'bypassPermissions']) {
        expect([cmd, decision(cmd, mode)]).toEqual([cmd, { matched: true, decision: 'deny', reason: STANDALONE_DENY }])
      }
    }
    expect(STANDALONE_DENY).toContain('one standalone alis command')
    // A wrapped plan, a wrapped read of names and wrapped help are not guarded.
    for (const cmd of ['cd /x && alis deploy a.b.c.v1 -e prod --plan-only --confirm-production', 'cd /x && alis environment variables a.b --json', 'cd /x && alis environment destroy --help']) {
      expect(decision(cmd)).not.toMatchObject({ decision: expect.any(String) })
    }
  })

  test('the reads the plugin recommends are allowed, plan mode included; their writing siblings are not', () => {
    for (const mode of ['auto', 'default', 'plan']) {
      for (const cmd of [
        'alis preview --json', 'alis preview a.b.c.v1 --port 5173 --json', 'alis preview --url http://localhost:5173/x.html --json',
        'alis skills preview deploy-notes --json', 'alis friction list cli/build --json', 'alis brief --days 5 --json',
        'alis org setup check new-id --json', 'alis org setup view setups/1 --json', 'alis org setup wait setups/1 --json', 'alis org setup list --json',
      ]) {
        expect([cmd, mode, decision(cmd, mode)]).toMatchObject([cmd, mode, { matched: true, decision: 'allow' }])
      }
    }
    // An HTML file or --static serves a page; a report or a publish writes.
    for (const cmd of ['alis preview report.html --json', 'alis preview --static ./site', 'alis friction report cli/build x', 'alis skills publish x', 'alis org setup create --json']) {
      expect(decision(cmd, 'default')).not.toMatchObject({ decision: 'allow' })
      expect(decision(cmd, 'plan')).toMatchObject({ decision: 'deny' })
    }
  })

  test('a plan confirms nothing: --plan-only with --confirm-production runs like any deploy, and without it still asks', () => {
    for (const cmd of ['alis deploy a.b.c.v1 -e prod --plan-only --confirm-production --json', 'alis build a.b.c.v1 --deploy -e prod --plan-only --confirm-production --json']) {
      const result = decision(cmd)
      expect(result).toMatchObject({ matched: true, decision: 'allow' })
      if (!result.matched) throw new Error('unreachable')
      expect(result.updatedInput?.['command']).not.toContain('--approve')
      expect(decision(cmd, 'plan')).toMatchObject({ decision: 'deny' })
    }
    expect(decision('alis build a.b.c.v1 --deploy -e prod --confirm-production --json')).toMatchObject({ decision: 'ask' })
    expect(decision('alis deploy a.b.c.v1 -e prod --plan-only --approve')).toMatchObject({ decision: 'ask' })
  })

  test('Ideate reads and compatibility names stay read-only', () => {
    for (const command of [
      "alis ideate artifacts read artifact --project project --path README.md --start-line 2 --end-line 8 --version 3 --json",
      "alis --cwd /tmp/work --json ideate artifacts read artifact --project project",
      "alis ideate artifacts list project --json",
      "alis ideate artifacts get artifact --json",
      "alis ideate output-artifact artifact --project project --json",
      "alis ideate output-artifacts project --json",
      "alis ideate sessions project --json",
      "alis ideate session session --json"
]) {
      for (const mode of ['auto', 'plan', 'default']) {
        const result = decision(command, mode)
        expect(result).toMatchObject({ decision: 'allow' })
        if (!result.matched) throw new Error('unreachable')
        expect(shlexSplit(result.updatedInput?.['command'] as string)).toEqual([...shlexSplit(command), '--session-id', 'session-a'])
      }
    }
  })

  test('artifact mutations and hidden release keep their approval path', () => {
    for (const command of [
      "alis ideate artifacts configure artifact --json",
      "alis ideate artifacts regenerate artifact --json",
      "alis ideate artifacts migrate artifact --json",
      "alis ideate artifacts future-mutation artifact --json",
      "alis release example.app.api.v1 --json"
]) {
      expect(decision(command)).not.toHaveProperty('decision')
      expect(decision(command, 'plan')).toMatchObject({ decision: 'deny' })
    }
    for (const mode of ['auto', 'default', 'acceptEdits', 'bypassPermissions', 'dontAsk']) {
      const result = decision("alis release example.app.api.v1 --confirm-production --json", mode)
      expect(result).toMatchObject({ decision: 'ask' })
      if (!result.matched) throw new Error('unreachable')
      expect(shlexSplit(result.updatedInput?.['command'] as string).includes('--confirm-production')).toBe(true)
    }
    expect(decision("alis release example.app.api.v1 --confirm-production --json", 'plan')).toMatchObject({ decision: 'deny' })
  })

  test('plan never auto-allows mutations', () => {
    expect(decision('alis build example.app.api.v1 --json', 'plan')).toMatchObject({ decision: 'deny' })
    expect(decision('alis operations describe operations/a --json', 'plan')).toMatchObject({ decision: 'allow' })
  })

  test('unsafe shell shapes are not rewritten or allowed', () => {
    for (const command of [
      'alis build && touch /tmp/sentinel',
      'cd /tmp && alis build',
      'alis build 2>&1 | head',
      'alis ask "$(touch /tmp/sentinel)"',
      'alis build\nwhoami',
      'alis run *',
      'alis build; echo done',
    ]) {
      const result = decision(command)
      expect(result).toEqual({ matched: true, additionalContext: GUIDANCE })
      expect(GUIDANCE).toContain('--cwd')
    }
  })

  test('identity is local to each call and preserves arguments', () => {
    const command = "alis --cwd '/tmp/work space' ask 'literal | text and $value' --json"
    for (const session of ['session-a', 'session-b']) {
      const result = decision(command, 'auto', session)
      expect(result).toMatchObject({ decision: 'allow' })
      if (!result.matched) throw new Error('unreachable')
      const updated = result.updatedInput as Record<string, unknown>
      expect(shlexSplit(updated['command'] as string)).toEqual([...shlexSplit(command), '--session-id', session])
      expect(updated['timeout']).toBe(120000)
      expect(updated['run_in_background']).toBe(true)
    }
  })

  test('allowlist and unknown commands do not grant', () => {
    expect(decision('alis build example.app.api.v1 --json', 'auto', 'a', 'context doctor')).toEqual({ matched: false })
    expect(decision('alis --json blocks uninstall blocks/example --yes', 'auto', 'a', 'context doctor')).toMatchObject({ decision: 'ask' })
    for (const cmd of ['alis run', 'alis specialist send-message --to person@example.test', 'alis future-mutation']) {
      const result = decision(cmd)
      expect(result.matched).toBe(true)
      expect(result).not.toHaveProperty('decision')
    }
  })

  test('lines that are not an alis command are unmatched', () => {
    expect(decision('echo hello')).toEqual({ matched: false })
    expect(decide({ toolName: 'Read', toolInput: { command: 'alis docs' } })).toEqual({ matched: false })
    expect(decide({ toolInput: 'alis docs' })).toEqual({ matched: false })
    expect(decide({ toolInput: { command: 42 } })).toEqual({ matched: false })
  })

  test('an alis line with only flags is matched but undecided, unless it asks for help or the version', () => {
    expect(decision('alis --json')).toEqual({ matched: true })
    for (const command of ['alis --help', 'alis -h', 'alis -v', 'alis --version']) {
      expect(decision(command)).toEqual({ matched: true, decision: 'allow', reason: BARE_REASON })
    }
  })

  test('help on a guarded verb is read-only, but a help token taken as a flag value is not help', () => {
    for (const command of ['alis environment variables alis.os --help', 'alis blocks uninstall blocks/example -h', 'alis deploy x --confirm-production --help']) {
      expect(decision(command, 'plan')).toMatchObject({ decision: 'allow' })
    }
    expect(decision('alis environment set dev --name --help')).not.toHaveProperty('decision')
    expect(decision('alis blocks uninstall --name -h')).toMatchObject({ decision: 'ask' })
  })

  test('read commands are allowed in plan but execution and the internal protocol are not', () => {
    for (const command of ['alis workstation handoff targets --json', 'alis workstation handoff status abc --json']) {
      expect(decision(command, 'plan')).toMatchObject({ decision: 'allow' })
    }
    for (const suffix of ['--session abc', 'open abc', 'cancel abc', '_agent', '_hook']) {
      expect(decision('alis workstation handoff ' + suffix, 'plan')).toMatchObject({ decision: 'deny' })
    }
  })

  test('handoff does not get a blanket process-execution allow', () => {
    const result = decision('alis workstation handoff --session abc --to alis-acme-1234567890', 'default')
    expect(result.matched).toBe(true)
    expect(result).not.toHaveProperty('decision')
  })

  test('session id is only inserted when valid and absent', () => {
    expect(decision('alis whoami --json', 'auto', 'bad id!')).toEqual({ matched: true, decision: 'allow', reason: expect.any(String) })
    const kept = decision('alis whoami --session-id keep --json')
    expect(kept).not.toHaveProperty('updatedInput')
    const dashed = decision('alis ask -- --session-id looks-like-a-flag')
    if (!dashed.matched) throw new Error('unreachable')
    expect(dashed.updatedInput?.['command']).toBe('alis ask --session-id session-a -- --session-id looks-like-a-flag')
  })

  test('commandPath skips global flags and resolves aliases', () => {
    expect(commandPath(['alis', '--cwd', '/x', '--json', 'env', 'list'])).toEqual(['environment', 'list'])
    expect(commandPath(['alis', '--reveal', 'env', 'vars'])).toEqual(['environment', 'vars'])
    expect(commandPath(['alis', '--cwd=/x', 'ops', 'wait', 'op/1'])).toEqual(['operations', 'wait'])
    expect(commandPath(['alis', '--', 'docs'])).toEqual([])
    expect(commandPath(['alis', 'workstation', 'handoff', 'status'], 3)).toEqual(['workstation', 'handoff', 'status'])
  })
})
