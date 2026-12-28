/**
 * Symbol extraction, anchor resolution, code-region slicing, and SHA-256 code-hash helpers.
 *
 * @since 1.0.0
 */

import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { linesOf, sha256 } from "./internal/FsSafe.ts"
import { regexLiteralEnd } from "./internal/JsRegex.ts"
import { lexComments } from "./Lexer.ts"
import type { LanguageFamily, LexedComment } from "./Lexer.ts"

/**
 * Position of a comment relative to its anchored source line.
 *
 * @since 1.0.0
 * @category models
 */
export type Placement = "before" | "inline" | "after"

/**
 * Anchor selector binding an external comment to a file, symbol, line, or pattern.
 *
 * @since 1.0.0
 * @category models
 */
export type AnchorSpec =
  | { readonly kind: "file" }
  | { readonly kind: "symbol"; readonly symbol: string }
  | { readonly kind: "line"; readonly line: number }
  | { readonly kind: "pattern"; readonly pattern: string }

/**
 * Concrete resolved line, code region, and code hash for an anchor.
 *
 * @since 1.0.0
 * @category models
 */
export interface ResolvedAnchor {
  readonly line: number
  readonly codeRegion: string
  readonly codeHash: string
}

/**
 * Extracted top-level or member symbol metadata from a source file.
 *
 * @since 1.0.0
 * @category models
 */
export interface SymbolInfo {
  readonly name: string
  readonly line: number
  readonly params: ReadonlyArray<string>
  readonly callable: boolean
  readonly paramsComplete: boolean
}

/**
 * Typed failure raised when an anchor is missing or ambiguous.
 *
 * @since 1.0.0
 * @category errors
 */
export class AnchorError extends Schema.TaggedError<AnchorError>()("smithers-comments/AnchorError", {
  reason: Schema.Literals(["dangling-anchor", "ambiguous-anchor"]),
  message: Schema.String
}) {}

const NOT_DECLS = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "return",
  "else",
  "do",
  "try",
  "finally",
  "new",
  "throw",
  "typeof",
  "await",
  "yield",
  "delete",
  "case",
  "default"
])

const SIGNATURE_SCAN_LIMIT = 8192

type SignatureSyntax = "js" | "java" | "rust" | "other"

/** Reads a delimited list and splits only on commas in its outermost parameter list. */
const scanList = (
  text: string,
  syntax: SignatureSyntax
): { readonly end: number; readonly parts: Array<string>; readonly complete: boolean } | undefined => {
  const root = text[0] === "<" ? ">" : ")"
  const closers: Array<string> = [root]
  const parts: Array<string> = []
  let partStart = 1
  let quote = ""
  let inDefault = false
  let complete = true
  for (let i = partStart; i < text.length; i++) {
    const ch = text[i]!
    if (quote !== "") {
      if (ch === "\\") i++
      else if (ch === quote) quote = ""
      continue
    }
    if (ch === "\"" || ch === "'" || ch === "`") {
      if (syntax === "rust" && ch === "'" && /^'\w+\b(?!')/.test(text.slice(i))) continue
      quote = ch
      continue
    }
    if (inDefault && syntax === "js" && ch === "/") {
      const end = regexLiteralEnd(text, i)
      if (end !== undefined) {
        i = end - 1
        continue
      }
    }
    const outer = closers.length === 1
    const expected = closers.at(-1)
    if (ch === "(") closers.push(")")
    else if (ch === "[") closers.push("]")
    else if (ch === "{") closers.push("}")
    else if (ch === "<" && (outer || expected === ">")) closers.push(">")
    else if (
      ch === ")" || ch === "]" || ch === "}" ||
      (ch === ">" && expected === ">" && text[i - 1] !== "=" && text[i - 1] !== "-")
    ) {
      if (ch !== expected) return undefined
      if (outer) {
        if (root === ")") parts.push(text.slice(partStart, i))
        return { end: i + 1, parts, complete }
      }
      closers.pop()
    } else if (root === ")" && ch === "," && outer) {
      parts.push(text.slice(partStart, i))
      partStart = i + 1
      inDefault = false
    } else if (root === ")" && ch === "=" && text[i + 1] !== ">") {
      if (outer) inDefault = true
      // A comparison in a default can look like a generic list spanning another parameter.
      else if (expected === ">" && inDefault) complete = false
    }
  }
  return undefined
}

