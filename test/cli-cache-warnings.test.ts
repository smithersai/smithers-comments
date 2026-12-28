import * as Effect from "effect/Effect"
import { spawnSync } from "node:child_process"
import * as Fs from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, it, onTestFinished } from "vitest"
import { runCli } from "../src/Cli.ts"

const workspace = async () => {
  const cwd = await Fs.mkdtemp(join(tmpdir(), "sc-warnings-"))
  onTestFinished(() => Fs.rm(cwd, { recursive: true, force: true }))
  await Fs.mkdir(join(cwd, "src"))
  const source = "/** Returns 1 before rounding. */\nexport function value() { return 1 }\n"
  await Fs.writeFile(join(cwd, "src/value.ts"), source)
  const cache = join(cwd, "private-cache.json")
  const invoke = async (command: string, onWarning?: () => void) => {
    let out = ""
    let err = ""
    const exit = await Effect.runPromise(runCli([command, "--offline", "--json", "--cache", cache], {
      cwd,
      stdout: (text) => {
        out += text
      },
      stderr: (text) => {
        onWarning?.()
        err += text
      }
    }))
    expect(exit, err + out).toBe(0)
    return { report: JSON.parse(out), err }
  }
  return { cwd, cache, invoke }
}

it("routes cache read and write errors to injected stderr and keeps process stdout clean", async () => {
  const { cwd, cache, invoke } = await workspace()
  await Fs.mkdir(cache)
  const { err, report } = await invoke("check")
  expect(report).toMatchObject({ ok: true, cacheMisses: 1, diagnostics: [] })
  expect(err.split("\n")).toEqual([
    "smithers-comments: warning: Failed to read comments cache (EISDIR). Starting with an empty cache.",
    expect.stringMatching(/^smithers-comments: warning: Failed to write comments cache \([A-Z0-9_]{1,64}\)\.$/),
    ""
  ])

  // An ambient Effect logger can bypass both injected writers and corrupt real stdout.
  const bin = fileURLToPath(new URL("../bin/smithers-comments.mjs", import.meta.url))
  const child = spawnSync(process.execPath, [bin, "check", "--offline", "--json", "--cache", cache], {
    cwd,
    encoding: "utf8",
    timeout: 20_000
  })
  expect(child.error).toBeUndefined()
  expect(child.status, child.stderr).toBe(0)
  expect(JSON.parse(child.stdout)).toEqual(report)
  expect(child.stderr).toContain(err)
})

it("reports a truncated cache once, rebuilds it and stays quiet on cold and warm runs", async () => {
  const { cache, invoke } = await workspace()
  const cold = await invoke("check")
  expect(cold.err).toBe("")
  await Fs.writeFile(cache, `{"version":1,"entries":{"private-key":`)
  const recovered = await invoke("lint")
  expect(recovered.report).toEqual(cold.report)
  expect(recovered.err).toBe(
    "smithers-comments: warning: Invalid JSON in comments cache. Starting with an empty cache.\n"
  )
  const warm = await invoke("check")
  expect(warm.err).toBe("")
  expect(warm.report).toMatchObject({ cacheHits: 1, agentCalls: 0 })
})

it("summarizes rejected entries without exposing keys and distinguishes unsupported formats", async () => {
  const { cache, invoke } = await workspace()
  const entries = {
    valid: { ok: true, diagnostics: [], updatedAt: "2026-01-01" },
    "private-key": null,
    other: { diagnostics: ["private-message"] }
  }
  await Fs.writeFile(cache, JSON.stringify({ version: 1, entries }))
  const partial = await invoke("status")
  expect(partial.report.cacheEntries).toBe(1)
  expect(partial.err).toBe("smithers-comments: warning: Skipped 2 invalid comments cache entries.\n")

  await Fs.writeFile(cache, JSON.stringify({ version: 2, entries }))
  const unsupported = await invoke("status")
  expect(unsupported.report.cacheEntries).toBe(0)
  expect(unsupported.err).toBe(
    "smithers-comments: warning: Unsupported comments cache format. Starting with an empty cache.\n"
  )
})

it("still returns a JSON report when a cache warning writer throws", async () => {
  const { cache, invoke } = await workspace()
  await Fs.writeFile(cache, "{")
  let warnings = 0
  const { report } = await invoke("check", () => {
    warnings++
    throw new Error("writer unavailable")
  })
  expect(warnings).toBe(1)
  expect(report).toMatchObject({ ok: true, cacheMisses: 1 })
})
