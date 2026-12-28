/**
 * Semantic comment validator service with deterministic heuristic, no-op, and CLI command-backed layers.
 *
 * @since 1.0.0
 */

import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import { spawn } from "node:child_process"
import * as Anchor from "./Anchor.ts"
import * as DocTags from "./internal/DocTags.ts"
import type { CommentStyle, LanguageFamily } from "./Lexer.ts"
import { diagnostic } from "./Validator.ts"
import type { Diagnostic } from "./Validator.ts"

/**
 * Semantic validation input describing one comment and its anchored code region.
 *
 * @since 1.0.0
 * @category models
 */
export interface ValidationRequest {
  readonly path: string
  readonly language: LanguageFamily
  readonly commentId: string
  readonly commentStyle: CommentStyle
  readonly commentBody: string
  readonly anchoredCodeRegion: string
  readonly rubric: string
  readonly modelId: string
  readonly parameterNames?: ReadonlyArray<string>
}

/**
 * Structured verdict returned by an AgentValidator implementation.
 *
 * @since 1.0.0
 * @category models
 */
export interface ValidationResponse {
  readonly ok: boolean
  readonly diagnostics: ReadonlyArray<Diagnostic>
  readonly suggestedBody?: string
}

/**
 * Typed failure raised when a semantic validator invocation fails.
 *
 * @since 1.0.0
 * @category errors
 */
export class AgentError extends Schema.TaggedError<AgentError>()("smithers-comments/AgentError", {
  message: Schema.String
}) {}

/**
 * Service contract for validating and repairing comments against anchored code.
 *
 * @since 1.0.0
 * @category services
 */
export interface AgentValidatorShape {
  readonly validate: (request: ValidationRequest) => Effect.Effect<ValidationResponse, AgentError>
  readonly fix: (
    request: ValidationRequest,
    diagnostics: ReadonlyArray<Diagnostic>
  ) => Effect.Effect<ValidationResponse, AgentError>
}

/**
 * Effect Context service tag for the active comment validation backend.
 *
 * @since 1.0.0
 * @category services
 */
export class AgentValidator extends Context.Service<AgentValidator, AgentValidatorShape>()(
  "smithers-comments/AgentValidator"
) {}

const FILLER_WORDS = new Set([
  "the",
  "a",
  "an",
  "to",
  "of",
  "for",
  "and",
  "by",
  "this",
  "that",
  "is",
  "it",
  "in",
  "on",
  "at",
  "as",
  "with",
  "its",
  "value",
  "variable"
])

const SPOKEN_OPERATORS: ReadonlyArray<readonly [RegExp, ReadonlyArray<string>]> = [
  [/\+\+|\+=\s*1\b/, ["increment", "add", "plus", "one", "1", "bump"]],
  [/--|-=\s*1\b/, ["decrement", "subtract", "minus", "one", "1"]],
  [/\breturn\b/, ["return", "result"]],
  [/[^=!<>]=[^=>]/, ["set", "assign", "initialize", "init", "define", "declare", "store"]],
  [/\bnew\b/, ["create", "new", "instantiate", "construct"]],
  [/\b(?:for|while)\b/, ["loop", "iterate", "each", "over"]],
  [/\bif\b/, ["if", "check", "when"]],
  [/\bthrow\b|\braise\b/, ["throw", "raise", "error"]]
]

const stem = (word: string): string => word.replace(/(?:ing|es|ed|s)$/, "")

const splitWords = (text: string): Array<string> =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 0)

/** Detects short single-line comments that merely restate identifiers and operators on the first anchored line. */
const restatesCode = (body: string, codeRegion: string): boolean => {
  if (body.includes("\n") || body.length > 60) return false
  const words = splitWords(body).filter((w) => !FILLER_WORDS.has(w))
  if (words.length === 0 || words.length > 6) return false
  const firstLine = codeRegion.split("\n").find((l) => l.trim().length > 0) ?? ""
  if (firstLine.length === 0) return false
  const known = new Set(splitWords(firstLine).map(stem))
  for (const [pattern, spoken] of SPOKEN_OPERATORS) {
    if (pattern.test(firstLine)) {
      for (const word of spoken) known.add(stem(word))
    }
  }
  return words.every((w) => known.has(stem(w)))
}

