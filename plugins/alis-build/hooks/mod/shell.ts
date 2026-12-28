// A port of the shell-string handling in the CLI's native handler (internal/pluginhooks in cli/v1/tui): the same
// conservative scan that admits only a literal `alis …` command line, the
// subset of Python's shlex.split that scan leaves possible, and shlex.join's
// quoting, byte for byte, since the joined command is what the person sees
// in the permission dialog.

/**
 * Splits a literal `alis …` command line into argv, or returns null when
 * the line carries any shell construct (operators, expansions, globs,
 * newlines, an unterminated quote) or does not start with `alis`.
 */
export function literalArgv(command: string): string[] | null {
  let quote: "'" | '"' | null = null
  let escaped = false
  for (const char of command) {
    if (char === '\r' || char === '\n') return null
    if (escaped) {
      escaped = false
      continue
    }
    if (quote === "'") {
      if (char === "'") quote = null
      continue
    }
    if (char === '\\') {
      escaped = true
      continue
    }
    if (char === '$' || char === '`') return null
    if (quote === '"') {
      if (char === '"') quote = null
      continue
    }
    if (char === "'" || char === '"') quote = char
    else if ('|&;<>()*?[]{}#~'.includes(char)) return null
  }
  if (quote || escaped) return null
  let argv: string[]
  try {
    argv = shlexSplit(command)
  } catch {
    return null
  }
  return argv.length > 0 && argv[0] === 'alis' ? argv : null
}

/**
 * Python's shlex.split in POSIX mode, for the lines literalArgv admits:
 * whitespace separates words, single quotes are literal, inside double
 * quotes a backslash escapes only `"` and `\`, and elsewhere a backslash
 * escapes the next character. Throws on an unterminated quote or escape.
 */
export function shlexSplit(line: string): string[] {
  const words: string[] = []
  let word: string | null = null
  let quote: "'" | '"' | null = null
  let escaped = false
  for (const char of line) {
    if (escaped) {
      // Inside double quotes shlex keeps the backslash before any other char.
      if (quote === '"' && char !== '"' && char !== '\\') word = (word ?? '') + '\\'
      word = (word ?? '') + char
      escaped = false
      continue
    }
    if (quote === "'") {
      if (char === "'") quote = null
      else word = (word ?? '') + char
      continue
    }
    if (char === '\\') {
      escaped = true
      continue
    }
    if (quote === '"') {
      if (char === '"') quote = null
      else word = (word ?? '') + char
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      word = word ?? ''
      continue
    }
    if (' \t\r\n'.includes(char)) {
      if (word !== null) words.push(word)
      word = null
      continue
    }
    word = (word ?? '') + char
  }
  if (quote || escaped) throw new Error('No closing quotation')
  if (word !== null) words.push(word)
  return words
}

const SAFE_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/

/** Python's shlex.quote. */
export function shellQuote(word: string): string {
  if (word === '') return "''"
  if (SAFE_WORD.test(word)) return word
  return "'" + word.replaceAll("'", "'\"'\"'") + "'"
}

/** Python's shlex.join. */
export function shellJoin(argv: readonly string[]): string {
  return argv.map(shellQuote).join(' ')
}

// ---------------------------------------------------------------------------
// Where a Bash command line runs `alis`, for the lines literalArgv refuses.
//
// The gate used to look for the word with a regular expression, which fired
// on text that only mentions it (`grep "alis preview" README.md`, a heredoc
// of documentation) and missed real calls behind a prefix (`VAR=x alis …`,
// `command alis …`, `/usr/local/bin/alis …`). This scan reads just enough
// shell to tell the two apart: quotes, heredoc bodies and comments are text;
// `;`, `&`, `|`, newlines, `(`, `$(` and backticks start a command. It never
// runs or expands anything, and nothing it finds is ever allowed on its
// strength: the gate uses it only to give guidance or to refuse. The native
// CLI gate (internal/pluginhooks/permission.go, alisCalls) is the same scan.

const RESERVED = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', 'time'])
const WRAPPERS = new Set(['env', 'command', 'exec', 'builtin', 'nohup', 'sudo', 'nice', 'timeout', 'stdbuf', 'setsid', 'xargs'])
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh'])
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/
const WRAPPER_ARG = /^(?:-.*|\d+(?:\.\d+)?[smhd]?|\{\})$/
const SHELL_COMMAND_FLAG = /^-[A-Za-z]*c$/
const MAX_DEPTH = 4

const baseOf = (word: string) => word.slice(word.lastIndexOf('/') + 1)

/**
 * Every `alis` invocation in a Bash command line, each as its argv starting
 * with `alis`: at a command position, after variable assignments, a wrapper
 * (`env`, `command`, `sudo`, `xargs`, …) or a path, inside `$(…)`, backticks
 * and `sh -c '…'`. Quoted text, heredoc bodies and comments are not commands.
 */
export function alisCalls(command: string): string[][] {
  const calls: string[][] = []
  for (const words of simpleCommands(command)) collectAlis(words, calls, 0)
  return calls
}

