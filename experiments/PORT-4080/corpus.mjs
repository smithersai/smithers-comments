/** Side-by-side run on real files: today's extract + render against sealed extract + restore. */
import { isUtf8 } from "node:buffer"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { extname, join, relative } from "node:path"
import { judge, tsTree } from "./judge.mjs"
import { extractAll, kernel, restore, reweave } from "./seal.mjs"

const base = (m) => import(join(process.env.BASE, "src", m))
const { extractFile } = await base("Extract.ts")
const { projectFileSync } = await base("VirtualFile.ts")
const { lexComments } = await base("Lexer.ts")
const bin = process.env.SEAL
const config = { mode: "external", commentsDir: ".comments", preservePragmas: true, extraPragmaPatterns: [] }

const walk = (dir, exts, out = []) => {
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const p = join(dir, e.name)
    if (e.isDirectory()) { if (!/^(testdata|test|tests|idlelib|site-packages)$/.test(e.name)) walk(p, exts, out) }
    else if (e.isFile() && exts.includes(extname(e.name)) && !e.name.endsWith(".d.ts")) out.push(p)
  }
  return out
}

/** Three fixed edits a developer might make: rename in place, insert a line, delete a line. */
const edit = (clean, seed) => {
  const lines = clean.toString("utf8").split("\n")
  const code = lines.map((l, i) => [l, i]).filter(([l]) => /^\s*[A-Za-z_][\w.]* ?(:?=|\() ?/.test(l) && !/[`'"\\{([]\s*$/.test(l)).map(([, i]) => i)
  if (code.length < 4) return undefined
  const at = (k) => code[(seed * 7919 + k * 104729) % code.length]
  const [x, y, z] = [at(0), at(1), at(2)]
  if (new Set([x, y, z]).size < 3) return undefined
  lines[x] = lines[x].replace(/[A-Za-z_]\w*/, (w) => `${w}_renamed`)
  lines[y] = `${lines[y]}\n${/^\s*/.exec(lines[y])[0]}inserted_call()`
  lines[z] = undefined
  return Buffer.from(lines.filter((l) => l !== undefined).join("\n"))
}

const same = (a, b) => a === b
const pct = (a, b) => `${a}/${b} (${(100 * a / Math.max(1, b)).toFixed(1)}%)`

for (const spec of process.argv.slice(2)) {
  const [name, dir, exts, max] = spec.split(",")
  let paths = walk(dir, exts.split("+")).filter((p) => statSync(p).size < 400_000)
  const stride = Math.max(1, Math.floor(paths.length / Number(max)))
  paths = paths.filter((_, i) => i % stride === 0)
  let files = paths.map((path) => ({ path: relative(dir, path), source: readFileSync(path) }))
    .filter((f) => isUtf8(f.source))
  const parses = judge(files.map((f) => [f.path, f.source.toString("utf8"), ""])).map((v) => v[0])
  files = files.filter((_, i) => parses[i])
  const texts = files.map((f) => f.source.toString("utf8"))

  let t = performance.now()
  const now = files.map((f, i) => {
    const e = extractFile(texts[i], f.path, config)
    const r = projectFileSync(e.cleanCode, e.sidecar, f.path)
    return { clean: e.cleanCode, sidecar: e.sidecar, back: r.ok ? r.file.content : undefined }
  })
  const nowMs = performance.now() - t
  t = performance.now()
  const next = extractAll(bin, files)
  const nextMs = performance.now() - t

  const nowJ = judge(files.map((f, i) => [f.path, texts[i], now[i].clean]))
  const nextJ = judge(files.map((f, i) => [f.path, texts[i], next[i].status === "sealed" ? next[i].clean.toString("utf8") : texts[i]]))
  const sealed = next.filter((p) => p.status === "sealed")
  const reasons = {}
  for (const p of next) if (p.status !== "sealed") reasons[p.status] = (reasons[p.status] ?? 0) + 1

  const count = (i, text) => lexComments(text, files[i].path).comments.filter((c) => !c.isPragma).length
  const edits = files.map((_, i) => next[i].status === "sealed" && next[i].hunks.length > 0 && nowJ[i][1] ? [i, edit(next[i].clean, i + 1)] : [i])
    .filter(([, e]) => e)
  // Same edited code for both tools: it must parse, and both must agree on the clean text
  const agreed = edits.filter(([i]) => next[i].clean.toString("utf8") === now[i].clean)
  const okEdit = judge(agreed.map(([i, e]) => [files[i].path, e.toString("utf8"), ""]))
  const rows = agreed.filter((_, k) => okEdit[k][0])
  const woven = rows.map(([i, e]) => ({ i, e, ...reweave(next[i].clean, next[i].hunks, e) }))
  const verdicts = woven.length ? kernel(bin, woven.map((w) => ({ path: files[w.i].path, before: w.e, after: w.text }))) : []
  const nowWoven = rows.map(([i, e]) => projectFileSync(e.toString("utf8"), now[i].sidecar, files[i].path, { onUnresolved: "skip" }).file?.content)
  const strict = rows.map(([i, e]) => projectFileSync(e.toString("utf8"), now[i].sidecar, files[i].path).ok)
  const wovenJ = judge(woven.map((w) => [files[w.i].path, w.e.toString("utf8"), w.text.toString("utf8")]))
  const nowWovenJ = judge(rows.map(([i, e], k) => [files[i].path, e.toString("utf8"), nowWoven[k] ?? ""]))
  // a returned comment counts as intact when its original line, comment included, is present again
  const kept = { now: 0, next: 0, all: 0 }
  rows.forEach(([i], k) => {
    const wanted = lexComments(texts[i], files[i].path).comments.filter((c) => !c.isPragma)
    for (const [key, text] of [["now", nowWoven[k] ?? ""], ["next", woven[k].text.toString("utf8")]]) {
      const pool = new Map()
      for (const c of lexComments(text, files[i].path).comments) pool.set(c.raw, (pool.get(c.raw) ?? 0) + 1)
      for (const c of wanted) if (pool.get(c.raw) > 0) { pool.set(c.raw, pool.get(c.raw) - 1); kept[key]++ }
    }
    kept.all += wanted.length
  })

  const mb = files.reduce((n, f) => n + f.source.length, 0) / 1e6
  const pairs = sealed.map((p) => ({ path: p.path, before: p.source, after: p.clean }))
  const timeOf = (f) => {
    const runs = Array.from({ length: 7 }, () => { const s = performance.now(); f(); return performance.now() - s })
    return runs.sort((a, b) => a - b)[3]
  }
  const checkMs = timeOf(() => kernel(bin, pairs))
  const tsMs = /\.[mc]?[jt]sx?$/.test(files[0].path)
    ? timeOf(() => pairs.forEach((p) => same(tsTree(p.before.toString("utf8"), p.path, false).tree, tsTree(p.after.toString("utf8"), p.path, false).tree)))
    : undefined
  const damaged = nowJ.flatMap((v, i) => (v[1] ? [] : [files[i].path]))
  console.log(JSON.stringify({
    corpus: name, files: files.length, MB: +mb.toFixed(2), skippedUnparsable: parses.length - files.length,
    comments: files.reduce((n, _, i) => n + count(i, texts[i]), 0),
    today: {
      programChangedByExtract: pct(damaged.length, files.length),
      byteExactRoundTrip: pct(now.filter((r, i) => r.back === texts[i]).length, files.length),
      renderFailed: now.filter((r) => r.back === undefined).length, ms: Math.round(nowMs)
    },
    sealed: {
      accepted: pct(sealed.length, files.length), refused: reasons,
      programChangedByExtract: nextJ.filter((v) => !v[1]).length,
      byteExactRoundTrip: pct(sealed.filter((p) => restore(p.clean, p.hunks).equals(p.source)).length, sealed.length),
      damagedTodayButSealedHere: files.filter((f, i) => !nowJ[i][1] && next[i].status === "sealed").length,
      ms: Math.round(nextMs)
    },
    afterEdits: {
      files: rows.length, comments: kept.all,
      today: { commentsIntact: pct(kept.now, kept.all), codeChanged: nowWovenJ.filter((v) => !v[1]).length, strictRenderFails: strict.filter((ok) => !ok).length },
      sealed: { commentsIntact: pct(kept.next, kept.all), codeChanged: wovenJ.filter((v) => !v[1]).length, codeChangedYetAccepted: wovenJ.filter((v, k) => !v[1] && verdicts[k] === "sealed").length, reportedOrphans: woven.reduce((n, w) => n + w.orphans.length, 0), kernelAccepts: pct(verdicts.filter((v) => v === "sealed").length, verdicts.length) }
    },
    guardMedianMs: { kernel: +checkMs.toFixed(1), kernelMBps: +(2 * pairs.reduce((n, p) => n + p.before.length, 0) / 1e3 / checkMs).toFixed(1), typescriptParser: tsMs && +tsMs.toFixed(1) },
    damagedExamples: damaged.slice(0, 6)
  }))
}
