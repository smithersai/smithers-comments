/** Controlled edits to real functions, where the right answer is known by construction. */
import { performance } from "node:perf_hooks"
import { isDeepStrictEqual } from "node:util"
import ts from "typescript"
import { current, improved } from "./baselines.ts"
import { ClaimIndex, type Decl, indexFile } from "./engine.ts"
import { packages, tree } from "./history.ts"

const [repo, head] = process.argv.slice(2)
if (repo === undefined || head === undefined) throw new Error("usage: mutate.ts <bare-repo> <sha>")
const files = tree(repo, head)
const pkgs = packages(repo, head)
const index = new ClaimIndex({ packages: pkgs })
index.load(files)

const SWAP: Record<string, string> = { "===": "!==", "!==": "===", "&&": "||", "||": "&&", true: "false", false: "true" }
interface Target { readonly path: string; readonly decl: Decl; readonly body: ts.Block }
const targets: Array<Target> = []
for (const [path, text] of files) {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  const byLine = new Map([...index.files.get(path)!.decls.values()].map((d) => [d.line, d]))
  for (const s of sf.statements) {
    const fns = ts.isFunctionDeclaration(s) ? [s] : ts.isClassDeclaration(s) ? s.members.filter(ts.isMethodDeclaration) : []
    for (const f of fns) {
      const decl = byLine.get(sf.getLineAndCharacterOfPosition(f.getStart(sf)).line + 1)
      if (f.body !== undefined && decl?.comment !== undefined && !decl.key.includes("~") && !index.files.get(path)!.decls.has(`${decl.key}~2`)) {
        targets.push({ path, decl, body: f.body })
      }
    }
  }
}

const mutationSites = (t: Target): Array<readonly [number, number, string, number]> => {
  const sf = t.body.getSourceFile()
  const out: Array<readonly [number, number, string, number]> = []
  const visit = (n: ts.Node): void => {
    if (n.getChildCount(sf) === 0 && Object.hasOwn(SWAP, n.getText(sf)) && !ts.isStringLiteralLike(n)) {
      out.push([n.getStart(sf), n.end, SWAP[n.getText(sf)]!, sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1 - t.decl.line])
    }
    n.getChildren(sf).forEach(visit)
  }
  visit(t.body)
  return out
}
const splice = (s: string, a: number, b: number, x: string): string => s.slice(0, a) + x + s.slice(b)

const edits: Record<string, (t: Target, src: string) => string | undefined> = {
  "logic changed, lines 1-5 (should flag)": (t, s) => {
    const m = mutationSites(t).find((x) => x[3] < 5)
    return m && splice(s, m[0], m[1], m[2])
  },
  "logic changed, below line 8 (should flag)": (t, s) => {
    const m = mutationSites(t).findLast((x) => x[3] > 8)
    return m && splice(s, m[0], m[1], m[2])
  },
  "blank line at top of file (must not flag)": (_, s) => "\n" + s,
  "body re-indented and spaced out (must not flag)": (t, s) => {
    const inner = s.slice(t.body.getStart() + 1, t.body.end - 1)
    if (inner.includes("`")) return undefined
    return splice(s, t.body.getStart() + 1, t.body.end - 1, "\n\n" + inner.replace(/^[ \t]*\S/gm, (m) => "    " + m))
  },
  "note added inside body (must not flag)": (t, s) => splice(s, t.body.getStart() + 1, t.body.getStart() + 1, "\n/* checked */\n"),
  "unmentioned local renamed (must not flag)": (t, s) => {
    let name: ts.Identifier | undefined
    const visit = (n: ts.Node): void => {
      if (name === undefined && ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) name = n.name
      ts.forEachChild(n, visit)
    }
    visit(t.body)
    const body = s.slice(t.body.getStart(), t.body.end)
    if (name === undefined || new RegExp(`[.{,"'\`]\\s*${name.text}\\b|\\b${name.text}\\s*[:,}]`).test(body) || t.decl.comment!.body.includes(name.text)) return undefined
    return splice(s, t.body.getStart(), t.body.end, body.replace(new RegExp(`(?<![\\w$.])${name.text}(?![\\w$])`, "g"), `${name.text}Renamed`))
  }
}

const table: Array<Record<string, string | number>> = []
for (const [label, edit] of Object.entries(edits)) {
  let n = 0
  const hit = { region: 0, cache: 0, whole: 0, claim: 0 }
  for (const t of targets) {
    const src = files.get(t.path)!
    const next = edit(t, src)
    if (next === undefined || next === src) continue
    const after = indexFile(t.path, next, pkgs).decls.get(t.decl.key)
    if (after?.comment === undefined) continue
    n++
    const pick = <T extends { readonly start: number }>(xs: ReadonlyArray<T>, d: Decl): T | undefined =>
      xs.findLast((c) => c.start >= d.comment!.start && c.start < d.comment!.end)
    const [x, y] = [pick(current(t.path, src), t.decl), pick(current(t.path, next), after)]
    if (x?.region !== y?.region) hit.region++
    if (x?.cacheKey !== y?.cacheKey) hit.cache++
    if (pick(improved(t.path, src), t.decl)?.hash !== pick(improved(t.path, next), after)?.hash) hit.whole++
    const impacts = index.update(new Map([[t.path, next]]))
    if (impacts.some((i) => i.file === t.path && i.key === t.decl.key && i.tier !== "dependency")) hit.claim++
    index.update(new Map([[t.path, src]]))
  }
  table.push({ edit: label, cases: n, "today: 5-line region": hit.region, "today: cache miss": hit.cache, "improved: whole declaration": hit.whole, "claim engine (no dependency tier)": hit.claim })
}
console.log(JSON.stringify({ repo: repo.split("/").pop(), head, table }, null, 1))

// After thousands of incremental edits the graph must answer exactly like one built from scratch.
const fresh = new ClaimIndex({ packages: pkgs })
fresh.load(files)
let compared = 0
for (const t of targets.slice(0, 60)) {
  const next = files.get(t.path)!.replace(/\breturn\b/, "return void")
  const a = index.update(new Map([[t.path, next]]))
  const b = fresh.update(new Map([[t.path, next]]))
  const order = (xs: typeof a) => xs.map((i) => `${i.tier}|${i.file}|${i.key}|${i.reasons.join()}`).sort()
  if (!isDeepStrictEqual(order(a), order(b))) throw new Error(`incremental result differs for ${t.path}`)
  index.update(new Map([[t.path, files.get(t.path)!]]))
  fresh.update(new Map([[t.path, files.get(t.path)!]]))
  compared++
}
const time = (f: () => void): number => {
  const xs = Array.from({ length: 7 }, () => {
    const t0 = performance.now()
    f()
    return performance.now() - t0
  }).sort((a, b) => a - b)
  return +xs[3]!.toFixed(1)
}
const one = [...files].sort((a, b) => a[1].length - b[1].length)[Math.floor(files.size / 2)]!
console.log(JSON.stringify({
  incrementalEqualsFresh: compared, files: files.size, bytes: [...files.values()].reduce((n, s) => n + s.length, 0),
  medianMs: {
    "today: check steps, all files": time(() => { for (const [p, s] of files) current(p, s) }),
    "claim: build index, all files": time(() => { new ClaimIndex({ packages: pkgs }).load(files) }),
    "claim: one median-size file edited": time(() => { index.update(new Map([[one[0], one[1] + "\nexport const zz = 1\n"]])); index.update(new Map([one])) }) / 2
  }
}, null, 1))
