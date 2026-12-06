import { describe, expect, it } from "@effect/vitest"
import { Fuzz } from "@smthrs/fuzz"
import * as Arbitrary from "effect/Arbitrary"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Schema from "effect/Schema"
import { Agent, Cache, Config, Lexer, Sidecar, Validator, VirtualFile } from "../src/index.ts"
import * as DocTags from "../src/internal/DocTags.ts"
import * as FsSafe from "../src/internal/FsSafe.ts"

const TokenPiece = Schema.Literals([
  "//",
  "/*",
  "*/",
  "/**",
  "#",
  "--",
  "<!--",
  "-->",
  "\"",
  "'",
  "`",
  "\\",
  "${",
  "}",
  "\n",
  "\r\n",
  " ",
  "foo",
  "export function a() {}",
  "@ts-expect-error",
  "SPDX-License-Identifier: MIT",
  "/regex/",
  "## @id\n",
  "---\n"
])

const AdversarialInput = Schema.Struct({
  ext: Schema.Literals([".ts", ".rs", ".py", ".sql", ".html"]),
  pieces: Schema.Array(TokenPiece)
})

const AdversarialSidecar = Schema.Struct({
  pieces: Schema.Array(
    Schema.Literals([
      "---\n",
      "source: src/a.ts\n",
      "version: 1\n",
      "version: 2\n",
      "## @id1\n",
      "## @id2\n",
      "\\## @escaped\n",
      "anchor: file\n",
      "anchor: line 1\n",
      "anchor: line 0\n",
      "anchor: symbol foo\n",
      "anchor: pattern bar\n",
      "placement: before\n",
      "placement: inline\n",
      "placement: after\n",
      "style: line\n",
      "style: block\n",
      "style: doc\n",
      "code-hash: deadbeef\n",
      "\n",
      "body text here\n",
      "bad: field\n"
    ])
  )
})

