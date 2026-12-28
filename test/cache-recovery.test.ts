import { expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { spawnSync } from "node:child_process"
import * as Fs from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Cache, type Flows } from "../src/index.ts"

const verdict: Cache.CacheVerdict = { ok: true, updatedAt: "2026-12-28", diagnostics: [] }
const diagnostic = {
  file: "a.ts",
  line: 1,
  column: 1,
  severity: "error",
  code: "stale-comment",
  message: "Check the result.",
  commentId: "note"
}
const read = (path: string) =>
  Effect.runPromise(
    Effect.gen(function*() {
      const cache = yield* Cache.CommentCacheStore
      return { size: yield* cache.size(), first: yield* cache.get("first"), last: yield* cache.get("last") }
    }).pipe(Effect.provide(Cache.fileCacheLayer(path)))
  )

it("retains only valid verdicts next to malformed diagnostics and entries", async () => {
  const root = await Fs.mkdtemp(join(tmpdir(), "sc-entries-"))
  const path = join(root, "cache.json")
  try {
    const last = { ...verdict, ok: false, suggestedBody: "Amended", diagnostics: [diagnostic] }
    const invalid: Array<unknown> = [
      null,
      0,
      [],
      { ...verdict, ok: 0 },
      { ...verdict, updatedAt: null },
      { ...verdict, suggestedBody: {} },
      { ...verdict, diagnostics: {} }
    ]
    const badDiagnostics = [
      null,
      "message",
      [],
      ...Object.keys(diagnostic).flatMap((field) =>
        [null, false, {}, []].map((value) => ({ ...diagnostic, [field]: value }))
      ),
      { ...diagnostic, severity: "info" },
      { ...diagnostic, line: "overflow" },
      { ...diagnostic, column: "overflow" }
    ]
    for (const bad of badDiagnostics) invalid.push({ ...last, diagnostics: [diagnostic, bad] })
    // JSON.parse accepts large exponents as non-finite numbers.
    const entries = { first: verdict, ...invalid, last }
    const raw = JSON.stringify({ version: 1, entries }).replaceAll("\"overflow\"", "1e400")
    await Fs.writeFile(path, raw)
    expect(await read(path)).toEqual({ size: 2, first: verdict, last })
    expect(await Fs.readFile(path, "utf8")).toBe(raw)
    for (
      const envelope of [
        null,
        [],
        42,
        {},
        { version: 2, entries },
        ...[null, 1, []].map((entries) => ({ version: 1, entries }))
      ]
    ) {
      await Fs.writeFile(path, JSON.stringify(envelope))
      expect((await read(path)).size).toBe(0)
    }
  } finally {
    await Fs.rm(root, { recursive: true, force: true })
  }
})

it("a failed rename leaves no temporary file and the same cache can flush after repair", async () => {
  const root = await Fs.mkdtemp(join(tmpdir(), "sc-flush-"))
  const path = join(root, "cache.json")
  try {
    // A directory can be opened for stat but cannot be replaced by a regular file.
    await Fs.mkdir(path)
    await Effect.runPromise(
      Effect.gen(function*() {
        const cache = yield* Cache.CommentCacheStore
        yield* cache.set("last", verdict)
        yield* cache.set("first", verdict)
        yield* cache.flush()
        expect(yield* cache.size()).toBe(2)
        expect(yield* Effect.promise(() => Fs.readdir(root))).toEqual(["cache.json"])
        yield* Effect.promise(() => Fs.rmdir(path))
        yield* cache.flush()
        expect(yield* Effect.promise(() => Fs.readdir(root))).toEqual(["cache.json"])
        const before = yield* Effect.promise(() => Fs.stat(path))
        yield* cache.flush()
        const after = yield* Effect.promise(() => Fs.stat(path))
        expect(after.ino).toBe(before.ino)
      }).pipe(Effect.provide(Cache.fileCacheLayer(path)))
    )
    expect(await read(path)).toEqual({ size: 2, first: verdict, last: verdict })
    expect(Object.keys(JSON.parse(await Fs.readFile(path, "utf8")).entries)).toEqual(["first", "last"])
  } finally {
    await Fs.rm(root, { recursive: true, force: true })
  }
})

it("restarts the CLI after a damaged verdict and a truncated file without losing diagnostics", async () => {
  const root = await Fs.mkdtemp(join(tmpdir(), "sc-restart-"))
  const path = join(root, ".smithers/comments-cache.json")
  const bin = fileURLToPath(new URL("../bin/smithers-comments.mjs", import.meta.url))
  const check = (): Flows.CheckReport => {
    const result = spawnSync(process.execPath, [bin, "check", "--offline", "--json"], {
      cwd: root,
      encoding: "utf8",
      timeout: 20_000
    })
    expect(result.error).toBeUndefined()
    expect(result.status, result.stderr).toBe(1)
    return JSON.parse(result.stdout)
  }
  try {
    await Fs.mkdir(join(root, "src"))
    for (let i = 0; i < 8; i++) {
      const source = `/** Returns ${i} before rounding. */\nexport function value${i}() { return ${i + 1} }\n`
      await Fs.writeFile(join(root, "src", `value${i}.ts`), source)
    }
    const cold = check()
    expect(cold).toMatchObject({ commentsChecked: 8, cacheHits: 0, cacheMisses: 8, agentCalls: 8 })
    expect(cold.diagnostics).toHaveLength(8)
    const cache = JSON.parse(await Fs.readFile(path, "utf8"))
    const keys = Object.keys(cache.entries)
    expect(keys).toHaveLength(8)
    const damaged = cache.entries[keys[3]!].diagnostics[0]
    damaged.severity = null
    await Fs.writeFile(path, JSON.stringify(cache))
    const partial = check()
    expect(partial).toMatchObject({ cacheHits: 7, cacheMisses: 1, agentCalls: 1 })
    // Cached diagnostics are produced during discovery. The recovered miss follows the batch.
    const recovered = cold.diagnostics.filter((d) => d.file === damaged.file)
    expect(recovered).toHaveLength(1)
    expect(partial.diagnostics).toEqual([...cold.diagnostics.filter((d) => d.file !== damaged.file), ...recovered])
    const warm = check()
    expect(warm).toMatchObject({ cacheHits: 8, cacheMisses: 0, agentCalls: 0 })
    expect(warm.diagnostics).toEqual(cold.diagnostics)
    await Fs.writeFile(path, "{\"version\":1,\"entries\":{")
    expect(check()).toEqual(cold)
    expect(Object.keys(JSON.parse(await Fs.readFile(path, "utf8")).entries)).toEqual(keys)
  } finally {
    await Fs.rm(root, { recursive: true, force: true })
  }
})

it("memory cache replacements preserve cardinality and a fresh layer starts empty", async () => {
  const program = Effect.gen(function*() {
    const cache = yield* Cache.CommentCacheStore
    expect(yield* cache.size()).toBe(0)
    yield* cache.set("one", verdict)
    const replacement = { ...verdict, suggestedBody: "Updated" }
    yield* cache.set("one", replacement)
    yield* cache.flush()
    expect(yield* cache.get("one")).toEqual(replacement)
    expect(yield* cache.size()).toBe(1)
  })
  for (let run = 0; run < 2; run++) await Effect.runPromise(program.pipe(Effect.provide(Cache.memoryCacheLayer())))
})
