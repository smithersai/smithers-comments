import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { Anchor, Config, Validator } from "../src/index.ts"

describe("Anchor", () => {
  const tsSource = [
    "import { sha256 } from \"./crypto.ts\"",
    "",
    "export const TOKEN_TTL = 900",
    "",
    "export function verifyToken(token: string, secret: string): boolean {",
    "  if (token.length === 0) return false",
    "  return sha256(token + secret).startsWith(\"0\")",
    "}",
    "",
    "export class SessionStore {",
    "  private readonly items = new Map<string, string>()",
    "  get(id: string) {",
    "    return this.items.get(id)",
    "  }",
    "}",
    ""
  ].join("\n")

  it("extracts symbols and parameter names across TypeScript, Python, Go, and Rust", () => {
    const tsSymbols = Anchor.extractSymbols(tsSource, "c-style")
    expect(tsSymbols.find((s) => s.name === "verifyToken")).toMatchObject({
      name: "verifyToken",
      line: 5,
      params: ["token", "secret"]
    })
    expect(tsSymbols.find((s) => s.name === "SessionStore")).toMatchObject({
      name: "SessionStore",
      line: 10
    })

    const pySymbols = Anchor.extractSymbols("def compute_hash(data, salt=None):\n    return data\n", "hash")
    expect(pySymbols.find((s) => s.name === "compute_hash")).toMatchObject({
      name: "compute_hash",
      line: 1,
      params: ["data", "salt"]
    })

    const goSymbols = Anchor.extractSymbols(
      "func ParseHeader(raw []byte, strict bool) error {\n\treturn nil\n}\n",
      "c-style"
    )
    expect(goSymbols.find((s) => s.name === "ParseHeader")).toMatchObject({
      name: "ParseHeader",
      line: 1
    })

    const rsSymbols = Anchor.extractSymbols("pub fn decode_frame(buf: &[u8]) -> usize {\n    buf.len()\n}\n", "c-style")
    expect(rsSymbols.find((s) => s.name === "decode_frame")).toMatchObject({
      name: "decode_frame",
      line: 1
    })
  })

  it("never reports stale-param from a parameter list truncated by nested parentheses", () => {
    const signatures: ReadonlyArray<readonly [string, string, string]> = [
      ["src/a.ts", "//", "export function f(cb: (x: number) => void, retries: number) {}"],
      ["src/a.ts", "//", "export function f(a = g(), retries = 1) {}"],
      ["src/a.ts", "//", "export function f(a = (x => x), retries = 1) {}"],
      ["src/a.ts", "//", "export function f(a = \")\", retries = 1) {}"],
      ["src/a.ts", "//", "export const f = (cb: (x: number) => void, retries: number) => {}"],
      ["src/a.py", "#", "def f(a=(1, 2), retries=1):"]
    ]
    for (const [path, marker, signature] of signatures) {
      const source = `${marker} @param retries Maximum number of attempts.\n${signature}\n`
      const { diagnostics } = Validator.validateStructuralInline(source, path, Config.defaultConfig)
      expect(diagnostics.map((d) => d.code), signature).toEqual([])
    }

    const flat = "// @param retries Maximum number of attempts.\nexport function f(m: Map<string, number>, b = 1) {}\n"
    expect(Validator.validateStructuralInline(flat, "src/a.ts", Config.defaultConfig).diagnostics.map((d) => d.code))
      .toEqual(["stale-param"])
  })

  it("omits the Python class delimiter while retaining earlier sidecar lookups and Ruby qualifiers", () => {
    const source = "class Window:\n    pass\nclass Window(Base):\n    pass"
    const index = Anchor.indexSource(source, "hash", "src/view.py")
    expect(index.symbols.map((s) => s.name)).toEqual(["Window", "Window"])
    for (const [symbol, hint, line] of [["Window", 1, 1], ["Window", 3, 3], ["Window:", 3, 1]] as const) {
      expect(Anchor.resolveAnchorIndexed(index, { kind: "symbol", symbol }, "before", hint)).toMatchObject({
        ok: true,
        anchor: { line }
      })
    }
    const ruby = Anchor.indexSource("class App::Views::Window", "hash", "lib/view.rb")
    expect([...ruby.symbolsByName.keys()]).toEqual(["App::Views::Window"])
  })

  it.each([
    {
      description: "callback types that return another callback",
      source: "function compose(callback: (x: number) => (y: number) => string, fallback: string) {}",
      name: "compose",
      params: ["callback", "fallback"]
    },
    {
      description: "nested call defaults with quoted delimiters",
      source: "function connect(options = configure(read(\"),\\\"[\"), { choices: [1, 2] }), retries = 3) {}",
      name: "connect",
      params: ["options", "retries"]
    },
    {
      description: "nested generics with a function type as a type argument",
      source: "function load<T extends Map<string, Set<number>>>(factory: Map<(key: string) => T, T>, key: string) {}",
      name: "load",
      params: ["factory", "key"]
    },
    {
      description: "multiline signatures with CRLF, tabs, and masked comments",
      source: [
        "function run (",
        "\thandler : (value: number) => void, /* unmatched ) , > */",
        "\tlimit ? : number,",
        ") {}"
      ].join("\r\n"),
      name: "run",
      params: ["handler", "limit"]
    },
    {
      description: "async arrows with generic call defaults",
      source: "const wrap = async (value = create<string, number>(read()), debug = false) => value",
      name: "wrap",
      params: ["value", "debug"]
    },
    {
      description: "methods with nested callbacks and rest parameters",
      source: "  run(visit: (item: [number, number]) => void, ...items: Array<number>) {}",
      name: "run",
      params: ["visit", "items"]
    },
    {
      description: "Java constructor parameters declared with types first",
      source: "class Cache {\n  public Cache(java.util.Map<String, Integer> entries, int capacity) {}\n}",
      file: "Cache.java",
      name: "Cache",
      params: ["entries", "capacity"]
    },
    {
      description: "Java constructors with annotated arrays, varargs, and throws clauses",
      source: [
        "class Loader {",
        "\tLoader(@Named(\"rows,)\") final int rows[],",
        "\t       String...names) throws java.io.IOException {}",
        "}"
      ].join("\n"),
      file: "Loader.java",
      name: "Loader",
      params: ["rows", "names"]
    },
    {
      description: "incomplete bindings when a parameter is destructured",
      source: "function open({ path }: Options, mode = read(\"a\", \"b\")) {}",
      name: "open",
      params: ["mode"],
      complete: false
    },
    {
      description: "signatures that exceed the scan limit",
      source: `function oversized(callback = make("${"x".repeat(9000)}"), limit = 1) {}`,
      name: "oversized",
      params: [],
      complete: false
    }
  ])("extracts parameter names for $description", ({ complete, file, name, params, source }) => {
    const symbol = Anchor.extractSymbols(source, "c-style", file).find((s) => s.callable && s.name === name)
    expect(symbol).toMatchObject({ params, paramsComplete: complete ?? true })
  })

  it.effect("resolves symbol anchors even after lines shift above the declaration", () =>
    Effect.gen(function*() {
      const shifted = "\n\n\n" + tsSource
      const resolved = yield* Anchor.resolveAnchor(
        shifted,
        "c-style",
        { kind: "symbol", symbol: "verifyToken" },
        "before",
        5
      )
      expect(resolved.line).toBe(8)
      expect(resolved.codeHash).toMatch(/^[0-9a-f]{8}$/)
    }))

  it.effect("resolves pattern anchors and uses lineHint to break ties, or reports ambiguous-anchor", () =>
    Effect.gen(function*() {
      const dupSource = [
        "const a = retry()",
        "const b = 1",
        "const c = retry()",
        ""
      ].join("\n")

      const withHint = yield* Anchor.resolveAnchor(
        dupSource,
        "c-style",
        { kind: "pattern", pattern: "retry()" },
        "before",
        3
      )
      expect(withHint.line).toBe(3)

      const withoutHint = yield* Effect.exit(
        Anchor.resolveAnchor(dupSource, "c-style", { kind: "pattern", pattern: "retry()" }, "before")
      )
      expect(Exit.isFailure(withoutHint)).toBe(true)
    }))

  it.effect("reports dangling-anchor for missing symbols or out-of-range lines", () =>
    Effect.gen(function*() {
      const missingSym = yield* Effect.exit(
        Anchor.resolveAnchor(tsSource, "c-style", { kind: "symbol", symbol: "doesNotExist" }, "before")
      )
      expect(Exit.isFailure(missingSym)).toBe(true)

      const outOfRange = yield* Effect.exit(
        Anchor.resolveAnchor(tsSource, "c-style", { kind: "line", line: 999 }, "before")
      )
      expect(Exit.isFailure(outOfRange)).toBe(true)
    }))

  it("computes stable 8-hex code hashes sensitive to code changes and insensitive to indentation/CRLF", () => {
    const h1 = Anchor.computeCodeHash("  export function foo() {\n    return 1\n  }")
    const h2 = Anchor.computeCodeHash("export function foo() {\r\nreturn 1\r\n}")
    const h3 = Anchor.computeCodeHash("export function foo() {\nreturn 2\n}")

    expect(h1).toMatch(/^[0-9a-f]{8}$/)
    expect(h1).toBe(h2)
    expect(h1).not.toBe(h3)
  })
})
