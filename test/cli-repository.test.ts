import * as Effect from "effect/Effect"
import * as Fs from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { expect, it, onTestFinished, vi } from "vitest"
import { Cli, Config, Extract, Sidecar } from "../src/index.ts"

const workspace = async () => {
  const cwd = await Fs.mkdtemp(join(tmpdir(), "sc-commands-"))
  onTestFinished(() => Fs.rm(cwd, { force: true, recursive: true }))
  const write = async (path: string, source: string) => {
    await Fs.mkdir(dirname(join(cwd, path)), { recursive: true })
    await Fs.writeFile(join(cwd, path), source)
  }
  const read = (path: string) => Fs.readFile(join(cwd, path), "utf8")
  const invoke = async (code: number, ...args: Array<string>) => {
    let out = ""
    let err = ""
    const status = await Effect.runPromise(Cli.runCli(args, {
      cwd,
      stdout: (text) => {
        out += text
      },
      stderr: (text) => {
        err += text
      }
    }))
    expect(status, args.join(" ") + "\n" + err + out).toBe(code)
    return { out, err }
  }
  return { cwd, invoke, write, read }
}

it("render help explains destinations and read-only options without touching the workspace", async () => {
  const { cwd, invoke } = await workspace()
  const help = await invoke(0, "render", "--help")
  expect(help.err).toBe("")
  expect(help.out).toContain("smithers-comments render [paths...]")
  expect(help.out).toContain("in memory")
  expect(help.out).toContain("mutually exclusive")
  expect(help.out).toMatch(/--file <path>.*stdout/)
  expect(help.out).toMatch(/--out <dir>.*write/i)
  expect(help.out).toMatch(/--in-place .*source files/)
  expect(help.out).toMatch(/--check .*requires --out/i)
  expect(help.out).toMatch(/--remove-sidecars .*requires --in-place/i)
  expect(help.out).toContain("smithers-comments render --out .smithers/comments-view --check")
  expect(await invoke(0, "render", "-h", "--out", "view", "--config", "absent.json")).toEqual(help)
  const globalHelp = await invoke(0, "--help")
  expect(globalHelp.out).toContain("Global options:")
  expect(await invoke(0)).toEqual(globalHelp)
  expect(await invoke(0, "render", "--version")).toEqual(await invoke(0, "-v"))
  expect(await Fs.readdir(cwd)).toEqual([])
})

it("CLI reports conflicting and incomplete options before touching the workspace", async () => {
  const { cwd, invoke } = await workspace()
  expect(await Cli.runCliMain(["--version"], cwd)).toBe(0)
  expect(await Cli.runCliMain(["status", "--unknown"], cwd)).toBe(2)
  expect((await invoke(0, "-h")).out).toContain("Usage:")
  expect((await invoke(0, "-v")).out).toMatch(/^\d+\.\d+\.\d+/)
  for (
    const [message, ...args] of [
      ["unknown command", "unknown"],
      ["Unknown flag", "status", "--unknown"],
      ["Missing value", "init", "--dir", "--json"],
      ["Missing value", "render", "--file="],
      ["invalid --mode", "init", "--mode=invalid"],
      ["not supported", "render", "--dry-run"],
      ["not supported", "init", "--dry-run"],
      ["mutually exclusive", "render", "--out", "view", "--in-place"],
      ["mutually exclusive", "render", "--file", "src.ts", "--out=view"],
      ["requires --in-place", "render", "--remove-sidecars"],
      ["requires --out", "render", "--check"],
      ["Unable to read config", "check", "--config=settings.json"],
      ["commentsDir", "init", "--dir=."],
      ["commentsDir", "status", "--dir=."]
    ]
  ) {
    const result = await invoke(2, ...args)
    expect(result.err).toContain(message!)
    expect(result.out).toBe("")
  }
  expect(await Fs.readdir(cwd)).toEqual([])
})

