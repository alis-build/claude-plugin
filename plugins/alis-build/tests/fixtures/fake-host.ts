import type { AskOptions, FsEntry, FsStat, PaneOpenArgs, ProcessRunInit, ProcessRunResult, ProcessSpawnChunk, ProcessSpawnResult, RenderSurface } from 'claude-code'

import type { Host } from '../../hooks/mod/host'

export type Run = { argv: readonly string[]; init?: ProcessRunInit }
export type Written = { path: string; text: string }
// Fixtures spell only the fields a test is about; the rest default below.
export type Answer = Pick<ProcessRunResult, 'exitCode' | 'stdout' | 'stderr'> & Partial<ProcessRunResult>
export type Entry = Pick<FsEntry, 'name' | 'kind' | 'size'> & Partial<FsEntry>
export type Stat = Pick<FsStat, 'kind' | 'size'> & Partial<FsStat>

/** A child `spawn` started: the test writes its output and ends it; `returned` says the hook ended it. */
export type FakeStream = {
  argv: readonly string[]
  write: (stream: ProcessSpawnChunk['stream'], text: string) => void
  exit: (code?: number) => void
  returned: boolean
}

function fakeStream(argv: readonly string[], startError: Error | undefined): { child: FakeStream; stream: AsyncGenerator<ProcessSpawnChunk, ProcessSpawnResult> } {
  const queue: ProcessSpawnChunk[] = []
  let exited: ProcessSpawnResult | null = null
  let wake: (() => void) | null = null
  const child: FakeStream = {
    argv,
    write: (stream, text) => {
      queue.push({ stream, text })
      wake?.()
    },
    exit: (code = 0) => {
      exited = { code, signal: null }
      wake?.()
    },
    returned: false,
  }
  async function* run(): AsyncGenerator<ProcessSpawnChunk, ProcessSpawnResult> {
    if (startError) throw startError
    for (;;) {
      const chunk = queue.shift()
      if (chunk) {
        yield chunk
        continue
      }
      if (exited) return exited
      await new Promise<void>(resolve => (wake = resolve))
      wake = null
    }
  }
  const inner = run()
  const stream: AsyncGenerator<ProcessSpawnChunk, ProcessSpawnResult> = {
    next: (...args) => inner.next(...args),
    throw: error => inner.throw(error),
    return: value => {
      child.returned = true
      // A pending pull is woken so the loop sees the end.
      exited ??= { code: null, signal: 'SIGTERM' }
      wake?.()
      return inner.return(value)
    },
    [Symbol.asyncIterator]() {
      return this
    },
  }
  return { child, stream }
}

/** A Host answering from memory and recording what the hooks did to it. */
export type FakeHost = Host & {
  env: Record<string, string>
  session: string
  dir: string
  /** What `surface` answers. */
  drawn: RenderSurface | null
  /** What `ask` answers, or throws when given an Error. */
  askAnswer: string | Error
  asks: { question: string; options: AskOptions }[]
  /** Paths `exists` answers true for. */
  present: Set<string>
  /** What `list` answers per directory. */
  entries: Record<string, Entry[]>
  /** What `stat` answers per path; a missing path rejects. */
  stats: Record<string, Stat>
  /** What `readFile` answers per path; a missing path rejects. */
  files: Record<string, string>
  statuses: (string | undefined)[]
  toasts: string[]
  notifications: { text: string; title: string }[]
  invalidations: number
  saves: number
  panes: { opened: PaneOpenArgs[]; closed: string[] }
  prompts: string[]
  /** Texts `fillPrompt` left in the box. */
  fills: string[]
  /** What `storeGet` answers and `storeSet` writes. */
  store: Record<string, unknown>
  /** Timers `every` registered, with their cancel state; call `fn` to tick. */
  timers: { ms: number; fn: () => void; cancelled: boolean }[]
  runs: Run[]
  writes: Written[]
  logs: string[]
  /** What `run` answers, or throws when given an Error. */
  answer: (run: Run) => Answer | Error
  /** When set, `writeFile` throws it. */
  writeError?: Error
  /** Children `spawn` started, in order. */
  spawns: FakeStream[]
  /** When set, a spawned child fails to start with it. */
  spawnError?: Error
}

