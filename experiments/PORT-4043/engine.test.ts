import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { current } from "./baselines.ts"
import { ClaimIndex, claimsOf, indexFile } from "./engine.ts"

type Files = Record<string, string>
const impact = (before: Files, edit: Record<string, string | undefined>, depth = 2) => {
  const index = new ClaimIndex({ depth })
  index.load(Object.entries(before))
  return index.update(new Map(Object.entries(edit)))
}
const fn = (doc: string, body: string, params = "x: number") => `/** ${doc} */\nexport function f(${params}) {\n${body}\n}\n`

test("a constant changed in another file breaks the claim, and the cause is named", () => {
  const user = `import { T } from "./b.ts"\n${fn("Waits 30 seconds.", "return x + T")}`
  const [hit, ...rest] = impact({ "a.ts": user, "b.ts": "export const T = 30_000" }, { "b.ts": "export const T = 60_000" })
  assert.equal(rest.length, 0)
  assert.equal(hit?.tier, "broken-claim")
  assert.match(hit!.reasons[0]!, /"30 seconds".*b\.ts:T changed 30000 to 60000/)
  assert.deepEqual(hit!.via, ["b.ts:T", "a.ts:f"])
})

test("aliases, re-exports, star exports and namespaces are followed", () => {
  const b = "export const T = 30_000"
  for (const files of [
    { "a.ts": `import { T as U } from "./i.ts"\n${fn("Waits 30s.", "return x + U")}`, "i.ts": `export { T } from "./b.ts"` },
    { "a.ts": `import { T } from "./i.ts"\n${fn("Waits 30s.", "return x + T")}`, "i.ts": `export * from "./b.ts"` },
    { "a.ts": `import * as N from "./b.ts"\n${fn("Waits 30s.", "return x + N.T")}` }
  ]) assert.equal(impact({ ...files, "b.ts": b } as Files, { "b.ts": "export const T = 1" })[0]?.tier, "broken-claim")
})

test("a late change in a long body is seen", () => {
  const body = Array.from({ length: 12 }, (_, i) => `  const v${i} = x + ${i}`).join("\n")
  const a = fn("Adds things up.", `${body}\n  return v11 === 1`)
  const b = a.replace("===", "!==")
  assert.equal(impact({ "a.ts": a }, { "a.ts": b })[0]?.tier, "own-code")
  assert.equal(current("a.ts", a)[0]!.region, current("a.ts", b)[0]!.region)
})

test("negative controls: edits that cannot change meaning report nothing", () => {
  const a = fn("Adds `y` once.", "  const total = x + 1;\n  return [total, \"a\"]")
  for (const [name, b] of Object.entries({
    shifted: "\n\n" + a,
    crlf: a.replaceAll("\n", "\r\n"),
    spaced: a.replaceAll("\n  ", "\n\n        "),
    quotes: a.replaceAll("\"", "'"),
    semicolons: a.replaceAll(";", ""),
    note: a.replace("return", "// why\n  return"),
    renamed: a.replaceAll("total", "sum")
  })) assert.deepEqual(impact({ "a.ts": a }, { "a.ts": b }), [], name)
})

test("renames that do change meaning are reported", () => {
  const shorthand = fn("Builds it.", "  const total = x\n  return { total }")
  assert.equal(impact({ "a.ts": shorthand }, { "a.ts": shorthand.replaceAll("total", "sum") }).length, 1)
  const swapped = fn("Subtracts.", "  return a - b", "a: number, b: number")
  assert.equal(impact({ "a.ts": swapped }, { "a.ts": swapped.replace("a - b", "b - a") }).length, 1)
})

test("documented signature: parameters, types, returns and option lists", () => {
  const doc = (sig: string, extra = "") => `${extra}/**\n * F.\n * @param {number} x - it\n * @returns {string}\n */\nexport function f(${sig} {}\n`
  const why = (b: string) => impact({ "a.ts": doc("x: number): string") }, { "a.ts": b })[0]!.reasons.join()
  assert.match(why(doc("x: number, y: number): string")), /"y" was added/)
  assert.match(why(doc("x: bigint): string")), /now bigint/)
  assert.match(why(doc("x: number): number")), /now returns number/)
  const options = (m: string) => `interface O { a: string; ${m} }\n/**\n * F.\n * @param {O} o\n * @param {string} o.a - it\n */\nexport function f(o: O) { return o.a }\n`
  assert.match(impact({ "a.ts": options("") }, { "a.ts": options("b: string") })[0]!.reasons.join(), /"b" was added/)
})

test("claims already wrong before the change are not blamed on it", () => {
  const a = fn("Waits 99 seconds for `gone`.", "  return x + 1")
  assert.equal(impact({ "a.ts": a }, { "a.ts": a.replace("+ 1", "+ 2") })[0]?.tier, "own-code")
})

test("examples, links and plain prose are not claims", () => {
  assert.deepEqual(claimsOf("Adds two things.\nSee https://x.dev/a_b/45\n@example\nfoo_bar(42)"), [])
})

test("hostile and broken input does not throw", () => {
  for (const s of ["", "\0", "/** x */", "/** `", "export function (", "/** a */ class {", "<<<<<<< HEAD\n/** 45 */ const a =", "/** @param {{{ x */ function f(", "}".repeat(5000)]) {
    indexFile("a.ts", s)
    impact({ "a.ts": s }, { "a.ts": undefined, "b.ts": s })
  }
  const cycle = { "a.ts": "export * from './b'\nexport { q } from './b'", "b.ts": "export * from './a'\nexport { q } from './a'" }
  impact({ ...cycle, "c.ts": `import { q } from "./a"\n${fn("Uses `q`.", "return q")}` }, { "a.ts": "export const q = 1" })
})

test("deleting and restoring a file leaves the graph unchanged", () => {
  const files = { "a.ts": `import { T } from "./b.ts"\n${fn("Waits 30s.", "return x + T")}`, "b.ts": "export const T = 30_000" }
  const index = new ClaimIndex()
  index.load(Object.entries(files))
  assert.equal(index.update(new Map([["b.ts", undefined]]))[0]?.tier, "broken-claim")
  index.update(new Map([["b.ts", files["b.ts"]]]))
  assert.equal(index.update(new Map([["b.ts", "export const T = 5"]]))[0]?.tier, "broken-claim")
})

test("demo command", () => {
  const at = (p: string) => fileURLToPath(new URL(p, import.meta.url))
  const run = (a: string, b: string) => spawnSync(process.execPath, [at("cli.ts"), at(a), at(b)], { encoding: "utf8" })
  const changed = run("demo/before", "demo/after")
  assert.equal(changed.status, 1)
  assert.match(changed.stdout, /isLive[\s\S]*30000 to 90000[\s\S]*open\n.*"audience" was added[\s\S]*2 broken, 0 to review/)
  const same = run("demo/after", "demo/after")
  assert.equal(same.status, 0)
  assert.match(same.stdout, /^0 broken, 0 to review/)
})