it("external mode projects selected sources, detects drift and restores prose without duplicating pragmas", async () => {
  const { cwd, invoke, write, read } = await workspace()
  const path = "src/window.py"
  const original = "#!/usr/bin/env python3\n# @ref Window owns the visible records.\nclass Window:\n    pass\n"
  await write(path, original)
  await write("src/empty.ts", "export const x = 1\n")
  await write("data.ts", "binary\0")
  await write("another.ts", "export const other = true\n")
  const init = await invoke(0, "init", "--mode=external", "--json")
  expect(JSON.parse(init.out)).toMatchObject({ mode: "external", commentsDir: ".comments" })
  expect((await invoke(3, "init")).err).toContain("already exists")
  const before = await invoke(0, "status", "--json")
  expect(JSON.parse(before.out)).toMatchObject({
    configExists: true,
    sourceFiles: 2,
    inlineComments: 1,
    pragmasPreserved: 1,
    externalComments: 0
  })
  expect((await invoke(0, "extract", "--dry-run", "--", "src")).out).toContain("files: 2  extracted: 1")
  expect(await read(path)).toBe(original)
  const extract = await invoke(0, "extract", "--json", "src", path)
  expect(JSON.parse(extract.out)).toMatchObject({ filesProcessed: 2, commentsExtracted: 1, sidecarsWritten: 1 })
  const sidecar = ".comments/src/window.py.md"
  const storedDoc = await read(sidecar)
  expect(storedDoc).toContain("anchor: symbol Window\n")
  expect(storedDoc).toContain("## @Window-comment")
  await invoke(0, "check", "--offline")
  // Old extractions wrote the trailing delimiter into the symbol. The migration is read-only.
  const legacy = storedDoc.replace("symbol Window\n", "symbol Window:\n")
  await write(sidecar, legacy)
  await invoke(0, "check", "--offline")
  const status = await invoke(0, "status", "--dir=.comments")
  expect(status.out).toContain("sidecars: 1  inline: 0  external: 1  pragmas: 1")
  const projected = await invoke(0, "render", "--file", path)
  expect(projected.out).toBe(original)
  expect(await read(sidecar)).toBe(legacy)
  const tree = await invoke(0, "render", "--out", join(cwd, ".smithers/comments-view"), ".")
  expect(tree.out).toContain("files: 3  commentsInjected: 1")
  const stored = ".smithers/comments-view/" + path
  expect(await read(stored)).toBe(original)
  const check = ["render", "--check", "--out=.smithers/comments-view", "--json", "."]
  const current = JSON.parse((await invoke(0, ...check)).out)
  expect(current.driftedFiles).toEqual([])
  await write(stored, "obsolete")
  const drift = await invoke(1, ...check)
  expect(drift.err).toContain("virtual drift in " + path)
  expect(JSON.parse(drift.out)).toMatchObject({ treeDigest: current.treeDigest, driftedFiles: [path] })
  expect(await read(stored)).toBe("obsolete")
  await invoke(0, "render", "src", "--in-place", "--remove-sidecars")
  expect(await read(path)).toBe(original)
  await expect(read(".comments/src/window.py.md")).rejects.toMatchObject({ code: "ENOENT" })
})

it("reports discovery errors by command and preserves files after failed output writes", async () => {
  const { cwd, invoke, write, read } = await workspace()
  await write("occupied", "existing")
  await write("src/t.ts", "// Preserve the incoming order.\nexport const n = 1\n")
  expect((await invoke(3, "init", "--config", join(cwd, "occupied/invalid.json"))).err).toContain("init failed")
  expect((await invoke(3, "render", "--file=occupied")).err).toContain("unsupported")
  expect((await invoke(3, "render", "--out=occupied")).err).toContain("render failed")
  expect(await read("occupied")).toBe("existing")
  for (const command of ["check", "fix", "extract", "render"]) {
    const result = await invoke(command === "check" || command === "fix" ? 4 : 3, command, "--offline", "absent.ts")
    expect(result.err).toContain(command + " failed: discover")
  }
  await write(".comments", "not a directory")
  for (const command of ["status", "check", "extract", "render"]) {
    const result = await invoke(command === "check" ? 4 : 3, command, "--offline", "--mode=external")
    expect(result.err).toContain(command + " failed: discover sidecars")
  }
  expect(await read(".comments")).toBe("not a directory")
})

