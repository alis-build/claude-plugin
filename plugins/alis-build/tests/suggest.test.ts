import { describe, expect, test, tier } from 'claude-code/testing'

import { classicState } from '../hooks/mod/classic'
import { suggestSkills } from '../hooks/mod/suggest'
import { fakeHost } from './fixtures/fake-host'

tier('user')

const envelope = (context: string) =>
  JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context } })
const prompt = (text: string) => ({ text, wait: false, origin: { kind: 'composer' as const } })
const passthrough = async (e: { text: string; context?: readonly string[] }) => ({ text: e.text, context: e.context })

const WAKE_HINT = 'The user addressed alis by name. Invoke the alis:discover skill now.'

describe('suggest', () => {
  test('default wake hints stay local and 0/off suppress them even in plan mode', async () => {
    const before = classicState.permissionMode
    try {
      for (const mode of ['default', 'plan'] as const) {
        classicState.permissionMode = mode
        const host = fakeHost()
        const text = 'Alis, help me'
        expect(await suggestSkills(host, prompt(text), passthrough)).toEqual({ text, context: ['Use the alis:discover skill for this request.'] })
        const capture = 'capture this as a skill'
        expect(await suggestSkills(host, prompt(capture), passthrough)).toEqual({ text: capture, context: ['Use the alis:capture skill for this request.'] })
        await suggestSkills(host, prompt('add an endpoint'), passthrough)
        for (const setting of ['0', 'off', 'unexpected']) {
          host.env['ALIS_SUGGEST_ALWAYS'] = setting
          expect(await suggestSkills(host, prompt(text), passthrough)).toEqual({ text, context: undefined })
        }
        expect(host.runs).toHaveLength(0)
      }
    } finally {
      classicState.permissionMode = before
    }
  })

  test('the CLI gets a classic-shaped payload and a wake hint is attached', async () => {
    classicState.permissionMode = 'plan'
    const host = fakeHost({ answer: () => ({ exitCode: 0, stdout: envelope(WAKE_HINT), stderr: 'progress' }) })
    host.env['ALIS_SUGGEST_ALWAYS'] = '1'
    host.dir = '/Users/me/alis.build/acme/build/sm/hello/v1'
    const result = await suggestSkills(host, { ...prompt('alis, deploy it'), context: ['earlier'] }, passthrough)
    expect(result).toEqual({ text: 'alis, deploy it', context: ['earlier', WAKE_HINT] })
    expect(host.runs[0]?.argv).toEqual(['alis', 'skills', 'suggest', '--hook'])
    // The CLI may wait for the Skill store's judge.
    expect(host.runs[0]?.init?.timeoutMs).toBe(6000)
    expect(JSON.parse(host.runs[0]?.init?.stdin ?? '')).toEqual({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'session-a',
      cwd: host.dir,
      permission_mode: 'plan',
      prompt: 'alis, deploy it',
      alis_hook_timeout_ms: 6000,
    })
  })

  test('an ambient suggestion never reaches the model', async () => {
    // Ticket 0c78cf3e: the desktop app's scratch-workspace reminder (an alis.build
    // path, "the app") scored build-your-first-ios-app on a SendGrid question.
    const notes = [
      'Possibly relevant Alis skill: build-your-first-ios-app — Guide builders through native iPhone and iPad apps.\nLoad with `alis skills load <id>` if relevant; otherwise ignore this note.',
      'Possibly relevant Alis skills:\n  a — A.\n  b — B.\nLoad with `alis skills load <id>` if relevant; otherwise ignore this note.',
    ]
    for (const note of notes) {
      const host = fakeHost({ answer: () => ({ exitCode: 0, stdout: envelope(note), stderr: '' }) })
      host.env['ALIS_SUGGEST_ALWAYS'] = '1'
      host.dir = '/Users/me/alis.build/acme/build/sm/hello/v1'
      const text = 'how are sendgrid templates managed across alis.os?'
      expect(await suggestSkills(host, prompt(text), passthrough)).toEqual({ text, context: undefined })
      expect(host.runs).toHaveLength(1)
      expect(host.toasts).toEqual([])
    }
  })

  test('a Skill store match is attached, in plan mode or not, and a local guess never is', async () => {
    const ranked =
      'Skill store match for this request — Alis skill: block-forgejocodereviewer — Adds an AI reviewer to pull requests.\nLoad with `alis skills load <id>` if relevant; otherwise ignore this note.'
    const guessed = 'Possibly relevant Alis skill: build-your-first-ios-app — Guide builders.\nLoad with `alis skills load <id>` if relevant; otherwise ignore this note.'
    const text = 'put an AI reviewer on our pull requests'
    const before = classicState.permissionMode
    try {
      classicState.permissionMode = 'plan'
      let host = fakeHost({ answer: () => ({ exitCode: 0, stdout: envelope(ranked), stderr: '' }) })
      host.env['ALIS_SUGGEST_ALWAYS'] = '1'
      expect(await suggestSkills(host, prompt(text), passthrough)).toEqual({ text, context: [ranked] })
      expect(host.runs).toHaveLength(1)
      // A local guess is still dropped, in plan mode too.
      host = fakeHost({ answer: () => ({ exitCode: 0, stdout: envelope(guessed), stderr: '' }) })
      host.env['ALIS_SUGGEST_ALWAYS'] = '1'
      expect(await suggestSkills(host, prompt(text), passthrough)).toEqual({ text, context: undefined })
      // Outside plan mode the same prompt is asked about too.
      classicState.permissionMode = 'default'
      host = fakeHost({ answer: () => ({ exitCode: 0, stdout: envelope(ranked), stderr: '' }) })
      host.env['ALIS_SUGGEST_ALWAYS'] = '1'
      expect(await suggestSkills(host, prompt(text), passthrough)).toEqual({ text, context: [ranked] })
      expect(host.runs).toHaveLength(1)
    } finally {
      classicState.permissionMode = before
    }
  })

  test('a helper session of the alis CLI gets no hint and its prompt goes nowhere', async () => {
    for (const mode of [undefined, '1']) {
      const host = fakeHost({ env: { HOME: '/h', ALIS_HELPER: '1', ...(mode ? { ALIS_SUGGEST_ALWAYS: mode } : {}) } })
      let seen: unknown
      await suggestSkills(host, { text: 'alis, deploy this' } as never, async e => ((seen = e), {}))
      expect(seen).toEqual({ text: 'alis, deploy this' })
      expect(host.runs).toEqual([])
    }
  })

  test('an empty answer, a failing CLI or a missing CLI leave the prompt untouched', async () => {
    const cases = [
      () => ({ exitCode: 0, stdout: '', stderr: '' }),
      () => ({ exitCode: 1, stdout: envelope('ignored'), stderr: 'old alis' }),
      () => new Error('spawn alis ENOENT'),
      () => ({ exitCode: 0, stdout: 'not json', stderr: '' }),
    ]
    for (const answer of cases) {
      const host = fakeHost({ answer })
      host.env['ALIS_SUGGEST_ALWAYS'] = '1'
      host.dir = '/x/alis.build/acme/build/a/v1'
      expect(await suggestSkills(host, prompt('alis, ship it'), passthrough)).toEqual({ text: 'alis, ship it', context: undefined })
    }
  })
})
