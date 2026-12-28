import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { Anchor, Lexer, Sidecar, VirtualFile } from "../src/index.ts"
import { reanchorSidecar } from "../src/internal/Repair.ts"

const HEADER = "---\nsource: src/a.ts\nversion: 1\n---\n"

const parse = (content: string): Sidecar.SidecarDocument => Effect.runSync(Sidecar.parseSidecar(content))

const parseFailure = (content: string, filePath?: string): Sidecar.SidecarParseError =>
  Effect.runSync(Effect.flip(Sidecar.parseSidecar(content, filePath)))

const makeEntry = (overrides: Partial<Sidecar.SidecarEntry> = {}): Sidecar.SidecarEntry => ({
  id: "note",
  anchor: { kind: "file" },
  placement: "before",
  style: "line",
  body: "Body",
  ...overrides
})

const makeDocument = (...entries: ReadonlyArray<Sidecar.SidecarEntry>): Sidecar.SidecarDocument => ({
  source: "src/a.ts",
  version: 1,
  entries
})

const rawEntry = (metadata: ReadonlyArray<string>, body = "Body"): string =>
  `${HEADER}\n## @note\n${metadata.join("\n")}\n\n${body}\n`

const inferFor = (source: string, filePath: string, body: string): ReturnType<typeof Anchor.inferAnchor> => {
  const lexed = Lexer.lexComments(source, filePath)
  const comment = lexed.comments.find((candidate) => candidate.body === body)
  if (comment === undefined) throw new Error(`Fixture comment not found: ${body}`)
  return Anchor.inferAnchor(source, lexed.language, comment)
}

type Random = () => number

/** Small seeded generator so every property replays the same cases on every run. */
const seeded = (seed: number): Random => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

const integer = (random: Random, min: number, max: number): number => min + Math.floor(random() * (max - min + 1))

const pick = <T>(random: Random, values: readonly [T, ...Array<T>]): T =>
  values[integer(random, 0, values.length - 1)] ?? values[0]

const forEachSeed = (count: number, check: (random: Random, seed: number) => void): void => {
  for (let seed = 1; seed <= count; seed++) check(seeded(seed), seed)
}

const generateAnchor = (random: Random): Anchor.AnchorSpec =>
  pick<Anchor.AnchorSpec>(random, [
    { kind: "file" },
    { kind: "symbol", symbol: pick(random, ["run", "Net::Client", "Store.get", "$value"]) },
    { kind: "line", line: integer(random, 1, 10_000) },
    { kind: "pattern", pattern: pick(random, ["const x: number = 1", "a  b", "# heading", "key: value"]) }
  ])

const generateEntry = (random: Random, id: string, body: string): Sidecar.SidecarEntry => ({
  id,
  anchor: generateAnchor(random),
  ...(random() < 0.5 ? { line: integer(random, 1, 500) } : {}),
  placement: pick<Anchor.Placement>(random, ["before", "inline", "after"]),
  style: pick<Lexer.CommentStyle>(random, ["line", "block", "doc"]),
  ...(random() < 0.5 ? { codeHash: Anchor.computeCodeHash(`${id}:${random()}`) } : {}),
  body
})

