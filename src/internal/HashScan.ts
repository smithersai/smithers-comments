/**
 * Comment scanners for languages where `#` is often ordinary text: YAML and shell.
 *
 * Extraction deletes every span found here, so a doubtful `#` always stays in the source.
 *
 * @since 1.0.0
 */

type Spans = Array<{ readonly start: number; readonly end: number }>

const isEol = (ch: string | undefined): boolean => ch === "\n" || ch === "\r"
const isBlank = (ch: string | undefined): boolean => ch === " " || ch === "\t"
const endsWord = (ch: string | undefined): boolean => ch === undefined || isBlank(ch) || isEol(ch)

const matchAt = (pattern: RegExp, source: string, at: number): RegExpExecArray | null => {
  pattern.lastIndex = at
  return pattern.exec(source)
}

const lineEnd = (source: string, from: number): number => {
  let i = from
  while (i < source.length && !isEol(source[i])) i++
  return i
}

const nextLine = (source: string, from: number): number => {
  const end = lineEnd(source, from)
  return Math.min(source.length, end + (source.startsWith("\r\n", end) ? 2 : 1))
}

/** Offset just past a literal whose content starts at `from`, or the source length when it never closes. */
const skipQuoted = (source: string, from: number, quote: string, escapes: "backslash" | "doubled" | "none"): number => {
  let i = from
  while (i < source.length) {
    if (escapes === "backslash" && source[i] === "\\") i += 2
    else if (source[i] !== quote) i++
    else if (escapes === "doubled" && source[i + 1] === quote) i += 2
    else return i + 1
  }
  return source.length
}

const YAML_MARKER = /(?:---|\.\.\.)(?=\s|$)/y
const YAML_BLOCK_SCALAR = /[|>](?:[-+]?([1-9])?|([1-9])[-+])(?=\s|$)[ \t]*/y

/** Skips block scalar content: the lines indented past `owner`, the column of the key or dash that holds it. */
const skipBlockScalar = (source: string, from: number, owner: number, indicator: number): number => {
  let content = indicator > 0 ? Math.max(owner, 0) + indicator : undefined
  let i = from
  while (i < source.length) {
    let text = i
    while (source[text] === " ") text++
    if (text < source.length && !isEol(source[text])) {
      content ??= text - i
      if (text - i < content || text - i <= owner) break
    }
    i = nextLine(source, text)
  }
  return i
}

const scanYaml = (source: string): Spans => {
  const spans: Spans = []
  let owner = -1
  let flow = 0
  let plain = false
  let atNode = true
  // The BOM is outside the first YAML node. Keep offsets relative to the original source.
  let i = source.startsWith("\uFEFF") ? 1 : 0
  while (i < source.length) {
    const lineStart = i
    while (source[i] === " ") i++
    const indent = i - lineStart
    if (flow === 0 && !endsWord(source[i])) {
      if (indent === 0 && matchAt(YAML_MARKER, source, i) !== null) {
        i += 3
        plain = false
      }
      // A deeper line continues an open plain scalar, where quotes are ordinary text.
      atNode = !plain || indent <= owner
      if (indent <= owner) owner = -1
    }
    let column: number | undefined
    let quotedEnd = -1
    while (i < source.length && !isEol(source[i])) {
      const ch = source[i]!
      const next = source[i + 1]
      if (isBlank(ch)) {
        i++
        continue
      }
      if (ch === "#" && (i === lineStart || isBlank(source[i - 1]))) {
        const end = lineEnd(source, i)
        spans.push({ start: i, end })
        i = end
        plain = false
        break
      }
      if (atNode) {
        if ((ch === "-" || ch === "?") && endsWord(next)) {
          owner = i++ - lineStart
          continue
        }
        const scalar = matchAt(YAML_BLOCK_SCALAR, source, i)
        if (scalar !== null) {
          i += scalar[0].length
          const end = lineEnd(source, i)
          if (source[i] === "#") spans.push({ start: i, end })
          i = skipBlockScalar(source, nextLine(source, end), owner, Number(scalar[1] ?? scalar[2] ?? 0))
          plain = false
          break
        }
        column ??= i - lineStart
        if (ch === "!" || ch === "&") {
          while (!endsWord(source[i]) && !(flow > 0 && ",]}".includes(source[i]!))) i++
          continue
        }
        if (ch === "\"" || ch === "'") {
          i = skipQuoted(source, i + 1, ch, ch === "'" ? "doubled" : "backslash")
          quotedEnd = i
          atNode = false
          plain = false
          continue
        }
      }
      const opens: boolean = (ch === "[" || ch === "{") && (atNode || flow > 0)
      const closes: boolean = (ch === "]" || ch === "}") && flow > 0
      const maps: boolean = ch === ":" && (endsWord(next) || (flow > 0 && (i === quotedEnd || ",[]{}".includes(next!))))
      if (maps && flow === 0) owner = column ?? indent
      if (maps) column = undefined
      if (opens) flow++
      if (closes) flow--
      atNode = opens || maps || (ch === "," && flow > 0)
      plain = !atNode && !closes
      i++
    }
    if (isEol(source[i])) i = nextLine(source, i)
  }
  return spans
}

