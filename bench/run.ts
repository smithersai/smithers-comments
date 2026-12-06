/**
 * Reproducible microbenchmark suite for `smithers-comments`.
 *
 * Methodology:
 * - Warmup phase before timing to stabilize V8 JIT compilation
 * - Batched sampling to avoid timer quantization noise
 * - Percentile latency distribution (min, p50, p95, p99, max, mean), ops/sec, and MB/s
 * - Anti-DCE accumulator sink across all measured operations
 *
 * Usage:
 *   pnpm bench
 *   pnpm bench -- --smoke
 *   pnpm bench -- --json
 */

import * as Effect from "effect/Effect"
import { performance } from "node:perf_hooks"
import * as Agent from "../src/Agent.ts"
import * as Cache from "../src/Cache.ts"
import * as Config from "../src/Config.ts"
import * as Extract from "../src/Extract.ts"
import * as DocTags from "../src/internal/DocTags.ts"
import * as FsSafe from "../src/internal/FsSafe.ts"
import * as Lexer from "../src/Lexer.ts"
import type * as Sidecar from "../src/Sidecar.ts"
import * as Validator from "../src/Validator.ts"
import * as VirtualFile from "../src/VirtualFile.ts"

interface BenchResult {
  readonly name: string
  readonly samples: number
  readonly batchSize: number
  readonly opsPerSec: number
  readonly meanUs: number
  readonly minUs: number
  readonly p50Us: number
  readonly p95Us: number
  readonly p99Us: number
  readonly iqrUs: number
  readonly maxUs: number
  readonly mbPerSec?: number
}

const smoke = process.argv.includes("--smoke")
const jsonOut = process.argv.includes("--json")

const percentile = (sorted: ReadonlyArray<number>, p: number): number => {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]!
}

let sink = 0

const measureSync = (
  name: string,
  fn: () => number,
  options: {
    readonly warmup: number
    readonly samples: number
    readonly batchSize: number
    readonly bytesPerOp?: number
  }
): BenchResult => {
  const expected = fn()
  for (let i = 0; i < options.warmup; i++) {
    sink ^= fn()
  }
  const perOpUs: Array<number> = []
  for (let s = 0; s < options.samples; s++) {
    const t0 = performance.now()
    let local = 0
    for (let b = 0; b < options.batchSize; b++) {
      const actual = fn()
      if (actual !== expected) throw new Error(`Result drift in ${name}`)
      local += actual
    }
    const elapsedUs = (performance.now() - t0) * 1000
    sink ^= local
    perOpUs.push(elapsedUs / options.batchSize)
  }
  perOpUs.sort((a, b) => a - b)
  const meanUs = perOpUs.reduce((acc, v) => acc + v, 0) / perOpUs.length
  const opsPerSec = meanUs > 0 ? 1_000_000 / meanUs : 0
  return {
    name,
    samples: options.samples,
    batchSize: options.batchSize,
    opsPerSec,
    meanUs,
    minUs: perOpUs[0] ?? 0,
    p50Us: percentile(perOpUs, 50),
    p95Us: percentile(perOpUs, 95),
    p99Us: percentile(perOpUs, 99),
    iqrUs: percentile(perOpUs, 75) - percentile(perOpUs, 25),
    maxUs: perOpUs[perOpUs.length - 1] ?? 0,
    ...(options.bytesPerOp !== undefined
      ? { mbPerSec: (opsPerSec * options.bytesPerOp) / (1024 * 1024) }
      : {})
  }
}