describe("document contract: sidecar documents", () => {
  it.each([
    { description: "CRLF", eol: "\r\n" },
    { description: "bare CR", eol: "\r" }
  ])("parses $description files to the same document as LF files", ({ eol }) => {
    const document = makeDocument(makeEntry({ body: "First\n\nSecond" }), makeEntry({ id: "other" }))
    const formatted = Sidecar.formatSidecar(document)
    expect(parse(formatted.replaceAll("\n", eol))).toEqual(document)
  })

  it("round-trips a document without entries", () => {
    const formatted = Sidecar.formatSidecar(makeDocument())
    expect(formatted).toBe(HEADER)
    expect(parse(formatted)).toEqual(makeDocument())
  })

  it("accepts frontmatter fields in either order", () => {
    expect(parse("---\nversion: 1\nsource: src/a.ts\n---\n")).toEqual(makeDocument())
  })

  it("accepts entry metadata in any order", () => {
    const content = rawEntry(["code-hash: 0123abcd", "style: doc", "line: 7", "placement: after", "anchor: symbol run"])
    expect(parse(content)).toEqual(makeDocument(makeEntry({
      anchor: { kind: "symbol", symbol: "run" },
      line: 7,
      placement: "after",
      style: "doc",
      codeHash: "0123abcd"
    })))
  })

  it("ignores horizontal whitespace around metadata values", () => {
    const content = rawEntry(["anchor:\tfile  ", "placement:   before\t", "style:line "])
    expect(parse(content)).toEqual(makeDocument(makeEntry()))
  })

  it("preserves punctuation and repeated spaces inside pattern anchors", () => {
    const document = makeDocument(makeEntry({
      anchor: { kind: "pattern", pattern: "const x:  number = 1 # pattern file" }
    }))
    expect(parse(Sidecar.formatSidecar(document))).toEqual(document)
  })

  it("preserves leading and interior blank lines and indentation in bodies", () => {
    const document = makeDocument(makeEntry({ body: "\n  indented\n\n\n\tcode\nlast" }))
    expect(parse(Sidecar.formatSidecar(document))).toEqual(document)
  })

  it("canonicalizes body line endings and drops trailing newlines", () => {
    const formatted = Sidecar.formatSidecar(makeDocument(makeEntry({ body: "one\r\ntwo\rthree\n\n" })))
    expect(parse(formatted)).toEqual(makeDocument(makeEntry({ body: "one\ntwo\nthree" })))
    expect(formatted.endsWith("three\n")).toBe(true)
  })

  it("round-trips headings that already start with backslashes", () => {
    const document = makeDocument(makeEntry({ body: "\\## @one\n\\\\## @two\n## @three" }))
    expect(parse(Sidecar.formatSidecar(document))).toEqual(document)
  })

  it("leaves headings that cannot start an entry unescaped", () => {
    const body = "### @deeper\n ## @indented\n## plain"
    const document = makeDocument(makeEntry({ body }))
    const formatted = Sidecar.formatSidecar(document)
    expect(formatted).toContain(body)
    expect(parse(formatted)).toEqual(document)
  })

  it("treats frontmatter and metadata lookalikes in a body as prose", () => {
    const document = makeDocument(makeEntry({ body: "---\nsource: elsewhere.ts\nanchor: line 4\n---" }))
    expect(parse(Sidecar.formatSidecar(document))).toEqual(document)
  })

  it("keeps empty bodies separate from the entries that follow", () => {
    const document = makeDocument(makeEntry({ id: "empty", body: "" }), makeEntry({ id: "next", body: "Next" }))
    expect(parse(Sidecar.formatSidecar(document))).toEqual(document)
  })

  it("starts a new entry even without a blank line after the previous body", () => {
    const content = `${rawEntry(["anchor: file", "placement: before", "style: line"], "First")}` +
      "## @second\nanchor: line 2\nplacement: inline\nstyle: block\n\nSecond\n"
    expect(parse(content).entries.map(({ body, id }) => ({ body, id }))).toEqual([
      { body: "First", id: "note" },
      { body: "Second", id: "second" }
    ])
  })

  it("accepts 128-character comment IDs and rejects longer ones", () => {
    const longest = makeDocument(makeEntry({ id: "a".repeat(128) }))
    expect(parse(Sidecar.formatSidecar(longest))).toEqual(longest)
    const tooLong = Sidecar.formatSidecar(makeDocument(makeEntry({ id: "a".repeat(129) })))
    expect(parseFailure(tooLong).message).toContain("Invalid comment ID")
  })

  it.each([
    {
      description: "a repeated metadata field",
      content: rawEntry(["anchor: file", "anchor: line 2", "placement: before", "style: line"]),
      detail: "anchor: line 2"
    },
    {
      description: "an unknown metadata field",
      content: rawEntry(["anchor: file", "placement: before", "style: line", "author: sam"]),
      detail: "author: sam"
    },
    {
      description: "metadata without its terminating blank line",
      content: `${HEADER}\n## @note\nanchor: file\nplacement: before\nstyle: line`,
      detail: "Unterminated"
    },
    {
      description: "frontmatter without a source",
      content: "---\nversion: 1\n---\n",
      detail: "source"
    },
    {
      description: "prose before the first entry",
      content: `${HEADER}\nstray words\n`,
      detail: "stray words"
    },
    {
      description: "a comment ID containing whitespace",
      content: `${HEADER}\n## @two words\nanchor: file\nplacement: before\nstyle: line\n\nBody\n`,
      detail: "two words"
    },
    {
      description: "an entry without an anchor",
      content: rawEntry(["placement: before", "style: line"]),
      detail: "@note"
    },
    {
      description: "an unknown comment style",
      content: rawEntry(["anchor: file", "placement: before", "style: banner"]),
      detail: "banner"
    },
    {
      description: "an uppercase code hash",
      content: rawEntry(["anchor: file", "placement: before", "style: line", "code-hash: ABCDEF12"]),
      detail: "ABCDEF12"
    },
    {
      description: "a zero-padded line hint",
      content: rawEntry(["anchor: file", "line: 01", "placement: before", "style: line"]),
      detail: "01"
    },
    {
      description: "a line anchor beyond the safe integer range",
      content: rawEntry(["anchor: line 9007199254740992", "placement: before", "style: line"]),
      detail: "9007199254740992"
    }
  ])("rejects $description and names the problem", ({ content, detail }) => {
    const error = parseFailure(content)
    expect(error).toBeInstanceOf(Sidecar.SidecarParseError)
    expect(error.message).toContain(detail)
  })

  it("reports the sidecar path on parse errors only when one was supplied", () => {
    expect(parseFailure("invalid", ".comments/src/a.ts.md").filePath).toBe(".comments/src/a.ts.md")
    expect(parseFailure("invalid").filePath).toBeUndefined()
  })

  it("does not map sibling directories or non-Markdown files to sources", () => {
    expect(Sidecar.sourcePathFromSidecar(".comments", ".comments-old/src/a.ts.md")).toBeUndefined()
    expect(Sidecar.sourcePathFromSidecar(".comments", ".comments/src/a.ts.txt")).toBeUndefined()
  })

  it("sorts by resolved line, then placement, then ID without changing the input", () => {
    const entries = [
      makeEntry({ id: "late", line: 9 }),
      makeEntry({ id: "after", line: 2, placement: "after" }),
      makeEntry({ id: "inline", line: 2, placement: "inline" }),
      makeEntry({ id: "b", line: 2 }),
      makeEntry({ id: "a", line: 2 })
    ]
    const original = [...entries]
    const sorted = Sidecar.sortEntries(entries, (entry) => entry.line ?? 0)
    expect(sorted.map((entry) => entry.id)).toEqual(["a", "b", "inline", "after", "late"])
    expect(entries).toEqual(original)
  })
})