interface ShellFrame {
  readonly kind: "command" | "string" | "parameter" | "group"
  readonly close: string
  readonly start: number
  depth: number
}

interface Heredoc {
  readonly tag: string
  readonly tabs: boolean
  readonly quoted: boolean
  readonly end: number
}

const SHELL_HEREDOC = /<<(-?)[ \t]*/y

// Heredoc words concatenate quoted and unquoted parts. A backslash inside single quotes
// is literal. In double quotes it only escapes a small set of shell characters.
const heredocAt = (source: string, at: number): Heredoc | undefined => {
  const prefix = matchAt(SHELL_HEREDOC, source, at)
  if (prefix === null) return undefined
  const start = at + prefix[0].length
  let i = start
  let quote = ""
  let tag = ""
  let quoted = false
  while (i < source.length && !isEol(source[i])) {
    const ch = source[i]!
    if (quote === "" && (isBlank(ch) || ";&|<>()`".includes(ch))) break
    if (ch === quote) quote = ""
    else if (quote === "" && (ch === "'" || ch === "\"")) {
      quoted = true
      quote = ch
    } else if (ch === "\\" && quote !== "'" && i + 1 < source.length) {
      if (isEol(source[i + 1])) {
        i = nextLine(source, i + 1)
        continue
      }
      quoted = true
      const escaped = source[++i]!
      if (quote === "\"" && !"$`\"\\".includes(escaped)) tag += "\\"
      tag += escaped
    } else tag += ch
    i++
  }
  if (i === start || quote !== "") return undefined
  return { tag, tabs: prefix[1] === "-", quoted, end: i }
}

// Unquoted heredocs join escaped newlines before checking the delimiter. An even
// run of backslashes escapes itself and leaves the newline intact.
const skipHeredoc = (source: string, from: number, { quoted, tabs, tag }: Heredoc): number => {
  let i = from
  let line = ""
  while (i < source.length) {
    const start = i
    const end = lineEnd(source, i)
    i = nextLine(source, end)
    if (!quoted && end < source.length) {
      let slash = end
      while (slash > start && source[slash - 1] === "\\") slash--
      if ((end - slash) % 2 === 1) {
        line += source.slice(start, end - 1)
        continue
      }
    }
    line += source.slice(start, end)
    if ((tabs ? line.replace(/^\t+/, "") : line) === tag) break
    line = ""
  }
  return i
}

const SHELL_CASE = /case[ \t]+[^\r\n]*?[ \t]in(?=\s)/y
const SHELL_ESAC = /esac(?=[\s;&|)]|$)/y

const opensShellComment = (source: string, at: number): boolean => {
  // zsh writes glob flags as `(#i)`, and the word after `=~` is a pattern.
  if (source[at - 1] === "(" && !endsWord(source[at + 1])) return false
  let before = at
  while (isBlank(source[before - 1])) before--
  return source.slice(Math.max(0, before - 2), before) !== "=~"
}

