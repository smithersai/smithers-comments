/**
 * Content-addressed verdict cache key computation and in-memory or file-backed Effect cache layers.
 *
 * @since 1.0.0
 */

import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Fs from "node:fs/promises"
import type { Mode } from "./Config.ts"
import { atomicWrite, canonicalJson, compare, errorCode, sha256 } from "./internal/FsSafe.ts"
import type { CommentStyle, LanguageFamily } from "./Lexer.ts"
import type { Diagnostic } from "./Validator.ts"

/**
 * Content-addressed inputs hashed to produce a deterministic comment cache key.
 *
 * @since 1.0.0
 * @category models
 */
export interface CacheKeyInput {
  readonly path: string
  readonly language: LanguageFamily
  readonly mode: Mode
  readonly commentId: string
  readonly commentStyle: CommentStyle
  readonly commentBody: string
  readonly anchoredCodeRegion: string
  readonly rubric: string
  readonly modelId: string
}

/**
 * Persisted validation outcome stored under a content-addressed cache key.
 *
 * @since 1.0.0
 * @category models
 */
export interface CacheVerdict {
  readonly ok: boolean
  readonly diagnostics: ReadonlyArray<Diagnostic>
  readonly suggestedBody?: string
  readonly updatedAt: string
}

/**
 * Computes the deterministic SHA-256 cache key for a comment and anchored code region.
 *
 * @since 1.0.0
 * @category caching
 */
export const computeCacheKey = (input: CacheKeyInput): string =>
  sha256(
    canonicalJson({
      schemaVersion: 1,
      path: input.path,
      language: input.language,
      mode: input.mode,
      commentId: input.commentId,
      commentStyle: input.commentStyle,
      commentBody: input.commentBody,
      anchoredCodeRegion: input.anchoredCodeRegion,
      rubric: input.rubric,
      modelId: input.modelId
    })
  )

/**
 * Service contract for reading, writing, sizing, and flushing comment verdicts.
 *
 * @since 1.0.0
 * @category services
 */
export interface CommentCacheStoreShape {
  readonly get: (key: string) => Effect.Effect<CacheVerdict | undefined>
  readonly set: (key: string, verdict: CacheVerdict) => Effect.Effect<void>
  readonly size: () => Effect.Effect<number>
  readonly flush: () => Effect.Effect<void>
}

/**
 * Effect Context service tag for the incremental comment verdict cache.
 *
 * @since 1.0.0
 * @category services
 */
export class CommentCacheStore extends Context.Service<CommentCacheStore, CommentCacheStoreShape>()(
  "smithers-comments/CommentCacheStore"
) {}

/**
 * Creates an ephemeral in-memory CommentCacheStore layer.
 *
 * @since 1.0.0
 * @category layers
 */
export const memoryCacheLayer = (): Layer.Layer<CommentCacheStore> =>
  Layer.sync(CommentCacheStore, () => {
    const entries = new Map<string, CacheVerdict>()
    return {
      get: (key) => Effect.sync(() => entries.get(key)),
      set: (key, verdict) =>
        Effect.sync(() => {
          entries.set(key, verdict)
        }),
      size: () => Effect.sync(() => entries.size),
      flush: () => Effect.void
    }
  })

interface PersistedCache {
  readonly version: 1
  readonly entries: Record<string, CacheVerdict>
}

const isValidDiagnostic = (value: unknown): value is Diagnostic => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  return (
    typeof rec.file === "string" &&
    typeof rec.line === "number" &&
    Number.isFinite(rec.line) &&
    typeof rec.column === "number" &&
    Number.isFinite(rec.column) &&
    (rec.severity === "error" || rec.severity === "warning") &&
    typeof rec.code === "string" &&
    typeof rec.message === "string" &&
    (rec.commentId === undefined || typeof rec.commentId === "string")
  )
}

const isValidCacheVerdict = (value: unknown): value is CacheVerdict => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  return (
    typeof rec.ok === "boolean" &&
    Array.isArray(rec.diagnostics) &&
    rec.diagnostics.every(isValidDiagnostic) &&
    typeof rec.updatedAt === "string" &&
    (rec.suggestedBody === undefined || typeof rec.suggestedBody === "string")
  )
}

const cacheErrorCode = (cause: unknown): string => {
  const code = errorCode(cause)
  return /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : "IO_ERROR"
}

const restoreEntries = (raw: string, entries: Map<string, CacheVerdict>): string | undefined => {
  let parsed: Partial<PersistedCache>
  try {
    parsed = JSON.parse(raw)
  } catch {
    return "Invalid JSON in comments cache. Starting with an empty cache."
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    parsed.version !== 1 ||
    parsed.entries === null ||
    typeof parsed.entries !== "object" ||
    Array.isArray(parsed.entries)
  ) {
    return "Unsupported comments cache format. Starting with an empty cache."
  }

  let skipped = 0
  for (const [key, verdict] of Object.entries(parsed.entries)) {
    if (isValidCacheVerdict(verdict)) entries.set(key, verdict)
    else skipped++
  }
  if (skipped > 0) return `Skipped ${skipped} invalid comments cache ${skipped === 1 ? "entry" : "entries"}.`
}

/**
 * Creates an atomically persisted JSON file-backed CommentCacheStore layer.
 * Reports recoverable errors through the supplied handler or the Effect warning logger.
 *
 * @since 1.0.0
 * @category layers
 */
export const fileCacheLayer = (
  cacheFilePath: string,
  warn: (message: string) => Effect.Effect<void> = Effect.logWarning
): Layer.Layer<CommentCacheStore> =>
  Layer.effect(
    CommentCacheStore,
    Effect.gen(function*() {
      const entries = new Map<string, CacheVerdict>()
      let dirty = false

      const raw = yield* Effect.tryPromise({
        try: () => Fs.readFile(cacheFilePath, "utf8"),
        catch: cacheErrorCode
      }).pipe(
        Effect.catch((code) =>
          code === "ENOENT"
            ? Effect.succeed<string | undefined>(undefined)
            : warn(`Failed to read comments cache (${code}). Starting with an empty cache.`).pipe(
              Effect.as(undefined)
            )
        )
      )

      if (raw !== undefined) {
        const warning = restoreEntries(raw, entries)
        if (warning !== undefined) yield* warn(warning)
      }

      return {
        get: (key) => Effect.sync(() => entries.get(key)),
        set: (key, verdict) =>
          Effect.sync(() => {
            entries.set(key, verdict)
            dirty = true
          }),
        size: () => Effect.sync(() => entries.size),
        flush: () =>
          Effect.gen(function*() {
            if (!dirty) return
            const sorted: Record<string, CacheVerdict> = Object.create(null)
            for (const key of [...entries.keys()].sort(compare)) {
              sorted[key] = entries.get(key)!
            }
            const payload: PersistedCache = { version: 1, entries: sorted }
            yield* Effect.tryPromise({
              try: () => atomicWrite(cacheFilePath, JSON.stringify(payload, null, 2) + "\n"),
              catch: cacheErrorCode
            }).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  dirty = false
                })
              ),
              Effect.catch((code) => warn(`Failed to write comments cache (${code}).`))
            )
          })
      }
    })
  )
