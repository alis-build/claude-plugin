// What the module's hooks need from the world, as plain functions. `$` is
// never handed across an import: `claude plugin validate` follows `$` only
// within the file a hook receives it in, and `$.env.get` takes literal
// names, so hooks/mod.ts spells every `$.noun.call` once in hostOf() and
// the files under hooks/mod/ take this interface. Tests pass a fake.
import type { AskOptions, FsEntry, FsStat, PaneOpenArgs, ProcessRunInit, ProcessRunResult, ProcessSpawnChunk, ProcessSpawnResult, RenderSurface } from 'claude-code'

export type Host = {
  /** $HOME, or undefined when unset. */
  home: () => Promise<string | undefined>
  /** The plugin's directory (the one holding plugin.json), absolute. */
  pluginRoot: () => Promise<string | undefined>
  /** ALIS_ALLOWED_SUBCMDS, or undefined. */
  allowedSubcmds: () => Promise<string | undefined>
  /** The session's id, the transcript file's name. */
  sessionId: () => Promise<string>
  /** The directory the session runs in, absolute. */
  cwd: () => Promise<string>
  /** The session's project root, absolute. */
  root: () => Promise<string>
  /** Where the session draws, or null where nothing draws (a -p run). */
  surface: () => Promise<RenderSurface | null>
  /** Asks the person in the engine's own dialog; resolves to the label chosen, rejects when dismissed or with no one to ask. */
  ask: (question: string, options: AskOptions) => Promise<string>
  /** ALIS_SUGGEST_ALWAYS ("1" enables CLI ranking, "0" disables suggestions), or undefined. */
  suggestAlways: () => Promise<string | undefined>
  /** The terminal's own variables, for whether it draws pictures. */
  terminalEnv: () => Promise<{ termProgram?: string; term?: string; kittyWindow?: string; tmux?: string }>
  /** ALIS_PRIMER (full | digest | off), or undefined. */
  primerMode: () => Promise<string | undefined>
  /** Whether this is a helper session the alis CLI started for itself (ALIS_HELPER=1): no context, hints or lifecycle relay. */
  isHelper: () => Promise<boolean>
  /** ALIS_HANDOFF_ID (a session a handoff started) and ALIS_HANDOFF_EVERY_EVENT, as set. */
  handoffEnv: () => Promise<{ id?: string; everyEvent?: string }>
  /** Reads a text file; rejects when missing. */
  readFile: (path: string) => Promise<string>
  /** Whether a path exists; never rejects. */
  exists: (path: string) => Promise<boolean>
  /** A directory's entries by name; rejects when missing. */
  list: (path: string) => Promise<readonly FsEntry[]>
  /** A path's kind, size and mtime; rejects when missing. */
  stat: (path: string) => Promise<FsStat>
  /** Sets or clears (undefined) this plugin's line in the status area. */
  status: (text: string | undefined) => void
  /** Shows a line on the notification bar for a few seconds. */
  toast: (text: string) => void
  /** Raises a native notification through the person's own channel; never rejects. */
  notify: (text: string, title: string) => void
  /** Asks the engine to draw this plugin's render hooks again, and saves what they draw from (see saved.ts). */
  invalidate: () => void
  /** Saves the module's session state, so a reload of its code picks it up (see saved.ts). */
  save: () => void
  /** Opens (or retitles) one of this plugin's panes. */
  openPane: (pane: PaneOpenArgs) => Promise<void>
  /** Closes one of this plugin's panes; an id that is not open is left alone. */
  closePane: (id: string) => Promise<void>
  /** Hands the session a prompt, run once it is idle. */
  submitPrompt: (text: string) => Promise<unknown>
  /** Leaves text in the prompt box for the person to finish and send. */
  fillPrompt: (text: string) => Promise<void>
  /** A value this plugin kept between sessions, or undefined. */
  storeGet: (key: string) => Promise<unknown>
  /** Keeps JSON data between sessions. */
  storeSet: (key: string, value: unknown) => Promise<void>
  /** Runs `fn` every `ms` until the returned function is called. */
  every: (ms: number, fn: () => void) => () => void
  /** Writes a text file, creating directories as needed. */
  writeFile: (path: string, text: string) => Promise<void>
  /** Runs a host command by argv; rejects on timeout or a missing binary. */
  run: (argv: readonly string[], init?: ProcessRunInit) => Promise<ProcessRunResult>
  /** Starts a host command by argv and streams its output; leaving the loop or return() ends it. Rejects on the first pull when it cannot start. */
  spawn: (argv: readonly string[]) => AsyncGenerator<ProcessSpawnChunk, ProcessSpawnResult>
  /** A line for the debug log, led by the plugin's name. */
  debug: (text: string) => void
}
