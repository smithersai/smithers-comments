/** Today's shipped behaviour (the real modules, executed) and the best single-file improvement to it. */
import { createHash } from "node:crypto"
import * as Effect from "effect/Effect"
import * as Agent from "../../src/Agent.ts"
import * as Cache from "../../src/Cache.ts"
import * as Config from "../../src/Config.ts"
import * as Lexer from "../../src/Lexer.ts"
import * as Validator from "../../src/Validator.ts"

export interface Bound {
  readonly start: number
  readonly line: number
  readonly body: string
  /** The shipped cache key: a new value means the configured agent is called again. */
  readonly cacheKey: string
  /** The shipped 5-line region, compared directly. This is what external mode's code-hash fingerprints. */
  readonly region: string
  /** Codes reported by the shipped structural checks and offline heuristic, i.e. with no agent. */
  readonly offline: ReadonlyArray<string>
}

/** Runs the shipped inline pipeline's per-comment steps on one file. */
export const current = (path: string, source: string): ReadonlyArray<Bound> => {
  const config = Config.defaultConfig
  const result = Validator.validateStructuralInline(source, path, config)
  return result.comments.map((c) => {
    const request = {
      path,
      language: result.language,
      commentId: c.id,
      commentStyle: c.style,
      commentBody: c.body,
      anchoredCodeRegion: c.codeRegion,
      rubric: config.rubric,
      modelId: config.model
    }
    const heuristic = Effect.runSync(
      Effect.gen(function*() {
        return yield* (yield* Agent.AgentValidator).validate(request)
      }).pipe(Effect.provide(Agent.heuristicLayer))
    )
    return {
      start: c.span?.start ?? 0,
      line: c.line,
      body: c.body,
      cacheKey: Cache.computeCacheKey({ ...request, mode: config.mode }),
      region: c.codeRegion,
      offline: [...result.diagnostics.filter((d) => d.commentId === c.id), ...heuristic.diagnostics].map((d) => d.code)
    }
  })
}

/**
 * Best improvement that keeps the regex and lexer stack: hash the whole bracket-balanced declaration, without
 * comments or whitespace, under a position-free identity.
 */
export const improved = (path: string, source: string): ReadonlyArray<{ readonly start: number; readonly hash: string }> => {
  const lexed = Lexer.lexComments(source, path)
  let code = ""
  let cursor = 0
  for (const c of lexed.comments) {
    code += source.slice(cursor, c.startOffset) + source.slice(c.startOffset, c.endOffset).replace(/[^\n]/g, " ")
    cursor = c.endOffset
  }
  code += source.slice(cursor)
  return lexed.comments.filter((c) => !c.isPragma).map((c) => {
    let depth = 0
    let quote = ""
    let i = c.isInline ? c.startOffset : c.endOffset
    if (c.isInline) while (i > 0 && code[i - 1] !== "\n") i--
    while (i < code.length && /\s/.test(code[i]!)) i++
    const from = i
    for (; i < code.length; i++) {
      const ch = code[i]!
      if (quote !== "") {
        if (ch === "\\") i++
        else if (ch === quote || (ch === "\n" && quote !== "`")) quote = ""
      } else if (ch === "\"" || ch === "'" || ch === "`") quote = ch
      else if ("([{".includes(ch)) depth++
      else if (")]}".includes(ch)) {
        depth--
        if (depth < 0) break
        const rest = code.slice(i + 1, i + 40)
        if (depth === 0 && ch === "}" && /^\s*(?:\n|$)/.test(rest) && !/^\s*(?:[.,)|&?:=]|else|catch|finally)/.test(rest)) {
          i++
          break
        }
      } else if (depth === 0 && (ch === ";" || (ch === "\n" && /^\s*(?:$|\n|export |const |let |function |class |interface |type )/.test(code.slice(i + 1, i + 40))))) break
    }
    return { start: c.startOffset, hash: createHash("sha256").update(code.slice(from, i).replace(/[\s;]+/g, "")).digest("hex") }
  })
}
