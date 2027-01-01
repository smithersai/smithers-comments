/**
 * Claim-impact engine (experiment, not wired into the shipped CLI).
 *
 * A comment is treated as a set of claims whose evidence is the declaration it documents plus everything that
 * declaration reaches, in any file. Each file is parsed once into an immutable FileIndex holding only file-local facts,
 * so an edit replaces that file's facts and walks reverse edges; no other file is re-read.
 */
import { createHash } from "node:crypto"
import { posix } from "node:path"
import ts from "typescript"

export type Tier = "broken-claim" | "own-code" | "dependency"

export interface Decl {
  /** Unique inside a file: qualified name, plus `~n` for repeats such as overloads. */
  readonly key: string
  readonly name: string
  readonly line: number
  /** Hash of comment-free, whitespace-free, local-rename-invariant tokens. */
  readonly hash: string
  readonly words: ReadonlySet<string>
  readonly literals: ReadonlyArray<string>
  /** Graph nodes read by this declaration, each `file::name` or `@name::name`. */
  readonly refs: ReadonlyArray<string>
  /** Parameter name to normalized declared type. */
  readonly params: ReadonlyMap<string, string>
  readonly returns: string
  readonly comment: Comment | undefined
}

export interface Comment {
  readonly start: number
  readonly end: number
  readonly line: number
  readonly body: string
  readonly claims: ReadonlyArray<Claim>
  readonly shape: DocShape
}

export interface Claim {
  readonly text: string
  /** Any one of these words in the evidence supports the claim. */
  readonly accepts: ReadonlyArray<string>
}

/** What a doc comment states in a form the signature can confirm or refute. */
export interface DocShape {
  /** `@param {type} name` rows without a dot. */
  readonly params: ReadonlyMap<string, string>
  readonly returns: string
  /** Members listed as `@param options.member`. */
  readonly members: ReadonlySet<string>
}

export interface FileIndex {
  readonly path: string
  readonly decls: ReadonlyMap<string, Decl>
  /** Export name to the nodes that supply it. */
  readonly exports: ReadonlyMap<string, ReadonlyArray<string>>
  /** Candidate files whose exports are all re-exported. */
  readonly stars: ReadonlyArray<string>
}

export interface Impact {
  readonly file: string
  readonly line: number
  readonly symbol: string
  readonly key: string
  readonly tier: Tier
  readonly reasons: ReadonlyArray<string>
  /** Changed declaration first, documented declaration last. */
  readonly via: ReadonlyArray<string>
  readonly comment: string
}

