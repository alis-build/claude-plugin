// Wires the pure gate onto classic.PreToolUse for Bash. That event's `e` is
// the tool-call envelope (the Bash arguments plus `tool` and `tool_use_id`),
// and its result shape is decide()'s one to one, so the port sits here
// rather than on tool.call/tool.check. The permission mode is not on the
// envelope: it comes from what the other classic events reported last
// (classicState), and the session id from the engine.
import type { PreToolUseResult } from 'claude-code'

import { decide } from './cli-gate'
import { classicState } from './classic'
import { mergeClassic, toPreToolUseResult } from './classic-result'
import { approvalNotes, approvedCalls, nativeQuestions } from './deploy-dialog'
import { acceptsClientCall, clientPluginOf, observe } from './health'
import type { Host } from './host'
import { automationTierOf } from './tier'

export const HEALTH_FILE = 'claude-plugin-health.json'

export async function cliGateClassic<E extends object>(
  host: Host,
  e: E,
  next: (e: E) => Promise<PreToolUseResult>,
): Promise<PreToolUseResult> {
  const { tool, tool_use_id, ...toolInput } = e as Record<string, unknown>
  const permissionMode = classicState.permissionMode
  const decision = decide({
    toolName: tool,
    toolInput,
    permissionMode,
    sessionId: await host.sessionId().catch(() => undefined),
    allowedSubcmds: await host.allowedSubcmds(),
    clientPlugin: await clientPluginOf(host),
    ...(typeof tool_use_id === 'string' && (await acceptsClientCall(host)) ? { clientCall: tool_use_id } : {}),
    automationTier: await automationTierOf(host),
  })
  // The person already confirmed this exact call in the alis dialog (a
  // guarded command, or a production deploy): that stands in for the native
  // prompt, once. The --approve rewrite still lands.
  if (decision.matched && decision.decision === 'ask' && typeof tool_use_id === 'string' && approvedCalls.delete(tool_use_id)) {
    decision.decision = 'allow'
    decision.reason = 'Confirmed by the person in the alis confirmation dialog.'
    // What they answered and when, for the model's record of this call.
    const note = approvalNotes.get(tool_use_id)
    if (note) decision.additionalContext = decision.additionalContext ? `${decision.additionalContext}\n${note}` : note
  }
  // No dialog drew for this production deploy: the native prompt asks with
  // the question the dialog would have asked.
  const question = typeof tool_use_id === 'string' ? nativeQuestions.get(tool_use_id) : undefined
  if (question && decision.matched && decision.decision === 'ask') decision.reason = question
  if (typeof tool_use_id === 'string') {
    approvalNotes.delete(tool_use_id)
    nativeQuestions.delete(tool_use_id)
  }
  if (decision.matched) {
    await observe(host, HEALTH_FILE, {
      permissionMode: permissionMode ?? 'unknown',
      approvalSource: 'native-confirmation-and-cli-tier',
    })
  }
  const below = await next(e)
  return decision.matched ? mergeClassic(below, toPreToolUseResult(decision)) : below
}