// An anchor can end inside an early-exit branch. Only contradict a comment
// when the entire body consists of a single literal return.
const literalReturn = (region: string): string | undefined =>
  /^[^{}]*\)\s*(?::\s*[\w$.]+)?\s*\{\s*return[ \t]+(true|false|null|undefined|\d+)\s*;?\s*\}\s*;?\s*$/.exec(region)?.[1]

const heuristicValidate = (req: ValidationRequest): ValidationResponse => {
  const diagnostics: Array<Diagnostic> = []
  const trimmed = req.commentBody.trim()

  if (trimmed.length === 0) {
    diagnostics.push(diagnostic(req.path, 1, "empty-comment", "Comment body is empty.", req.commentId))
  } else if (DocTags.isEmptyTodo(trimmed)) {
    diagnostics.push(
      diagnostic(req.path, 1, "empty-todo", "TODO/FIXME comment requires an explanation.", req.commentId)
    )
  } else if (restatesCode(trimmed, req.anchoredCodeRegion)) {
    diagnostics.push(
      diagnostic(
        req.path,
        1,
        "redundant-comment",
        "Comment restates the anchored code without explaining intent or invariants.",
        req.commentId,
        "warning"
      )
    )
  }

  const claimedReturn = /\breturns?\s+(true|false|null|undefined|\d+)\b(?!\.\d)/i.exec(trimmed)
  const actualReturn = literalReturn(req.anchoredCodeRegion)
  if (claimedReturn !== null && actualReturn !== undefined && claimedReturn[1]!.toLowerCase() !== actualReturn) {
    diagnostics.push(
      diagnostic(
        req.path,
        1,
        "stale-comment",
        `Comment claims return value '${claimedReturn[1]}', but anchored code returns '${actualReturn}'.`,
        req.commentId
      )
    )
  }

  return {
    ok: diagnostics.every((d) => d.severity !== "error"),
    diagnostics
  }
}

const heuristicFix = (req: ValidationRequest, diagnostics: ReadonlyArray<Diagnostic>): ValidationResponse => {
  const codes = new Set(diagnostics.map((d) => d.code))
  if (codes.has("empty-comment") || codes.has("empty-todo") || codes.has("redundant-comment")) {
    return { ok: true, diagnostics: [], suggestedBody: "" }
  }

  let body = req.commentBody
  if (codes.has("stale-param")) {
    const callable = req.parameterNames === undefined
      ? Anchor.extractSymbols(req.anchoredCodeRegion, req.language, req.path).find((s) => s.callable)
      : undefined
    const params = req.parameterNames ?? (callable?.paramsComplete ? callable.params : [])
    if (params.length > 0) {
      body = DocTags.repairParamTags(body, params)
    }
  }
  if (codes.has("malformed-param")) {
    body = body.replace(/^\s*@param\s*$/gm, "").trim()
  }
  if (codes.has("stale-comment")) {
    const actual = literalReturn(req.anchoredCodeRegion)
    if (actual !== undefined) {
      body = body.replace(/\b(returns?\s+)(true|false|null|undefined|\d+)\b(?!\.\d)/i, `$1${actual}`)
    }
  }

  return { ok: true, diagnostics: [], suggestedBody: body }
}

/**
 * Deterministic offline AgentValidator layer requiring no external model calls.
 *
 * @since 1.0.0
 * @category layers
 */
export const heuristicLayer: Layer.Layer<AgentValidator> = Layer.succeed(AgentValidator, {
  validate: (req) => Effect.sync(() => heuristicValidate(req)),
  fix: (req, diags) => Effect.sync(() => heuristicFix(req, diags))
})

/**
 * Pass-through AgentValidator layer that accepts all comments without edits.
 *
 * @since 1.0.0
 * @category layers
 */
export const noopLayer: Layer.Layer<AgentValidator> = Layer.succeed(AgentValidator, {
  validate: () => Effect.succeed({ ok: true, diagnostics: [] }),
  fix: (req) => Effect.succeed({ ok: true, diagnostics: [], suggestedBody: req.commentBody })
})

/**
 * Configuration for spawning a CLI-backed AgentValidator subprocess.
 *
 * @since 1.0.0
 * @category models
 */
export interface CommandAgentOptions {
  readonly command: string
  readonly args?: ReadonlyArray<string>
  readonly cwd?: string
  readonly timeoutMs?: number
}

