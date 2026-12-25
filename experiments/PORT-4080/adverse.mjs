/** Adverse fixtures, negative controls and fuzzing. Exits non-zero if the kernel ever seals a changed program. */
import { isUtf8 } from "node:buffer"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { judge } from "./judge.mjs"
import { extractAll, kernel, restore } from "./seal.mjs"

const { extractFile } = await import(join(process.env.BASE, "src/Extract.ts"))
const bin = process.env.SEAL
const config = { mode: "external", commentsDir: ".comments", preservePragmas: true, extraPragmaPatterns: [] }

// Each fixture is a valid program written for this experiment.
const fixtures = [
  ["return.ts", "function f() {\n  return /* why\n  */ 1\n}\n"],
  ["ternary.ts", "const r = ok ? /['\"]/ : /x/ // quote\nconst s = 1 // one\n"],
  ["header.ts", "if (x) /[\"]/.test(y) // say \"hi\"\nz() // done\n"],
  ["postfix.ts", "let a = x! / 2 // half \"\nlet b = 1 // b\n"],
  ["template.ts", "const u = `http://${host /* h */}/a//b` // url\n"],
  ["text.tsx", "const a = <a href=\"x\">http://example.test/y</a>\n"],
  ["text.js", "const a = <p>it's 5 // 2</p> // note\n"],
  ["cgo.go", "package m\n\n// #include <stdlib.h>\nimport \"C\"\n\nfunc F() { C.free(nil) }\n"],
  ["link.go", "package m\n\n//go:noinline\nfunc F() int { return 1 } // one\n"],
  ["raw.go", "package m\n\nvar s = `a // b` // c\nvar r = '\"' // d\n"],
  ["nested.py", "d = {'#': 1}\nx = f\"{d[\"#\"]}\" # get\n"],
  ["spec.py", "x = f\"{10:#x}\" # hex\ny = '#' # hash\n"],
  ["triple.py", "s = '''a # b\n''' # c\nif s: # d\n    # e\n    pass\n"],
  ["count.sh", "echo $# ${#a}\n"],
  ["url.scss", "a { b: url(http://example.test/i.png) }\n"],
  ["anchor.yaml", "color: a#b\n"]
]
const files = fixtures.map(([path, text]) => ({ path, source: Buffer.from(text) }))
const plans = extractAll(bin, files)
const today = fixtures.map(([path, text]) => extractFile(text, path, config).cleanCode)
const parsed = fixtures.map(([p]) => /\.(tsx?|js|go|py)$/.test(p))
const rows = fixtures.flatMap(([p, t], i) => parsed[i] ? [[p, t, today[i]], [p, t, plans[i].status === "sealed" ? plans[i].clean.toString() : t]] : [])
const verdicts = judge(rows)
let k = 0
let unsafe = 0
console.log("fixture        today            sealed")
fixtures.forEach(([path, text], i) => {
  let now = today[i] === text ? "untouched" : "TEXT LOST"
  if (parsed[i]) {
    now = verdicts[k][1] ? "same program" : "PROGRAM CHANGED"
    if (!verdicts[k + 1][1]) unsafe++
    k += 2
  }
  console.log(path.padEnd(14), now.padEnd(16), plans[i].status)
})