describe("document contract: comment extraction", () => {
  it("records exact positions for an indented multiline comment in a CRLF file", () => {
    const source = "const a = 1\r\n  /* one\r\n     two */\r\nconst b = 2\r\n"
    const raw = "/* one\r\n     two */"
    const lexed = Lexer.lexComments(source, "src/a.ts")
    expect(lexed).toMatchObject({ lineCount: 4, eol: "\r\n", hasTrailingNewline: true })
    expect(lexed.comments).toMatchObject([{
      raw,
      body: "one\ntwo",
      startOffset: source.indexOf(raw),
      endOffset: source.indexOf(raw) + raw.length,
      startLine: 2,
      startColumn: 3,
      endLine: 3,
      endColumn: 11,
      anchorLine: 4,
      indentation: "  ",
      isInline: false
    }])
  })

  it("anchors a standalone comment past blank lines", () => {
    expect(Lexer.lexComments("// note\n\n \nrun()\n", "src/a.ts").comments).toMatchObject([{ anchorLine: 4 }])
  })

  it("anchors a closing comment to itself when no code follows", () => {
    expect(Lexer.lexComments("run()\n// done\n\n", "src/a.ts").comments).toMatchObject([
      { startLine: 2, anchorLine: 2, isInline: false }
    ])
  })

  it("anchors a trailing comment to the code on its own line", () => {
    expect(Lexer.lexComments("run() // now\nnext()\n", "src/a.ts").comments).toMatchObject([
      { id: "c_1_7", anchorLine: 1, startColumn: 7, isInline: true }
    ])
  })

  it("removes doc comment gutters while keeping paragraphs and tags", () => {
    const source = "/**\n * Adds.\n *\n * @param a left\n */\nadd()\n"
    expect(Lexer.lexComments(source, "src/a.ts").comments).toMatchObject([
      { style: "doc", body: "Adds.\n\n@param a left" }
    ])
  })

  it("treats an empty block comment as a block rather than an open doc comment", () => {
    expect(Lexer.lexComments("/**/ run() // tail\n", "src/a.ts").comments).toMatchObject([
      { style: "block", raw: "/**/", body: "" },
      { style: "line", body: "tail" }
    ])
  })

  it("extracts comments inside template interpolations but not template text", () => {
    const source = "const s = `a ${x /* inside */} // text`\n// outside\n"
    expect(Lexer.lexComments(source, "src/a.ts").comments.map((comment) => comment.body)).toEqual([
      "inside",
      "outside"
    ])
  })

  it("extracts a nested Rust block comment as one comment", () => {
    const comments = Lexer.lexComments("/* a /* b */ c */\nfn run() {}\n", "src/a.rs").comments
    expect(comments).toMatchObject([{ body: "a /* b */ c", anchorLine: 2 }])
  })

  it("does not read a CSS URL as a line comment", () => {
    const source = "a { background: url(http://example.test/a) } /* tone */\n"
    expect(Lexer.lexComments(source, "site.css").comments).toMatchObject([{ style: "block", body: "tone" }])
  })

  it("skips SQL comment markers inside strings with doubled quotes", () => {
    const comments = Lexer.lexComments("SELECT 'it''s -- text' -- note\n", "query.sql").comments
    expect(comments).toMatchObject([{ body: "note", isInline: true }])
  })

  it("skips hash characters inside Python triple-quoted strings", () => {
    const source = "x = \"\"\"\n# text\n\"\"\"\n# note\nrun()\n"
    expect(Lexer.lexComments(source, "run.py").comments).toMatchObject([{ body: "note", anchorLine: 5 }])
  })

  it("applies custom pragma patterns even when another pattern is invalid", () => {
    const comments = Lexer.lexComments("// KEEP: generated\n// prose\n", "src/a.ts", {
      extraPragmaPatterns: ["[", "^KEEP:"]
    }).comments
    expect(comments.map((comment) => comment.isPragma)).toEqual([true, false])
  })

  it("strips prose while retaining pragmas and separating adjacent tokens", () => {
    const source = "// eslint-disable-next-line\r\nreturn/* prose */value  // tail\r\n// standalone\r\nnext()\r\n"
    const stripped = Lexer.stripProseComments(source, "src/a.ts")
    expect(stripped.code).toBe("// eslint-disable-next-line\r\nreturn value\r\nnext()\r\n")
    expect(stripped.extracted.map((comment) => comment.body)).toEqual(["prose", "tail", "standalone"])
    expect(stripped.preservedPragmas.map((comment) => comment.body)).toEqual(["eslint-disable-next-line"])
  })
})

