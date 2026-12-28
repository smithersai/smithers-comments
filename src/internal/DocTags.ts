/**
 * Internal helpers for parsing and repairing JSDoc @param/@ref tags outside inline code spans.
 *
 * @since 1.0.0
 */

import type { SourceIndex, SymbolInfo } from "../Anchor.ts"

/**
 * Finds the callable used by structural parameter checks and offline repairs.
 *
 * @since 1.0.0
 * @private
 */
export const paramSymbolAt = (index: SourceIndex, anchorLine: number): SymbolInfo | undefined =>
  index.symbols.find((s) => s.callable && s.line === anchorLine) ??
    index.symbols.find((s) =>
      s.callable && s.line > anchorLine && s.line <= anchorLine + 2 &&
      index.lines.slice(anchorLine - 1, s.line - 1).every((line) => /^\s*(?:@[\w$.]+(?:\([^()]*\))?)?\s*$/.test(line))
    )

/**
 * Replaces inline backtick spans with spaces so mentioned tags are never mistaken for live directives.
 *
 * @since 1.0.0
 * @private
 */
export const withoutInlineCode = (body: string): string => {
  if (!body.includes("``")) return body.replace(/`[^`\n]*`/g, (span) => " ".repeat(span.length))
  return body.replace(/[^\n]+/g, (line) => {
    // A code span closes only on a run of the same width. Index the next
    // equal run once so unmatched delimiters never rescan the suffix.
    const runs = Array.from(line.matchAll(/`+/g))
    const next = new Map<number, number>()
    const closing: Array<number | undefined> = []
    for (let i = runs.length - 1; i >= 0; i--) {
      const width = runs[i]![0].length
      closing[i] = next.get(width)
      next.set(width, i)
    }
    const parts: Array<string> = []
    let cursor = 0
    for (let i = 0; i < runs.length; i++) {
      const end = closing[i]
      if (end === undefined) continue
      const start = runs[i]!.index
      parts.push(line.slice(cursor, start))
      cursor = runs[end]!.index + runs[end]![0].length
      parts.push(" ".repeat(cursor - start))
      i = end
    }
    parts.push(line.slice(cursor))
    return parts.join("")
  })
}

/**
 * @since 1.0.0
 * @private
 */
export interface ParamTag {
  readonly name: string
  readonly isProperty: boolean
  readonly lineIndex: number
  readonly nameOffset: number
}

const PARAM_START = /^\s*@param\b\s*/
const PARAM_NAME = /^(\s*(?:\[\s*)?(?:\.\.\.)?)([A-Za-z_$][\w$]*)(\.)?/

// A type can contain nested records and braces in literal types. Do not guess a
// parameter position when the annotation is incomplete.
const afterType = (line: string, start: number): number | undefined => {
  if (line[start] !== "{") return start
  let depth = 1
  let quote = ""
  for (let i = start + 1; i < line.length; i++) {
    const ch = line[i]!
    if (quote !== "") {
      if (ch === "\\") i++
      else if (ch === quote) quote = ""
    } else if (ch === "'" || ch === "\"" || ch === "`") quote = ch
    else if (ch === "{") depth++
    else if (ch === "}" && --depth === 0) return i + 1
  }
  return undefined
}

/**
 * Extracts `@param` tags and line indices of malformed `@param` tags lacking a name.
 *
 * @since 1.0.0
 * @private
 */
export const parseParamTags = (
  body: string
): { readonly tags: ReadonlyArray<ParamTag>; readonly malformed: ReadonlyArray<number> } => {
  const tags: Array<ParamTag> = []
  const malformed: Array<number> = []
  const lines = body.split("\n")
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex]!
    const prefix = PARAM_START.exec(line)
    if (prefix === null) continue
    const start = afterType(line, prefix[0].length)
    const match = start === undefined ? null : PARAM_NAME.exec(line.slice(start))
    if (start === undefined || match === null) {
      malformed.push(lineIndex)
      continue
    }
    tags.push({
      name: match[2]!,
      isProperty: match[3] !== undefined,
      lineIndex,
      nameOffset: start + match[1]!.length
    })
  }
  return { tags, malformed }
}

