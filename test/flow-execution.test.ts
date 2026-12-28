import * as Effect from "effect/Effect"
import { randomUUID } from "node:crypto"
import * as Fs from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it, onTestFinished } from "vitest"
import { Agent, Cache, Flows, Validator, VirtualFile } from "../src/index.ts"

const request: Agent.ValidationRequest = {
  path: "src/active.ts",
  language: "c-style",
  commentId: "status",
  commentStyle: "doc",
  commentBody: "Returns true for recently active users.",
  anchoredCodeRegion: "function active() { return false }",
  rubric: "Compare return values",
  modelId: "default"
}

it("the check DAG distinguishes read misses, stored hits and forced revalidation in the same engine", async () => {
  await Effect.runPromise(
    Effect.gen(function*() {
      const cache = yield* Cache.CommentCacheStore
      const cacheKey = Cache.computeCacheKey({ ...request, mode: "inline" })
      const pending = [{ key: "one", cacheKey, line: 1, column: 1, request }]
      const run = (readCache: boolean) =>
        Flows.CheckFileFlow.execute({ pending, readCache }, { executionId: randomUUID() })
      const cold = (yield* run(true)).outcomes.one
      expect(cold).toMatchObject({ hit: false, ok: false, diagnostics: [{ code: "stale-comment" }] })
      const warm = (yield* run(true)).outcomes.one
      expect(warm).toEqual({ ...cold, hit: true })
      const suggestedBody = "Returns false for recently active users."
      const verdict = { ok: true, suggestedBody, diagnostics: [] }
      yield* cache.set(cacheKey, { ...verdict, updatedAt: "2026-12-28" })
      expect((yield* run(true)).outcomes.one).toEqual({ hit: true, ...verdict })
      expect((yield* run(false)).outcomes.one).toEqual(cold)
      expect(yield* cache.size()).toBe(1)
      expect((yield* cache.get(cacheKey))?.suggestedBody).toBeUndefined()
    }).pipe(
      Effect.provide(Flows.makeFlowLayer()),
      Effect.provide(Agent.heuristicLayer),
      Effect.provide(Cache.memoryCacheLayer())
    )
  )
})

it("the render DAG projects sidecars, isolates unresolved entries, and reports real disk failures", async () => {
  const root = await Fs.mkdtemp(join(tmpdir(), "sc-projection-"))
  onTestFinished(() => Fs.rm(root, { force: true, recursive: true }))
  const path = "src/window.py"
  const source = "class Window:\n    pass\n"
  const sources = { [path]: source, "b.ts": "export const b = 2\n" }
  const entry = {
    id: "view",
    anchor: { kind: "symbol", symbol: "Window" },
    placement: "before",
    style: "line",
    body: "Owns the visible rows."
  } as const
  const doc = { source: path, version: 1, entries: [entry] } as const
  const unresolved = { ...entry, id: "gone", anchor: { kind: "symbol", symbol: "Gone" } } as const
  const partial = { [path]: { ...doc, entries: [unresolved, entry] } }
  const render = (payload: Parameters<typeof Flows.RenderVirtualFlow.execute>[0]) =>
    Flows.RenderVirtualFlow.execute(payload, { executionId: randomUUID() })
  await Effect.runPromise(
    Effect.gen(function*() {
      const tree = yield* render({ sources, sidecars: { [path]: doc } })
      expect(tree.files.get(path)?.content).toBe("# Owns the visible rows.\n" + source)
      expect([...tree.files.keys()]).toEqual(["b.ts", path])
      const failed = yield* Effect.flip(render({ sources, sidecars: partial }))
      expect(failed).toMatchObject({ reason: "dangling-anchor", commentId: "gone", path })
      const skipped = yield* render({ sources, sidecars: partial, onUnresolved: "skip" })
      expect(skipped.files.get(path)?.content).toBe(tree.files.get(path)?.content)
      expect(yield* VirtualFile.materializeTree(tree, root)).toEqual({ written: ["b.ts", path], drifted: [] })
      expect(yield* VirtualFile.materializeTree(tree, root, { check: true })).toEqual({ written: [], drifted: [] })
      yield* Effect.promise(async () => {
        const dest = join(root, path)
        await Fs.unlink(dest)
        await Fs.mkdir(dest)
      })
      expect(yield* Effect.flip(VirtualFile.materializeTree(tree, root))).toMatchObject({
        path: root,
        reason: "io-error"
      })
    }).pipe(
      Effect.provide(Flows.makeFlowLayer()),
      Effect.provide(Agent.heuristicLayer),
      Effect.provide(Cache.memoryCacheLayer())
    )
  )
})

it("the command backend distinguishes spawn, process, timeout, and reply failures", async () => {
  const diagnostics = [Validator.diagnostic(request.path, 1, "stale-comment", "Return value changed")]
  const run = (options: Agent.CommandAgentOptions, fix = false) =>
    Effect.runPromise(
      Effect.gen(function*() {
        const service = yield* Agent.AgentValidator
        return yield* Effect.flip(fix ? service.fix(request, diagnostics) : service.validate(request))
      }).pipe(Effect.provide(Agent.commandAgentLayer(options)))
    )
  const command = process.execPath
  const missing = { command: join(tmpdir(), "missing-" + randomUUID()) }
  expect((await run(missing)).message).toBe("Agent command failed to start (ENOENT)")
  expect((await run({ command, args: ["private\0argument"] })).message)
    .toBe("Agent command failed to start (ERR_INVALID_ARG_VALUE)")
  expect((await run({ command, args: ["--check"] })).message).toBe("Agent command exited 1")
  if (process.platform !== "win32") {
    const signal = await run({ command, args: ["-e", "process.kill(process.pid, 'SIGTERM')"] })
    expect(signal.message).toBe("Agent command killed by SIGTERM")
  }
  expect((await run({ command, args: ["--version"] })).message).toBe("Agent returned unreadable JSON reply.")
  expect((await run({ command, args: ["--version"] }, true)).message).toBe("Agent returned unreadable JSON fix reply.")
  expect((await run({ command, args: ["-e", "setTimeout(() => {}, 60000)"], timeoutMs: 50 })).message)
    .toBe("Agent command timed out after 50ms")
})

it("interrupting validation stops the running subprocess before its own timeout", async () => {
  const cwd = await Fs.mkdtemp(join(tmpdir(), "sc-interrupt-"))
  const controller = new AbortController()
  onTestFinished(async () => {
    controller.abort()
    await Fs.rm(cwd, { force: true, recursive: true })
  })
  const program = [
    "const { writeFileSync } = require(\"node:fs\")",
    "process.once(\"SIGTERM\", () => { writeFileSync(\"stopped\", \"SIGTERM\"); process.exit(0) })",
    "setTimeout(() => process.exit(2), 20000)",
    "writeFileSync(\"started\", \"ready\")"
  ].join("\n")
  const options = { cwd, command: process.execPath, args: ["-e", program] }
  const run = Effect.gen(function*() {
    const service = yield* Agent.AgentValidator
    return yield* service.validate(request)
  }).pipe(Effect.provide(Agent.commandAgentLayer(options)))
  const exit = Effect.runPromiseExit(run, { signal: controller.signal })
  await expect.poll(() => Fs.readdir(cwd), { timeout: 5000 }).toContain("started")
  controller.abort()
  expect((await exit)._tag).toBe("Failure")
  await expect.poll(() => Fs.readdir(cwd), { timeout: 5000 }).toContain("stopped")
  expect(await Fs.readFile(join(cwd, "stopped"), "utf8")).toBe("SIGTERM")
})
