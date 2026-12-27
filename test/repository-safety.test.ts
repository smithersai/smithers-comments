import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Fs from "node:fs/promises"
import * as Os from "node:os"
import * as Path from "node:path"
import { Agent, Cache, Cli, Config, Extract, Flows, Sidecar } from "../src/index.ts"

type Files = Readonly<Record<string, string>>

const writeFiles = async (root: string, files: Files): Promise<void> => {
  for (const [rel, content] of Object.entries(files)) {
    await Fs.mkdir(Path.dirname(Path.join(root, rel)), { recursive: true })
    await Fs.writeFile(Path.join(root, rel), content, "utf8")
  }
}

/** Every file under root, so leaked temp files and unexpected writes or deletions are visible. */
const readTree = async (root: string): Promise<Record<string, string>> => {
  const files: Record<string, string> = {}
  for (const entry of await Fs.readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const full = Path.join(entry.parentPath, entry.name)
    files[Path.relative(root, full).replaceAll("\\", "/")] = await Fs.readFile(full, "utf8")
  }
  return files
}

const withRepo = async (files: Files, run: (root: string) => Promise<void>): Promise<void> => {
  const root = await Fs.mkdtemp(Path.join(Os.tmpdir(), "sc-safety-"))
  try {
    await writeFiles(root, files)
    await run(root)
  } finally {
    await Fs.rm(root, { recursive: true, force: true })
  }
}

const cli = async (cwd: string, ...args: ReadonlyArray<string>) => {
  let stdout = ""
  let stderr = ""
  const code = await Effect.runPromise(Cli.runCli(args, {
    cwd,
    stdout: (text) => {
      stdout += text
    },
    stderr: (text) => {
      stderr += text
    }
  }))
  return { code, stdout, stderr }
}

const externalConfig: Config.CommentsConfig = {
  ...Config.defaultConfig,
  mode: "external",
  agent: "smithers"
}

const feeInline = [
  "// Fees are quoted in basis points, so callers must not pre-scale.",
  "export function fee(amount: number) {",
  "  return amount * 2",
  "}",
  ""
].join("\n")
const taxInline = [
  "// Tax is rounded per line item to match the ledger export.",
  "export function tax(amount: number) {",
  "  return amount * 3",
  "}",
  ""
].join("\n")

