import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Fs from "node:fs/promises"
import * as Os from "node:os"
import * as Path from "node:path"
import { Agent, Anchor, Cache, Cli, Config, Flows, Sidecar, targets } from "../src/index.ts"

describe("Security, Agent, CLI, and External Re-Anchor Hardening", () => {
  it("validates paths and shell-quotes generated target commands", () => {
    expect(() => targets({ commentsDir: "../escape" })).toThrow(RangeError)
    expect(() => targets({ commentsDir: "/abs/comments" })).toThrow(RangeError)
    expect(() => targets({ virtualOutDir: "../outside" })).toThrow(RangeError)

    const bundle = targets({
      mode: "external",
      commentsDir: "docs/my comments",
      virtualOutDir: ".smithers/out'dir"
    })
    const targetSym = Symbol.for("smithers-build/Target")
    const lintMeta = (bundle.lint as unknown as Record<symbol, { readonly attrs: { readonly shell: string } }>)[
      targetSym
    ]
    const vfMeta = (bundle.virtualFiles as unknown as Record<symbol, { readonly attrs: { readonly command: string } }>)[
      targetSym
    ]
    expect(lintMeta?.attrs.shell).toBe("smithers-comments check --mode 'external' --dir 'docs/my comments'")
    expect(vfMeta?.attrs.command).toBe(
      "smithers-comments render --mode 'external' --dir 'docs/my comments' --out '.smithers/out'\\''dir'"
    )
  })

  it.effect("blocks @ref path traversal outside the repository root while allowing in-repo refs", () =>
    Effect.gen(function*() {
      const parent = yield* Effect.promise(() => Fs.mkdtemp(Path.join(Os.tmpdir(), "sc-ref-parent-")))
      const repoDir = Path.join(parent, "repo")
      try {
        yield* Effect.promise(() => Fs.mkdir(Path.join(repoDir, "src"), { recursive: true }))
        yield* Effect.promise(() => Fs.writeFile(Path.join(parent, "secret.txt"), "outside repo\n", "utf8"))
        yield* Effect.promise(() => Fs.writeFile(Path.join(repoDir, "src/helper.ts"), "export const ok = 1\n", "utf8"))
        yield* Effect.promise(() =>
          Fs.writeFile(
            Path.join(repoDir, "src/main.ts"),
            [
              "// Delegates to @ref ./helper.ts and escapes via @ref ../../secret.txt",
              "export const value = 42",
              ""
            ].join("\n"),
            "utf8"
          )
        )

        const cfg: Config.CommentsConfig = { ...Config.defaultConfig, mode: "inline", agent: "none", checkRefs: true }
        const report = yield* Flows.runCheckRepository({ cwd: repoDir, config: cfg }).pipe(
          Effect.provide(Layer.merge(Agent.noopLayer, Cache.memoryCacheLayer()))
        )

        expect(report.ok).toBe(false)
        const brokenRefs = report.diagnostics.filter((d) => d.code === "broken-ref")
        expect(brokenRefs).toHaveLength(1)
        expect(brokenRefs[0]?.message).toContain("../../secret.txt")
      } finally {
        yield* Effect.promise(() => Fs.rm(parent, { recursive: true, force: true }))
      }
    }))

  it.effect("parses fenced JSON agent replies with preamble braces and handles missing/early-exit agent commands cleanly", () =>
    Effect.gen(function*() {
      const req: Agent.ValidationRequest = {
        path: "src/a.ts",
        language: "c-style",
        commentId: "c_1_1",
        commentStyle: "line",
        commentBody: "Explains retry limit.",
        anchoredCodeRegion: "export const retries = 3",
        rubric: Config.defaultConfig.rubric,
        modelId: "test"
      }

      const fenced = [
        "Note: `{retries}` matches the constant.",
        "```json",
        "{\"ok\": true, \"diagnostics\": []}",
        "```"
      ].join("\n")
      const parsed = Agent.parseAgentReply(req, fenced)
      expect(parsed).toEqual({ ok: true, diagnostics: [] })

      // Non-existent binary returns typed AgentError without unhandled stdin EPIPE crash
      const missingExit = yield* Effect.exit(
        Agent.AgentValidator.use((v) => v.validate(req)).pipe(
          Effect.provide(Agent.commandAgentLayer({ command: "nonexistent-smithers-agent-binary-xyz" }))
        )
      )
      expect(Exit.isFailure(missingExit)).toBe(true)

      // Subprocess exiting immediately before reading stdin fails cleanly without EPIPE crash
      const earlyExit = yield* Effect.exit(
        Agent.AgentValidator.use((v) => v.validate(req)).pipe(
          Effect.provide(
            Agent.commandAgentLayer({
              command: process.execPath,
              args: ["-e", "process.exit(1)"]
            })
          )
        )
      )
      expect(Exit.isFailure(earlyExit)).toBe(true)
    }))

  it.effect("supports --flag=value CLI syntax and quoted SMITHERS_COMMENTS_AGENT_CMD", () =>
    Effect.gen(function*() {
      const repoDir = yield* Effect.promise(() => Fs.mkdtemp(Path.join(Os.tmpdir(), "sc-cli-eq-")))
      const prevCmd = process.env.SMITHERS_COMMENTS_AGENT_CMD
      try {
        yield* Effect.promise(() => Fs.mkdir(Path.join(repoDir, "src"), { recursive: true }))
        yield* Effect.promise(() =>
          Fs.writeFile(
            Path.join(repoDir, "src/app.ts"),
            "// Prevents duplicate retries on transient 503 responses.\nexport const maxAttempts = 3\n",
            "utf8"
          )
        )

        let out = ""
        let err = ""
        const initCode = yield* Cli.runCli(["init", "--mode=external", "--dir=.notes"], {
          cwd: repoDir,
          stdout: (s) => {
            out += s
          },
          stderr: (s) => {
            err += s
          }
        })
        expect(initCode).toBe(0)
        expect(out).toContain("mode: external, commentsDir: .notes")
        expect(err).toBe("")

        const emptyFlagCode = yield* Cli.runCli(["check", "--mode="], {
          cwd: repoDir,
          stdout: () => {},
          stderr: (s) => {
            err += s
          }
        })
        expect(emptyFlagCode).toBe(2)

        // Quoted agent command parses cleanly and executes
        process.env.SMITHERS_COMMENTS_AGENT_CMD =
          `"${process.execPath}" -e 'process.stdin.resume(); process.stdin.on("end", () => console.log(JSON.stringify({ ok: true, diagnostics: [] })))'`
        yield* Effect.promise(() =>
          Fs.writeFile(
            Path.join(repoDir, ".smithers/comments.json"),
            JSON.stringify({ ...Config.defaultConfig, mode: "inline", agent: "smithers" }),
            "utf8"
          )
        )
        let checkOut = ""
        const checkCode = yield* Cli.runCli(["check", "--json"], {
          cwd: repoDir,
          stdout: (s) => {
            checkOut += s
          },
          stderr: () => {}
        })
        expect(checkCode).toBe(0)
        const report = JSON.parse(checkOut)
        expect(report.ok).toBe(true)
        expect(report.agentCalls).toBe(1)
      } finally {
        if (prevCmd === undefined) delete process.env.SMITHERS_COMMENTS_AGENT_CMD
        else process.env.SMITHERS_COMMENTS_AGENT_CMD = prevCmd
        yield* Effect.promise(() => Fs.rm(repoDir, { recursive: true, force: true }))
      }
    }))

  it.effect("does not invoke AgentValidator.fix for external entries already repaired by re-anchoring", () =>
    Effect.gen(function*() {
      const repoDir = yield* Effect.promise(() => Fs.mkdtemp(Path.join(Os.tmpdir(), "sc-reanchor-")))
      try {
        yield* Effect.promise(() => Fs.mkdir(Path.join(repoDir, "src"), { recursive: true }))
        yield* Effect.promise(() => Fs.mkdir(Path.join(repoDir, ".comments/src"), { recursive: true }))

        const originalFn = "export function computeFee(amount: number) {\n  return amount * 2\n}\n"
        const movedSource = "// SPDX-License-Identifier: MIT\n\nconst banner = 1\n\n" + originalFn
        yield* Effect.promise(() => Fs.writeFile(Path.join(repoDir, "src/fee.ts"), movedSource, "utf8"))

        const expectedHash = Anchor.computeCodeHash(Anchor.extractCodeRegion(originalFn, 1, "before"))
        const sidecar: Sidecar.SidecarDocument = {
          source: "src/fee.ts",
          version: 1,
          entries: [
            {
              id: "fee-doc",
              anchor: { kind: "line", line: 1 },
              placement: "before",
              style: "line",
              codeHash: expectedHash,
              body: "Doubles the base amount to account for bilateral settlement fees."
            }
          ]
        }
        yield* Effect.promise(() =>
          Fs.writeFile(Path.join(repoDir, ".comments/src/fee.ts.md"), Sidecar.formatSidecar(sidecar), "utf8")
        )

        let fixCalls = 0
        const spyAgentLayer = Layer.succeed(Agent.AgentValidator, {
          validate: () => Effect.succeed({ ok: true, diagnostics: [] }),
          fix: (req) =>
            Effect.sync(() => {
              fixCalls++
              return { ok: true, diagnostics: [], suggestedBody: req.commentBody }
            })
        })

        const cfg: Config.CommentsConfig = { ...Config.defaultConfig, mode: "external", agent: "smithers" }
        const fixReport = yield* Flows.runFixRepository({ cwd: repoDir, config: cfg, dryRun: false }).pipe(
          Effect.provide(Layer.merge(spyAgentLayer, Cache.memoryCacheLayer()))
        )

        expect(fixReport.ok).toBe(true)
        expect(fixReport.edits.some((e) => e.kind === "re-anchor")).toBe(true)
        expect(fixCalls).toBe(0)

        const after = yield* Flows.runCheckRepository({ cwd: repoDir, config: cfg }).pipe(
          Effect.provide(Layer.merge(spyAgentLayer, Cache.memoryCacheLayer()))
        )
        expect(after.ok).toBe(true)
      } finally {
        yield* Effect.promise(() => Fs.rm(repoDir, { recursive: true, force: true }))
      }
    }))
})
