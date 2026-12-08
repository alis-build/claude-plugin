import { describe, expect, test, tier } from 'claude-code/testing'

import { resetStatus, setStatus, statusText } from '../hooks/mod/status'
import { fakeHost } from './fixtures/fake-host'

tier('user')

describe('status', () => {
  test('the line shows the handoff status and clears when it is released', () => {
    resetStatus()
    const host = fakeHost()
    setStatus(host, 'handoff', 'handoff: session claimed')
    setStatus(host, 'handoff', undefined)
    expect(host.statuses).toEqual(['handoff: session claimed', undefined])
    expect(statusText()).toBe(undefined)
  })
})