export function fakeHost(overrides: Partial<Pick<FakeHost, 'env' | 'session' | 'answer' | 'writeError'>> & { present?: string[] } = {}): FakeHost {
  const host: FakeHost = {
    env: overrides.env ?? { HOME: '/h', CLAUDE_PLUGIN_ROOT: '/p' },
    session: overrides.session ?? 'session-a',
    dir: '/w',
    drawn: 'terminal',
    askAnswer: 'Abort',
    asks: [],
    present: new Set(overrides.present ?? []),
    entries: {},
    stats: {},
    files: {},
    statuses: [],
    toasts: [],
    notifications: [],
    invalidations: 0,
    saves: 0,
    panes: { opened: [], closed: [] },
    prompts: [],
    fills: [],
    store: {},
    timers: [],
    runs: [],
    writes: [],
    logs: [],
    answer: overrides.answer ?? (() => ({ exitCode: 0, stdout: '', stderr: '' })),
    writeError: overrides.writeError,
    spawns: [],
    home: async () => host.env['HOME'],
    pluginRoot: async () => host.env['CLAUDE_PLUGIN_ROOT'],
    allowedSubcmds: async () => host.env['ALIS_ALLOWED_SUBCMDS'],
    sessionId: async () => host.session,
    cwd: async () => host.dir,
    root: async () => host.dir,
    surface: async () => host.drawn,
    ask: async (question, options) => {
      host.asks.push({ question, options })
      if (host.askAnswer instanceof Error) throw host.askAnswer
      return host.askAnswer
    },
    suggestAlways: async () => host.env['ALIS_SUGGEST_ALWAYS'],
    primerMode: async () => host.env['ALIS_PRIMER'],
    isHelper: async () => host.env['ALIS_HELPER'] === '1',
    handoffEnv: async () => ({ id: host.env['ALIS_HANDOFF_ID'], everyEvent: host.env['ALIS_HANDOFF_EVERY_EVENT'] }),
    terminalEnv: async () => ({ termProgram: host.env['TERM_PROGRAM'], term: host.env['TERM'], kittyWindow: host.env['KITTY_WINDOW_ID'], tmux: host.env['TMUX'] }),
    readFile: async path => {
      const text = host.files[path]
      if (text === undefined) throw new Error(`ENOENT ${path}`)
      return text
    },
    exists: async path => host.present.has(path) || path in host.entries || path in host.files,
    list: async path => {
      if (!(path in host.entries)) throw new Error(`ENOENT ${path}`)
      return (host.entries[path] ?? []).map(entry => ({ mtimeMs: 0, isLink: false, ...entry }))
    },
    stat: async path => {
      const stat = host.stats[path]
      if (!stat) throw new Error(`ENOENT ${path}`)
      return { mtimeMs: 0, isLink: false, ...stat }
    },
    status: text => {
      host.statuses.push(text)
    },
    toast: text => {
      host.toasts.push(text)
    },
    notify: (text, title) => {
      host.notifications.push({ text, title })
    },
    invalidate: () => {
      host.invalidations += 1
    },
    save: () => {
      host.saves += 1
    },
    openPane: async pane => {
      host.panes.opened.push(pane)
    },
    closePane: async id => {
      host.panes.closed.push(id)
    },
    submitPrompt: async text => {
      host.prompts.push(text)
    },
    fillPrompt: async text => {
      host.fills.push(text)
    },
    storeGet: async key => host.store[key],
    storeSet: async (key, value) => {
      host.store[key] = value
    },
    every: (ms, fn) => {
      const timer = { ms, fn, cancelled: false }
      host.timers.push(timer)
      return () => {
        timer.cancelled = true
      }
    },
    writeFile: async (path, text) => {
      if (host.writeError) throw host.writeError
      host.writes.push({ path, text })
    },
    run: async (argv, init) => {
      const run = { argv, init }
      host.runs.push(run)
      const answered = host.answer(run)
      if (answered instanceof Error) throw answered
      return { isStdoutTruncated: false, isStderrTruncated: false, ...answered }
    },
    spawn: argv => {
      const { child, stream } = fakeStream(argv, host.spawnError)
      host.spawns.push(child)
      return stream
    },
    debug: text => {
      host.logs.push(text)
    },
  }
  return host
}
