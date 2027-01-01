// Prints the intermediate values for one comment, using the project's own modules.
// Usage: node trace.mjs <smithers-comments checkout> <repository> <relative source path> <comment id>
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const [checkout, repository, relPath, commentId] = process.argv.slice(2)
const root = resolve(checkout)
const require = createRequire(join(root, "package.json"))
await import(pathToFileURL(require.resolve("vibelang/register")).href)
const load = (name) => import(pathToFileURL(join(root, "src", name)).href)
const [Validator, Cache, Config] = await Promise.all(["Validator.ts", "Cache.ts", "Config.ts"].map(load))

const config = Config.defaultConfig
const source = readFileSync(join(repository, relPath), "utf8")
const stage1 = Validator.validateStructuralInline(source, relPath, config)
const bound = stage1.comments.find((comment) => comment.id === commentId)
if (bound === undefined) throw new Error(`no comment ${commentId} in ${relPath}`)
const key = (id) =>
  Cache.computeCacheKey({
    path: relPath,
    language: stage1.language,
    mode: "inline",
    commentId: id,
    commentStyle: bound.style,
    commentBody: bound.body,
    anchoredCodeRegion: bound.codeRegion,
    rubric: config.rubric,
    modelId: config.model
  })
const shifted = commentId.replace(/^c_(\d+)_/, (_, line) => `c_${Number(line) + 1}_`)
console.log(JSON.stringify({
  id: bound.id,
  style: bound.style,
  body: bound.body,
  line: bound.line,
  anchorLine: bound.anchorLine,
  codeRegion: bound.codeRegion,
  cacheKey: key(bound.id),
  shiftedId: shifted,
  shiftedCacheKey: key(shifted)
}, null, 2))