describe("document contract: reference attachment", () => {
  it("moves a line comment only to a unique code match and stays put on a second repair", () => {
    const target = "  total += price"
    const entry = makeEntry({
      anchor: { kind: "line", line: 1 },
      line: 1,
      placement: "inline",
      codeHash: Anchor.computeCodeHash(target)
    })
    const original = makeDocument(entry)
    for (const eol of ["\n", "\r\n"]) {
      for (const count of [0, 1, 2, 3]) {
        const source = ["let total = 0", "if (ready) {", ...Array<string>(count).fill(target), "}"].join(eol)
        const repair = (doc: Sidecar.SidecarDocument) => reanchorSidecar("src/a.ts", doc, source, "c-style")
        const result = repair(original)
        if (count !== 1) {
          expect(result).toEqual({ doc: original, edits: [] })
          continue
        }
        const moved = makeDocument({ ...entry, anchor: { kind: "line", line: 3 }, line: 3 })
        expect(result.doc).toEqual(moved)
        expect(result.edits).toEqual([
          { file: "src/a.ts", commentId: "note", kind: "re-anchor", line: 3, before: "line 1", after: "line 3" }
        ])
        expect(repair(result.doc)).toEqual({ doc: moved, edits: [] })
      }
    }
  })

  it("attaches a comment above a decorator to the decorated class", () => {
    const source = "// Stores sessions\n@Injectable()\nexport class Store {}\n"
    expect(inferFor(source, "src/a.ts", "Stores sessions")).toEqual({
      anchor: { kind: "symbol", symbol: "Store" },
      line: 3,
      placement: "before",
      codeHash: Anchor.computeCodeHash("export class Store {}")
    })
  })

  it("attaches a comment above a Rust attribute to the declaration", () => {
    const source = "// Frame header\n#[derive(Debug)]\npub struct Frame {}\n"
    expect(inferFor(source, "src/a.rs", "Frame header")).toMatchObject({
      anchor: { kind: "symbol", symbol: "Frame" },
      line: 3
    })
  })

  it("attaches every comment in a stack to the same declaration", () => {
    const source = "// first\n\n/* second */\n// third\nfunction run() {}\n"
    for (const body of ["first", "second", "third"]) {
      expect(inferFor(source, "src/a.ts", body)).toMatchObject({
        anchor: { kind: "symbol", symbol: "run" },
        line: 5
      })
    }
  })

  it("attaches an inline comment to the declaration it shares a line with", () => {
    expect(inferFor("const LIMIT = 3 // maximum\nconst OTHER = 4\n", "src/a.ts", "maximum")).toMatchObject({
      anchor: { kind: "symbol", symbol: "LIMIT" },
      line: 1,
      placement: "inline"
    })
  })

  it("does not move an inline comment to a declaration on the next line", () => {
    const inferred = inferFor("doWork() // note\nfunction next() {}\n", "src/a.ts", "note")
    expect(inferred).toMatchObject({ line: 1, placement: "inline" })
    expect(inferred.anchor).not.toEqual({ kind: "symbol", symbol: "next" })
  })

  it("attaches to an intervening statement instead of a later declaration", () => {
    expect(inferFor("// setup\nprepare()\nfunction run() {}\n", "src/a.ts", "setup")).toMatchObject({
      anchor: { kind: "pattern", pattern: "prepare()" },
      line: 2
    })
  })

  it("uses a line anchor when the target statement is repeated", () => {
    expect(inferFor("// again\nretry()\nretry()\n", "src/a.ts", "again")).toMatchObject({
      anchor: { kind: "line", line: 2 },
      line: 2
    })
  })

  it("chooses the earlier match when a hint is equally close to two matches", () => {
    const source = "retry()\nwait()\nretry()\n"
    expect(Anchor.resolveAnchorSync(source, "c-style", { kind: "pattern", pattern: "retry()" }, "before", 2))
      .toMatchObject({ ok: true, anchor: { line: 1 } })
  })

  it("distinguishes ambiguous anchors from missing anchors in typed errors", () => {
    const failureFor = (pattern: string): Anchor.AnchorError =>
      Effect.runSync(Effect.flip(
        Anchor.resolveAnchor("retry()\nretry()\n", "c-style", { kind: "pattern", pattern }, "before")
      ))
    expect(failureFor("retry()").reason).toBe("ambiguous-anchor")
    expect(failureFor("absent()").reason).toBe("dangling-anchor")
  })

  it("places file anchors after the header and at the last nonblank line", () => {
    const source = "#!/usr/bin/env node\n// Copyright 2026 Example\nrun()\nstop()\n\n\n"
    expect(Anchor.resolveAnchorSync(source, "c-style", { kind: "file" }, "before"))
      .toMatchObject({ ok: true, anchor: { line: 3 } })
    expect(Anchor.resolveAnchorSync(source, "c-style", { kind: "file" }, "after"))
      .toMatchObject({ ok: true, anchor: { line: 4 } })
  })

  it("allows the end-of-file line position only for after placement", () => {
    const source = "first()\nsecond()\n"
    expect(Anchor.resolveAnchorSync(source, "c-style", { kind: "line", line: 3 }, "after"))
      .toMatchObject({ ok: true, anchor: { line: 2, codeRegion: "second()" } })
    expect(Anchor.resolveAnchorSync(source, "c-style", { kind: "line", line: 3 }, "before"))
      .toMatchObject({ ok: false, reason: "dangling-anchor" })
  })

  it("bounds a code region at the next declaration and omits comments and blanks", () => {
    const source = "function first() {\n  // note\n\n  return 1\n}\nfunction second() {}\n"
    expect(Anchor.extractCodeRegion(source, 1, "before", "c-style")).toBe("function first() {\n  return 1\n}")
  })

  it("keeps JavaScript private fields in regions while omitting Python comments", () => {
    expect(Anchor.extractCodeRegion("class A {\n  #count = 0\n}\n", 1, "before", "c-style"))
      .toBe("class A {\n  #count = 0\n}")
    expect(Anchor.extractCodeRegion("x = 1\n# note\ny = 2\n", 1, "before", "hash")).toBe("x = 1\ny = 2")
  })

  it("indexes overloads in source order without indexing commented-out declarations", () => {
    const source = "/* function ghost() {} */\nfunction read(a: string): void\nfunction read(a: number): void\n"
    const index = Anchor.indexSource(source, "c-style")
    expect(index.symbolsByName.get("read")).toEqual([2, 3])
    expect(index.symbolsByName.has("ghost")).toBe(false)
  })
})