const scanShell = (source: string): Spans => {
  const spans: Spans = []
  const frames: Array<ShellFrame> = []
  let heredocs: Array<Heredoc> = []
  let wordStart = true
  let i = 0
  const open = (kind: ShellFrame["kind"], close: string, length: number, depth = 0): void => {
    frames.push({ kind, close, start: i, depth })
    wordStart = kind === "command"
    i += length
  }
  while (i < source.length) {
    const frame = frames.at(-1)
    const kind = frame?.kind ?? "command"
    const quoted = kind === "string" || (kind === "parameter" && frames.some((f) => f.kind === "string"))
    const ch = source[i]!
    const next = source[i + 1]
    if (ch === "\\") {
      if (next !== "\n") wordStart = false
      i += 2
    } else if (frame !== undefined && ch === frame.close && (frame.depth === 0 || kind === "group")) {
      if (frame.depth-- === 0) frames.pop()
      wordStart = false
      i++
    } else if (ch === "'" && !quoted) {
      i = skipQuoted(source, i + 1, ch, "none")
      wordStart = false
    } else if (ch === "\"" || ch === "`") {
      open(ch === "`" ? "command" : "string", ch, 1)
    } else if (ch === "$" && next === "'" && !quoted) {
      i = skipQuoted(source, i + 2, next, "backslash")
      wordStart = false
    } else if (ch === "$" && next === "{") {
      open("parameter", "}", 2)
    } else if (ch === "$" && next === "(") {
      if (source[i + 2] === "(") open("group", ")", 3, 1)
      else open("command", ")", 2)
    } else if (frame !== undefined && kind !== "command") {
      if (kind === "group" && ch === "(") frame.depth++
      i++
    } else if (isEol(ch)) {
      i = nextLine(source, i)
      for (const heredoc of heredocs) i = skipHeredoc(source, i, heredoc)
      heredocs = []
      wordStart = true
    } else if (ch === "#" && wordStart && opensShellComment(source, i)) {
      const end = lineEnd(source, i)
      // A comment inside backticks also ends at the closing backtick, so it stays in place.
      const tick = frames.some((f) => f.close === "`") ? source.indexOf("`", i) : -1
      if (tick === -1) spans.push({ start: i, end })
      i = tick === -1 ? end : Math.min(end, tick)
    } else if (source.startsWith("<<<", i)) {
      wordStart = true
      i += 3
    } else if (ch === "(") {
      if (wordStart && next === "(") open("group", ")", 2, 1)
      else open(!wordStart && "?*+@!".includes(source[i - 1]!) ? "group" : "command", ")", 1)
    } else {
      const heredoc = heredocAt(source, i)
      if (heredoc !== undefined) heredocs.push(heredoc)
      if (wordStart && frame?.close === ")") {
        // Inside `$(...)`, the `)` that ends a case pattern does not close the substitution.
        if (matchAt(SHELL_CASE, source, i) !== null) frame.depth++
        else if (frame.depth > 0 && matchAt(SHELL_ESAC, source, i) !== null) frame.depth--
      }
      wordStart = heredoc === undefined && (isBlank(ch) || ";&|<>)".includes(ch))
      i = heredoc?.end ?? (i + 1)
    }
  }
  // Positions after a quote or substitution that never closed cannot be trusted.
  const unclosedAt = frames[0]?.start ?? source.length
  return spans.filter((span) => span.start < unclosedAt)
}

/**
 * Scans `#` comments with the rules of one file extension, or returns undefined when it has no dedicated scanner.
 *
 * @since 1.0.0
 * @category lexing
 */
export const scanHashDialect = (source: string, ext: string): Spans | undefined => {
  if (ext === ".yaml" || ext === ".yml") return scanYaml(source)
  return ext === ".sh" || ext === ".bash" || ext === ".zsh" ? scanShell(source) : undefined
}