const parseParamList = (
  parts: ReadonlyArray<string>,
  java: boolean
): { readonly params: Array<string>; readonly complete: boolean } => {
  const params: Array<string> = []
  let complete = true

  for (const part of parts) {
    const trimmed = part.trim()
    if (trimmed.length === 0) continue
    if (java) {
      const declaration = trimmed.replace(/(?:\[\s*\]\s*)+$/, "").trimEnd()
      const name = /[A-Za-z_$][\w$]*$/.exec(declaration)
      if (name && name.index > 0 && /[\s.>\]]/.test(declaration[name.index - 1]!)) {
        if (name[0] !== "this") params.push(name[0])
      } else {
        complete = false
      }
      continue
    }
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      complete = false
      continue
    }
    const cleaned = trimmed
      .replace(/^(?:(?:public|private|protected|readonly|mut)\s+)+/, "")
      .replace(/^\.{3}/, "")
      .replace(/^&(?:'\w+\s+)?(?:mut\s+)?/, "")
      .replace(/^\*+/, "")
    const beforeDefault = cleaned.split("=")[0]?.trim() ?? ""
    const beforeType = beforeDefault.split(":")[0]?.trim() ?? ""
    const ident = beforeType.replace(/\?$/, "").trim().split(/\s+/)[0] ?? ""
    if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(ident)) {
      if (ident !== "self" && ident !== "this") params.push(ident)
    } else {
      complete = false
    }
  }

  return { params, complete }
}