const main = () => {
  const sampleTs = Array.from(
    { length: 20 },
    (_, i) =>
      `/**\n * Explains invariant ${i}; see @ref ./auth/token.ts#verifyToken and @ref op_${i}.\n * @param x Positive item count\n */\nexport function op_${i}(x: number) {\n  // Guard against negative indices before slicing\n  return x + ${i}\n}\n`
  ).join("\n")
  if (Lexer.lexComments(sampleTs, "src/sample.ts").comments.length !== 40) throw new Error("Lexer fixture drift")
  const sampleBytes = Buffer.byteLength(sampleTs, "utf8")

  const refBodies = [
    "Validates tokens per @ref src/auth/token.ts#verifyToken and @ref verifySession.",
    "Ignore inline `@ref ../escape.ts` but inspect @ref ./helpers/hash.ts and @ref ./cache.ts#put.",
    "Rejects traversal @ref ../../etc/passwd and absolute @ref /etc/hosts or @ref C:\\Windows\\win.ini."
  ]

  const cacheInput: Cache.CacheKeyInput = {
    path: "src/auth/token.ts",
    language: "c-style",
    mode: "inline",
    commentId: "verify-token-doc",
    commentStyle: "doc",
    commentBody: "Verifies ES256 token signature and enforces 5-minute TTL before returning claims.",
    anchoredCodeRegion:
      "export function verifyToken(raw: string, nowSec: number): TokenClaims {\n  return decode(raw)\n}",
    rubric: "Check accuracy, non-redundancy, and freshness.",
    modelId: "heuristic-v1"
  }

  const sampleReq: Agent.ValidationRequest = {
    path: cacheInput.path,
    language: cacheInput.language,
    commentId: cacheInput.commentId,
    commentStyle: cacheInput.commentStyle,
    commentBody: cacheInput.commentBody,
    anchoredCodeRegion: cacheInput.anchoredCodeRegion,
    rubric: cacheInput.rubric,
    modelId: cacheInput.modelId
  }
  const agentReply = "Here is my review (note braces in prose like {not json}):\n" +
    "{\"ok\":true,\"diagnostics\":[{\"code\":\"note\",\"severity\":\"warning\",\"message\":\"contains } and \\\"quotes\\\" safely\"}],\"suggestedBody\":\"Verified\"}\n" +
    "Done."

  const sidecar: Sidecar.SidecarDocument = {
    source: "src/sample.ts",
    version: 1,
    entries: Array.from({ length: 10 }, (_, i) => ({
      id: `entry_${i}`,
      anchor: { kind: "symbol" as const, symbol: `op_${i}` },
      line: i * 8 + 5,
      placement: "before" as const,
      style: "doc" as const,
      body: `Documents invariant ${i} for external sidecar projection.`
    }))
  }
  const strippedSource = Extract.extractFile(sampleTs, "src/sample.ts", Config.defaultConfig).cleanCode

  const samples = smoke ? 60 : 300
  const warmup = smoke ? 30 : 150

  const results: Array<BenchResult> = []

  results.push(
    measureSync(
      `Lexer.lexComments (40 comments, ${(sampleBytes / 1024).toFixed(1)} KiB)`,
      () => Lexer.lexComments(sampleTs, "src/sample.ts").comments.length,
      { warmup, samples, batchSize: smoke ? 25 : 100, bytesPerOp: sampleBytes }
    )
  )

  results.push(
    measureSync(
      "Extract.extractFile (inline -> sidecar + clean code)",
      () => Extract.extractFile(sampleTs, "src/sample.ts", Config.defaultConfig).commentsExtracted,
      { warmup, samples, batchSize: smoke ? 10 : 40, bytesPerOp: sampleBytes }
    )
  )

  results.push(
    measureSync(
      "@ref extraction + path confinement (DocTags + FsSafe)",
      () => {
        let count = 0
        for (const body of refBodies) {
          for (const ref of DocTags.findRefs(body)) {
            if (DocTags.isPathRef(ref)) {
              const { path } = DocTags.splitPathRef(ref)
              if (FsSafe.safeRelative(path)) count++
            } else {
              count++
            }
          }
        }
        return count
      },
      { warmup, samples, batchSize: smoke ? 200 : 1_000 }
    )
  )

  results.push(
    measureSync(
      "Validator.validateStructuralInline (40 comments + @refs)",
      () => Validator.validateStructuralInline(sampleTs, "src/sample.ts", Config.defaultConfig).comments.length,
      { warmup, samples, batchSize: smoke ? 10 : 40, bytesPerOp: sampleBytes }
    )
  )

  results.push(
    measureSync(
      "Cache.computeCacheKey (canonicalJson + SHA-256)",
      () => Cache.computeCacheKey(cacheInput).length,
      { warmup, samples, batchSize: smoke ? 200 : 1_000 }
    )
  )

  results.push(
    measureSync(
      "Agent.parseAgentReply (string-aware balanced JSON scan)",
      () => (Agent.parseAgentReply(sampleReq, agentReply)?.ok ? 1 : 0),
      { warmup, samples, batchSize: smoke ? 200 : 1_000 }
    )
  )

  results.push(
    measureSync(
      "VirtualFile.projectFile (10 external sidecar entries)",
      () => Effect.runSync(VirtualFile.projectFile(strippedSource, sidecar, "src/sample.ts")).injectedCount,
      { warmup, samples, batchSize: smoke ? 15 : 60, bytesPerOp: Buffer.byteLength(strippedSource, "utf8") }
    )
  )

  if (jsonOut) {
    process.stdout.write(`${JSON.stringify({ mode: smoke ? "smoke" : "full", sink, results }, null, 2)}\n`)
    return
  }

  process.stdout.write(
    `smithers-comments benchmarks (${smoke ? "smoke" : "full"} mode, node ${process.version})\n`
  )
  process.stdout.write(`${"=".repeat(110)}\n`)
  process.stdout.write(
    `${"Benchmark".padEnd(56)} ${"p50 (us)".padStart(10)} ${"p95 (us)".padStart(10)} ${"p99 (us)".padStart(10)} ${
      "ops/sec".padStart(12)
    } ${"MB/s".padStart(8)}\n`
  )
  process.stdout.write(`${"-".repeat(110)}\n`)
  for (const r of results) {
    const mb = r.mbPerSec !== undefined ? r.mbPerSec.toFixed(1) : "-"
    process.stdout.write(
      `${r.name.padEnd(56)} ${r.p50Us.toFixed(2).padStart(10)} ${r.p95Us.toFixed(2).padStart(10)} ${
        r.p99Us.toFixed(2).padStart(10) + " IQR=" + r.iqrUs.toFixed(2)
      } ${Math.round(r.opsPerSec).toLocaleString("en-US").padStart(12)} ${mb.padStart(8)}\n`
    )
  }
  process.stdout.write(`${"=".repeat(110)} (sink=${sink})\n`)
}

main()