function collectAlis(words: readonly string[], calls: string[][], depth: number): void {
  let i = 0
  for (;;) {
    while (i < words.length && (RESERVED.has(words[i] as string) || ASSIGNMENT.test(words[i] as string))) i++
    if (i >= words.length) return
    const base = baseOf(words[i] as string)
    if (base === 'alis') {
      calls.push(['alis', ...words.slice(i + 1)])
      return
    }
    if (SHELLS.has(base)) {
      if (depth >= MAX_DEPTH) return
      for (let j = i + 1; j < words.length - 1; j++) {
        if (SHELL_COMMAND_FLAG.test(words[j] as string)) {
          for (const inner of simpleCommands(words[j + 1] as string)) collectAlis(inner, calls, depth + 1)
          return
        }
      }
      return
    }
    if (!WRAPPERS.has(base)) return
    i++
    while (i < words.length && (WRAPPER_ARG.test(words[i] as string) || ASSIGNMENT.test(words[i] as string))) i++
  }
}

/** The simple commands of a line, each as its words with quotes removed. */
export function simpleCommands(command: string): string[][] {
  const out: string[][] = []
  scanList(command, 0, '', out, 0)
  return out
}

/** Scans from `start` to the end, or to the `closer` that ends a `$(…)` or backtick; returns where it stopped. */
function scanList(s: string, start: number, closer: '' | ')' | '`', out: string[][], depth: number): number {
  const n = s.length
  let i = start
  let words: string[] = []
  let cur: string | null = null
  let dropNext = false
  const pending: { word: string; stripTabs: boolean }[] = []
  const endWord = () => {
    if (cur === null) return
    if (dropNext) dropNext = false
    else words.push(cur)
    cur = null
  }
  const flush = () => {
    endWord()
    dropNext = false
    if (words.length > 0) out.push(words)
    words = []
  }
  const nested = (from: number, end: ')' | '`'): number => {
    cur = (cur ?? '') + '\u0000'
    if (depth >= MAX_DEPTH) {
      const at = s.indexOf(end, from)
      return at === -1 ? n : at + 1
    }
    return scanList(s, from, end, out, depth + 1)
  }
  while (i < n) {
    const c = s[i] as string
    if (c === '\\') {
      if (i + 1 >= n) break
      if (s[i + 1] !== '\n') cur = (cur ?? '') + (s[i + 1] as string)
      i += 2
      continue
    }
    if (c === "'") {
      const close = s.indexOf("'", i + 1)
      const stop = close === -1 ? n : close
      cur = (cur ?? '') + s.slice(i + 1, stop)
      i = stop + 1
      continue
    }
    if (c === '"') {
      cur = cur ?? ''
      i++
      while (i < n && s[i] !== '"') {
        if (s[i] === '\\' && i + 1 < n) {
          cur += s[i + 1] as string
          i += 2
        } else if (s[i] === '$' && s[i + 1] === '(') {
          i = nested(i + 2, ')')
        } else if (s[i] === '`') {
          i = nested(i + 1, '`')
        } else {
          cur += s[i] as string
          i++
        }
      }
      i++
      continue
    }
    if (c === '`') {
      if (closer === '`') {
        flush()
        return i + 1
      }
      i = nested(i + 1, '`')
      continue
    }
    if (c === '$' && s[i + 1] === '(') {
      i = nested(i + 2, ')')
      continue
    }
    if (c === ')') {
      flush()
      if (closer === ')') return i + 1
      i++
      continue
    }
    if (c === '(') {
      flush()
      i++
      continue
    }
    if (c === '\n') {
      flush()
      i++
      // Heredoc bodies begin on the line after their operator and are text.
      while (pending.length > 0) {
        const doc = pending.shift() as { word: string; stripTabs: boolean }
        for (;;) {
          if (i >= n) break
          const eol = s.indexOf('\n', i)
          const line = s.slice(i, eol === -1 ? n : eol)
          i = eol === -1 ? n : eol + 1
          if ((doc.stripTabs ? line.replace(/^\t+/, '') : line) === doc.word) break
        }
      }
      continue
    }
    if (c === '&' && s[i + 1] === '>') {
      // `&>file`: a redirect, not a command separator.
      endWord()
      dropNext = true
      i += 2
      if (s[i] === '>') i++
      continue
    }
    if (c === ';' || c === '&' || c === '|') {
      flush()
      i++
      continue
    }
    if (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<') {
      if (cur !== null && /^\d+$/.test(cur)) cur = null
      endWord()
      i += 2
      const stripTabs = s[i] === '-'
      if (stripTabs) i++
      while (s[i] === ' ' || s[i] === '\t') i++
      let word = ''
      while (i < n && !' \t\n;&|<>()'.includes(s[i] as string)) {
        const d = s[i] as string
        if (d === "'" || d === '"') {
          const close = s.indexOf(d, i + 1)
          const stop = close === -1 ? n : close
          word += s.slice(i + 1, stop)
          i = stop + 1
        } else if (d === '\\' && i + 1 < n) {
          word += s[i + 1] as string
          i += 2
        } else {
          word += d
          i++
        }
      }
      if (word !== '') pending.push({ word, stripTabs })
      continue
    }
    if (c === '<' || c === '>') {
      // A redirect: a leading file descriptor and the target are not words.
      if (cur !== null && /^\d+$/.test(cur)) cur = null
      endWord()
      dropNext = true
      i++
      while (s[i] === '<' || s[i] === '>' || s[i] === '|') i++
      if (s[i] === '&') i++
      continue
    }
    if (c === '#' && cur === null) {
      const eol = s.indexOf('\n', i)
      i = eol === -1 ? n : eol
      continue
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      endWord()
      i++
      continue
    }
    cur = (cur ?? '') + c
    i++
  }
  flush()
  return i
}