it("checks, previews, repairs and rechecks a literal claim through the public CLI", async () => {
  const { invoke, write, read, cwd } = await workspace()
  const original = "/** Returns true for archived tasks. */\nexport function archived() { return false }\n"
  const file = "src/task.ts"
  await write(file, original)
  const check = await invoke(1, "lint", file, "--offline", "--cache", join(cwd, "cache.json"))
  expect(check.out).toContain(file + ":1  error  [stale-comment]")
  const preview = await invoke(0, "fix", file, "--dry-run", "--offline", "--json")
  expect(JSON.parse(preview.out)).toMatchObject({ filesChanged: 1, editsApplied: 1 })
  expect(await read(file)).toBe(original)
  const fix = await invoke(0, "fix", "--offline")
  expect(fix.out).toContain("filesChanged: 1  editsApplied: 1")
  const repaired = "/**\n * Returns false for archived tasks.\n */\nexport function archived() { return false }\n"
  expect(await read(file)).toBe(repaired)
  const after = await invoke(0, "check", "--strict", "--offline", "--no-cache", "--json")
  expect(JSON.parse(after.out)).toMatchObject({ diagnostics: [], commentsChecked: 1, cacheHits: 0, agentCalls: 1 })
})

it("selects valid sidecars in isolation and reports both malformed and orphaned documents in a full check", async () => {
  const { invoke, write, read } = await workspace()
  const file = "src/main.ts"
  const source = "export const one = 1\n"
  await write(file, source)
  const doc = (source: string) => Sidecar.formatSidecar({ source, version: 1, entries: [] })
  await write(".comments/src/a.ts.md", "parse error")
  await write(".comments/src/b.ts.md", doc("src/elsewhere.ts"))
  await write(".comments/src/c.ts.md", doc("src/c.ts"))
  await write(".comments/src/misc.txt", "not a document")
  const mode = "--mode=external"
  expect((await invoke(0, "render", mode, "--file", file)).out).toBe(source)
  const report = await invoke(1, "check", mode, "--offline", "--json")
  expect(JSON.parse(report.out).diagnostics).toMatchObject([
    { file: ".comments/src/a.ts.md", code: "malformed-sidecar" },
    { file: ".comments/src/b.ts.md", code: "malformed-sidecar", message: expect.stringContaining("does not match") },
    { file: ".comments/src/c.ts.md", code: "orphan-sidecar" }
  ])
  for (const command of ["extract", "render"]) {
    expect((await invoke(3, command, mode)).err).toContain("malformed-sidecar")
  }
  expect(await read(file)).toBe(source)
})

it("distinguishes absent commands, broken arguments and unreadable replies from offline runs", async () => {
  const { invoke, write } = await workspace()
  const key = "SMITHERS_COMMENTS_AGENT_CMD"
  const previous = process.env[key]
  onTestFinished(() => {
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
  })
  await write(".smithers/comments.json", JSON.stringify({ agent: "smithers", checkRefs: false }))
  await write("src/test.ts", "// Preserve the stable order.\nexport const n = 1\n")
  for (
    const [value, problem] of [["  ", "not configured"], ["'open", "single quote"], ["\"open", "double quote"]] as const
  ) {
    process.env[key] = value
    for (const command of ["check", "fix"]) expect((await invoke(4, command)).err).toContain(problem)
  }
  for (const flag of ["--ver\\sion", "\"--ver\\sion\""]) {
    process.env[key] = "\"" + process.execPath + "\" " + flag
    expect((await invoke(4, "check")).err).toContain("unreadable JSON")
  }
  await invoke(0, "check", "--offline")
  await write(".smithers/comments.json", JSON.stringify({ agent: "none" }))
  expect(JSON.parse((await invoke(0, "check", "--json")).out)).toMatchObject({ agentCalls: 0, commentsChecked: 1 })
})

it("reports agent failures without copying private command or output into check and fix errors", async () => {
  const { invoke, write, read } = await workspace()
  const key = "SMITHERS_COMMENTS_AGENT_CMD"
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  const source = "// Preserve the stable order.\nexport const n = 1\n"
  await write(".smithers/comments.json", JSON.stringify({ agent: "smithers" }))
  await write("src/test.ts", source)
  await write(
    "private-agent.cjs",
    `
    const prompt = require("node:fs").readFileSync(0, "utf8")
    const repair = prompt.startsWith("Repair ")
    if (process.argv[2] === "fix" && !repair) {
      console.log(JSON.stringify({ ok: false, diagnostics: [] }))
    } else {
      console.error("private-stderr\\n".repeat(65536))
      console.log("private-stdout")
      process.exitCode = repair ? 24 : 23
    }
  `
  )
  for (const command of ["check", "fix"]) {
    vi.stubEnv(key, "./private-missing-agent")
    const missing = await invoke(4, command)
    expect(missing.out).toBe("")
    expect(missing.err).toContain("Agent command failed to start (ENOENT)")
    expect(missing.err).not.toContain("private-")

    vi.stubEnv(key, `${JSON.stringify(process.execPath)} private-agent.cjs ${command}`)
    const failed = await invoke(4, command, "--json")
    expect(failed.out).toBe("")
    expect(failed.err).toContain(`Agent command exited ${command === "fix" ? 24 : 23}`)
    expect(failed.err).not.toContain("private-")
  }
  expect(await read("src/test.ts")).toBe(source)
})

