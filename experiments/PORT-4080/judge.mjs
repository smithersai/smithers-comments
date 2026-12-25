/** Independent judges: each language's own reference parser decides whether two files are the same program. */
import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import { extname, join } from "node:path"

const ts = createRequire(join(process.env.NODE_DEPS, "x.js"))("typescript")
const KIND = { ".tsx": ts.ScriptKind.TSX, ".jsx": ts.ScriptKind.JSX, ".ts": ts.ScriptKind.TS, ".mts": ts.ScriptKind.TS }

const TEXT = new Set([ts.SyntaxKind.Identifier, ts.SyntaxKind.PrivateIdentifier, ts.SyntaxKind.JsxText])
const hasText = (k) => TEXT.has(k) || (k >= ts.SyntaxKind.FirstLiteralToken && k <= ts.SyntaxKind.LastTemplateToken)

/**
 * Syntax tree as text, without comments and JSDoc. `full` also lists every keyword and punctuation token,
 * which is slower; the quick form is the one timed as the guard a TypeScript-only stack would use.
 */
export const tsTree = (text, path, full = true) => {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, full, KIND[extname(path)] ?? ts.ScriptKind.JSX)
  const out = []
  const walk = (n) => {
    if (n.kind >= ts.SyntaxKind.FirstJSDocNode && n.kind <= ts.SyntaxKind.LastJSDocNode) return
    out.push(n.kind, "(")
    if (hasText(n.kind)) out.push(text.slice(n.getStart(sf), n.end))
    else if (full) n.getChildren(sf).forEach(walk)
    else {
      if (n.operator !== undefined) out.push(n.operator)
      ts.forEachChild(n, walk)
    }
    out.push(")")
  }
  walk(sf)
  return { tree: out.join(" "), ok: sf.parseDiagnostics.length === 0 }
}

const external = (cmd, args, pairs) => {
  const run = spawnSync(cmd, args, { input: JSON.stringify(pairs), encoding: "utf8", maxBuffer: 1 << 29 })
  if (run.status !== 0) throw new Error(run.stderr.slice(0, 500))
  return JSON.parse(run.stdout)
}

/** `[path, before, after]` in; `[before parses, same program]` out. */
export const judge = (rows) => {
  const out = new Array(rows.length)
  const groups = { ".py": [], ".go": [] }
  rows.forEach(([path, a, b], i) => {
    const ext = extname(path)
    if (groups[ext]) return groups[ext].push(i)
    const x = tsTree(a, path)
    const y = tsTree(b, path)
    out[i] = [x.ok, x.ok === y.ok && x.tree === y.tree]
  })
  for (const [ext, idx] of Object.entries(groups)) {
    if (idx.length === 0) continue
    const pairs = idx.map((i) => [rows[i][1], rows[i][2]])
    const res = ext === ".py"
      ? external("python3", ["-I", join(import.meta.dirname, "oracle.py")], pairs)
      : external(process.env.GO_ORACLE, [], pairs)
    idx.forEach((i, k) => (out[i] = res[k]))
  }
  return out
}
