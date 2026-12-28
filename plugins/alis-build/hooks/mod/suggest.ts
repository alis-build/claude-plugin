// Only explicit opt-in permits prompt forwarding for Skill store ranking.
// Keep the local wake phrases in sync with suggest-skills.sh.
import type { PromptSubmitInput, PromptSubmitResult } from 'claude-code'

import { classicState } from './classic'
import { parseHookEnvelope } from './classic-result'
import type { Host } from './host'

// The hook may run for 6 s, and the CLI is told so. With that much time the
// Skill store may put its best-ranked skills to a judge instead of its score
// bar: about 1.3 s at the median, up to about 3.5 s, on top of the CLI's own
// start. It does so for a planning prompt (alis 1.195.13 or later) and, as an
// experiment, for the sessions in its judge group (alis 1.198.1 or later).
// Every other prompt is still answered by the bar in a fraction of a second,
// and an older CLI ignores the field and keeps its short budget.
const CLI_TIMEOUT_MS = 6_000
const AMBIENT_NOTE = /^Possibly relevant Alis skills?:/

export async function suggestSkills(
  host: Host,
  e: PromptSubmitInput,
  next: (e: PromptSubmitInput) => Promise<PromptSubmitResult>,
): Promise<PromptSubmitResult> {
  try {
    // A helper session the alis CLI starts for itself gets no hint, and its prompt goes nowhere.
    if (await host.isHelper()) return next(e)
    const mode = await host.suggestAlways()
    if (mode !== '1') {
      if (mode) return next(e)
      const route = /^\s*(capture|save|record) this as a skill\b/i.test(e.text)
        ? 'capture'
        : /^\s*alis[,:]/i.test(e.text) ? 'discover' : undefined
      if (!route) return next(e)
      const hint = `Use the alis:${route} skill for this request.`
      return next({ ...e, context: [...(e.context ?? []), hint] })
    }
    const root = await host.root().catch(() => '')
    const timeoutMs = CLI_TIMEOUT_MS
    const payload = {
      hook_event_name: 'UserPromptSubmit',
      session_id: await host.sessionId().catch(() => ''),
      cwd: await host.cwd().catch(() => root),
      permission_mode: classicState.permissionMode ?? '',
      prompt: e.text,
      // The CLI waits for the judge only when told the hook has the time.
      alis_hook_timeout_ms: timeoutMs,
    }
    const run = await host.run(['alis', 'skills', 'suggest', '--hook'], { stdin: JSON.stringify(payload), timeoutMs })
    if (run.exitCode !== 0) return next(e)
    const text = parseHookEnvelope(run.stdout).additionalContext?.[0]
    if (!text || AMBIENT_NOTE.test(text.trim())) return next(e)
    return next({ ...e, context: [...(e.context ?? []), text] })
  } catch (error) {
    host.debug(`suggest: skipped: ${String(error)}`)
    return next(e)
  }
}