describe("extract file safety", () => {
  for (const [name, eol] of [["LF", "\n"], ["CRLF", "\r\n"]] as const) {
    it(`merges a second extraction into the existing sidecar without losing comments (${name})`, () => {
      const first = [
        "// SPDX-License-Identifier: MIT",
        "// Fees are quoted in basis points.",
        "export function fee(amount: number) {",
        "  return amount * 2",
        "}",
        ""
      ]
      // The new comment lands on the same symbol, so its natural ID collides with the stored one.
      const second = [
        ...first.slice(0, 2),
        "/* Callers must not pre-scale the amount. */",
        ...first.slice(2, 5),
        "",
        "// Tax is rounded per line item.",
        "export function tax(amount: number) {",
        "  return amount * 3",
        "}",
        ""
      ].join(eol)

      return withRepo({ "src/fee.ts": first.join(eol) }, async (root) => {
        expect(await cli(root, "extract")).toMatchObject({ code: 0, stderr: "" })
        expect((await readTree(root))["src/fee.ts"]).toBe(first.filter((_line, i) => i !== 1).join(eol))

        // A teammate then adds two comments to the clean source.
        await writeFiles(root, { "src/fee.ts": second.replace(`${first[1]!}${eol}`, "") })
        expect(await cli(root, "extract")).toMatchObject({ code: 0, stderr: "" })

        const stored = await Effect.runPromise(
          Sidecar.parseSidecar((await readTree(root))[".comments/src/fee.ts.md"]!)
        )
        expect(stored.entries.map((entry) => entry.body).sort()).toEqual([
          "Callers must not pre-scale the amount.",
          "Fees are quoted in basis points.",
          "Tax is rounded per line item."
        ])

        expect(await cli(root, "render", "--in-place", "--remove-sidecars")).toMatchObject({ code: 0, stderr: "" })
        expect(await readTree(root)).toEqual({ "src/fee.ts": second })
      })
    })
  }

  it("reports extraction work under --dry-run without touching the repository", () =>
    withRepo({ "src/fee.ts": feeInline }, async (root) => {
      const run = await cli(root, "extract", "--dry-run", "--json")
      expect(run.code).toBe(0)
      expect(JSON.parse(run.stdout)).toMatchObject({ dryRun: true, commentsExtracted: 1, sidecarsWritten: 1 })
      expect(await readTree(root)).toEqual({ "src/fee.ts": feeInline })
    }))

  for (
    const [name, sidecar] of [
      ["unparseable", "hand-written notes that are not a sidecar\n"],
      ["mismatched", "---\nsource: src/other.ts\nversion: 1\n---\n"]
    ] as const
  ) {
    it(`refuses to strip any source when an existing sidecar is ${name}`, () => {
      // fee.ts sorts first and is healthy: it must not be stripped before tax.ts is found to be broken.
      const files = { "src/fee.ts": feeInline, "src/tax.ts": taxInline, ".comments/src/tax.ts.md": sidecar }
      return withRepo(files, async (root) => {
        const run = await cli(root, "extract")
        expect(run.code).toBe(3)
        expect(run.stderr).toContain("malformed-sidecar")
        expect(await readTree(root)).toEqual(files)
      })
    })
  }

  // Non-canonical blank lines prove the original bytes are restored rather than a reformatted copy.
  const existingRaw =
    "---\nsource: src/fee.ts\nversion: 1\n---\n\n\n## @kept\nanchor: file\nplacement: before\nstyle: line\n\nKept note.\n\n\n"
  for (
    const [name, existingText] of [
      ["removes a newly created sidecar", undefined],
      ["restores the previous sidecar bytes", existingRaw]
    ] as const
  ) {
    const before: Files = existingText === undefined ? {} : { ".comments/src/fee.ts.md": existingText }
    it(`${name} when the stripped source cannot be written`, () =>
      withRepo(before, async (root) => {
        // A directory at the source path is a real, privilege-independent failure of the final rename.
        await Fs.mkdir(Path.join(root, "src/fee.ts"), { recursive: true })
        const existing = existingText === undefined
          ? undefined
          : await Effect.runPromise(Sidecar.parseSidecar(existingText))
        const extracted = Extract.extractFile(feeInline, "src/fee.ts", externalConfig)
        expect(extracted.commentsExtracted).toBe(1)

        const res = await Effect.runPromise(
          Effect.result(Extract.writeExtractedFile(root, extracted, existing, false))
        )
        expect(res._tag).toBe("Failure")
        expect(await readTree(root)).toEqual(before)
      }))
  }
})

describe("render --in-place file safety", () => {
  it("keeps every source and sidecar when one anchor no longer resolves", () => {
    const files = {
      "src/fee.ts": feeInline.split("\n").slice(1).join("\n"),
      "src/tax.ts": taxInline.split("\n").slice(1).join("\n"),
      ".comments/src/fee.ts.md":
        "---\nsource: src/fee.ts\nversion: 1\n---\n\n## @ok\nanchor: symbol fee\nplacement: before\nstyle: line\n\nStill anchored.\n",
      ".comments/src/tax.ts.md":
        "---\nsource: src/tax.ts\nversion: 1\n---\n\n## @lost\nanchor: symbol renamedAway\nplacement: before\nstyle: line\n\nOnly copy.\n"
    }
    return withRepo(files, async (root) => {
      const run = await cli(root, "render", "--in-place", "--remove-sidecars")
      expect(run.code).toBe(3)
      expect(run.stderr).toContain("@lost")
      expect(await readTree(root)).toEqual(files)
    })
  })
})

