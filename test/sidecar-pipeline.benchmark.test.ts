import { Effect } from "effect"
import { performance } from "node:perf_hooks"
import { expect, it } from "vitest"
import { Anchor, Config, Extract, Sidecar, VirtualFile } from "../src/index.ts"

const path = "src/catalog.ts"
const size = 128
const source = Array.from({ length: size }, (_, i) => `export function item${i}() { return ${i} }\n`).join("")
const doc: Sidecar.SidecarDocument = {
  source: path,
  version: 1,
  entries: Array.from({ length: size }, (_, i): Sidecar.SidecarEntry => ({
    id: `c${i}`,
    anchor: { kind: "symbol", symbol: `item${i}` },
    placement: "before",
    style: "doc",
    body: `Keep entry ${i} stable across catalog rebuilds.\nThe display name may change.\nSee the import guide.`
  }))
}
const markdown = Sidecar.formatSidecar(doc)

// Check every sample outside the timed region. Report medians without host-dependent pass thresholds.
const measure = <A>(name: string, run: () => A, check: (value: A) => void) => {
  for (let i = 0; i < 3; i++) check(run())
  const times: Array<number> = []
  for (let sample = 0; sample < 15; sample++) {
    const start = performance.now()
    const value = run()
    times.push(performance.now() - start)
    check(value)
  }
  times.sort((a, b) => a - b)
  console.log(`[bench] ${name} (${size} entries) median=${times[7]!.toFixed(3)}ms`)
}

it("parses a large CRLF sidecar into a canonical LF document", () => {
  const input = markdown.replaceAll("\n", "\r\n")
  measure("sidecar parse", () => Effect.runSync(Sidecar.parseSidecar(input)), (parsed) => {
    expect(Sidecar.formatSidecar(parsed)).toBe(markdown)
  })
})

it("formats multiline documentation with reversible body escaping", () => {
  const escaped = {
    ...doc,
    entries: doc.entries.map((entry) => ({ ...entry, body: entry.body + "\n## @example\nExample body" }))
  }
  measure("sidecar format", () => Sidecar.formatSidecar(escaped), (text) => {
    const parsed = Effect.runSync(Sidecar.parseSidecar(text))
    expect(parsed.entries.map((entry) => entry.body)).toEqual(escaped.entries.map((entry) => entry.body))
  })
})

it("resolves all symbols against one index after a source prefix insertion", () => {
  const index = Anchor.indexSource("\n\n" + source, "c-style", path)
  measure(
    "indexed resolution",
    () => doc.entries.map((entry, i) => Anchor.resolveAnchorIndexed(index, entry.anchor, entry.placement, i + 1)),
    (items) => {
      expect(items.map((item) => item.ok && item.anchor.line)).toEqual(doc.entries.map((_, i) => i + 3))
    }
  )
})

it("orders a crowded projection bucket without perturbing source or line mapping", () => {
  const crowded = {
    ...doc,
    entries: doc.entries.map((entry) => ({ ...entry, anchor: doc.entries[0]!.anchor })).reverse()
  }
  // The fixture starts in numeric order (c2 before c10). Only the projection input is reversed.
  const ids = doc.entries.map((entry) => entry.id)
  measure("single-anchor projection", () => VirtualFile.projectFileSync(source, crowded, path), (result) => {
    if (!result.ok) throw result.error
    expect(result.file.lineMap.map((span) => span.commentId)).toEqual(ids)
    expect(result.file.content.endsWith(source)).toBe(true)
  })
})

it("extracts prose from a pragma-heavy file without shifting declaration anchors", () => {
  const annotated = Array.from(
    { length: size },
    (_, i) =>
      `// SPDX-License-Identifier: MIT\n// Keep entry ${i} stable.\nexport function item${i}() { return ${i} }\n`
  ).join("")
  measure(
    "pragma-preserving extraction",
    () => Extract.extractFile(annotated, path, Config.defaultConfig),
    (result) => {
      expect(result.commentsExtracted).toBe(size)
      expect(result.pragmasPreserved).toBe(size)
      expect(result.sidecar?.entries.map((entry) => entry.anchor))
        .toEqual(doc.entries.map((entry) => entry.anchor))
      expect(result.cleanCode).not.toContain("Keep entry")
    }
  )
})