describe("document contract: projected metadata", () => {
  it("inserts comments using the source file's CRLF line endings", () => {
    const document = makeDocument(makeEntry({ anchor: { kind: "line", line: 2 }, body: "note" }))
    const file = Effect.runSync(VirtualFile.projectFile("first()\r\nsecond()\r\n", document, "src/a.ts"))
    expect(file.content).toBe("first()\r\n// note\r\nsecond()\r\n")
  })

  it("maps multiline and inline comments to their exact projected lines", () => {
    const document = makeDocument(
      makeEntry({ id: "doc", anchor: { kind: "line", line: 2 }, style: "doc", body: "one\ntwo" }),
      makeEntry({ id: "tail", anchor: { kind: "line", line: 2 }, placement: "inline", body: "tail" })
    )
    const file = Effect.runSync(VirtualFile.projectFile("first()\nsecond()\n", document, "src/a.ts"))
    expect(file.content).toBe("first()\n/**\n * one\n * two\n */\nsecond()  // tail\n")
    expect(file.lineMap).toEqual([
      { commentId: "doc", virtualStartLine: 2, virtualEndLine: 5, anchorLine: 2 },
      { commentId: "tail", virtualStartLine: 6, virtualEndLine: 6, anchorLine: 2 }
    ])
  })

  it("identifies the unresolved comment and still projects its valid neighbors in skip mode", () => {
    const document = makeDocument(
      makeEntry({ id: "missing", anchor: { kind: "symbol", symbol: "absent" } }),
      makeEntry({ id: "valid", anchor: { kind: "line", line: 1 }, body: "valid" })
    )
    const error = Effect.runSync(Effect.flip(VirtualFile.projectFile("run()\n", document, "src/a.ts")))
    expect(error).toMatchObject({ path: "src/a.ts", commentId: "missing", reason: "dangling-anchor" })

    const file = Effect.runSync(
      VirtualFile.projectFile("run()\n", document, "src/a.ts", { onUnresolved: "skip" })
    )
    expect(file).toMatchObject({ content: "// valid\nrun()\n", injectedCount: 1 })
    expect(file.lineMap.map((mapping) => mapping.commentId)).toEqual(["valid"])
  })
})