const callableSymbol = (
  name: string,
  line: number,
  signature: string,
  kind: "function" | "arrow" | "method",
  syntax: SignatureSyntax = "js"
): SymbolInfo | undefined => {
  const generics = signature.startsWith("<") ? scanList(signature, syntax) : undefined
  const parameters = generics === undefined ? signature : signature.slice(generics.end).trimStart()
  if (!parameters.startsWith("(")) return undefined
  const list = scanList(parameters, syntax)
  if (kind !== "function") {
    if (list === undefined) return undefined
    const suffix = parameters.slice(list.end)
    if (kind === "arrow" && !/^\s*(?::[^=\r\n;]+)?=>/.test(suffix)) return undefined
    if (
      kind === "method" && !/^\s*(?::[^{\r\n;]+)?\{/.test(suffix) &&
      !(syntax === "java" && /^\s+throws\s+[\w$.,\s]+\{/.test(suffix))
    ) return undefined
  }
  const parsed = parseParamList(list?.parts ?? [], syntax === "java")
  return {
    name,
    line,
    params: parsed.params,
    callable: true,
    paramsComplete: list?.complete === true && parsed.complete
  }
}

/** Replaces comments with spaces (preserving newlines) so text inside comments never creates fake symbols. */
const maskComments = (source: string, language: LanguageFamily, java: boolean): string => {
  const ext = language === "hash" ? "py" : language === "dash" ? "sql" : language === "markup" ? "html" : "ts"
  const comments = lexComments(source, java ? "mask.java" : `mask.${ext}`).comments
  if (comments.length === 0) return source
  const out: Array<string> = []
  let cursor = 0
  for (const c of comments) {
    if (c.startOffset > cursor) out.push(source.slice(cursor, c.startOffset))
    let masked = ""
    for (let i = c.startOffset; i < c.endOffset; i++) {
      const ch = source[i]!
      masked += ch === "\n" || ch === "\r" ? ch : " "
    }
    out.push(masked)
    cursor = c.endOffset
  }
  if (cursor < source.length) out.push(source.slice(cursor))
  return out.join("")
}

/**
 * Extracts comment-masked symbol declarations and parameter lists for a language family.
 *
 * @since 1.0.0
 * @category anchors
 */
export const extractSymbols = (
  source: string,
  language: LanguageFamily,
  filePath?: string
): ReadonlyArray<SymbolInfo> => {
  const java = language === "c-style" && filePath?.toLowerCase().endsWith(".java") === true
  const lines = linesOf(maskComments(source, language, java))
  const masked = language === "c-style" || language === "hash" ? lines.join("\n") : ""
  const symbols: Array<SymbolInfo> = []
  let offset = 0

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const lineOffset = offset
    offset += line.length + 1
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    const lineNum = i + 1
    const start = lineOffset + line.length - line.trimStart().length

    if (language === "c-style") {
      let m = /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s+([A-Za-z_$][\w$]*)\s*(?=[(<])/
        .exec(trimmed)
      const rust = m === null
        ? /^(?:pub(?:\([^)]*\))?\s+)?(?:default\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)\s*(?=[(<])/
          .exec(trimmed)
        : null
      const syntax = m !== null ? "js" : rust !== null ? "rust" : "other"
      m = m ?? rust ??
        /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*(?=\()/.exec(trimmed)
      if (m) {
        const opening = start + m[0].length
        const symbol = callableSymbol(
          m[1]!,
          lineNum,
          masked.slice(opening, opening + SIGNATURE_SCAN_LIMIT),
          "function",
          syntax
        )
        if (symbol !== undefined) {
          symbols.push(symbol)
          continue
        }
      }
      m =
        /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:pub(?:\([^)]*\))?\s+)?(?:class|interface|type|(?:const\s+)?enum|struct|trait|impl|contract|library)\s+([A-Za-z_$][\w$]*)/
          .exec(trimmed)
      if (m) {
        symbols.push({ name: m[1]!, line: lineNum, params: [], callable: false, paramsComplete: true })
        continue
      }
      m = /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?=[(<])/
        .exec(trimmed)
      if (m) {
        const opening = start + m[0].length
        const symbol = callableSymbol(m[1]!, lineNum, masked.slice(opening, opening + SIGNATURE_SCAN_LIMIT), "arrow")
        if (symbol !== undefined) {
          symbols.push(symbol)
          continue
        }
      }
      m = /^(?:export\s+)?(?:declare\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\b/.exec(trimmed)
      if (m) {
        symbols.push({ name: m[1]!, line: lineNum, params: [], callable: false, paramsComplete: true })
        continue
      }
      m = /^(?:(?:public|private|protected|static|readonly|override|async|get|set)\s+)*([A-Za-z_$][\w$]*)\s*(?=[(<])/
        .exec(trimmed)
      if (m && (java || start > lineOffset) && !NOT_DECLS.has(m[1]!)) {
        const opening = start + m[0].length
        const symbol = callableSymbol(
          m[1]!,
          lineNum,
          masked.slice(opening, opening + SIGNATURE_SCAN_LIMIT),
          "method",
          java ? "java" : "js"
        )
        if (symbol !== undefined) {
          symbols.push(symbol)
          continue
        }
      }
    } else if (language === "hash") {
      let m = /^(?:async\s+)?def\s+([A-Za-z_]\w*[?!]?)\s*(?=\()/.exec(trimmed)
      if (m) {
        const opening = start + m[0].length
        const signature = masked.slice(opening, opening + SIGNATURE_SCAN_LIMIT)
        const symbol = callableSymbol(m[1]!, lineNum, signature, "function", "other")
        if (symbol !== undefined) {
          symbols.push(symbol)
          continue
        }
      }
      m = /^(?:class|module)\s+([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)/.exec(trimmed)
      if (m) {
        symbols.push({ name: m[1]!, line: lineNum, params: [], callable: false, paramsComplete: true })
        continue
      }
      m = /^(?:function\s+)?([A-Za-z_][\w-]*)\s*\(\)\s*\{?/.exec(trimmed)
      if (m) {
        symbols.push({ name: m[1]!, line: lineNum, params: [], callable: true, paramsComplete: true })
        continue
      }
    } else if (language === "dash") {
      let m = /^(?:local\s+)?function\s+([A-Za-z_][\w.:]*)\s*(?=\([^)]*\))/.exec(trimmed)
      if (m) {
        const signature = trimmed.slice(m[0].length, m[0].length + SIGNATURE_SCAN_LIMIT)
        const symbol = callableSymbol(m[1]!, lineNum, signature, "function", "other")
        if (symbol !== undefined) {
          symbols.push(symbol)
          continue
        }
      }
      m =
        /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|VIEW|FUNCTION|PROCEDURE|INDEX)\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?([\w.]+)/i
          .exec(trimmed)
      if (m) {
        symbols.push({ name: m[1]!, line: lineNum, params: [], callable: false, paramsComplete: true })
        continue
      }
    } else {
      const m = /\bid\s*=\s*["']([^"']+)["']/.exec(trimmed)
      if (m) {
        symbols.push({ name: m[1]!, line: lineNum, params: [], callable: false, paramsComplete: true })
      }
    }
  }

  return symbols
}

/**
 * Computes the canonical 8-character lowercase SHA-256 hash of a normalized code region.
 *
 * @since 1.0.0
 * @category anchors
 */
export const computeCodeHash = (codeRegion: string): string => {
  const normalized = codeRegion
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .join("\n")
  return sha256(normalized).slice(0, 8)
}

const NEXT_DECL_RE =
  /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:pub(?:\([^)]*\))?\s+)?(?:function|class|interface|type|enum|struct|trait|impl|def|fn|func|const|let)\b/

const UNKNOWN_LANGUAGE_COMMENT_RE = /^(?:\/\/|#|--)/

/** Line-comment prefix for each language family; the same characters can start code in another family. */
const LINE_COMMENT_RE: Readonly<Record<LanguageFamily, RegExp | undefined>> = {
  "c-style": /^\/\//,
  hash: /^#/,
  dash: /^--/,
  markup: undefined
}

/**
 * Extracts up to 5 non-empty lines starting at `line`, stopping at the next independent declaration.
 * Skips line comments of `language`, or any known line-comment prefix when `language` is omitted.
 *
 * @since 1.0.0
 * @category anchors
 */
export const extractCodeRegionFromLines = (
  lines: ReadonlyArray<string>,
  line: number,
  placement: Placement,
  language?: LanguageFamily
): string => {
  if (lines.length === 0) return ""
  const clamped = Math.max(1, Math.min(line, lines.length))
  const startIdx = clamped - 1
  if (placement === "inline") return lines[startIdx] ?? ""

  const lineComment = language === undefined ? UNKNOWN_LANGUAGE_COMMENT_RE : LINE_COMMENT_RE[language]
  const region: Array<string> = []
  for (let i = startIdx; i < lines.length && region.length < 5; i++) {
    const text = lines[i]!
    const trimmed = text.trim()
    if (trimmed.length === 0) continue
    if (i > startIdx && lineComment?.test(trimmed)) continue
    if (i > startIdx && NEXT_DECL_RE.test(text)) break
    region.push(text)
  }
  return region.length > 0 ? region.join("\n") : (lines[startIdx] ?? "")
}

/**
 * Slices a declaration-bounded code region from source text around a target line.
 *
 * @since 1.0.0
 * @category anchors
 */
export const extractCodeRegion = (
  source: string,
  line: number,
  placement: Placement,
  language?: LanguageFamily
): string => extractCodeRegionFromLines(linesOf(source), line, placement, language)

/**
 * Pre-indexed view of one source file so projecting N comments avoids re-lexing or re-scanning N times.
 *
 * @since 1.0.0
 * @category models
 */
export interface SourceIndex {
  readonly source: string
  readonly language: LanguageFamily
  readonly lines: ReadonlyArray<string>
  readonly symbols: ReadonlyArray<SymbolInfo>
  readonly symbolsByName: ReadonlyMap<string, ReadonlyArray<number>>
  readonly fileBeforeLine: number
  readonly fileAfterLine: number
}

/**
 * Builds a reusable SourceIndex for fast anchor resolution and inference.
 *
 * @since 1.0.0
 * @category anchors
 */
export const indexSource = (source: string, language: LanguageFamily, filePath?: string): SourceIndex => {
  const lines = linesOf(source)
  const symbols = extractSymbols(source, language, filePath)
  const symbolsByName = new Map<string, Array<number>>()
  for (const s of symbols) {
    const record = (name: string) => {
      const list = symbolsByName.get(name)
      if (list) list.push(s.line)
      else symbolsByName.set(name, [s.line])
    }
    record(s.name)
    // Older Python sidecars included the colon in "class Name:" anchors. Keep those lookup keys only.
    if (language === "hash" && !s.callable && /^\s*class\s+\w+:(?!:)/.test(lines[s.line - 1]!)) {
      record(s.name + ":")
    }
  }

  let beforeIdx = 0
  if (beforeIdx < lines.length && lines[beforeIdx]!.startsWith("#!")) beforeIdx++
  while (beforeIdx < lines.length && /SPDX-License-Identifier:|Copyright\s+/i.test(lines[beforeIdx]!)) beforeIdx++
  const fileBeforeLine = Math.min(lines.length, beforeIdx + 1)

  let afterLine = lines.length
  while (afterLine > 1 && lines[afterLine - 1]!.trim() === "") afterLine--

  return {
    source,
    language,
    lines,
    symbols,
    symbolsByName,
    fileBeforeLine,
    fileAfterLine: afterLine
  }
}

/**
 * Synchronous result union returned by indexed anchor resolution.
 *
 * @since 1.0.0
 * @category models
 */
export type SyncResolution =
  | { readonly ok: true; readonly anchor: ResolvedAnchor }
  | { readonly ok: false; readonly reason: "dangling-anchor" | "ambiguous-anchor"; readonly message: string }

const pickByHintSync = (
  matches: ReadonlyArray<number>,
  lineHint: number | undefined,
  label: string
): { readonly ok: true; readonly line: number } | {
  readonly ok: false
  readonly reason: "dangling-anchor" | "ambiguous-anchor"
  readonly message: string
} => {
  if (matches.length === 0) {
    return { ok: false, reason: "dangling-anchor", message: `Anchor not found: ${label}` }
  }
  if (matches.length === 1) {
    return { ok: true, line: matches[0]! }
  }
  if (lineHint === undefined) {
    return {
      ok: false,
      reason: "ambiguous-anchor",
      message: `Ambiguous anchor (${matches.length} matches) without line hint: ${label}`
    }
  }
  let best = matches[0]!
  let bestDist = Math.abs(best - lineHint)
  for (let i = 1; i < matches.length; i++) {
    const candidate = matches[i]!
    const dist = Math.abs(candidate - lineHint)
    if (dist < bestDist || (dist === bestDist && candidate < best)) {
      best = candidate
      bestDist = dist
    }
  }
  return { ok: true, line: best }
}

/**
 * Resolves an AnchorSpec against a prebuilt SourceIndex.
 *
 * @since 1.0.0
 * @category anchors
 */
export const resolveAnchorIndexed = (
  index: SourceIndex,
  anchor: AnchorSpec,
  placement: Placement,
  lineHint?: number
): SyncResolution => {
  let resolvedLine: number
  if (anchor.kind === "file") {
    resolvedLine = placement === "after" ? index.fileAfterLine : index.fileBeforeLine
  } else if (anchor.kind === "line") {
    const maxAllowed = placement === "after" ? index.lines.length + 1 : index.lines.length
    if (!Number.isSafeInteger(anchor.line) || anchor.line < 1 || anchor.line > maxAllowed) {
      return {
        ok: false,
        reason: "dangling-anchor",
        message: `Line anchor ${anchor.line} out of range (1..${index.lines.length})`
      }
    }
    resolvedLine = Math.min(anchor.line, index.lines.length)
  } else if (anchor.kind === "symbol") {
    const matches = index.symbolsByName.get(anchor.symbol) ?? []
    const picked = pickByHintSync(matches, lineHint, `symbol ${anchor.symbol}`)
    if (!picked.ok) return picked
    resolvedLine = picked.line
  } else {
    if (anchor.pattern.length === 0) {
      return { ok: false, reason: "dangling-anchor", message: "Empty pattern anchor" }
    }
    const matches: Array<number> = []
    for (let i = 0; i < index.lines.length; i++) {
      if (index.lines[i]!.includes(anchor.pattern)) matches.push(i + 1)
    }
    const picked = pickByHintSync(matches, lineHint, `pattern ${anchor.pattern}`)
    if (!picked.ok) return picked
    resolvedLine = picked.line
  }

  const codeRegion = extractCodeRegionFromLines(index.lines, resolvedLine, placement, index.language)
  return {
    ok: true,
    anchor: { line: resolvedLine, codeRegion, codeHash: computeCodeHash(codeRegion) }
  }
}

/**
 * Resolves an AnchorSpec synchronously against raw source text.
 *
 * @since 1.0.0
 * @category anchors
 */
export const resolveAnchorSync = (
  source: string,
  language: LanguageFamily,
  anchor: AnchorSpec,
  placement: Placement,
  lineHint?: number
): SyncResolution => resolveAnchorIndexed(indexSource(source, language), anchor, placement, lineHint)

/**
 * Resolves an AnchorSpec as an Effect failing with AnchorError when unresolved.
 *
 * @since 1.0.0
 * @category anchors
 */
export const resolveAnchor = (
  source: string,
  language: LanguageFamily,
  anchor: AnchorSpec,
  placement: Placement,
  lineHint?: number
): Effect.Effect<ResolvedAnchor, AnchorError> =>
  Effect.suspend(() => {
    const res = resolveAnchorSync(source, language, anchor, placement, lineHint)
    return res.ok
      ? Effect.succeed(res.anchor)
      : Effect.fail(new AnchorError({ reason: res.reason, message: res.message }))
  })

/** Matches a line holding only a decorator or annotation, allowing one level of nested parentheses. */
const DECORATOR_LINE_RE = /^\s*@[\w$.]+(?:\([^()]*(?:\([^()]*\)[^()]*)*\))?\s*$/

/** Lines skipped when looking for the code below a comment. Rust attributes lead to their declaration. */
const NON_CODE_LINE_RE: Readonly<Record<LanguageFamily, RegExp>> = {
  "c-style": /^(?:\/\/|#!?\[)/,
  hash: /^#/,
  dash: /^--/,
  markup: /^<!--/
}

/** Advances past blank lines, comments, and Rust attributes to the first code line at or after `from`. */
const nextCodeLine = (index: SourceIndex, from: number): number => {
  const hasBlockComments = index.language === "c-style" || index.language === "dash"
  let line = from
  let inBlock = false
  while (line < index.lines.length) {
    const text = index.lines[line - 1]!.trim()
    if (inBlock) inBlock = !text.includes("*/")
    else if (hasBlockComments && text.startsWith("/*")) inBlock = !text.includes("*/", 2)
    else if (text !== "" && !NON_CODE_LINE_RE[index.language].test(text)) break
    line++
  }
  return line
}

/**
 * Infers the best symbol, pattern, line, or file anchor using a prebuilt SourceIndex.
 *
 * @since 1.0.0
 * @category anchors
 */
export const inferAnchorIndexed = (
  index: SourceIndex,
  comment: LexedComment
): { readonly anchor: AnchorSpec; readonly line: number; readonly placement: Placement; readonly codeHash: string } => {
  const placement: Placement = comment.isInline ? "inline" : "before"
  const anchorLine = Math.max(1, Math.min(comment.anchorLine, index.lines.length))
  const targetLine = comment.isInline ? anchorLine : nextCodeLine(index, anchorLine)

  const nearSymbol = index.symbols.find((s) => s.line === targetLine) ??
    (!comment.isInline
      ? index.symbols.find((s) =>
        s.line > targetLine && s.line <= targetLine + 2 &&
        index.lines.slice(targetLine - 1, s.line - 1).every((l) => DECORATOR_LINE_RE.test(l))
      )
      : undefined)

  if (nearSymbol !== undefined) {
    const region = extractCodeRegionFromLines(index.lines, nearSymbol.line, placement, index.language)
    return {
      anchor: { kind: "symbol", symbol: nearSymbol.name },
      line: nearSymbol.line,
      placement,
      codeHash: computeCodeHash(region)
    }
  }

  const lineText = (index.lines[targetLine - 1] ?? "").trim()
  if (lineText.length >= 6 && lineText.length <= 80 && !lineText.includes("\n")) {
    let count = 0
    for (const l of index.lines) {
      if (l.includes(lineText)) count++
      if (count > 1) break
    }
    if (count === 1) {
      const region = extractCodeRegionFromLines(index.lines, targetLine, placement, index.language)
      return {
        anchor: { kind: "pattern", pattern: lineText },
        line: targetLine,
        placement,
        codeHash: computeCodeHash(region)
      }
    }
  }

  const region = extractCodeRegionFromLines(index.lines, targetLine, placement, index.language)
  return {
    anchor: { kind: "line", line: targetLine },
    line: targetLine,
    placement,
    codeHash: computeCodeHash(region)
  }
}

/**
 * Infers the best AnchorSpec for an extracted inline comment.
 *
 * @since 1.0.0
 * @category anchors
 */
export const inferAnchor = (
  source: string,
  language: LanguageFamily,
  comment: LexedComment
): { readonly anchor: AnchorSpec; readonly line: number; readonly placement: Placement; readonly codeHash: string } =>
  inferAnchorIndexed(indexSource(source, language), comment)
