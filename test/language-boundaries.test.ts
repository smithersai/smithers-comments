import { expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { Agent, Anchor, Config, Extract, Lexer, Sidecar, targets, Validator, VirtualFile } from "../src/index.ts"
import { parseParamTags, repairParamTags } from "../src/internal/DocTags.ts"
import { reanchorSidecar, repairSidecar } from "../src/internal/Repair.ts"

const indexed = (path: string, source: string) => Anchor.extractSymbols(source, Lexer.detectLanguage(path)!, path)

it("indexes declarations and their arguments across the four comment families", () => {
  const cases = [
    ["lib.py", "class Window:", "Window", false, []],
    ["lib.rb", "module Tables::Rows", "Tables::Rows", false, []],
    ["run.sh", "function run-job() {", "run-job", true, []],
    ["db.sql", "CREATE OR REPLACE VIEW daily.rollup AS", "daily.rollup", false, []],
    ["api.lua", "local function advance(cursor, limit)", "advance", true, ["cursor", "limit"]],
    ["index.html", "<article id=\"result-list\">", "result-list", false, []],
    ["lib.rs", "pub fn first<'a>(input: &'a str, mark: char) -> &'a str {", "first", true, ["input", "mark"]],
    ["api.ts", "function split(pattern = /[),]/, count = 2) {", "split", true, ["pattern", "count"]],
    ["api.ts", "function ratio(value = a / b, offset = 0) {", "ratio", true, ["value", "offset"]],
    ["api.ts", "function from(this: Table, ...keys: string[]) {", "from", true, ["keys"]]
  ] as const
  for (const [file, source, name, callable, params] of cases) {
    expect(indexed(file, source), source).toMatchObject([{ name, callable, params, paramsComplete: true }])
  }
  expect(indexed("api.ts", "const size = (1 + 2)")).toMatchObject([{ name: "size", callable: false }])
  expect(indexed("api.ts", "function bad(value, 42) {")).toMatchObject([{ name: "bad", paramsComplete: false }])
  expect(indexed("Point.java", "Point(int x, Missing) {")).toMatchObject([{ name: "Point", paramsComplete: false }])
})

it("keeps delimiter-like text inside a single rendered comment for every line ending", () => {
  for (const eol of ["\n", "\r", "\r\n"]) {
    for (const [file, family, close] of [["box.css", "c-style", "*/"], ["page.html", "markup", "-->"]] as const) {
      for (const count of [1, 2, 3, 8, 32]) {
        const text = ["first", "", close.repeat(count), "last"].join(eol)
        const lines = VirtualFile.renderCommentLines(file, family, "block", text)
        const rendered = lines.join(eol)
        expect(rendered.split(close)).toHaveLength(2)
        expect(rendered.endsWith(close)).toBe(true)
        expect(Lexer.lexComments(rendered, file).comments).toMatchObject([{ raw: rendered }])
      }
    }
  }
  expect(VirtualFile.renderCommentLines("notes.ts", "c-style", "doc", "one */\n\ntwo")).toEqual([
    "// one */",
    "//",
    "// two"
  ])
  expect(Lexer.lexComments("raw := `// unfinished", "a.go").comments).toEqual([])
  expect(Lexer.lexComments("// @ts-check", "a.ts", { preservePragmas: false }).comments[0]?.isPragma).toBe(false)
  expect(Lexer.isPragmaComment("// user note", "user note", 1)).toBe(false)
})

it("matches undocumented parameters in order and drops only continuations of removed tags", () => {
  for (let supplied = 0; supplied <= 12; supplied++) {
    for (let required = 0; required <= 12; required++) {
      const real = Array.from({ length: required }, (_, i) => "arg" + i)
      const params = ["known", ...real]
      const lines = ["Read the records.", "@param known Page size."]
      const expected = [...lines]
      for (let i = 0; i < supplied; i++) {
        lines.push(`@param old${i} Detail ${i}`, "  more " + i)
        if (i < required) expected.push(`@param arg${i} Detail ${i}`, "  more " + i)
      }
      for (const suffix of ["@returns Records.", "\nOverview.", ""]) {
        const repaired = repairParamTags([...lines, suffix].join("\n"), params)
        expect(repaired).toBe([...expected, suffix].join("\n").trim())
        expect(repairParamTags(repaired, params)).toBe(repaired)
        expect(parseParamTags(repaired).tags.map((t) => t.name)).toEqual(["known", ...real.slice(0, supplied)])
      }
    }
  }
})

it("separates unresolved, stray and multiline external diagnostics from inline policy overrides", () => {
  const config = Config.defaultConfig
  const file = "src/n.ts"
  const source = "// @ts-check\n// stray\nexport const n = 1\n"
  const base = { style: "line", placement: "inline" } as const
  const doc: Sidecar.SidecarDocument = {
    source: file,
    version: 1,
    entries: [
      { ...base, id: "missing", anchor: { kind: "pattern", pattern: "" }, body: "Orphan" },
      { ...base, id: "multi", anchor: { kind: "symbol", symbol: "n" }, body: "A\nB" }
    ]
  }
  const report = Validator.validateStructuralExternal(source, file, doc, config)
  expect(report.diagnostics).toMatchObject([
    { code: "stray-inline-comment", line: 2 },
    { code: "dangling-anchor", line: 1, commentId: "missing" },
    { code: "multiline-inline", line: 3, commentId: "multi", severity: "warning" }
  ])
  const relaxed = Validator.validateStructuralExternal(source, file, undefined, { ...config, strictExternal: false })
  expect(relaxed.diagnostics).toEqual([])
  const body = "//\n// TODO:\n/** @param */\n// @ref missing()\nexport function run(value: number) {}"
  const flags = { disallowEmptyComments: false, disallowEmptyTodo: false, checkJSDocParams: false, checkRefs: false }
  const strict = Validator.validateStructuralInline(body, file, config)
  expect(strict.diagnostics.map((d) => d.code)).toEqual([
    "empty-comment",
    "empty-todo",
    "malformed-param",
    "broken-ref"
  ])
  expect(Validator.validateStructuralInline(body, file, { ...config, ...flags }).diagnostics).toEqual([])
})

it("extracts repeated comments on one declaration with unique stable IDs", () => {
  const comments = Array.from({ length: 8 }, (_, i) => "// Explain case " + i)
  const source = comments.join("\n") + "\nexport const n = 42\n"
  const result = Extract.extractFile(source, "src/x.ts", Config.defaultConfig)
  expect(result.sidecar?.entries.map((entry) => entry.id)).toEqual(
    comments.map((_, i) => i === 0 ? "n-comment" : "n-comment-" + (i + 1))
  )
  expect(result.cleanCode).toBe("export const n = 42\n")
  expect(() => Sidecar.sidecarPathFor(".", "a.ts")).toThrow(RangeError)
  expect(() => Sidecar.sidecarPathFor("notes", ".")).toThrow(RangeError)
})

const request: Agent.ValidationRequest = {
  path: "src/active.ts",
  language: "c-style",
  commentId: "id",
  commentStyle: "doc",
  commentBody: "@param stale Score.",
  anchoredCodeRegion: "function active(value: number) { return true }",
  rubric: "Match arguments",
  modelId: "default"
}

it("the offline validator recovers signatures and changes only the intended text", async () => {
  await Effect.runPromise(
    Effect.gen(function*() {
      const validator = yield* Agent.AgentValidator
      for (const [commentBody, code] of [["", "empty-comment"], ["TODO:", "empty-todo"]] as const) {
        const req = { ...request, commentBody }
        const response = yield* validator.validate(req)
        expect(response).toMatchObject({ ok: false, diagnostics: [{ code }] })
        expect((yield* validator.fix(req, response.diagnostics)).suggestedBody).toBe("")
      }
      const diag = (code: string) => [Validator.diagnostic(request.path, 1, code, code)]
      const stale = diag("stale-param")
      expect((yield* validator.fix(request, stale)).suggestedBody).toBe("@param value Score.")
      for (const anchoredCodeRegion of ["const n = 1", "function active() {", "function active({ x }) {"]) {
        expect((yield* validator.fix({ ...request, anchoredCodeRegion }, stale)).suggestedBody).toBe(
          request.commentBody
        )
      }
      const malformed = { ...request, commentBody: "Score.\n@param" }
      expect((yield* validator.fix(malformed, diag("malformed-param"))).suggestedBody).toBe("Score.")
      for (const commentBody of ["the", "a b c d e f g h i", "Result"]) {
        const response = yield* validator.validate({ ...request, commentBody, anchoredCodeRegion: "" })
        expect(response).toEqual({ ok: true, diagnostics: [] })
      }
      expect(Agent.fixPrompt(request, stale)).toContain("- [stale-param] stale-param")
    }).pipe(Effect.provide(Agent.heuristicLayer))
  )
})

it("marks ambiguous defaults incomplete and clamps empty code regions", () => {
  expect(indexed("lib.ts", "function pick(a = x < y, b = z > 2) {}")).toMatchObject([
    { name: "pick", paramsComplete: false }
  ])
  expect(indexed("lib.ts", "function choose(a = (b = 2), size = 4) {}")).toMatchObject([
    { name: "choose", params: ["a", "size"], paramsComplete: true }
  ])
  expect(indexed("lib.ts", "function truncated<T(x: number) {}")).toEqual([])
  expect(Anchor.extractCodeRegionFromLines([], 7, "after")).toBe("")
  expect(Anchor.extractCodeRegionFromLines(["  "], 9, "before")).toBe("  ")
  const inline = "// @ts-check\nconst size = 3 // one\n"
  expect(Validator.validateStructuralInline(inline, "src/a.ts", Config.defaultConfig).comments).toMatchObject([
    { line: 2, isInline: true, codeRegion: "const size = 3 // one" }
  ])
})

it("normalizes malformed verdict items while preserving a rejection as an error", async () => {
  for (const diagnostics of [null, {}, [false, null, "denied"], [{ code: "note", severity: "warning" }]]) {
    const reply = Agent.parseAgentReply(request, JSON.stringify({ ok: false, diagnostics }))
    expect(reply?.diagnostics.at(-1)).toMatchObject({
      file: request.path,
      severity: "error",
      code: "stale-comment",
      message: "Agent rejected comment."
    })
    expect(reply?.diagnostics).toHaveLength(Array.isArray(diagnostics) && diagnostics.length === 1 ? 2 : 1)
  }
  const reply = Agent.parseAgentReply(request, JSON.stringify({ ok: true, diagnostics: [{ code: "", message: 3 }] }))
  expect(reply?.diagnostics).toMatchObject([
    { code: "stale-comment", message: "Comment failed semantic validation.", severity: "error" }
  ])
  await Effect.runPromise(
    Effect.gen(function*() {
      const disabled = yield* Agent.AgentValidator
      expect(yield* disabled.validate(request)).toEqual({ ok: true, diagnostics: [] })
      expect(yield* disabled.fix(request, [])).toEqual({
        ok: true,
        diagnostics: [],
        suggestedBody: request.commentBody
      })
    }).pipe(Effect.provide(Agent.noopLayer))
  )
})

it("validates complete sidecar metadata and target options before projection", async () => {
  const doc: Sidecar.SidecarDocument = {
    source: "a.ts",
    version: 1,
    entries: [{ id: "id", anchor: { kind: "file" }, placement: "before", style: "line", body: "Intro." }]
  }
  const raw = Sidecar.formatSidecar(doc)
  for (
    const [line, message] of [
      ["version: 1", "Unsupported sidecar version"],
      ["placement: before", "Invalid placement"],
      ["style: line", "Invalid style"]
    ] as const
  ) {
    const error = await Effect.runPromise(Effect.flip(Sidecar.parseSidecar(raw.replace(line + "\n", ""))))
    expect(error.message).toContain(message)
  }
  expect(Sidecar.sourcePathFromSidecar("notes", "notes/a.ts")).toBeUndefined()
  expect(() => targets(JSON.parse("{\"mode\":\"other\"}"))).toThrow(RangeError)
  expect(targets({ virtualOutDir: "view", cwd: "app" }).virtualFiles).toBeDefined()
})

it("reanchors only unique code matches and preserves stale prose until separately validated", () => {
  const source = "export const zero = 0\nexport const one = 1\nexport const two = 2"
  const codeHash = Anchor.computeCodeHash("export const one = 1")
  const base = { body: "Keep the initial count.", placement: "before", style: "line", codeHash } as const
  const doc: Sidecar.SidecarDocument = {
    source: "src/a.ts",
    version: 1,
    entries: [
      { ...base, id: "symbol", anchor: { kind: "symbol", symbol: "gone" }, line: 1 },
      { ...base, id: "line", anchor: { kind: "line", line: 3 } },
      { ...base, id: "pattern", anchor: { kind: "pattern", pattern: "unknown" } },
      { ...base, id: "hint", anchor: { kind: "symbol", symbol: "one" }, line: 1 }
    ]
  }
  const sc = ".comments/src/a.ts.md"
  const moved = reanchorSidecar(sc, doc, source, "c-style")
  expect(moved.edits).toMatchObject([
    { commentId: "symbol", before: "symbol gone", after: "symbol one", line: 2 },
    { commentId: "line", before: "line 3", after: "line 2", line: 2 },
    { commentId: "hint", before: "line 1", after: "line 2", line: 2 }
  ])
  expect(moved.doc.entries[2]).toBe(doc.entries[2])
  expect(reanchorSidecar(sc, moved.doc, source, "c-style").edits).toEqual([])
  const changed = source.replace("one = 1", "one = 11")
  const repair = repairSidecar(sc, moved.doc, changed, "c-style", new Map(), new Set(["symbol"]))
  expect(repair.edits).toMatchObject([{ kind: "refresh-code-hash", commentId: "symbol", before: codeHash }])
  expect(repair.doc?.entries.at(-1)?.id).toBe("pattern")
  expect(repair.doc?.entries.find((e) => e.id === "line")?.codeHash).toBe(codeHash)
  const repeated = source + "\nexport const one = 1"
  expect(reanchorSidecar(sc, doc, repeated, "c-style").edits.some((edit) => edit.commentId === "symbol")).toBe(false)
})