it("rolls back sidecars byte-for-byte if the source cannot be replaced and retries without losing entries", async () => {
  const { cwd, write, read } = await workspace()
  const path = "src/report.ts"
  const original = "// Match the source order.\nexport const row = 1\n"
  const extracted = Extract.extractFile(original, path, Config.defaultConfig)
  const sidecar = extracted.sidecarPath
  const previous = Extract.extractFile(original.replace("source", "input"), path, Config.defaultConfig).sidecar!
  const raw = Sidecar.formatSidecar(previous).replaceAll("\n", "\r\n")
  const sourcePath = join(cwd, path)
  await Fs.mkdir(sourcePath, { recursive: true })
  for (const prior of [undefined, previous]) {
    if (prior) await write(sidecar, raw)
    const err = await Effect.runPromise(Effect.flip(Extract.writeExtractedFile(cwd, extracted, prior, false)))
    expect(err).toMatchObject({ operation: "extract", path })
    expect(await Fs.readdir(join(cwd, "src"))).toEqual(["report.ts"])
    if (prior) expect(await read(sidecar)).toBe(raw)
    else await expect(read(sidecar)).rejects.toMatchObject({ code: "ENOENT" })
  }
  await Fs.rmdir(sourcePath)
  await write(path, original)
  const target = join(cwd, sidecar)
  await Fs.unlink(target)
  await Fs.mkdir(target)
  const failedRead = await Effect.runPromise(Effect.flip(Extract.writeExtractedFile(cwd, extracted, undefined, false)))
  expect(failedRead).toMatchObject({ operation: "extract", path })
  expect(await read(path)).toBe(original)
  await Fs.rmdir(target)
  await write(sidecar, raw)
  expect(await Effect.runPromise(Extract.writeExtractedFile(cwd, extracted, previous, false))).toBe(true)
  expect(await read(path)).toBe(extracted.cleanCode)
  const merged = await Effect.runPromise(Sidecar.parseSidecar(await read(sidecar), sidecar))
  expect(merged.entries).toMatchObject([
    { id: "row-comment", body: "Match the input order." },
    { id: "row-comment-2", body: "Match the source order." }
  ])
  expect(await Fs.readdir(join(cwd, ".comments/src"))).toEqual(["report.ts.md"])
})

it("repairs multiple inline comments in one pass and removes an empty external sidecar", async () => {
  const { invoke, write, read } = await workspace()
  const file = "src/missing.ts"
  const original = "// TODO:\r\n// FIXME:\r\n// Leave the fallback in place.\r\nexport const flag = true\r\n"
  await write(file, original)
  const fix = JSON.parse((await invoke(0, "fix", "--offline", "--json", file)).out)
  expect(fix.edits).toMatchObject([{ kind: "remove-comment", line: 1 }, { kind: "remove-comment", line: 2 }])
  expect(await read(file)).toBe("// Leave the fallback in place.\r\nexport const flag = true\r\n")
  await write(file, "// TODO:\nexport const flag = true\n")
  await invoke(0, "extract", file)
  const sidecar = ".comments/src/missing.ts.md"
  expect(await read(sidecar)).toContain("TODO:")
  const args = ["fix", "--offline", "--json", "--mode=external"]
  const preview = await invoke(0, ...args, "--dry-run")
  expect(JSON.parse(preview.out)).toMatchObject({ filesChanged: 1, editsApplied: 1 })
  expect(await read(sidecar)).toContain("TODO:")
  await invoke(0, ...args)
  await expect(read(sidecar)).rejects.toMatchObject({ code: "ENOENT" })
  expect(await read(file)).toBe("export const flag = true\n")
  expect(JSON.parse((await invoke(0, ...args)).out)).toMatchObject({ editsApplied: 0 })
})