describe("document contract: generated properties", () => {
  it("property: canonical sidecar documents round-trip without losing metadata or prose", () => {
    forEachSeed(120, (random, seed) => {
      const entries = Array.from({ length: integer(random, 0, 6) }, (_, index) => {
        const prefix = Array.from(
          { length: integer(random, 0, 5) },
          () => pick(random, ["", "prose", "  indented", "## @heading", "\\## @escaped", "---", "anchor: file"])
        )
        return generateEntry(random, `note-${index}`, [...prefix, `end ${index}`].join("\n"))
      })
      const document = makeDocument(...entries)
      expect(parse(Sidecar.formatSidecar(document)), `seed ${seed}`).toEqual(document)
    })
  })

  it("property: formatting reaches a fixed point for bodies with mixed line endings", () => {
    forEachSeed(120, (random, seed) => {
      const body = Array.from(
        { length: integer(random, 0, 10) },
        () => pick(random, ["text", "## @heading", "\\", " ", "\n", "\r", "\r\n"])
      ).join("")
      const formatted = Sidecar.formatSidecar(makeDocument(generateEntry(random, "note", body)))
      expect(Sidecar.formatSidecar(parse(formatted)), `seed ${seed}`).toBe(formatted)
    })
  })

  it("property: source paths survive conversion to sidecar paths and back", () => {
    forEachSeed(80, (random, seed) => {
      const directories = Array.from(
        { length: integer(random, 0, 5) },
        () => pick(random, ["src", "auth", "v1.2", "my-package", "docs.md"])
      )
      const source = [...directories, pick(random, ["index.ts", "README.md", "run.test.py", "Makefile"])].join("/")
      const commentsDir = pick(random, [".comments", "docs/comments", "notes.md"])
      const sidecar = Sidecar.sidecarPathFor(commentsDir, source)
      expect(Sidecar.sourcePathFromSidecar(commentsDir, sidecar), `seed ${seed}`).toBe(source)
    })
  })

  it("property: canonical entry order does not depend on input order", () => {
    forEachSeed(80, (random, seed) => {
      const entries = Array.from(
        { length: integer(random, 2, 12) },
        (_, index) => ({ ...generateEntry(random, `note-${index}`, "Body"), line: integer(random, 1, 3) })
      )
      const shuffled = entries
        .map((entry) => ({ entry, rank: random() }))
        .sort((left, right) => left.rank - right.rank)
        .map(({ entry }) => entry)
      const resolveLine = (entry: Sidecar.SidecarEntry): number => entry.line ?? 0
      expect(Sidecar.sortEntries(shuffled, resolveLine), `seed ${seed}`).toEqual(
        Sidecar.sortEntries(entries, resolveLine)
      )
    })
  })

  it("property: extracted comments retain their source slices, order, and starting lines", () => {
    forEachSeed(120, (random, seed) => {
      const eol = pick(random, ["\n", "\r\n"])
      const lines: Array<string> = []
      const expected: Array<{ readonly body: string; readonly line: number }> = []
      for (let index = 0; index < integer(random, 4, 15); index++) {
        const body = `note ${index}`
        const kind = pick(random, ["code", "line", "inline", "multiline"])
        if (kind === "code") {
          lines.push(`const value${index} = "// text /* text */"`)
          continue
        }
        expected.push({ body: kind === "multiline" ? `${body}\nmore` : body, line: lines.length + 1 })
        if (kind === "line") lines.push(`  // ${body}`)
        else if (kind === "inline") lines.push(`run(); /* ${body} */`)
        else lines.push("/*".concat(` ${body}`), " * more", " */")
      }
      const source = lines.join(eol) + eol
      const comments = Lexer.lexComments(source, "src/generated.ts").comments
      expect(comments.map((comment) => ({ body: comment.body, line: comment.startLine })), `seed ${seed}`)
        .toEqual(expected)
      let previousEnd = 0
      for (const comment of comments) {
        expect(comment.startOffset).toBeGreaterThanOrEqual(previousEnd)
        expect(source.slice(comment.startOffset, comment.endOffset)).toBe(comment.raw)
        previousEnd = comment.endOffset
      }
    })
  })

  it("property: stripping inserted prose restores the original code", () => {
    forEachSeed(120, (random, seed) => {
      const eol = pick(random, ["\n", "\r\n"])
      const clean: Array<string> = []
      const commented: Array<string> = []
      const lineCount = integer(random, 1, 12)
      for (let index = 0; index < lineCount; index++) {
        const code = `${" ".repeat(integer(random, 0, 4))}run(${index})`
        clean.push(code)
        if (random() < 0.4) commented.push(`  // before ${index}`)
        if (random() < 0.3) commented.push("/*", ` * details ${index}`, " */")
        commented.push(random() < 0.4 ? `${code}  // after ${index}` : code)
      }
      const stripped = Lexer.stripProseComments(commented.join(eol) + eol, "src/generated.ts")
      expect(stripped.code, `seed ${seed}`).toBe(clean.join(eol) + eol)
    })
  })

  it("property: inferred symbol references follow declarations when code is inserted above", () => {
    forEachSeed(80, (random, seed) => {
      const symbol = `target${seed}`
      const before = Array.from({ length: integer(random, 0, 8) }, (_, index) => `prepare(${index})\n`).join("")
      const source = `${before}// target note\nfunction ${symbol}(value: number) {\n  return value + ${seed}\n}\n`
      const inferred = inferFor(source, "src/generated.ts", "target note")
      expect(inferred.anchor, `seed ${seed}`).toEqual({ kind: "symbol", symbol })

      const shift = integer(random, 1, 20)
      const shifted = Array.from({ length: shift }, (_, index) => `inserted(${index})\n`).join("") + source
      expect(Anchor.resolveAnchorSync(shifted, "c-style", inferred.anchor, inferred.placement, inferred.line))
        .toMatchObject({ ok: true, anchor: { line: inferred.line + shift, codeHash: inferred.codeHash } })
    })
  })

  it("property: code hashes ignore each line's outer whitespace and line-ending style", () => {
    forEachSeed(80, (random, seed) => {
      const lines = Array.from({ length: integer(random, 1, 8) }, (_, index) => `call(${index}, ${seed})`)
      const reformatted = lines
        .map((line) => `${pick(random, ["", "  ", "\t"])}${line}${pick(random, ["", " ", "\t"])}`)
        .join(pick(random, ["\n", "\r\n", "\r"]))
      expect(Anchor.computeCodeHash(reformatted), `seed ${seed}`).toBe(Anchor.computeCodeHash(lines.join("\n")))
    })
  })
})
