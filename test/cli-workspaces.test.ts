import { execFile } from "node:child_process"
import * as Fs from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, it, onTestFinished } from "vitest"

const bin = fileURLToPath(new URL("../bin/smithers-comments.mjs", import.meta.url))
const sample = "// Retain order when timestamps match.\nexport const rank = 2\n"
const file = "src/rank.ts"
const sidecar = ".comments/src/rank.ts.md"

const workspace = async () => {
  const root = await Fs.mkdtemp(join(tmpdir(), "comments-cli-"))
  onTestFinished(() => Fs.rm(root, { recursive: true, force: true }))
  const write = async (path: string, text: string) => {
    await Fs.mkdir(dirname(join(root, path)), { recursive: true })
    await Fs.writeFile(join(root, path), text)
  }
  const read = (path: string) => Fs.readFile(join(root, path), "utf8")
  const absent = (path: string) => expect(Fs.stat(join(root, path))).rejects.toMatchObject({ code: "ENOENT" })
  const run = (code: number, ...args: Array<string>) =>
    new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      execFile(process.execPath, [bin, "--offline", ...args], {
        cwd: root,
        encoding: "utf8",
        timeout: 20_000,
        env: { ...process.env, NO_COLOR: "1" }
      }, (error, stdout, stderr) => {
        const actual = error === null ? 0 : error.code
        if (actual !== code) {
          reject(error ?? new Error(`Expected exit ${code} from ${args.join(" ")}, got success: ${stdout}`))
        } else resolve({ stdout, stderr })
      })
    })
  const json = async (code: number, ...args: Array<string>) => JSON.parse((await run(code, "--json", ...args)).stdout)
  return { write, read, absent, run, json }
}

it("initializes a nested workspace with equals-form flags without writing to the caller", async () => {
  const { write, read, absent, json } = await workspace()
  await write("app one/src/rank.ts", sample)
  const args = ["--cwd=app one", "--config=settings/comments.json"]
  expect(await json(0, "init", ...args, "--mode=external", "--dir=.notes")).toEqual({
    configPath: "settings/comments.json",
    mode: "external",
    commentsDir: ".notes"
  })
  expect(JSON.parse(await read("app one/settings/comments.json"))).toMatchObject({ mode: "external" })
  expect(await json(0, "status", ...args)).toMatchObject({ sourceFiles: 1, configExists: true, inlineComments: 1 })
  await absent("settings")
})

it("forces a clean reinitialization while leaving existing sidecar prose intact", async () => {
  const { write, read, json } = await workspace()
  await write(".smithers/comments.json", "unfinished")
  await write(sidecar, "draft")
  expect(await json(0, "init", "--force")).toMatchObject({ mode: "inline" })
  expect(JSON.parse(await read(".smithers/comments.json"))).toMatchObject({ version: 1, mode: "inline" })
  expect(await read(sidecar)).toBe("draft")
})

it("reports effective overrides without persisting them to a selected config", async () => {
  const { write, read, json } = await workspace()
  const config = JSON.stringify({ version: 1, mode: "inline", commentsDir: ".notes" })
  await write("project.json", config)
  expect(await json(0, "status", "--config", "project.json", "--mode=external", "--dir=.review", "--cache=local.json"))
    .toMatchObject({ mode: "external", commentsDir: ".review", cachePath: "local.json", configExists: true })
  expect(await read("project.json")).toBe(config)
})

it("recognizes an explicit file after the option terminator outside default discovery globs", async () => {
  const { write, json } = await workspace()
  await write("-draft.ts", sample)
  await write(file, "//\n")
  expect(await json(0, "check", "--", "-draft.ts")).toMatchObject({ filesScanned: 1, commentsChecked: 1, ok: true })
})

it("checks overlapping selectors only once and skips unrelated diagnostics", async () => {
  const { write, json } = await workspace()
  await write(file, sample)
  await write("lib/bad.ts", "//\n")
  expect(await json(0, "lint", "src", file, file)).toMatchObject({
    filesScanned: 1,
    commentsChecked: 1,
    diagnostics: []
  })
})

it("emits the file and source line in a human-readable failing check", async () => {
  const { write, run } = await workspace()
  await write(file, "export const rank = 2\n//\n")
  const { stdout } = await run(1, "check")
  expect(stdout).toContain("src/rank.ts:2  error")
  expect(stdout).toContain("smithers-comments check (mode: inline)")
  expect(stdout).toContain("files: 1")
})

it("bypasses a warm custom cache on demand without falling back to the default file", async () => {
  const { write, json, absent } = await workspace()
  await write(file, sample)
  const args = ["check", "--cache=state/review.json"]
  expect(await json(0, ...args)).toMatchObject({ cacheMisses: 1 })
  expect(await json(0, ...args)).toMatchObject({ cacheHits: 1 })
  expect(await json(0, ...args, "--no-cache")).toMatchObject({ cacheHits: 0, cacheMisses: 1 })
  await absent(".smithers/comments-cache.json")
})

