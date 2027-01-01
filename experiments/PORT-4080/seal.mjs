/**
 * Untrusted half: proposes comment moves in plain JavaScript. The Lean kernel decides whether they are safe.
 * A bug in this file can lose a proposal; it cannot get a code change accepted.
 */
import { spawnSync } from "node:child_process"

export const kernel = (bin, requests) => {
  const input = Buffer.concat(requests.flatMap((r) => {
    if (/[\t\n]/.test(r.path)) throw new Error("tab or line break in a path")
    return r.after === undefined
      ? [Buffer.from(`spans\t${r.path}\t${r.before.length}\n`), r.before]
      : [Buffer.from(`check\t${r.path}\t${r.before.length}\t${r.after.length}\n`), r.before, r.after]
  }))
  const run = spawnSync(bin, ["batch"], { input, encoding: "utf8", maxBuffer: 1 << 28 })
  if (run.status !== 0) throw new Error(`kernel failed: ${run.stderr}`)
  const lines = run.stdout.trimEnd().split("\n")
  if (lines.length !== requests.length) throw new Error("kernel answered a different number of requests")
  return lines
}

const blank = (b) => b === 32 || b === 9 || b === 13

/** Removes spans; returns the clean bytes and hunks `{at, text, put}` that undo it exactly. */
export const removeComments = (src, spans) => {
  const cuts = []
  for (const [start, end] of spans) {
    let a = start
    let b = end
    while (a > 0 && blank(src[a - 1])) a--
    while (b < src.length && blank(src[b])) b++
    const opens = a === 0 || src[a - 1] === 10
    const closes = b === src.length || src[b] === 10
    if (opens && closes) cuts.push([a, Math.min(b + 1, src.length), ""])
    else if (closes) cuts.push([a, src[b - 1] === 13 && b > end ? b - 1 : b, ""])
    // a multi-line comment between code on both sides carries a line break the program may depend on
    else if (src.subarray(start, end).includes(10)) continue
    else cuts.push(opens ? [start, b, ""] : [start, end, blank(src[start - 1]) || blank(src[end]) ? "" : " "])
  }
  const parts = []
  const hunks = []
  let from = 0
  let size = 0
  for (const [a0, b, put] of cuts) {
    const a = Math.max(a0, from)
    parts.push(src.subarray(from, a), Buffer.from(put))
    size += a - from
    hunks.push({ at: size, text: src.toString("latin1", a, b), put })
    size += put.length
    from = b
  }
  parts.push(src.subarray(from))
  return { clean: Buffer.concat(parts), hunks }
}

export const restore = (clean, hunks) => {
  const parts = []
  let from = 0
  for (const h of hunks) {
    parts.push(clean.subarray(from, h.at), Buffer.from(h.text, "latin1"))
    from = h.at + h.put.length
  }
  parts.push(clean.subarray(from))
  return Buffer.concat(parts)
}

/** Extracts every file it can prove, and leaves the rest untouched with a reason. */
export const extractAll = (bin, files) => {
  const hints = kernel(bin, files.map((f) => ({ path: f.path, before: f.source })))
  const plans = files.map((f, i) => {
    if (!hints[i].startsWith("ok")) return { ...f, status: hints[i].replace("\t", ": ") }
    const spans = hints[i].split(" ").slice(1).map((s) => s.split(":").map(Number))
    return { ...f, spans: spans.length, ...removeComments(f.source, spans) }
  })
  const live = plans.filter((p) => p.clean !== undefined)
  const verdicts = kernel(bin, live.map((p) => ({ path: p.path, before: p.source, after: p.clean })))
  live.forEach((p, i) => {
    const exact = restore(p.clean, p.hunks).equals(p.source)
    p.status = verdicts[i] === "sealed" && exact ? "sealed" : `refused: ${exact ? verdicts[i] : "undo is not exact"}`
  })
  return plans.map((p) => (p.status === "sealed" ? p : { path: p.path, source: p.source, status: p.status }))
}

const linesWithOffsets = (buf) => {
  const out = []
  let from = 0
  for (let i = 0; i <= buf.length; i++) {
    if (i === buf.length || buf[i] === 10) {
      out.push({ from, text: buf.toString("latin1", from, i) })
      from = i + 1
    }
  }
  return out
}

/** Longest increasing run of lines that are unique in both versions, grown over equal neighbours. */
const matchLines = (a, b) => {
  const count = (ls) => {
    const m = new Map()
    ls.forEach((l, i) => m.set(l.text, m.has(l.text) ? -1 : i))
    return m
  }
  const ua = count(a)
  const ub = count(b)
  const pairs = []
  a.forEach((l, i) => {
    const j = ub.get(l.text)
    if (ua.get(l.text) === i && j >= 0) pairs.push([i, j])
  })
  const tails = []
  const prev = new Array(pairs.length).fill(-1)
  pairs.forEach(([, j], k) => {
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (pairs[tails[mid]][1] < j) lo = mid + 1
      else hi = mid
    }
    if (lo > 0) prev[k] = tails[lo - 1]
    tails[lo] = k
  })
  const map = new Array(a.length).fill(-1)
  for (let k = tails.at(-1) ?? -1; k >= 0; k = prev[k]) map[pairs[k][0]] = pairs[k][1]
  const used = new Set(map)
  const grow = (order, d) => {
    for (const i of order) {
      const j = map[i] + d
      if (map[i] >= 0 && map[i + d] === -1 && b[j] !== undefined && !used.has(j) && a[i + d].text === b[j].text) {
        map[i + d] = j
        used.add(j)
      }
    }
  }
  const up = a.map((_, i) => i)
  if (map[0] === -1 && a[0].text === b[0].text && !used.has(0)) map[0] = 0
  grow(up, 1)
  grow(up.reverse(), -1)
  return map
}

/**
 * Weaves saved comments into code that has since been edited. Comments on surviving lines return byte for
 * byte; an own-line comment whose next line vanished follows the next surviving line; the rest are `orphans`.
 */
export const reweave = (clean, hunks, edited) => {
  const a = linesWithOffsets(clean)
  const b = linesWithOffsets(edited)
  const map = matchLines(a, b)
  const placed = []
  const orphans = []
  let line = 0
  for (const h of hunks) {
    while (line + 1 < a.length && a[line + 1].from <= h.at) line++
    let target = line
    if (map[target] === -1 && h.text.endsWith("\n")) while (target < a.length && map[target] === -1) target++
    if (target >= a.length || map[target] === -1) orphans.push(h)
    else placed.push({ ...h, at: b[map[target]].from + (target === line ? h.at - a[line].from : 0) })
  }
  placed.sort((x, y) => x.at - y.at)
  return { text: restore(edited, placed), orphans }
}
