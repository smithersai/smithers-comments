/** `node cli.ts <before-dir> <after-dir> [--json] [--all]`: which comments did this change make wrong, and why? */
import { readdirSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { ClaimIndex } from "./engine.ts"

const args = process.argv.slice(2)
const [before, after] = args.filter((a) => !a.startsWith("--"))
if (before === undefined || after === undefined || args.some((a) => a.startsWith("--") && a !== "--json" && a !== "--all")) {
  console.error("usage: node cli.ts <before-dir> <after-dir> [--json] [--all]")
  process.exit(2)
}
const read = (root: string): Map<string, string> => {
  const out = new Map<string, string>()
  const visit = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
      // Dirent types do not follow links, so a symlink is neither a file nor a directory here.
      if (e.isDirectory() && e.name !== "node_modules" && !e.name.startsWith(".")) visit(join(dir, e.name))
      else if (e.isFile() && /\.(?:[jt]sx?|mts)$/.test(e.name) && !e.name.endsWith(".d.ts")) {
        out.set(relative(root, join(dir, e.name)).split(sep).join("/"), readFileSync(join(dir, e.name), "utf8"))
      }
    }
  }
  visit(root)
  return out
}
const [old, now] = [read(before), read(after)]
const index = new ClaimIndex()
index.load(old)
const edits = new Map<string, string | undefined>()
for (const p of new Set([...old.keys(), ...now.keys()])) if (old.get(p) !== now.get(p)) edits.set(p, now.get(p))
const found = index.update(edits).filter((i) => !i.reworded)
const broken = found.filter((i) => i.tier === "broken-claim")
const review = found.filter((i) => i.tier === "own-code")
const dependency = found.filter((i) => i.tier === "dependency")
if (args.includes("--json")) {
  console.log(JSON.stringify({ broken, review, ...(args.includes("--all") ? { dependency } : {}) }, null, 2))
} else {
  for (const i of broken) {
    console.log(`${i.file}:${i.line} error ${i.symbol}`)
    for (const r of i.reasons) console.log(`  ${r}`)
    if (i.via.length > 1) console.log(`  reached through ${i.via.join(" -> ")}`)
  }
  for (const i of review) console.log(`${i.file}:${i.line} review ${i.symbol}: its code changed`)
  if (args.includes("--all")) for (const i of dependency) console.log(`${i.file}:${i.line} note ${i.symbol}: depends on ${i.via.join(" -> ")}`)
  console.log(`${broken.length} broken, ${review.length} to review, ${dependency.length} with only a changed dependency`)
}
process.exitCode = broken.length > 0 ? 1 : 0
