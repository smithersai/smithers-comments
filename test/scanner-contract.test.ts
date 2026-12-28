import { describe, expect, it } from "@effect/vitest"
import * as Arbitrary from "effect/Arbitrary"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Lexer } from "../src/index.ts"

const raws = (source: string, filePath: string): ReadonlyArray<string> =>
  Lexer.lexComments(source, filePath).comments.map((comment) => comment.raw)

const families = (paths: ReadonlyArray<string>): ReadonlyArray<Lexer.LanguageFamily | undefined> => [
  ...new Set(paths.map(Lexer.detectLanguage))
]

describe("Scanner contract", () => {
  describe("language selection", () => {
    it("recognizes the remaining C-style extensions", () => {
      const extensions = [
        "mts",
        "cts",
        "js",
        "jsx",
        "mjs",
        "cjs",
        "c",
        "h",
        "cpp",
        "cc",
        "hpp",
        "java",
        "kt",
        "swift",
        "cs",
        "zig",
        "sol",
        "scss"
      ]
      expect(families(extensions.map((extension) => `src/file.${extension}`))).toEqual(["c-style"])
    })

    it("recognizes the remaining hash, dash, and markup extensions", () => {
      expect(families(["a.bash", "a.zsh", "a.rb", "a.yml", "a.r"])).toEqual(["hash"])
      expect(families(["Main.hs"])).toEqual(["dash"])
      expect(families(["feed.xml"])).toEqual(["markup"])
    })

    it("matches extensions without regard to case", () => {
      expect(Lexer.detectLanguage("SRC/MAIN.TS")).toBe("c-style")
      expect(Lexer.detectLanguage("DB/QUERY.SQL")).toBe("dash")
      expect(Lexer.detectLanguage("WEB/INDEX.HTML")).toBe("markup")
    })

    it("uses only the final extension of a multi-dot filename", () => {
      expect(Lexer.detectLanguage("schema.sql.ts")).toBe("c-style")
      expect(Lexer.detectLanguage("page.html.py")).toBe("hash")
    })

    it("does not infer a language from a dotfile or a directory extension", () => {
      expect(Lexer.detectLanguage(".py")).toBeUndefined()
      expect(Lexer.detectLanguage("src.ts/README")).toBeUndefined()
    })

    it("distinguishes plain CSS from languages with line comments", () => {
      expect(Lexer.hasLineComments("theme.css")).toBe(false)
      expect(Lexer.hasLineComments("THEME.CSS")).toBe(false)
      expect(Lexer.hasLineComments("theme.scss")).toBe(true)
    })

    it("falls back to C-style lexing for an unsupported extension", () => {
      const result = Lexer.lexComments("# text\n// note\n", "notes.unknown")
      expect(result.language).toBe("c-style")
      expect(result.comments.map((comment) => comment.raw)).toEqual(["// note"])
    })
  })

  describe("C-style comment boundaries", () => {
    it("accepts an empty line comment at end of file", () => {
      expect(Lexer.lexComments("//", "a.ts").comments[0]).toMatchObject({
        raw: "//",
        body: "",
        startOffset: 0,
        endOffset: 2
      })
    })

    it("does not treat a lone final slash as a comment", () => {
      expect(raws("const value = 1 /", "a.ts")).toEqual([])
    })

    it("classifies an empty block separately from a doc comment", () => {
      const result = Lexer.lexComments("/**/ const value = 1 // tail", "a.ts")
      expect(result.comments.map((comment) => comment.raw)).toEqual(["/**/", "// tail"])
      expect(result.comments[0]).toMatchObject({ style: "block", body: "" })
    })

    it("closes an empty doc comment with overlapping asterisks", () => {
      const result = Lexer.lexComments("/***/\nconst value = 1", "a.ts")
      expect(result.comments).toHaveLength(1)
      expect(result.comments[0]).toMatchObject({ raw: "/***/", style: "doc", body: "" })
    })

    it("recognizes a closing delimiter preceded by another asterisk", () => {
      expect(raws("/* note **/ call() // tail", "a.ts")).toEqual(["/* note **/", "// tail"])
    })

    it("ends a TypeScript block at the first closing delimiter", () => {
      expect(raws("/* a /* b */ const value = 1 // tail", "a.ts")).toEqual(["/* a /* b */", "// tail"])
    })

    it("keeps line-comment markers inside a block comment", () => {
      expect(raws("/* see // here */ call() // real", "a.ts")).toEqual(["/* see // here */", "// real"])
    })

    it("does not open a block from inside a line comment", () => {
      expect(raws("// open /* here\nconst value = 1 // next", "a.ts")).toEqual(["// open /* here", "// next"])
    })

    it("separates adjacent block comments without a gap", () => {
      const comments = Lexer.lexComments("/* a *//* b */", "a.ts").comments
      expect(comments.map(({ startOffset, endOffset }) => [startOffset, endOffset])).toEqual([[0, 7], [7, 14]])
    })

    it("ends line comments at bare carriage returns", () => {
      const comments = Lexer.lexComments("// one\r// two", "a.ts").comments
      expect(comments.map(({ raw, startLine, startColumn }) => ({ raw, startLine, startColumn }))).toEqual([
        { raw: "// one", startLine: 1, startColumn: 1 },
        { raw: "// two", startLine: 2, startColumn: 1 }
      ])
    })
  })

  describe("quoted strings and regular expressions", () => {
    it("closes a string after an escaped backslash", () => {
      expect(raws("const s = \"path\\\\\" // tail", "a.ts")).toEqual(["// tail"])
    })

    it("ignores the opposite quote inside a string", () => {
      expect(raws("const s = \"it's // text\" // real", "a.ts")).toEqual(["// real"])
    })

    it("continues a string across an escaped newline", () => {
      expect(raws("const s = \"first \\\n// text\"\n// real", "a.ts")).toEqual(["// real"])
    })

    it("recovers from an unterminated quote on the next line", () => {
      expect(raws("const s = \"broken\n// after", "a.ts")).toEqual(["// after"])
    })

    it("does not open strings from quotes inside a regex", () => {
      expect(raws("const re = /[\"'`]/ // quotes", "a.ts")).toEqual(["// quotes"])
    })

    it("finds a line comment after division", () => {
      expect(raws("const half = total / 2 // midpoint", "a.ts")).toEqual(["// midpoint"])
    })
  })

  describe("template transitions", () => {
    it("returns through nested templates to their enclosing text", () => {
      const source = "const t = `a ${`b ${/* deep */ 1} // text`} // outer` // tail"
      expect(raws(source, "a.ts")).toEqual(["/* deep */", "// tail"])
    })

    it("balances object braces before leaving an interpolation", () => {
      expect(raws("const t = `${{ a: { b: 1 } }.a} // text` // tail", "a.ts")).toEqual(["// tail"])
    })

    it("lexes comments in successive interpolations", () => {
      expect(raws("const t = `${a /* one */} // text ${b /* two */}`", "a.ts")).toEqual(["/* one */", "/* two */"])
    })

    it("does not enter an escaped interpolation", () => {
      expect(raws("const t = `\\${ // text` // tail", "a.ts")).toEqual(["// tail"])
    })

    it("ignores a closing brace in an interpolation string", () => {
      expect(raws("const t = `${\"}\" /* code */} // text`", "a.ts")).toEqual(["/* code */"])
    })

    it("ignores a closing brace in an interpolation comment", () => {
      expect(raws("const t = `${\n// inner }\nvalue} // text`", "a.ts")).toEqual(["// inner }"])
    })

    it("treats a dollar without a brace as template text", () => {
      expect(raws("const t = `$ // text $name` // real", "a.ts")).toEqual(["// real"])
    })

    it("counts lines consumed by a multiline template", () => {
      const comments = Lexer.lexComments("const t = `\n// text\n/* text */\n`\n// real", "a.ts").comments
      expect(comments).toHaveLength(1)
      expect(comments[0]).toMatchObject({ raw: "// real", startLine: 5 })
    })
  })

  describe("Go, Rust, and stylesheet rules", () => {
    it("treats a backslash literally in a Go raw string", () => {
      expect(raws("s := `C:\\` // tail", "main.go")).toEqual(["// tail"])
    })

    it("does not interpolate Go raw strings", () => {
      expect(raws("s := `${name // text` // tail", "main.go")).toEqual(["// tail"])
    })

    it("extends an incomplete nested Rust block to end of file", () => {
      const source = "/* outer /* inner */ remaining"
      expect(raws(source, "lib.rs")).toEqual([source])
    })

    it("treats a backslash literally in a Rust raw string without hashes", () => {
      expect(raws("let p = r\"C:\\\"; // tail", "lib.rs")).toEqual(["// tail"])
    })

    it("requires the full hash count to close a Rust byte raw string", () => {
      expect(raws("let s = br##\"x \"# /* text */\"##; // tail", "lib.rs")).toEqual(["// tail"])
    })

    it("does not treat Rust lifetimes as quoted strings", () => {
      expect(raws("fn f<'a>(x: &'a str) {} // tail", "lib.rs")).toEqual(["// tail"])
    })

    it("handles Rust character literals containing quotes", () => {
      expect(raws("let q = '\"'; // double\nlet a = '\\''; // single", "lib.rs")).toEqual(["// double", "// single"])
    })

    it("does not mistake a Rust raw identifier for a raw string", () => {
      expect(raws("let r#type = 1; // tail", "lib.rs")).toEqual(["// tail"])
    })

    it("does not treat protocol-relative CSS URLs as comments", () => {
      expect(raws("a { background: url(//cdn.example/x.png); } /* real */", "a.css")).toEqual(["/* real */"])
    })

    it("ignores block delimiters in CSS content strings", () => {
      expect(raws("a::after { content: \"/* text */\"; } /* real */", "a.css")).toEqual(["/* real */"])
    })

    it("lexes both comment forms in SCSS", () => {
      expect(raws("// line\n/* block */", "a.scss")).toEqual(["// line", "/* block */"])
    })
  })

  describe("hash comments and shebangs", () => {
    it("excludes the CRLF terminator from a JavaScript shebang", () => {
      const comments = Lexer.lexComments("#!/usr/bin/env node\r\n// note\r\n", "cli.js").comments
      expect(comments[0]).toMatchObject({ raw: "#!/usr/bin/env node", body: "/usr/bin/env node", isPragma: true })
      expect(comments[1]).toMatchObject({ raw: "// note", startLine: 2 })
    })

    it("does not grant shebang status after the first line", () => {
      const comments = Lexer.lexComments("x = 1\n#!not-a-shebang", "a.py").comments
      expect(comments).toHaveLength(1)
      expect(comments[0]).toMatchObject({ startLine: 2, isPragma: false })
    })

    it("skips multiline single-quoted Python strings", () => {
      const comments = Lexer.lexComments("'''\n# text\n'''\n# real", "a.py").comments
      expect(comments).toHaveLength(1)
      expect(comments[0]).toMatchObject({ raw: "# real", startLine: 4 })
    })

    it("allows ordinary quotes inside a triple-quoted string", () => {
      expect(raws("s = \"\"\"a \"quoted\" # text\"\"\" # real", "a.py")).toEqual(["# real"])
    })

    it("does not close a triple-quoted string at an escaped quote", () => {
      expect(raws("s = \"\"\"a \\\"\"\" # text\"\"\" # real", "a.py")).toEqual(["# real"])
    })

    it("distinguishes an empty string from a triple-quote opener", () => {
      expect(raws("s = \"\" # real", "a.py")).toEqual(["# real"])
    })
  })

  describe("dash and markup comments", () => {
    it("continues SQL strings through doubled quotes", () => {
      expect(raws("SELECT 'it''s -- text' -- real", "a.sql")).toEqual(["-- real"])
    })

    it("ignores comment markers in quoted SQL identifiers", () => {
      expect(raws("SELECT \"a--b\" FROM t -- real", "a.sql")).toEqual(["-- real"])
    })

    it("tracks SQL strings across lines", () => {
      const comments = Lexer.lexComments("SELECT 'one\n-- text\n' -- real", "a.sql").comments
      expect(comments).toHaveLength(1)
      expect(comments[0]).toMatchObject({ raw: "-- real", startLine: 3, isInline: true })
    })

    it("does not confuse separated minus signs with a comment", () => {
      expect(raws("SELECT 3 - 1 - -2 -- real", "a.sql")).toEqual(["-- real"])
    })

    it("normalizes a multiline CRLF markup body", () => {
      const source = "<!--\r\n  first\r\n  second\r\n-->\r\n<p/>\r\n"
      expect(Lexer.lexComments(source, "a.html").comments[0]).toMatchObject({
        style: "block",
        body: "first\nsecond",
        startLine: 1,
        endLine: 4,
        anchorLine: 5
      })
    })

    it("extends an unterminated markup comment to end of file", () => {
      const comments = Lexer.lexComments("<p/>\n<!-- open", "a.html").comments
      expect(comments).toHaveLength(1)
      expect(comments[0]).toMatchObject({ raw: "<!-- open", body: "open", endOffset: 14 })
    })

    it("separates adjacent markup comments", () => {
      expect(raws("<!--a--><!--b-->", "a.xml")).toEqual(["<!--a-->", "<!--b-->"])
    })

    it("does not apply C-style or quote rules to markup text", () => {
      expect(raws("<a href=\"https://example.com\">it's</a><!-- real -->", "a.html")).toEqual(["<!-- real -->"])
    })
  })

  describe("comment metadata and stripping", () => {
    it("reports tab indentation and one-based inclusive columns", () => {
      expect(Lexer.lexComments("\t\t/* a */\n\t\tcall()", "a.ts").comments[0]).toMatchObject({
        id: "c_1_3",
        indentation: "\t\t",
        startColumn: 3,
        endColumn: 9,
        isInline: false
      })
    })

    it("anchors a standalone comment past blank lines", () => {
      expect(Lexer.lexComments("// note\n\n  \nconst x = 1\n", "a.ts").comments[0]?.anchorLine).toBe(4)
    })

    it("anchors a final standalone block to its ending line", () => {
      expect(Lexer.lexComments("const x = 1\n/* a\n b */\n\n", "a.ts").comments[0]?.anchorLine).toBe(3)
    })

    it("does not count a trailing newline as another source line", () => {
      expect(Lexer.lexComments("a\nb", "a.ts").lineCount).toBe(2)
      expect(Lexer.lexComments("a\nb\n", "a.ts").lineCount).toBe(2)
      expect(Lexer.lexComments("", "a.ts").lineCount).toBe(1)
    })

    it("separates tokens only when removing a comment would join them", () => {
      expect(Lexer.stripProseComments("a/* x */b", "a.ts").code).toBe("a b")
      expect(Lexer.stripProseComments("a /* x */b", "a.ts").code).toBe("a b")
    })

    it("removes trailing comment padding without changing CRLF", () => {
      expect(Lexer.stripProseComments("const x = 1 \t// note\r\nnext()\r\n", "a.ts").code).toBe(
        "const x = 1\r\nnext()\r\n"
      )
    })

    it("removes every line occupied by a standalone block", () => {
      expect(Lexer.stripProseComments("a()\n  /* x\n  y */\nb()", "a.ts").code).toBe("a()\nb()")
    })
  })

  describe("generated transitions", () => {
    it.effect("property: quoted delimiters never create comments in string-aware families", () =>
      Effect.gen(function*() {
        const Piece = Schema.Literals(["//", "/*", "*/", "#", "--", "<!--", "word", " "])
        const result = yield* Arbitrary.checkEffect(
          Arbitrary.schema(Schema.Array(Piece)),
          (pieces) => {
            const quoted = `"${pieces.slice(0, 20).join("")}"`
            const cases = [
              { path: "a.ts", source: `const s = ${quoted} // tail`, tail: "// tail" },
              { path: "a.py", source: `s = ${quoted} # tail`, tail: "# tail" },
              { path: "a.sql", source: `SELECT ${quoted} -- tail`, tail: "-- tail" }
            ]
            return cases.every(({ path, source, tail }) => {
              const found = raws(source, path)
              return found.length === 1 && found[0] === tail
            })
          },
          { seed: 1101, runs: 100 }
        )
        expect(Arbitrary.formatCheckFailure(result)).toBeUndefined()
      }))

    it.effect("property: nested templates restore every enclosing scanner state", () =>
      Effect.gen(function*() {
        const Depth = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 16 }))
        const result = yield* Arbitrary.checkEffect(
          Arbitrary.schema(Depth),
          (depth) => {
            let expression = "/* deep */ 1"
            for (let level = 0; level < depth; level++) {
              expression = "`// text ${" + expression + "} // text`"
            }
            const found = raws(`const value = ${expression} // tail`, "a.ts")
            return found.length === 2 && found[0] === "/* deep */" && found[1] === "// tail"
          },
          { seed: 1102, runs: 60 }
        )
        expect(Arbitrary.formatCheckFailure(result)).toBeUndefined()
      }))

    it.effect("property: balanced Rust block nesting ends at the matching outer delimiter", () =>
      Effect.gen(function*() {
        const Depth = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 24 }))
        const result = yield* Arbitrary.checkEffect(
          Arbitrary.schema(Depth),
          (depth) => {
            const block = "/* ".repeat(depth) + "note" + " */".repeat(depth)
            const found = raws(`${block} call(); // tail`, "lib.rs")
            return found.length === 2 && found[0] === block && found[1] === "// tail"
          },
          { seed: 1103, runs: 60 }
        )
        expect(Arbitrary.formatCheckFailure(result)).toBeUndefined()
      }))

    it.effect("property: Rust raw strings close only at their complete hash delimiter", () =>
      Effect.gen(function*() {
        const HashCount = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 16 }))
        const result = yield* Arbitrary.checkEffect(
          Arbitrary.schema(HashCount),
          (count) => {
            const hashes = "#".repeat(count)
            const nearClose = `"${"#".repeat(count - 1)}`
            const source = `let s = r${hashes}"${nearClose} // text"${hashes}; // tail`
            const found = raws(source, "lib.rs")
            return found.length === 1 && found[0] === "// tail"
          },
          { seed: 1104, runs: 60 }
        )
        expect(Arbitrary.formatCheckFailure(result)).toBeUndefined()
      }))

    it.effect("property: LF and CRLF sources have equivalent comment metadata", () =>
      Effect.gen(function*() {
        const Piece = Schema.Literals([
          "const x = 1",
          "",
          "// note",
          "  /* one\n   * two */",
          "const y = 2 // tail",
          "const t = `a\n// text\n`"
        ])
        const metadata = (source: string) =>
          Lexer.lexComments(source, "a.ts").comments.map((comment) => ({
            id: comment.id,
            style: comment.style,
            body: comment.body,
            startLine: comment.startLine,
            endLine: comment.endLine,
            startColumn: comment.startColumn,
            endColumn: comment.endColumn,
            isInline: comment.isInline,
            anchorLine: comment.anchorLine,
            indentation: comment.indentation
          }))
        const result = yield* Arbitrary.checkEffect(
          Arbitrary.schema(Schema.Array(Piece)),
          (pieces) => {
            const lf = pieces.slice(0, 20).join("\n") + "\n"
            const crlf = lf.replace(/\n/g, "\r\n")
            return JSON.stringify(metadata(lf)) === JSON.stringify(metadata(crlf))
          },
          { seed: 1105, runs: 100 }
        )
        expect(Arbitrary.formatCheckFailure(result)).toBeUndefined()
      }))

    it.effect("property: stripping retains exactly the expected code lines and is idempotent", () =>
      Effect.gen(function*() {
        const Piece = Schema.Literals([
          "const x = 1",
          "",
          "// note",
          "  /* block */",
          "const y = 2 // tail",
          "const s = \"// text\" /* tail */"
        ])
        const expectedCode: Record<typeof Piece.Type, string> = {
          "const x = 1": "const x = 1\n",
          "": "\n",
          "// note": "",
          "  /* block */": "",
          "const y = 2 // tail": "const y = 2\n",
          "const s = \"// text\" /* tail */": "const s = \"// text\"\n"
        }
        const result = yield* Arbitrary.checkEffect(
          Arbitrary.schema(Schema.Array(Piece)),
          (generated) => {
            const pieces = generated.slice(0, 20)
            const source = pieces.map((piece) => `${piece}\n`).join("")
            const expected = pieces.map((piece) => expectedCode[piece]).join("")
            const first = Lexer.stripProseComments(source, "a.ts")
            const second = Lexer.stripProseComments(first.code, "a.ts")
            return first.code === expected && second.code === expected && second.extracted.length === 0
          },
          { seed: 1106, runs: 100 }
        )
        expect(Arbitrary.formatCheckFailure(result)).toBeUndefined()
      }))
  })
})
