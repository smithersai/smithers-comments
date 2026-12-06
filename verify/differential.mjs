import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { safeRelative } from "../src/internal/FsSafe.ts"
import { lexComments } from "../src/Lexer.ts"

let seed = 192837
const pick = (items) => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return items[Math.floor(seed / 2 ** 32 * items.length)]
}
const tokens = ["./", "..", "/", "\\", "C:", "src", "😀", "\0", "\r", "\n", ".", "a", ":", "x/", " ", "#"]
const paths = Array.from({ length: 12000 }, () =>
  Array.from({ length: pick([0, 1, 2, 4, 8, 32]) }, () => pick(tokens)).join(""))
const input = paths.map((p) => Array.from(p, (c) => c.codePointAt(0)).join(" ")).join("\n") + "\n"
const result = spawnSync("lake", ["env", "lean", "--run", "Oracle.lean"], { cwd: "formal", input, encoding: "utf8" })
assert.equal(result.status, 0, result.stderr + result.stdout.slice(0, 500))
const answers = result.stdout.trimEnd().split("\n")
assert.equal(answers.length, paths.length)
for (const [i, path] of paths.entries()) {
  assert.equal(String(safeRelative(path)), answers[i], JSON.stringify(path))
  const raw = "// payload " + path.replace(/[\r\n]/g, "_")
  const comments = lexComments('const s = "//"; ' + raw + "\r\n", "a.ts").comments
  if (path.includes("\0")) {
    assert.equal(comments.length, 0)
    continue
  }
  assert.equal(comments.length, 1)
  assert.equal(comments[0].raw, raw)
  assert.equal(comments[0].body, raw.slice(2).trim())
}
console.log(paths.length, "Lean path comparisons and", paths.length, "lexer cases passed")