// Fuzzing: valid programs assembled from awkward fragments, then one random edit each.
let seed = Number(process.argv[2] ?? 4080)
const rnd = (n) => {
  seed = (Math.imul(seed ^ (seed >>> 15), 2246822519) + 3266489917) >>> 0
  return seed % n
}
const pick = (xs) => xs[rnd(xs.length)]
const pieces = {
  ".ts": ["a", "b", " ", "\n", "/", "/", "*", "//", "/*", "*/", "\"", "'", "`", "${", "}", "{", "(", ")", "[", "]", "if", "return", "x.return", "\\", "=", "=>", "<", ">", "!", "++", "+", ";", ",", "g", "1", ".", ":", "?", "of", "// c\n", "/* c */", "/* c\n */", "/[/\"]/", "/a/g", "\"//\"", "`/*`", "await ", "typeof ", "default ", "\r\n", "@ts-x"],
  ".js": ["a", "<", "<a>", "</a>", "<a/>", "{", "}", "/", "//", "/*", "*/", "\"", "'", " ", "\n", "(", ")", "=", "=>", ">", "&&", "return ", "1", "// c\n", "/* c */", "`", "${", "-->", "<!--", ";"],
  ".go": ["a", " ", "\n", "/", "//", "/*", "*/", "\"", "'", "`", "\\", "{", "}", "(", ")", "=", "+", "1", ",", "// c\n", "/* c */", "/* c\n */", "'\"'", "\"//\"", "`\"`", "//go:x\n", "return", "\"C\"", "import "],
  ".py": ["a", " ", "    ", "\n", "#", "\"", "'", "\"\"\"", "'''", "\\", "{", "}", "{{", "f\"", "f'", "rf\"", "f\"\"\"", "[", "]", "(", ")", "=", ":", "1", ",", "# c\n", "pass", "if a:\n", "!r", ":#x", "\\\n", "\t", "+", "f\"{a}\"", "f\"{a[\"#\"]}\""]
}
const heads = { ".go": "package m\nfunc f() {\n", ".ts": "", ".js": "", ".py": "" }
const tails = { ".go": "\n}\n", ".ts": "\n", ".js": "\n", ".py": "\n" }
const report = {}
const total = Number(process.argv[3] ?? 200000)
for (const ext of Object.keys(pieces)) {
  const n = { valid: 0, sameProgram: 0, sealedSame: 0, refusedSame: 0, changedProgram: 0, FALSE_SEAL: 0 }
  for (let done = 0; done < total; done += 20000) {
    const pairs = []
    for (let i = 0; i < Math.min(20000, total - done); i++) {
      const parts = Array.from({ length: 2 + rnd(9) }, () => pick(pieces[ext]))
      const other = [...parts]
      const at = rnd(parts.length)
      const how = rnd(4)
      if (how === 0) other.splice(at, 1)
      else if (how === 1) other[at] = pick(pieces[ext])
      else if (how === 2) other.splice(at, 0, pick(pieces[ext]))
      else [other[at], other[parts.length - 1]] = [other[parts.length - 1], other[at]]
      const [x, y] = [parts, other].map((p) => heads[ext] + p.join("") + tails[ext])
      if (x !== y) pairs.push([`f${ext}`, x, y])
    }
    const said = kernel(bin, pairs.map(([path, a, b]) => ({ path, before: Buffer.from(a), after: Buffer.from(b) })))
    const truth = judge(pairs)
    pairs.forEach(([, a, b], i) => {
      if (!truth[i][0]) return
      n.valid++
      if (truth[i][1]) {
        n.sameProgram++
        if (said[i] === "sealed") n.sealedSame++
        else if (said[i].startsWith("refused")) n.refusedSame++
      } else {
        n.changedProgram++
        if (said[i] === "sealed" && n.FALSE_SEAL++ < 8) console.log("FALSE SEAL", ext, JSON.stringify(a), JSON.stringify(b))
      }
    })
  }
  report[ext] = n
  unsafe += n.FALSE_SEAL
}
console.log(JSON.stringify(report, null, 1))
// Real files: reword every inert comment (must seal), then change one code byte (must not).
const real = { reworded: 0, rewordedSealed: 0, rewordedChanged: 0, byteEdits: 0, byteEditsChangingProgram: 0, FALSE_SEAL: 0 }
for (const spec of process.argv.slice(4)) {
  const [dir, ext] = spec.split(",")
  const paths = readdirSync(dir, { recursive: true }).filter((p) => p.endsWith(ext) && !/testdata|\.d\.ts$/.test(p)).sort().filter((_, i) => i % 5 === 0)
  const sources = paths.slice(0, 200).map((path) => ({ path, source: readFileSync(join(dir, path)) })).filter((f) => isUtf8(f.source))
  const sealed = extractAll(bin, sources).filter((p) => p.status === "sealed")
  const word = (h) => ({ ...h, text: h.text.replace(/[A-Za-z]{2,}/g, "reworded") })
  const cases = sealed.map((p) => [p.path, p.source.toString(), restore(p.clean, p.hunks.map(word)).toString()])
  const edits = sealed.flatMap((p) => Array.from({ length: 5 }, () => {
    const at = rnd(p.clean.length)
    const next = Buffer.from(p.clean)
    next[at] = pick([...Buffer.from("q0/#\"'`* \n{)=")])
    return [p.path, p.clean.toString(), next.toString(), next]
  })).filter(([, a, b]) => a !== b)
  const ask = (rows) => kernel(bin, rows.map(([path, a, b]) => ({ path, before: Buffer.from(a), after: Buffer.from(b) })))
  const [s1, j1, s2, j2] = [ask(cases), judge(cases), ask(edits), judge(edits)]
  real.reworded += cases.length
  real.rewordedSealed += s1.filter((v) => v === "sealed").length
  real.rewordedChanged += j1.filter((v) => !v[1]).length
  real.byteEdits += edits.length
  j2.forEach((v, i) => {
    if (v[1] || !v[0]) return
    real.byteEditsChangingProgram++
    if (s2[i] === "sealed" && real.FALSE_SEAL++ < 5) console.log("FALSE SEAL", edits[i][0])
  })
}
console.log(JSON.stringify(real))
unsafe += real.FALSE_SEAL + real.rewordedChanged
console.log("unsafe seals:", unsafe)
process.exitCode = unsafe ? 1 : 0