describe("Feedback-guided fuzzing (@smthrs/fuzz)", () => {
  it.effect(
    "fuzzes Lexer across all language families: never throws, offsets strictly ordered & in-bounds",
    () =>
      Effect.gen(function*() {
        const report = yield* Fuzz.run(
          Arbitrary.schema(AdversarialInput),
          (input) =>
            Effect.gen(function*() {
              const source = input.pieces.join("")
              const res = Lexer.lexComments(source, `fuzz/sample${input.ext}`)
              yield* Fuzz.observe(`ext:${input.ext}`)
              yield* Fuzz.observe(`comments:${Math.min(res.comments.length, 5)}`)

              let prevEnd = 0
              for (const c of res.comments) {
                if (c.startOffset < prevEnd || c.endOffset <= c.startOffset || c.endOffset > source.length) {
                  return false
                }
                if (source.slice(c.startOffset, c.endOffset) !== c.raw) {
                  return false
                }
                if (c.startLine < 1 || c.endLine < c.startLine) {
                  return false
                }
                prevEnd = c.endOffset
              }

              const stripped = Lexer.stripProseComments(source, `fuzz/sample${input.ext}`)
              return stripped.code.length <= source.length
            }),
          { seed: 42, executions: 1_500 }
        )

        expect(report._tag).toBe("Passed")
      }),
    30_000
  )

  it.effect(
    "fuzzes Sidecar parser: always returns valid SidecarDocument or typed SidecarParseError",
    () =>
      Effect.gen(function*() {
        const report = yield* Fuzz.run(
          Arbitrary.schema(AdversarialSidecar),
          (input) =>
            Effect.gen(function*() {
              const raw = input.pieces.join("")
              const exit = yield* Effect.exit(Sidecar.parseSidecar(raw))
              if (Exit.isFailure(exit)) {
                yield* Fuzz.observe("sidecar:err")
                return true
              }
              yield* Fuzz.observe("sidecar:ok")
              yield* Fuzz.observe(`entries:${Math.min(exit.value.entries.length, 4)}`)
              const formatted = Sidecar.formatSidecar(exit.value)
              const reparsed = yield* Effect.exit(Sidecar.parseSidecar(formatted))
              if (Exit.isFailure(reparsed)) return false
              return JSON.stringify(reparsed.value) === JSON.stringify(exit.value)
            }),
          { seed: 1337, executions: 1_500 }
        )

        expect(report._tag).toBe("Passed")
      }),
    30_000
  )

  it.effect(
    "fuzzes VirtualFile projector with adversarial source + entries: deterministic and crash-free",
    () =>
      Effect.gen(function*() {
        const report = yield* Fuzz.run(
          Arbitrary.schema(AdversarialInput),
          (input) =>
            Effect.gen(function*() {
              const source = input.pieces.join("")
              const filePath = `src/fuzzed${input.ext}`
              const sidecar: Sidecar.SidecarDocument = {
                source: filePath,
                version: 1,
                entries: [
                  {
                    id: "f1",
                    anchor: { kind: "file" },
                    placement: "before",
                    style: "line",
                    body: "Fuzzed header note"
                  },
                  {
                    id: "f2",
                    anchor: { kind: "line", line: 1 },
                    placement: "after",
                    style: "block",
                    body: "Fuzzed trailing note"
                  }
                ]
              }
              const exit1 = yield* Effect.exit(
                VirtualFile.projectFile(source, sidecar, filePath, { onUnresolved: "skip" })
              )
              const exit2 = yield* Effect.exit(
                VirtualFile.projectFile(source, sidecar, filePath, { onUnresolved: "skip" })
              )
              if (Exit.isFailure(exit1) || Exit.isFailure(exit2)) {
                yield* Fuzz.observe("proj:err")
                return Exit.isFailure(exit1) && Exit.isFailure(exit2)
              }
              yield* Fuzz.observe("proj:ok")
              return exit1.value.content === exit2.value.content && exit1.value.digest === exit2.value.digest
            }),
          { seed: 99, executions: 800 }
        )

        expect(report._tag).toBe("Passed")
      }),
    30_000
  )

  it.effect(
    "fuzzes Agent.parseAgentReply & balanced JSON scanning over 1,200+ adversarial string/brace/fence payloads",
    () =>
      Effect.gen(function*() {
        const req: Agent.ValidationRequest = {
          path: "src/fuzzed.ts",
          language: "c-style",
          commentId: "c1",
          commentStyle: "line",
          commentBody: "Explains behavior.",
          anchoredCodeRegion: "export const x = 1",
          rubric: "accuracy",
          modelId: "fuzz"
        }
        const JsonPiece = Schema.Literals([
          "{",
          "}",
          "\"",
          "\\",
          "\\\"",
          "\\\\",
          "```json\n",
          "```\n",
          "\"ok\":true",
          "\"ok\":false",
          "\"ok\":1",
          "\"diagnostics\":[]",
          "\"diagnostics\":[{\"code\":\"stale\",\"severity\":\"warning\",\"message\":\"bad } brace\"}]",
          "\"suggestedBody\":\"fixed } { \\\"text\\\"\"",
          ",",
          ":",
          " ",
          "\n",
          "prose { unclosed",
          "tail"
        ])
        const report = yield* Fuzz.run(
          Arbitrary.schema(Schema.Array(JsonPiece)),
          (pieces) =>
            Effect.gen(function*() {
              const reply = pieces.join("")
              const parsed = Agent.parseAgentReply(req, reply)
              if (parsed === undefined) {
                yield* Fuzz.observe("json:none")
                return true
              }
              yield* Fuzz.observe(parsed.ok ? "json:ok" : "json:fail")
              if (typeof parsed.ok !== "boolean") return false
              if (!Array.isArray(parsed.diagnostics)) return false
              if (!parsed.ok && parsed.diagnostics.every((d) => d.severity !== "error")) return false
              if (parsed.suggestedBody !== undefined && typeof parsed.suggestedBody !== "string") return false
              return true
            }),
          { seed: 20261206, executions: 1_200 }
        )

        expect(report._tag).toBe("Passed")
      }),
    30_000
  )

  it.effect(
    "fuzzes @ref path confinement (FsSafe.safeRelative + DocTags + Validator) over 1,200+ adversarial paths",
    () =>
      Effect.gen(function*() {
        const PathPiece = Schema.Literals([
          "/",
          "\\",
          ".",
          "..",
          "./",
          "../",
          "..\\",
          "C:",
          "z:",
          "src",
          "auth",
          "file.ts",
          "#sym",
          "\x00",
          "\r",
          "\n",
          " ",
          "`"
        ])
        const report = yield* Fuzz.run(
          Arbitrary.schema(Schema.Array(PathPiece)),
          (pieces) =>
            Effect.gen(function*() {
              const rawPath = pieces.join("")
              const safe = FsSafe.safeRelative(rawPath)
              yield* Fuzz.observe(safe ? "path:safe" : "path:rejected")
              if (safe) {
                const norm = FsSafe.posix(rawPath)
                if (norm.length === 0 || norm === ".") return false
                if (norm.startsWith("/") || /^[A-Za-z]:/.test(norm)) return false
                if (norm.split("/").includes("..")) return false
                if (/[\0\r\n]/.test(norm)) return false
              }

              // Also fuzz @ref parsing and Validator structural check
              const commentBody = `See @ref ${rawPath} and masked \`@ref ../ignored.ts\`.`
              const refs = DocTags.findRefs(commentBody)
              if (refs.includes("../ignored.ts")) return false
              for (const r of refs) {
                const split = DocTags.splitPathRef(r)
                if (split.path.includes("#")) return false
                if (split.symbol !== undefined && `${split.path}#${split.symbol}` !== r) return false
                if (split.symbol === undefined && split.path !== r) return false
              }
              const validated = Validator.validateStructuralInline(
                `// ${commentBody.replace(/[\r\n]/g, " ")}\nexport const ok = 1\n`,
                "src/fuzzed.ts",
                Config.defaultConfig
              )
              return Array.isArray(validated.diagnostics)
            }),
          { seed: 20261207, executions: 1_200 }
        )

        expect(report._tag).toBe("Passed")
      }),
    30_000
  )

  it.effect(
    "fuzzes Cache.computeCacheKey & FsSafe.canonicalJson determinism and key-order invariance over 1,000+ cases",
    () =>
      Effect.gen(function*() {
        const ArbCache = Schema.Struct({
          path: Schema.Literals(["src/a.ts", "src/nested/b.py", "lib/c.rs"]),
          language: Schema.Literals(["c-style", "hash", "dash", "markup"]),
          mode: Schema.Literals(["inline", "external"]),
          commentId: Schema.String.pipe(Schema.check(Schema.isMaxLength(24))),
          commentStyle: Schema.Literals(["line", "block", "doc"]),
          commentBody: Schema.String.pipe(Schema.check(Schema.isMaxLength(80))),
          anchoredCodeRegion: Schema.String.pipe(Schema.check(Schema.isMaxLength(80))),
          rubric: Schema.Literals(["strict", "default"]),
          modelId: Schema.Literals(["heuristic-v1", "claude"])
        })
        const report = yield* Fuzz.run(
          Arbitrary.schema(ArbCache),
          (input) =>
            Effect.sync(() => {
              const k1 = Cache.computeCacheKey(input)
              const k2 = Cache.computeCacheKey({ ...input })
              if (k1 !== k2 || !/^[0-9a-f]{64}$/.test(k1)) return false
              const c1 = FsSafe.canonicalJson({ z: input.commentBody, a: { b: 1, a: input.path } })
              const c2 = FsSafe.canonicalJson({ a: { a: input.path, b: 1 }, z: input.commentBody })
              return c1 === c2
            }),
          { seed: 20261208, executions: 1_000 }
        )

        expect(report._tag).toBe("Passed")
      }),
    30_000
  )
})