const REPLY_SHAPE =
  "{\"ok\": boolean, \"diagnostics\": [{\"code\": string, \"severity\": \"error\" | \"warning\", \"message\": string}], \"suggestedBody\"?: string}"

/**
 * Builds the structured JSON prompt for validating one comment.
 *
 * @since 1.0.0
 * @category prompts
 */
export const validationPrompt = (req: ValidationRequest): string =>
  [
    "Review one code comment against its anchored code.",
    "Check accuracy, non-redundancy, and freshness against the rubric.",
    `Respond with one JSON object only: ${REPLY_SHAPE}`,
    "",
    `File: ${req.path} (comment ${req.commentId}, ${req.commentStyle})`,
    `Rubric: ${req.rubric}`,
    "Comment:",
    req.commentBody,
    "",
    "Anchored code:",
    req.anchoredCodeRegion
  ].join("\n")

/**
 * Builds the structured JSON prompt for repairing one failing comment.
 *
 * @since 1.0.0
 * @category prompts
 */
export const fixPrompt = (req: ValidationRequest, diagnostics: ReadonlyArray<Diagnostic>): string =>
  [
    "Repair one code comment so it accurately describes the anchored code.",
    `Respond with one JSON object only: ${REPLY_SHAPE}`,
    "Put repaired text in suggestedBody without comment delimiters, or empty string to remove.",
    "",
    `File: ${req.path} (comment ${req.commentId}, ${req.commentStyle})`,
    "Current comment:",
    req.commentBody,
    "",
    "Anchored code:",
    req.anchoredCodeRegion,
    "",
    "Diagnostics:",
    ...diagnostics.map((d) => `- [${d.code}] ${d.message}`)
  ].join("\n")

const scanBalancedJsonObjects = (text: string): Array<unknown> => {
  const candidates: Array<unknown> = []
  let i = 0
  while (i < text.length) {
    if (text[i] !== "{") {
      i++
      continue
    }
    let depth = 0
    let inString = false
    let escaped = false
    let matched = false
    for (let j = i; j < text.length; j++) {
      const ch = text[j]!
      if (inString) {
        if (escaped) escaped = false
        else if (ch === "\\") escaped = true
        else if (ch === "\"") inString = false
        continue
      }
      if (ch === "\"") {
        inString = true
        continue
      }
      if (ch === "{") depth++
      else if (ch === "}") {
        depth--
        if (depth === 0) {
          try {
            candidates.push(JSON.parse(text.slice(i, j + 1)))
            i = j + 1
            matched = true
          } catch {
            // Not valid JSON from this opening brace; advance past it and continue scanning
          }
          break
        }
      }
    }
    if (!matched) i++
  }
  return candidates
}

const hasVerdict = (value: unknown): boolean =>
  typeof value === "object" && value !== null &&
  typeof (value as { readonly ok?: unknown }).ok === "boolean"

const extractJsonCandidate = (reply: string): unknown => {
  const trimmed = reply.trim()
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      return JSON.parse(trimmed)
    } catch {
      // Fall through to fenced or balanced-brace extraction
    }
  }
  const fencedMatches = [...reply.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)]
  for (let i = fencedMatches.length - 1; i >= 0; i--) {
    const block = fencedMatches[i]?.[1]?.trim()
    if (!block) continue
    try {
      const candidate: unknown = JSON.parse(block)
      if (hasVerdict(candidate)) return candidate
    } catch {
      // Try earlier fence or balanced brace scan
    }
  }
  const candidates = scanBalancedJsonObjects(reply)
  for (let i = candidates.length - 1; i >= 0; i--) {
    const candidate = candidates[i]
    if (hasVerdict(candidate)) return candidate
  }
  return candidates[candidates.length - 1]
}

/**
 * Parses a raw JSON or fenced model reply into a ValidationResponse.
 *
 * @since 1.0.0
 * @category prompts
 */
