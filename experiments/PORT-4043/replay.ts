/**
 * Replays real commits and asks: if the author had changed the code but forgotten the comment, who would have noticed?
 *
 * Label: a documented declaration present on both sides whose comment wording changed in a commit that also changed code.
 * The old wording is put back into the new file and every method judges the same counterfactual text.
 * An unlabelled comment is not proven correct: authors forget comments, so measured precision is a lower bound.
 */
import { performance } from "node:perf_hooks"
import { current, improved } from "./baselines.ts"
import { ClaimIndex, commentBody, type Decl, type FileIndex, indexFile } from "./engine.ts"
import { changes, commits, packages, tree } from "./history.ts"

const [repo, head, limitText, mode] = process.argv.slice(2)
if (repo === undefined || head === undefined) throw new Error("usage: replay.ts <bare-repo> <sha> <commits> [list]")

/** Overloads and other repeats have no stable identity across versions, so no method is scored on them. */
const repeated = (f: FileIndex | undefined, key: string): boolean =>
  f !== undefined && (key.includes("~") || f.decls.has(`${key}~2`))
const normal = (s: string): string => commentBody(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()

const methods = [
  "today: offline checks", "today: 5-line region", "today: agent cache miss", "improved: whole declaration",
  "claim: broken-claim", "claim: broken or own code", "claim: any tier"
] as const
type Method = typeof methods[number]
interface Score { flagged: number; hit: number; hitOwn: number; hitCross: number; }
const score = Object.fromEntries(methods.map((m) => [m, { flagged: 0, hit: 0, hitOwn: 0, hitCross: 0 }])) as Record<Method, Score>
let positives = 0
let positivesOwn = 0
let judged = 0
let used = 0
const times = { today: [] as Array<number>, claim: [] as Array<number> }

const history = commits(repo, head, Number(limitText ?? 300))
const files = tree(repo, history[0]!.parent)
const index = new ClaimIndex({ packages: packages(repo, head) })
const t0 = performance.now()
index.load(files)
const loadMs = performance.now() - t0

/** Puts the previous comment wording back wherever a declaration survived. */
const counterfactual = (source: string, before: FileIndex | undefined, after: FileIndex, old: string | undefined): string => {
  if (before === undefined || old === undefined) return source
  const swaps: Array<readonly [number, number, string]> = []
  for (const [key, d] of after.decls) {
    const a = before.decls.get(key)
    if (a?.comment !== undefined && d.comment !== undefined && a.comment.body !== d.comment.body) {
      swaps.push([d.comment.start, d.comment.end, old.slice(a.comment.start, a.comment.end)])
    }
  }
  let out = source
  const seen = new Set<number>()
  for (const [s, e, text] of swaps.sort((x, y) => y[0] - x[0])) {
    if (seen.has(s)) continue
    seen.add(s)
    out = out.slice(0, s) + text + out.slice(e)
  }
  return out
}

for (const commit of history) {
  const edits = changes(repo, commit)
  if (edits.size === 0) continue
  const olds = new Map([...edits.keys()].map((p) => [p, files.get(p)]))
  const beforeIndex = new Map([...edits.keys()].map((p) => [p, index.files.get(p)]))
  const labelled = new Set<string>()
  const swapped = new Map<string, string | undefined>()
  let codeChanged = false
  for (const [path, text] of edits) {
    const before = beforeIndex.get(path)
    const after = text === undefined ? undefined : indexFile(path, text)
    const keys = new Set([...(before?.decls.keys() ?? []), ...(after?.decls.keys() ?? [])])
    for (const k of keys) {
      const a = before?.decls.get(k)
      const b = after?.decls.get(k)
      if (a?.hash !== b?.hash) codeChanged = true
      if (a?.comment !== undefined && b?.comment !== undefined && !repeated(before, k) && !repeated(after, k) && normal(a.comment.body) !== normal(b.comment.body)) {
        labelled.add(`${path}\0${k}`)
      }
    }
    swapped.set(path, text === undefined || after === undefined ? text : counterfactual(text, before, after, olds.get(path)))
  }
  if (codeChanged) {
    used++
    const t1 = performance.now()
    const impacts = index.update(swapped)
    times.claim.push(performance.now() - t1)
    const claim = new Map(impacts.filter((i) => !repeated(index.files.get(i.file), i.key)).map((i) => [`${i.file}\0${i.key}`, i]))

    const verdicts = new Map<string, { offline: boolean; region: boolean; cache: boolean; whole: boolean }>()
    const ownChanged = new Set<string>()
    const t2 = performance.now()
    const pairs = [...swapped].filter(([p, t]) => t !== undefined && olds.get(p) !== undefined)
      .map(([p, t]) => [p, current(p, olds.get(p)!), current(p, t!)] as const)
    times.today.push(performance.now() - t2)
    for (const [path, x, y] of pairs) {
      const before = beforeIndex.get(path)!
      const after = index.files.get(path)!
      const wx = improved(path, olds.get(path)!)
      const wy = improved(path, swapped.get(path)!)
      const within = <T extends { readonly start: number }>(list: ReadonlyArray<T>, d: Decl): ReadonlyArray<T> =>
        list.filter((c) => c.start >= d.comment!.start && c.start < d.comment!.end)
      const last = <T>(list: ReadonlyArray<T>): T | undefined => list[list.length - 1]
      for (const [key, b] of after.decls) {
        const a = before.decls.get(key)
        if (a?.comment === undefined || b.comment === undefined || repeated(before, key) || repeated(after, key)) continue
        const id = `${path}\0${key}`
        judged++
        if (a.hash !== b.hash) ownChanged.add(id)
        const [xa, ya] = [within(x, a), within(y, b)]
        verdicts.set(id, {
          offline: ya.some((c) => c.offline.some((code) => !xa.some((o) => o.offline.includes(code)))),
          region: last(xa)?.region !== last(ya)?.region,
          cache: xa.map((c) => c.cacheKey).join() !== ya.map((c) => c.cacheKey).join(),
          whole: last(within(wx, a))?.hash !== last(within(wy, b))?.hash
        })
      }
    }
    for (const id of labelled) {
      positives++
      if (mode === "labels") {
        const [p, k] = id.split("\0") as [string, string]
        const now = indexFile(p, edits.get(p)!).decls.get(k)?.comment?.body
        console.log(JSON.stringify({ sha: commit.sha.slice(0, 9), id: `${p}:${k}`, tier: claim.get(id)?.tier ?? "", old: beforeIndex.get(p)?.decls.get(k)?.comment?.body, now }))
      }
      if (ownChanged.has(id)) positivesOwn++
    }
    for (const id of new Set([...verdicts.keys(), ...claim.keys()])) {
      const v = verdicts.get(id)
      const tier = claim.get(id)?.tier
      const flags: Record<Method, boolean> = {
        "today: offline checks": v?.offline ?? false,
        "today: 5-line region": v?.region ?? false,
        "today: agent cache miss": v?.cache ?? false,
        "improved: whole declaration": v?.whole ?? false,
        "claim: broken-claim": tier === "broken-claim",
        "claim: broken or own code": tier === "broken-claim" || tier === "own-code",
        "claim: any tier": tier !== undefined
      }
      const positive = labelled.has(id)
      for (const m of methods) {
        if (!flags[m]) continue
        score[m].flagged++
        if (positive) {
          score[m].hit++
          score[m][ownChanged.has(id) ? "hitOwn" : "hitCross"]++
        }
      }
      if (mode === "list" && tier === "broken-claim") {
        console.log(JSON.stringify({ positive, sha: commit.sha.slice(0, 9), id: id.replace("\0", ":"), why: claim.get(id)!.reasons }))
      }
    }
  }
  // Continue from the text that was really committed.
  index.load([...edits].flatMap(([p, t]) => t === undefined ? [] : [[p, t] as const]))
  if (!codeChanged) index.update(new Map([...edits].filter(([, t]) => t === undefined)))
  for (const [p, t] of edits) {
    if (t === undefined) files.delete(p)
    else files.set(p, t)
  }
}

const q = (xs: Array<number>, p: number) => +(xs.sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] ?? 0).toFixed(2)
console.log(JSON.stringify(
  {
    repo: repo.split("/").pop(), head, commits: history.length, commitsWithCode: used, files: files.size,
    commentsInTouchedFiles: judged, labelledStale: positives, labelledOwnCodeChanged: positivesOwn,
    coldLoadMs: +loadMs.toFixed(0),
    updateMs: { p50: q(times.claim, 0.5), p95: q(times.claim, 0.95), max: q(times.claim, 1) },
    todayTouchedFilesBothSidesMs: { p50: q(times.today, 0.5), p95: q(times.today, 0.95) },
    methods: Object.fromEntries(methods.map((m) => [m, {
      flagged: score[m].flagged, hit: score[m].hit,
      recall: +(score[m].hit / positives).toFixed(3), precision: +(score[m].hit / score[m].flagged).toFixed(3),
      ownCodeHits: score[m].hitOwn, otherHits: score[m].hitCross
    }]))
  }, null, 2))