describe("external fix", () => {
  const sidecarPath = ".comments/src/fee.ts.md"
  const originalBody = "Fees are quoted in basis points, so callers must not pre-scale."

  /** Extracts a real sidecar, then changes the anchored code so its recorded hash is stale. */
  const withStaleSidecar = (run: (root: string, before: Record<string, string>) => Promise<void>) =>
    withRepo({ "src/fee.ts": feeInline }, async (root) => {
      expect((await cli(root, "extract")).code).toBe(0)
      const clean = (await readTree(root))["src/fee.ts"]!
      await writeFiles(root, { "src/fee.ts": clean.replace("amount * 2", "amount * 5") })
      await run(root, await readTree(root))
    })

  const runWith = (
    root: string,
    fix: Agent.AgentValidatorShape["fix"],
    dryRun = false
  ) => {
    const env = Layer.merge(
      Layer.succeed(Agent.AgentValidator, { validate: () => Effect.succeed({ ok: true, diagnostics: [] }), fix }),
      Cache.memoryCacheLayer()
    )
    return Effect.runPromise(
      Effect.gen(function*() {
        const report = yield* Effect.result(Flows.runFixRepository({ cwd: root, config: externalConfig, dryRun }))
        const after = yield* Flows.runCheckRepository({ cwd: root, config: externalConfig })
        return { report, codes: after.diagnostics.map((d) => d.code) }
      }).pipe(Effect.provide(env))
    )
  }

  const kindsOf = (report: Awaited<ReturnType<typeof runWith>>["report"]) =>
    report._tag === "Success" ? report.success.edits.map((edit) => edit.kind) : report.failure

  it("does not refresh a stale code hash when the agent rejects the unchanged comment", () =>
    withStaleSidecar(async (root, before) => {
      const { codes, report } = await runWith(
        root,
        (req) => Effect.succeed({ ok: false, diagnostics: [], suggestedBody: req.commentBody })
      )
      expect(kindsOf(report)).toEqual([])
      expect(await readTree(root)).toEqual(before)
      expect(codes).toEqual(["stale-code-hash"])
    }))

  it("refreshes only the hash when the agent confirms the comment against the current code", () =>
    withStaleSidecar(async (root, before) => {
      const seen: Array<{ readonly region: string; readonly codes: ReadonlyArray<string> }> = []
      const { codes, report } = await runWith(root, (req, diagnostics) =>
        Effect.sync(() => {
          seen.push({ region: req.anchoredCodeRegion, codes: diagnostics.map((d) => d.code) })
          return { ok: true, diagnostics: [], suggestedBody: req.commentBody }
        }))
      expect(seen).toHaveLength(1)
      expect(seen[0]?.region).toContain("amount * 5")
      expect(seen[0]?.codes).toEqual(["stale-code-hash"])
      expect(kindsOf(report)).toEqual(["refresh-code-hash"])
      expect(codes).toEqual([])

      const after = await readTree(root)
      const withoutHash = (text: string | undefined) => text?.replace(/^code-hash: .*$/m, "code-hash:")
      expect(after[sidecarPath]).not.toBe(before[sidecarPath])
      expect(withoutHash(after[sidecarPath])).toBe(withoutHash(before[sidecarPath]))
      expect(after["src/fee.ts"]).toBe(before["src/fee.ts"])
    }))

  it("writes a rewritten body to the sidecar and leaves the source alone", () =>
    withStaleSidecar(async (root, before) => {
      const { codes, report } = await runWith(
        root,
        () => Effect.succeed({ ok: true, diagnostics: [], suggestedBody: "Fees now use the 5x tier." })
      )
      expect(kindsOf(report)).toEqual(["update-comment", "refresh-code-hash"])
      expect(codes).toEqual([])
      const after = await readTree(root)
      expect(after[sidecarPath]).toContain("Fees now use the 5x tier.")
      expect(after[sidecarPath]).not.toContain(originalBody)
      expect(after["src/fee.ts"]).toBe(before["src/fee.ts"])
    }))

  it("deletes the sidecar once its last comment is removed, but not under dryRun", () =>
    withStaleSidecar(async (root, before) => {
      const remove: Agent.AgentValidatorShape["fix"] = () =>
        Effect.succeed({ ok: true, diagnostics: [], suggestedBody: "" })

      const preview = await runWith(root, remove, true)
      expect(kindsOf(preview.report)).toEqual(["remove-comment"])
      expect(await readTree(root)).toEqual(before)

      const applied = await runWith(root, remove)
      expect(kindsOf(applied.report)).toEqual(["remove-comment"])
      expect(await readTree(root)).toEqual({ "src/fee.ts": before["src/fee.ts"] })
    }))

  it("surfaces an agent failure and leaves the stale sidecar untouched", () =>
    withStaleSidecar(async (root, before) => {
      const { codes, report } = await runWith(
        root,
        () => Effect.fail(new Agent.AgentError({ message: "agent unavailable" }))
      )
      expect(report._tag).toBe("Failure")
      expect(await readTree(root)).toEqual(before)
      expect(codes).toEqual(["stale-code-hash"])
    }))
})