export const parseAgentReply = (req: ValidationRequest, reply: string): ValidationResponse | undefined => {
  const parsed = extractJsonCandidate(reply)
  if (typeof parsed !== "object" || parsed === null) return undefined
  const obj = parsed as { readonly ok?: unknown; readonly diagnostics?: unknown; readonly suggestedBody?: unknown }
  if (typeof obj.ok !== "boolean") return undefined

  const diags: Array<Diagnostic> = []
  for (const item of Array.isArray(obj.diagnostics) ? obj.diagnostics : []) {
    if (typeof item !== "object" || item === null) continue
    const rec = item as { readonly code?: unknown; readonly severity?: unknown; readonly message?: unknown }
    diags.push(
      diagnostic(
        req.path,
        1,
        typeof rec.code === "string" && rec.code.length > 0 ? rec.code : "stale-comment",
        typeof rec.message === "string" ? rec.message : "Comment failed semantic validation.",
        req.commentId,
        rec.severity === "warning" ? "warning" : "error"
      )
    )
  }
  if (!obj.ok && diags.every((d) => d.severity !== "error")) {
    diags.push(diagnostic(req.path, 1, "stale-comment", "Agent rejected comment.", req.commentId))
  }
  return {
    ok: obj.ok,
    diagnostics: diags,
    ...(typeof obj.suggestedBody === "string" ? { suggestedBody: obj.suggestedBody } : {})
  }
}

// The command, arguments and stderr can all contain private data.
const spawnAgent = (options: CommandAgentOptions) =>
  spawn(options.command, [...(options.args ?? [])], {
    cwd: options.cwd,
    stdio: ["pipe", "pipe", "ignore"]
  })

const spawnError = (error: unknown): AgentError => {
  const code = error instanceof Error && "code" in error ? error.code : undefined
  const reason = typeof code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? ` (${code})` : ""
  return new AgentError({ message: `Agent command failed to start${reason}` })
}

const runAgentCommand = (options: CommandAgentOptions, prompt: string): Effect.Effect<string, AgentError> =>
  Effect.callback<string, AgentError>((resume) => {
    let child: ReturnType<typeof spawnAgent>
    try {
      child = spawnAgent(options)
    } catch (error) {
      resume(Effect.fail(spawnError(error)))
      return
    }
    let stdout = ""
    let settled = false

    const finish = (eff: Effect.Effect<string, AgentError>) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resume(eff)
    }

    const timer = setTimeout(() => {
      child.kill("SIGTERM")
      finish(Effect.fail(new AgentError({ message: `Agent command timed out after ${options.timeoutMs ?? 60_000}ms` })))
    }, options.timeoutMs ?? 60_000)

    // EMFILE and ENFILE can return a child without pipes and report the error on the next tick.
    child.on("error", (err) => {
      finish(Effect.fail(spawnError(err)))
    })
    child.on("close", (code, signal) => {
      if (code === 0) finish(Effect.succeed(stdout))
      else if (signal !== null) finish(Effect.fail(new AgentError({ message: `Agent command killed by ${signal}` })))
      else finish(Effect.fail(new AgentError({ message: `Agent command exited ${code}` })))
    })

    // Decode through the stream so a character split across chunks stays intact.
    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk
    })
    child.stdin?.on("error", () => {
      // Ignore EPIPE when the subprocess exits or fails to spawn before consuming stdin
    })
    child.stdin?.end(prompt)
    return Effect.sync(() => {
      clearTimeout(timer)
      if (!settled) child.kill("SIGTERM")
    })
  })

/**
 * Live CLI-backed AgentValidator layer (reads JSON reply from stdout after sending prompt on stdin).
 *
 * @since 1.0.0
 * @category layers
 */
export const commandAgentLayer = (options: CommandAgentOptions): Layer.Layer<AgentValidator> =>
  Layer.succeed(AgentValidator, {
    validate: (req) =>
      runAgentCommand(options, validationPrompt(req)).pipe(
        Effect.flatMap((reply) => {
          const parsed = parseAgentReply(req, reply)
          return parsed !== undefined
            ? Effect.succeed(parsed)
            : Effect.fail(new AgentError({ message: "Agent returned unreadable JSON reply." }))
        })
      ),
    fix: (req, diags) =>
      runAgentCommand(options, fixPrompt(req, diags)).pipe(
        Effect.flatMap((reply) => {
          const parsed = parseAgentReply(req, reply)
          return parsed !== undefined
            ? Effect.succeed(parsed)
            : Effect.fail(new AgentError({ message: "Agent returned unreadable JSON fix reply." }))
        })
      )
  })
