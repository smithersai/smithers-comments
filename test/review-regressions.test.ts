import * as Effect from "effect/Effect"
import * as Fs from "node:fs/promises"
import * as Os from "node:os"
import * as Path from "node:path"
import { describe, expect, it } from "vitest"
import * as Agent from "../src/Agent.ts"
import * as Anchor from "../src/Anchor.ts"
import * as Cli from "../src/Cli.ts"
import { defaultConfig } from "../src/Config.ts"
import * as Extract from "../src/Extract.ts"
import * as Validator from "../src/Validator.ts"

const request: Agent.ValidationRequest = {
  path: "src/a.ts",
  language: "c-style",
  commentId: "c-1",
  commentStyle: "line",
  commentBody: "Explains the call.",
  anchoredCodeRegion: "run()",
  rubric: "accuracy",
  modelId: "test"
}

const extractFirst = (source: string, path = "sample.ts") =>
  Extract.extractFile(source, path, defaultConfig).sidecar!.entries[0]!

describe("anchor inference", () => {
  it("does not attach a statement comment to the next declaration", () => {
    const source = "// Must run before boot.\nregisterHandlers()\nfunction boot() {}\n"
    const inferred = extractFirst(source)
    expect(inferred.anchor).toEqual({ kind: "pattern", pattern: "registerHandlers()" })
    expect(inferred.line).toBe(1)
  })

  it("still reaches a declaration through decorators and attributes", () => {
    const decorated = "// Shared instance.\n@Injectable()\nclass Service {}\n"
    expect(extractFirst(decorated).anchor).toEqual({ kind: "symbol", symbol: "Service" })
    const attributed = "// Screen position.\n#[derive(Debug)]\nstruct Point {}\n"
    expect(extractFirst(attributed, "sample.rs").anchor).toEqual({ kind: "symbol", symbol: "Point" })
  })

  it("anchors to private fields and generator methods", () => {
    const field = "class Counter {\n  // Starts at zero.\n  #count = 0\n  run() {}\n}\n"
    expect(extractFirst(field).anchor).toEqual({ kind: "pattern", pattern: "#count = 0" })
    const generator = "class Bag {\n  // Insertion order.\n  *items() {}\n  run() {}\n}\n"
    expect(extractFirst(generator).anchor).toEqual({ kind: "pattern", pattern: "*items() {}" })
  })

  it("keeps private fields in the code supplied to inline validation", () => {
    const source = "class Counter {\n  // Starts at zero.\n  #count = 0\n  run() {}\n}\n"
    const result = Validator.validateStructuralInline(source, "sample.ts")
    expect(result.comments[0]!.codeRegion).toContain("#count = 0")
  })

  it("includes private fields in the code hash", () => {
    const hashOf = (limit: number) => {
      const source = `class C {\n  #limit = ${limit}\n}\n`
      const resolved = Anchor.resolveAnchorSync(source, "c-style", { kind: "symbol", symbol: "C" }, "before")
      if (!resolved.ok) throw new Error(resolved.message)
      return resolved.anchor.codeHash
    }
    expect(hashOf(5)).not.toBe(hashOf(10))
  })
})

describe("symbol extraction", () => {
  it("indexes multiline Python functions", () => {
    const source = "def connect(\n    host,\n    port,\n):\n    pass\n"
    expect(Anchor.extractSymbols(source, "hash")).toEqual([
      { name: "connect", line: 1, params: ["host", "port"], callable: true, paramsComplete: true }
    ])
    const resolved = Anchor.resolveAnchorSync(source, "hash", { kind: "symbol", symbol: "connect" }, "before")
    expect(resolved.ok).toBe(true)
  })

  it("names const enums", () => {
    const names = Anchor.extractSymbols("export const enum Color { Red }\n", "c-style").map((s) => s.name)
    expect(names).toEqual(["Color"])
  })
})

describe("agent replies", () => {
  it("ignores an unrelated fenced object after the verdict", () => {
    const reply = "{\"ok\":true,\"diagnostics\":[]}\n\n```json\n{\"example\":1}\n```\n"
    expect(Agent.parseAgentReply(request, reply)).toEqual({ ok: true, diagnostics: [] })
  })

  it("recovers a verdict inside rejected balanced objects at every tested depth", () => {
    const suggestedBody = JSON.stringify({ text: "a } brace and a { brace" })
    const verdict = { ok: true, diagnostics: [], suggestedBody }
    for (let depth = 1; depth <= 32; depth++) {
      const nested = "{invalid ".repeat(depth) + JSON.stringify(verdict) + "}".repeat(depth)
      const reply = "earlier {\"ok\":false} then " + nested + " followed by {\"example\":1}"
      expect(Agent.parseAgentReply(request, reply)).toEqual(verdict)
    }
  })

  it("decodes a character split across stdout chunks", async () => {
    const script = [
      "const body = 'caf' + String.fromCharCode(233)",
      "const reply = Buffer.from(JSON.stringify({ ok: true, diagnostics: [], suggestedBody: body }))",
      "const split = reply.indexOf(0xc3) + 1",
      "process.stdout.write(reply.subarray(0, split))",
      "setTimeout(() => process.stdout.write(reply.subarray(split)), 100)"
    ].join("\n")
    const layer = Agent.commandAgentLayer({ command: process.execPath, args: ["-e", script] })
    const response = await Effect.runPromise(
      Effect.gen(function*() {
        const agent = yield* Agent.AgentValidator
        return yield* agent.validate(request)
      }).pipe(Effect.provide(layer))
    )
    expect(response.suggestedBody).toBe("caf\u00e9")
  })
})

describe("unsupported --dry-run", () => {
  const withDirectory = async (use: (cwd: string) => Promise<void>) => {
    const cwd = await Fs.mkdtemp(Path.join(Os.tmpdir(), "smithers-comments-"))
    try {
      await use(cwd)
    } finally {
      await Fs.rm(cwd, { recursive: true, force: true })
    }
  }

  const run = async (cwd: string, argv: ReadonlyArray<string>) => {
    let stderr = ""
    const code = await Effect.runPromise(Cli.runCli(argv, {
      cwd,
      stdout: () => {},
      stderr: (text) => {
        stderr += text
      }
    }))
    return { code, stderr }
  }

  it("rejects init without writing", () =>
    withDirectory(async (cwd) => {
      const result = await run(cwd, ["init", "--dry-run"])
      expect(result.code).toBe(2)
      expect(result.stderr).toContain("--dry-run is not supported by 'init'")
      expect(await Fs.readdir(cwd)).toEqual([])
    }))

  it("rejects in-place render without changing source or sidecars", () =>
    withDirectory(async (cwd) => {
      const source = "run()\n"
      const sidecar =
        "---\nsource: src/a.ts\nversion: 1\n---\n\n## @c-1\nanchor: line 1\nplacement: before\nstyle: line\n\nWhy it runs.\n"
      const sourcePath = Path.join(cwd, "src/a.ts")
      const sidecarPath = Path.join(cwd, ".comments/src/a.ts.md")
      await Fs.mkdir(Path.dirname(sourcePath), { recursive: true })
      await Fs.mkdir(Path.dirname(sidecarPath), { recursive: true })
      await Fs.writeFile(sourcePath, source)
      await Fs.writeFile(sidecarPath, sidecar)
      const result = await run(cwd, ["render", "--mode", "external", "--in-place", "--remove-sidecars", "--dry-run"])
      expect(result.code).toBe(2)
      expect(await Fs.readFile(sourcePath, "utf8")).toBe(source)
      expect(await Fs.readFile(sidecarPath, "utf8")).toBe(sidecar)
    }))
})