/**
 * Unique parameter names documented in `@param` tags that are absent from the callable's signature.
 *
 * @since 1.0.0
 * @private
 */
export const staleParams = (tags: ReadonlyArray<ParamTag>, params: ReadonlyArray<string>): Array<string> => {
  const actual = new Set(params)
  const seen = new Set<string>()
  const stale: Array<string> = []
  for (const tag of tags) {
    if (!actual.has(tag.name) && !seen.has(tag.name)) {
      seen.add(tag.name)
      stale.push(tag.name)
    }
  }
  return stale
}

/**
 * Pairs stale `@param` names with undocumented real parameters in order, removing leftover orphan tags.
 *
 * @since 1.0.0
 * @private
 */
export const repairParamTags = (body: string, params: ReadonlyArray<string>): string => {
  const { tags } = parseParamTags(body)
  const documented = new Set(tags.map((t) => t.name))
  const missing = params.filter((p) => !documented.has(p))
  const renames = new Map<string, string | undefined>()
  staleParams(tags, params).forEach((oldName, idx) => {
    renames.set(oldName, missing[idx])
  })

  const tagByLine = new Map<number, ParamTag>()
  for (const t of tags) tagByLine.set(t.lineIndex, t)

  const lines = body.split("\n")
  const out: Array<string> = []
  let droppingContinuation = false

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const tag = tagByLine.get(i)
    if (tag === undefined) {
      if (droppingContinuation && line.trim() !== "" && !line.trimStart().startsWith("@")) {
        continue
      }
      droppingContinuation = false
      out.push(line)
      continue
    }
    droppingContinuation = false
    if (!renames.has(tag.name)) {
      out.push(line)
      continue
    }
    const replacement = renames.get(tag.name)
    if (replacement === undefined) {
      droppingContinuation = true
      continue
    }
    const offset = tag.nameOffset
    out.push(line.slice(0, offset) + replacement + line.slice(offset + tag.name.length))
  }

  return out.join("\n").trim()
}

/**
 * Extracts `@ref` targets outside inline code spans, stripping trailing sentence punctuation.
 *
 * @since 1.0.0
 * @private
 */
export const findRefs = (body: string): Array<string> => {
  const refs: Array<string> = []
  for (const match of withoutInlineCode(body).matchAll(/@ref\s+([^\s]+)/g)) {
    const token = match[1] ?? ""
    const call = /^([A-Za-z_$][\w$]*)\(\)[.,;:)\]}'"]*$/.exec(token)
    const target = call?.[1] ?? token.replace(/[.,;:)\]}'"]+$/, "")
    if (target.length > 0) refs.push(target)
  }
  return refs
}

const PATH_LIKE_RE =
  /[/\\]|^\.|\.(?:[cm]?[jt]sx?|json|md|txt|py|go|rs|sh|ya?ml|toml|sql|lua|html|css|scss|java|kt|c|h|cpp|vibe)$/i

/**
 * @since 1.0.0
 * @private
 */
export const isPathRef = (target: string): boolean => target.includes("#") || PATH_LIKE_RE.test(target)

/**
 * @since 1.0.0
 * @private
 */
export const splitPathRef = (target: string): { readonly path: string; readonly symbol: string | undefined } => {
  const hash = target.indexOf("#")
  return hash === -1
    ? { path: target, symbol: undefined }
    : { path: target.slice(0, hash), symbol: target.slice(hash + 1) }
}

const EMPTY_TODO_RE = /^(?:TODO|FIXME|XXX|HACK)\b(?:\s*\([^)]*\))?[\s:.\-!]*$/i

/**
 * @since 1.0.0
 * @private
 */
export const isEmptyTodo = (body: string): boolean => EMPTY_TODO_RE.test(body.trim())
