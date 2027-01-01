/** Read-only access to a bare clone of a public repository used as an evaluation corpus. */
import { spawnSync } from "node:child_process"

export interface Commit {
  readonly sha: string
  readonly parent: string
}

const run = (repo: string, args: ReadonlyArray<string>, input?: string): Buffer => {
  const r = spawnSync("git", ["-C", repo, ...args], { input, maxBuffer: 1 << 30 })
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr.toString()}`)
  return r.stdout
}

/** Shipped library source only: tests, generated mirrors, docs and examples are excluded for every method alike. */
export const isSource = (path: string): boolean =>
  /\.(?:ts|tsx|mts|js|jsx)$/.test(path) && !/\.d\.ts$|\.(?:test|spec|bench)\./.test(path) &&
  !/(?:^|\/)(?:__tests__|__mocks__|tests?|test-d|deno_dist|docs|examples?|benchmarks?|dist|build|node_modules|media|integrations|scripts)\//
    .test(path) && /(?:^|\/)(?:src|source|lib)\//.test(path)

const blobs = (repo: string, ids: ReadonlyArray<string>): Array<string> => {
  if (ids.length === 0) return []
  const out = run(repo, ["cat-file", "--batch"], ids.join("\n") + "\n")
  const texts: Array<string> = []
  let at = 0
  for (const _ of ids) {
    const eol = out.indexOf(10, at)
    const size = Number(out.toString("utf8", at, eol).split(" ")[2])
    texts.push(out.toString("utf8", eol + 1, eol + 1 + size))
    at = eol + 1 + size + 1
  }
  return texts
}

export const tree = (repo: string, sha: string): Map<string, string> => {
  const rows = run(repo, ["ls-tree", "-r", sha]).toString().trim().split("\n").map((l) => /^\d+ (\w+) (\w+)\t(.*)$/.exec(l)!)
    .filter((m) => m[1] === "blob" && isSource(m[3]!))
  const texts = blobs(repo, rows.map((m) => m[2]!))
  return new Map(rows.map((m, i) => [m[3]!, texts[i]!]))
}

/** Workspace package name to directory. */
export const packages = (repo: string, sha: string): Map<string, string> => {
  const rows = run(repo, ["ls-tree", "-r", sha]).toString().trim().split("\n").map((l) => /^\d+ (\w+) (\w+)\t(.*)$/.exec(l)!)
    .filter((m) => /(?:^|\/)package\.json$/.test(m[3]!) && m[1] === "blob")
  const texts = blobs(repo, rows.map((m) => m[2]!))
  const out = new Map<string, string>()
  rows.forEach((m, i) => {
    try {
      const name = (JSON.parse(texts[i]!) as { readonly name?: unknown }).name
      if (typeof name === "string") out.set(name, m[3]!.replace(/\/?package\.json$/, "") || ".")
    } catch { /* not a manifest */ }
  })
  return out
}

/** First-parent history, oldest first. */
export const commits = (repo: string, head: string, limit: number): Array<Commit> =>
  run(repo, ["rev-list", "--first-parent", "--parents", `--max-count=${limit}`, head]).toString().trim().split("\n")
    .map((l) => l.split(" ")).filter((p) => p.length > 1).map((p) => ({ sha: p[0]!, parent: p[1]! })).reverse()

export const changes = (repo: string, c: Commit): Map<string, string | undefined> => {
  const rows = run(repo, ["diff-tree", "-r", "--no-renames", "--raw", "--no-abbrev", c.parent, c.sha]).toString().trim()
    .split("\n").filter((l) => l !== "").map((l) => /^:\d+ \d+ \w+ (\w+) (\w)\t(.*)$/.exec(l)!)
    .filter((m) => isSource(m[3]!))
  const live = rows.filter((m) => m[2] !== "D")
  const texts = blobs(repo, live.map((m) => m[1]!))
  const out = new Map<string, string | undefined>(rows.filter((m) => m[2] === "D").map((m) => [m[3]!, undefined]))
  live.forEach((m, i) => out.set(m[3]!, texts[i]!))
  return out
}