it("previews extraction counts without touching either source or sidecar directory", async () => {
  const { write, read, json, absent } = await workspace()
  const source = "// SPDX-License-Identifier: MIT\n" + sample
  await write(file, source)
  expect(await json(0, "extract", "--dry-run")).toMatchObject({
    dryRun: true,
    filesProcessed: 1,
    commentsExtracted: 1,
    pragmasPreserved: 1,
    sidecarsWritten: 1
  })
  expect(await read(file)).toBe(source)
  await absent(".comments")
})

it("repeating extraction on a stripped file leaves its stored document byte-for-byte unchanged", async () => {
  const { write, read, json } = await workspace()
  await write(file, sample)
  await json(0, "extract")
  const before = await read(sidecar)
  expect(before).toContain("Retain order")
  expect(await json(0, "extract")).toMatchObject({ commentsExtracted: 0, sidecarsWritten: 0 })
  expect(await read(sidecar)).toBe(before)
})

it("merges newly added commentary with an earlier extraction of the same symbol", async () => {
  const { write, read, json, run } = await workspace()
  await write(file, sample)
  await json(0, "extract")
  await write(file, "// Resolve ties before pagination.\n" + await read(file))
  expect(await json(0, "extract")).toMatchObject({ commentsExtracted: 1 })
  const { stdout } = await run(0, "render", "--file", file)
  expect(stdout.match(/Retain order/g)).toHaveLength(1)
  expect(stdout.match(/Resolve ties/g)).toHaveLength(1)
})

it("returns a report instead of source text for a JSON single-file projection", async () => {
  const { write, json, read } = await workspace()
  await write(file, sample)
  await write("src/other.ts", "export const other = 3\n")
  await json(0, "extract")
  expect(await json(0, "render", "--file=" + file)).toMatchObject({
    filesRendered: 1,
    commentsInjected: 1,
    driftedFiles: []
  })
  expect(await read(file)).not.toContain("Retain order")
})

it("isolates an unrelated malformed sidecar when rendering a selected file", async () => {
  const { write, run } = await workspace()
  await write(file, sample)
  await write("src/other.ts", "export const other = 3\n")
  await write(".comments/src/other.ts.md", "unfinished draft")
  expect((await run(3, "render")).stderr).toContain("malformed-sidecar")
  expect((await run(0, "render", "--file", file)).stdout).toBe(sample)
})

it("reports missing and stale output files without repairing either during a drift check", async () => {
  const { write, run, read, absent } = await workspace()
  await write(file, sample)
  await write("src/other.ts", "export const other = 3\n")
  await write("preview/src/rank.ts", "old")
  const { stdout, stderr } = await run(1, "render", "--json", "--out", "preview", "--check")
  expect(JSON.parse(stdout).driftedFiles.sort()).toEqual(["src/other.ts", file])
  expect(stderr).toContain("virtual drift")
  expect(await read("preview/src/rank.ts")).toBe("old")
  await absent("preview/src/other.ts")
})

it("restores and removes sidecars only for the in-place selection", async () => {
  const { write, json, read, absent } = await workspace()
  await write(file, sample)
  await write("src/other.ts", "// Preserve stable indexes.\nexport const other = 3\n")
  await json(0, "extract")
  expect(await json(0, "render", "--in-place", "--remove-sidecars", file)).toMatchObject({ filesRendered: 1 })
  expect(await read(file)).toContain("Retain order")
  await absent(sidecar)
  expect(await read("src/other.ts")).not.toContain("Preserve stable")
  expect(await read(".comments/src/other.ts.md")).toContain("Preserve stable")
})

it("reclassifies a cached warning as a strict failure without changing its severity", async () => {
  const { write, json } = await workspace()
  await write(file, "// rank\nexport const rank = 2\n")
  const normal = await json(0, "check")
  expect(normal.diagnostics).toMatchObject([{ severity: "warning", code: "redundant-comment" }])
  const strict = await json(1, "check", "--strict")
  expect(strict).toMatchObject({ ok: false, cacheHits: 1, agentCalls: 0 })
  expect(strict.diagnostics).toEqual(normal.diagnostics)
})

it("previews a targeted fix without writing unrelated files or applying its planned edits", async () => {
  const { write, json, read } = await workspace()
  const source = "//\nexport const rank = 2\n"
  await write(file, source)
  await write("src/other.ts", source)
  const planned = await json(0, "fix", "--dry-run", file)
  expect(planned).toMatchObject({ dryRun: true, filesChanged: 1 })
  expect(planned.editsApplied).toBeGreaterThan(0)
  expect(await read(file)).toBe(source)
  const applied = await json(0, "fix", file)
  expect(applied.editsApplied).toBe(planned.editsApplied)
  expect(await read(file)).not.toBe(source)
  expect(await read("src/other.ts")).toBe(source)
})