const PRAGMA = /^(?:@ts-|eslint-|prettier-ignore|biome-ignore|oxlint-|dprint-ignore|(?:v8|c8|istanbul) ignore|#(?:end)?region|deno-lint)/

/** Makes type text comparable across quote, spacing and optional-marker styles. */
const typeText = (t: string): string => t.replace(/[\s;]+/g, "").replace(/["`]/g, "'").replace(/,(?=[)\]}>])/g, "").replace(/=$/, "")

const hashOf = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16)
const number = (raw: string): string => {
  const n = Number(raw.replaceAll("_", ""))
  return Number.isFinite(n) ? String(n) : raw
}

// ---- Comment claims ----

const UNIT_MS: Record<string, number> = {
  ms: 1, millisecond: 1, milliseconds: 1,
  s: 1000, sec: 1000, second: 1000, seconds: 1000,
  m: 60_000, min: 60_000, minute: 60_000, minutes: 60_000,
  h: 3_600_000, hour: 3_600_000, hours: 3_600_000
}

/** Strips comment delimiters and leading stars. */
export const commentBody = (raw: string): string =>
  raw.split(/\r?\n/).map((l) => l.replace(/^\s*(?:\/\*\*?|\/\/+|\*(?!\/))\s?/, "").replace(/\s*\*\/\s*$/, "").trim())
    .join("\n").trim()

/** Reads `@param {type} [name.member=default]` and `@returns {type}` rows. */
export const shapeOf = (body: string): DocShape => {
  const params = new Map<string, string>()
  const members = new Set<string>()
  let returns = ""
  for (const line of body.split("\n")) {
    const tag = /^@(param|returns?)\s+/.exec(line)
    if (tag === null) continue
    let rest = line.slice(tag[0].length)
    let type = ""
    if (rest.startsWith("{")) {
      let depth = 0
      let i = 0
      for (; i < rest.length; i++) {
        if (rest[i] === "{") depth++
        else if (rest[i] === "}" && --depth === 0) break
      }
      if (depth !== 0) continue
      type = typeText(rest.slice(1, i))
      rest = rest.slice(i + 1).trim()
    }
    if (tag[1] !== "param") {
      returns = type
      continue
    }
    const name = /^\[?([A-Za-z_$][\w$]*)((?:\??\.[A-Za-z_$][\w$]*)*)/.exec(rest)
    if (name === null) continue
    if (name[2] === "") params.set(name[1]!, type)
    else members.add(name[2]!.replace(/^\??\./, "").split(/\??\./)[0]!)
  }
  return { params, returns, members }
}

/** Extracts only checkable tokens: names, quoted strings and quantities. Plain prose yields nothing. */
export const claimsOf = (body: string): ReadonlyArray<Claim> => {
  const out = new Map<string, Claim>()
  const add = (text: string, accepts: ReadonlyArray<string> = [text]) => out.has(text) || out.set(text, { text, accepts })
  // Examples show callers' code and links are addresses; neither describes this declaration.
  const prose = body.replace(/@example[\s\S]*?(?=\n@\w|$)/g, " ").replace(/```[\s\S]*?```/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
  const shape = shapeOf(body)
  for (const name of [...shape.params.keys(), ...shape.members]) add(name)
  for (const m of prose.matchAll(/@param\s[^\n]*?\[[\w$.?]+=\s*(["'`]?)([^\]"'`\n]+)\1\]/g)) {
    if (/^\d[\d_.]*$/.test(m[2]!)) add(number(m[2]!))
    else if (/^[\w$-]+$/.test(m[2]!)) add(m[2]!)
  }
  for (const m of prose.matchAll(/`([^`\n]+)`/g)) {
    for (const w of m[1]!.matchAll(/[A-Za-z_$][\w$]*/g)) if (w[0].length > 1) add(w[0])
    for (const n of m[1]!.matchAll(/(?<![\w.])\d[\d_]*(?:\.\d+)?(?![\w.])/g)) add(number(n[0]))
  }
  for (const m of prose.matchAll(/@default(?:Value)?\s+(\S+)/g)) {
    const v = m[1]!.replace(/^['"`]|['"`.,]+$/g, "")
    if (/^\d[\d_.]*$/.test(v)) add(number(v))
    else if (/^[\w$-]+$/.test(v)) add(v)
  }
  for (const m of prose.matchAll(/(?<![\w])(["'])([^"'\n]{2,40})\1(?!\w)/g)) add(m[2]!)
  for (const m of prose.matchAll(/(?<![\w@/.-])[A-Za-z_$][\w$]*/g)) {
    if (/[a-z][A-Z]|[a-z0-9]_[a-z0-9]|^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/.test(m[0])) add(m[0])
  }
  for (const m of prose.matchAll(/(?<![\w.#-])(\d[\d_]*(?:\.\d+)?)(?:\s?([a-z]+))?\b(?![.-]\d)/gi)) {
    const n = number(m[1]!)
    const unit = Object.hasOwn(UNIT_MS, m[2] ?? "") ? UNIT_MS[m[2]!] : undefined
    if (unit !== undefined) {
      const ms = Number(n) * unit
      add(m[0], [n, String(ms), String(ms / 1000), String(ms / 60_000)])
    } else if (Number(n) >= 10) add(n)
  }
  return [...out.values()]
}

// ---- Module paths ----

const EXTENSIONS = [".ts", ".tsx", ".mts", ".js", ".jsx"]

/** Every path a specifier could name. Listing candidates keeps edges valid when files are added or deleted. */
export const candidates = (from: string, spec: string, packages: ReadonlyMap<string, string>): ReadonlyArray<string> => {
  let base: string
  if (spec.startsWith(".")) base = posix.normalize(posix.join(posix.dirname(from), spec))
  else {
    const dir = packages.get(spec)
    if (dir === undefined) return []
    return EXTENSIONS.flatMap((e) => [posix.join(dir, `src/index${e}`), posix.join(dir, `index${e}`)])
  }
  const stem = base.replace(/\.(?:m?[jt]s|[jt]sx)$/, "")
  return [...EXTENSIONS.map((e) => stem + e), ...EXTENSIONS.map((e) => posix.join(base, `index${e}`))]
}

// ---- Parsing ----

const isBinding = (n: ts.Node): n is ts.NamedDeclaration =>
  ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n) || ts.isFunctionDeclaration(n) ||
  ts.isTypeParameterDeclaration(n)

const isDocumentable = (n: ts.Node): boolean =>
  ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n) || ts.isInterfaceDeclaration(n) ||
  ts.isTypeAliasDeclaration(n) || ts.isEnumDeclaration(n) || ts.isEnumMember(n) || ts.isVariableStatement(n) ||
  ts.isClassElement(n) || ts.isTypeElement(n) || ts.isPropertyAssignment(n) || ts.isMethodDeclaration(n)

const nameOf = (n: ts.Node): string => {
  if (ts.isVariableStatement(n)) {
    const first = n.declarationList.declarations[0]
    return first !== undefined && ts.isIdentifier(first.name) ? first.name.text : "<pattern>"
  }
  if (ts.isConstructorDeclaration(n)) return "constructor"
  const name = (n as ts.NamedDeclaration).name
  if (name === undefined) return "default"
  return ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isPrivateIdentifier(name) ? name.text : "<computed>"
}

const callable = (n: ts.Node): ts.SignatureDeclaration | undefined => {
  if (ts.isVariableStatement(n)) {
    const init = n.declarationList.declarations[0]?.initializer
    return init !== undefined && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) ? init : undefined
  }
  return ts.isFunctionLike(n) ? n : undefined
}

export const indexFile = (
  path: string,
  source: string,
  packages: ReadonlyMap<string, string> = new Map()
): FileIndex => {
  const sf = ts.createSourceFile(
    path,
    source,
    { languageVersion: ts.ScriptTarget.Latest, jsDocParsingMode: ts.JSDocParsingMode.ParseNone },
    true
  )
  const lineOf = (pos: number): number => sf.getLineAndCharacterOfPosition(pos).line + 1
  const imports = new Map<string, ReadonlyArray<string>>()
  const namespaces = new Map<string, ReadonlyArray<string>>()
  const exports = new Map<string, Array<string>>()
  const stars: Array<string> = []
  const top = new Set<string>()
  const exportName = (name: string, nodes: ReadonlyArray<string>) =>
    exports.set(name, [...(exports.get(name) ?? []), ...nodes])

  for (const s of sf.statements) {
    if (ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier)) {
      const files = candidates(path, s.moduleSpecifier.text, packages)
      const clause = s.importClause
      if (clause === undefined || files.length === 0) continue
      if (clause.name !== undefined) imports.set(clause.name.text, files.map((f) => `${f}::default`))
      const b = clause.namedBindings
      if (b !== undefined && ts.isNamespaceImport(b)) namespaces.set(b.name.text, files)
      else if (b !== undefined && ts.isNamedImports(b)) {
        for (const e of b.elements) imports.set(e.name.text, files.map((f) => `${f}::${(e.propertyName ?? e.name).text}`))
      }
    } else if (ts.isExportDeclaration(s)) {
      const files = s.moduleSpecifier !== undefined && ts.isStringLiteral(s.moduleSpecifier)
        ? candidates(path, s.moduleSpecifier.text, packages)
        : undefined
      if (s.exportClause === undefined) stars.push(...(files ?? []))
      else if (ts.isNamedExports(s.exportClause)) {
        for (const e of s.exportClause.elements) {
          const local = (e.propertyName ?? e.name).text
          exportName(
            e.name.text,
            files !== undefined ? files.map((f) => `${f}::${local}`) : imports.get(local) ?? [`${path}::#${local}`]
          )
        }
      }
    } else if (ts.isExportAssignment(s) && ts.isIdentifier(s.expression)) {
      exportName("default", [`${path}::#${s.expression.text}`])
    } else {
      const names = ts.isVariableStatement(s)
        ? s.declarationList.declarations.flatMap((d) => ts.isIdentifier(d.name) ? [d.name.text] : [])
        : isDocumentable(s)
        ? [nameOf(s)]
        : []
      const mods = ts.canHaveModifiers(s) ? ts.getModifiers(s) ?? [] : []
      for (const n of names) {
        top.add(n)
        if (mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
          exportName(mods.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ? "default" : n, [`${path}::#${n}`])
        }
      }
    }
  }

  const resolve = (name: string): ReadonlyArray<string> =>
    top.has(name) ? [`${path}::#${name}`] : imports.get(name) ?? []

  const decls = new Map<string, Decl>()

  const describe = (node: ts.Node, qualified: string, owner: string | undefined): void => {
    // A container's own comment describes its shape. Method bodies belong to the methods.
    const container = ts.isClassLike(node)
    const locals = new Set<string>()
    const collect = (n: ts.Node): void => {
      if (n !== node && isBinding(n) && n.name !== undefined && ts.isIdentifier(n.name)) locals.add(n.name.text)
      ts.forEachChild(n, collect)
    }
    if (callable(node) !== undefined) collect(node)
    if (ts.isVariableStatement(node)) locals.delete(nameOf(node))

    const tokens: Array<string> = []
    const words = new Set<string>()
    const literals: Array<string> = []
    const refs = new Set<string>()
    const renames = new Map<string, number>()
    let cursor = node.getStart(sf)
    const gap = (to: number): void => {
      if (to <= cursor) return
      const text = source.slice(cursor, to).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "").replace(/[\s;]+/g, "")
        .replace(/,(?=[)\]}])/g, "").replace(/,$/, ",")
      if (text !== "") tokens.push(text)
    }
    const visit = (n: ts.Node): void => {
      if (container && n !== node && ts.isBlock(n)) {
        gap(n.getStart(sf))
        cursor = n.end
        return
      }
      const start = n.getStart(sf)
      let children = 0
      ts.forEachChild(n, (c) => {
        children++
        visit(c)
      })
      if (children > 0 || start < cursor) {
        if (children > 0) {
          gap(n.end)
          cursor = Math.max(cursor, n.end)
        }
        return
      }
      gap(start)
      cursor = n.end
      if (ts.isStringLiteralLike(n)) {
        tokens.push(JSON.stringify(n.text))
        literals.push(JSON.stringify(n.text))
        words.add(n.text)
        for (const w of n.text.matchAll(/[\w$-]+/g)) words.add(w[0])
      } else if (ts.isNumericLiteral(n)) {
        const v = number(n.getText(sf))
        tokens.push(v)
        literals.push(v)
        words.add(v)
      } else if (ts.isIdentifier(n) || ts.isPrivateIdentifier(n)) {
        words.add(n.text)
        const p = n.parent
        const isProperty = (ts.isPropertyAccessExpression(p) && p.name === n) ||
          (ts.isQualifiedName(p) && p.right === n) ||
          ((ts.isPropertyAssignment(p) || ts.isClassElement(p) || ts.isTypeElement(p) || ts.isEnumMember(p)) &&
            (p as ts.NamedDeclaration).name === n) ||
          (ts.isBindingElement(p) && p.propertyName === n) || ts.isJsxAttribute(p)
        // Shorthand `{ timeout }` and `const { timeout } = o` expose the name as a property, so renaming is visible.
        const exposed = ts.isShorthandPropertyAssignment(p) ||
          (ts.isBindingElement(p) && p.propertyName === undefined && ts.isObjectBindingPattern(p.parent))
        if (!isProperty && locals.has(n.text)) {
          if (!renames.has(n.text)) renames.set(n.text, renames.size)
          tokens.push(exposed ? `$${renames.get(n.text)}=${n.text}` : `$${renames.get(n.text)}`)
          return
        }
        tokens.push(n.text)
        if (ts.isPropertyAccessExpression(p) && isProperty) {
          if (p.expression.kind === ts.SyntaxKind.ThisKeyword && owner !== undefined) refs.add(`${path}::#${owner}.${n.text}`)
          else if (ts.isIdentifier(p.expression) && !locals.has(p.expression.text)) {
            for (const f of namespaces.get(p.expression.text) ?? []) refs.add(`${f}::${n.text}`)
          }
        } else if (ts.isQualifiedName(p) && isProperty && ts.isIdentifier(p.left)) {
          for (const f of namespaces.get(p.left.text) ?? []) refs.add(`${f}::${n.text}`)
        } else if (!isProperty) { for (const r of resolve(n.text)) refs.add(r) }
      } else {
        const text = n.getText(sf)
        tokens.push(text)
        if (n.kind === ts.SyntaxKind.TemplateHead || n.kind === ts.SyntaxKind.TemplateMiddle ||
          n.kind === ts.SyntaxKind.TemplateTail || n.kind === ts.SyntaxKind.JsxText ||
          n.kind === ts.SyntaxKind.RegularExpressionLiteral) {
          for (const w of text.matchAll(/[\w$-]+/g)) words.add(w[0])
        } else words.add(text)
      }
    }
    visit(node)
    gap(node.end)

    let comment: Comment | undefined
    const ranges = ts.getLeadingCommentRanges(source, node.getFullStart()) ?? []
    let first = ranges.length - 1
    if (first >= 0 && lineOf(node.getStart(sf)) - lineOf(ranges[first]!.end) <= 1) {
      while (
        first > 0 && ranges[first]!.kind === ts.SyntaxKind.SingleLineCommentTrivia &&
        ranges[first - 1]!.kind === ts.SyntaxKind.SingleLineCommentTrivia &&
        lineOf(ranges[first]!.pos) - lineOf(ranges[first - 1]!.pos) === 1
      ) first--
      const start = ranges[first]!.pos
      const end = ranges[ranges.length - 1]!.end
      const body = commentBody(source.slice(start, end)).split("\n").filter((l) => !PRAGMA.test(l)).join("\n").trim()
      if (body !== "") {
        const claims = claimsOf(body)
        comment = { start, end, line: lineOf(start), body, claims, shape: shapeOf(body) }
        // A comment may name code its declaration never touches ("keep in step with MAX_RETRIES").
        for (const c of claims) {
          if (!words.has(c.text) && /^[A-Za-z_$][\w$]*$/.test(c.text)) {
            const local = resolve(c.text)
            for (const r of local) refs.add(r)
            if (local.length === 0) refs.add(`@name::${c.text}`)
          }
        }
      }
    }

    const signature = callable(node)
    let key = qualified
    for (let i = 2; decls.has(key); i++) key = `${qualified}~${i}`
    refs.delete(`${path}::#${qualified}`)
    decls.set(key, {
      key,
      name: qualified,
      line: lineOf(node.getStart(sf)),
      hash: hashOf(tokens.join("\u0001")),
      words,
      literals,
      refs: [...refs],
      params: new Map(signature?.parameters.flatMap((p) =>
        ts.isIdentifier(p.name) ? [[p.name.text, typeText(p.type?.getText(sf) ?? "")] as const] : []
      )),
      returns: typeText(signature?.type?.getText(sf) ?? ""),
      comment
    })
  }

  const walk = (node: ts.Node, prefix: string, owner: string | undefined): void => {
    ts.forEachChild(node, (child) => {
      if (isDocumentable(child)) {
        const qualified = prefix === "" ? nameOf(child) : `${prefix}.${nameOf(child)}`
        describe(child, qualified, ts.isClassLike(node) ? prefix : owner)
        walk(child, qualified, ts.isClassLike(child) ? qualified : owner)
      } else walk(child, prefix, owner)
    })
  }
  walk(sf, "", undefined)
  return { path, decls, exports, stars }
}

// ---- Repository graph ----

const nodeOfDecl = (path: string, d: Decl): string => `${path}::#${d.name}`

export class ClaimIndex {
  readonly files = new Map<string, FileIndex>()
  readonly #dependents = new Map<string, Set<string>>()
  readonly #starDependents = new Map<string, Set<string>>()
  readonly #packages: ReadonlyMap<string, string>
  readonly #depth: number

  constructor(options: { readonly packages?: ReadonlyMap<string, string>; readonly depth?: number } = {}) {
    this.#packages = options.packages ?? new Map()
    this.#depth = options.depth ?? 2
  }

  #edges(file: FileIndex, apply: (from: string, to: string) => void, star: (from: string, to: string) => void): void {
    for (const d of file.decls.values()) {
      const self = `${file.path}::!${d.key}`
      for (const r of d.refs) apply(r, self)
      if (!d.name.includes(".")) apply(nodeOfDecl(file.path, d), `@name::${d.name}`)
    }
    for (const [name, nodes] of file.exports) for (const n of nodes) apply(n, `${file.path}::${name}`)
    for (const s of file.stars) star(s, file.path)
  }

  #replace(path: string, next: FileIndex | undefined): void {
    const drop = (map: Map<string, Set<string>>) => (from: string, to: string) => {
      const set = map.get(from)
      if (set?.delete(to) === true && set.size === 0) map.delete(from)
    }
    const put = (map: Map<string, Set<string>>) => (from: string, to: string) => {
      const set = map.get(from)
      if (set === undefined) map.set(from, new Set([to]))
      else set.add(to)
    }
    const old = this.files.get(path)
    if (old !== undefined) this.#edges(old, drop(this.#dependents), drop(this.#starDependents))
    if (next === undefined) this.files.delete(path)
    else {
      this.files.set(path, next)
      this.#edges(next, put(this.#dependents), put(this.#starDependents))
    }
  }

  /** Loads files without reporting impact. */
  load(entries: Iterable<readonly [string, string]>): void {
    for (const [path, text] of entries) this.#replace(path, indexFile(path, text, this.#packages))
  }

  /** Forward walk to the declarations a node denotes. */
  #declsOf(node: string, get: (p: string) => FileIndex | undefined, seen: Set<string>): Array<readonly [string, Decl]> {
    if (seen.has(node)) return []
    seen.add(node)
    const cut = node.indexOf("::")
    const file = get(node.slice(0, cut))
    if (file === undefined) return []
    const name = node.slice(cut + 2)
    if (name.startsWith("#")) {
      const d = file.decls.get(name.slice(1))
      return d === undefined ? [] : [[file.path, d]]
    }
    const direct = file.exports.get(name)
    return direct !== undefined
      ? direct.flatMap((n) => this.#declsOf(n, get, seen))
      : name === "default"
      ? []
      : file.stars.flatMap((s) => this.#declsOf(`${s}::${name}`, get, seen))
  }

  /** The declaration itself and everything it names directly. Going further makes nearly every word "supported". */
  #reads(path: string, root: Decl, get: (p: string) => FileIndex | undefined): Array<readonly [string, Decl]> {
    const seen = new Set<string>()
    return [[path, root], ...root.refs.flatMap((r) => this.#declsOf(r, get, seen))]
  }

  /**
   * Applies edits (undefined deletes) and reports every existing comment whose evidence changed. A comment edited in the
   * same change is still judged with its previous text; `reworded` tells callers it was edited.
   */
  update(edits: ReadonlyMap<string, string | undefined>): Array<Impact & { readonly reworded: boolean }> {
    const before = new Map<string, FileIndex | undefined>()
    for (const [path, text] of edits) {
      before.set(path, this.files.get(path))
      this.#replace(path, text === undefined ? undefined : indexFile(path, text, this.#packages))
    }
    const get = (p: string) => this.files.get(p)
    const getBefore = (p: string) => before.has(p) ? before.get(p) : this.files.get(p)

    // node -> [distance, path of declarations from the change]
    const reached = new Map<string, readonly [number, ReadonlyArray<string>]>()
    const changes = new Map<string, readonly [Decl | undefined, Decl | undefined]>()
    let frontier: Array<string> = []
    for (const [path, old] of before) {
      const next = this.files.get(path)
      for (const key of new Set([...(old?.decls.keys() ?? []), ...(next?.decls.keys() ?? [])])) {
        const a = old?.decls.get(key)
        const b = next?.decls.get(key)
        if (a?.hash === b?.hash) continue
        changes.set(`${path}:${key}`, [a, b])
        const label = `${path}:${key}`
        for (const node of [`${path}::!${key}`, nodeOfDecl(path, (a ?? b)!)]) {
          if (!reached.has(node)) {
            reached.set(node, [0, [label]])
            frontier.push(node)
          }
        }
      }
    }
    // A deleted or retargeted export has no edge left to walk, so its importers are reached from its old name.
    for (const [path, old] of before) {
      const next = this.files.get(path)
      for (const name of new Set([...(old?.exports.keys() ?? []), ...(next?.exports.keys() ?? [])])) {
        const node = `${path}::${name}`
        if (reached.has(node) || old?.exports.get(name)?.join() === next?.exports.get(name)?.join()) continue
        reached.set(node, [0, [`${path}:${name}`]])
        frontier.push(node)
      }
    }
    while (frontier.length > 0) {
      const next: Array<string> = []
      for (const node of frontier) {
        const [distance, via] = reached.get(node)!
        const visit = (to: string) => {
          if (reached.has(to)) return
          const cut = to.indexOf("::")
          const isDecl = to.startsWith("!", cut + 2)
          const d = distance + (isDecl ? 1 : 0)
          if (d > this.#depth) return
          const label = isDecl ? `${to.slice(0, cut)}:${to.slice(cut + 3)}` : undefined
          reached.set(to, [d, label === undefined ? via : [...via, label]])
          next.push(to)
          if (isDecl) {
            const decl = this.files.get(to.slice(0, cut))?.decls.get(to.slice(cut + 3))
            const own = decl === undefined ? undefined : nodeOfDecl(to.slice(0, cut), decl)
            if (own !== undefined && !reached.has(own)) {
              reached.set(own, [d, [...via, label!]])
              next.push(own)
            }
          }
        }
        for (const to of this.#dependents.get(node) ?? []) visit(to)
        const cut = node.indexOf("::")
        const name = node.slice(cut + 2)
        if (!name.startsWith("#") && !name.startsWith("!") && name !== "default") {
          for (const f of this.#starDependents.get(node.slice(0, cut)) ?? []) visit(`${f}::${name}`)
        }
      }
      frontier = next
    }

    const impacts: Array<Impact & { readonly reworded: boolean }> = []
    for (const [node, [distance, via]] of reached) {
      const cut = node.indexOf("::")
      if (!node.startsWith("!", cut + 2)) continue
      const path = node.slice(0, cut)
      const key = node.slice(cut + 3)
      const a = getBefore(path)?.decls.get(key)
      const b = get(path)?.decls.get(key)
      if (a?.comment === undefined || b?.comment === undefined) continue
      const reasons = this.#broken(path, a, b, getBefore, get, changes)
      impacts.push({
        file: path,
        line: b.comment.line,
        symbol: b.name,
        key,
        tier: reasons.length > 0 ? "broken-claim" : distance === 0 ? "own-code" : "dependency",
        reasons,
        via,
        comment: a.comment.body,
        reworded: a.comment.body !== b.comment.body
      })
    }
    const rank = { "broken-claim": 0, "own-code": 1, dependency: 2 }
    return impacts.sort((x, y) =>
      rank[x.tier] - rank[y.tier] || x.via.length - y.via.length || (x.file < y.file ? -1 : x.file > y.file ? 1 : x.line - y.line)
    )
  }

  #broken(
    path: string,
    a: Decl,
    b: Decl,
    getBefore: (p: string) => FileIndex | undefined,
    get: (p: string) => FileIndex | undefined,
    changes: ReadonlyMap<string, readonly [Decl | undefined, Decl | undefined]>
  ): Array<string> {
    // Every rule needs the claim to hold before the change and fail after it, so old mistakes are never reported.
    const out: Array<string> = []
    const { claims, shape } = a.comment!
    const readBefore = this.#reads(path, a, getBefore)
    const readAfter = this.#reads(path, b, get)
    const had = (w: string) => readBefore.some(([, d]) => d.words.has(w))
    const has = (w: string) => readAfter.some(([, d]) => d.words.has(w))
    for (const c of claims) {
      if (!c.accepts.some(had) || c.accepts.some(has)) continue
      const source = readBefore.find(([p, d]) => changes.has(`${p}:${d.key}`) && c.accepts.some((w) => d.words.has(w)))
      if (source === undefined) continue
      const label = `${source[0]}:${source[1].key}`
      const next = changes.get(label)![1]?.literals ?? []
      const left = source[1].literals.filter((l) => !next.includes(l))
      const right = next.filter((l) => !source[1].literals.includes(l))
      out.push(
        `comment says "${c.text}", which the code no longer contains; ` +
          (left.length === 1 && right.length === 1 ? `${label} changed ${left[0]} to ${right[0]}` : `last seen in ${label}`)
      )
    }

    if (shape.params.size > 0 && [...a.params.keys()].every((p) => shape.params.has(p))) {
      for (const p of b.params.keys()) {
        if (!a.params.has(p) && !shape.params.has(p)) out.push(`parameter "${p}" was added but is not documented`)
      }
    }
    for (const [name, type] of shape.params) {
      const now = b.params.get(name)
      if (type !== "" && now !== undefined && now !== "" && a.params.get(name) === type && now !== type) {
        out.push(`comment gives "${name}" the type ${type}, but it is now ${now}`)
      }
    }
    if (shape.returns !== "" && a.returns === shape.returns && b.returns !== "" && b.returns !== a.returns) {
      out.push(`comment says it returns ${shape.returns}, but it now returns ${b.returns}`)
    }

    if (shape.members.size > 0) {
      const membersOf = (p: string, d: Decl, at: (p: string) => FileIndex | undefined): Array<string> =>
        [...(at(p)?.decls.keys() ?? [])].filter((k) => k.startsWith(`${d.key}.`) && !k.slice(d.key.length + 1).includes("."))
          .map((k) => k.slice(d.key.length + 1))
      for (const [p, d] of readBefore) {
        const old = membersOf(p, d, getBefore)
        if (old.length === 0 || !old.every((m) => shape.members.has(m))) continue
        const now = get(p)?.decls.get(d.key)
        if (now === undefined) continue
        for (const m of membersOf(p, now, get)) {
          if (!old.includes(m) && !shape.members.has(m)) {
            out.push(`comment lists every option of ${d.name}, but "${m}" was added in ${p}`)
          }
        }
      }
    }
    return [...new Set(out)]
  }
}
