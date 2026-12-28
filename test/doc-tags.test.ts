import { describe, expect, it } from "@effect/vitest"
import { Config, Validator } from "../src/index.ts"
import { findRefs, parseParamTags, repairParamTags } from "../src/internal/DocTags.ts"

describe("documentation tag boundaries", () => {
  it("locates names after nested records and quoted braces", () => {
    const tag = "@param {{inner: {key: '}' | '{'}}} [user=none] Input"
    expect(parseParamTags(tag).tags.map((t) => t.name)).toEqual(["user"])
  })

  it("reports unfinished annotations on their own line", () => {
    expect(parseParamTags("@param {{unfinished: string} user\n@param {ok} arg").malformed).toEqual([0])
  })

  it("treats an annotation without a name as malformed", () => {
    expect(parseParamTags("@param {{id: string}}").malformed).toEqual([0])
  })

  it("preserves literal names in types and descriptions", () => {
    expect(repairParamTags("@param {old} old See old", ["next"])).toBe("@param {old} next See old")
  })

  it("preserves optional markers and rest prefixes", () => {
    expect(repairParamTags("@param {old[]} [...old] All", ["args"])).toBe("@param {old[]} [...args] All")
  })

  it("shares a rename across property paths without rewriting the path", () => {
    const doc = "@param {old} old Root\n@param old.old Child"
    expect(repairParamTags(doc, ["data"])).toBe("@param {old} data Root\n@param data.old Child")
  })

  it("compares references to bare functions using their symbol name", () => {
    expect(findRefs("See @ref load(), @ref run().")).toEqual(["load", "run"])
  })

  it("keeps inline examples inert", () => {
    expect(findRefs("`@ref example()` and @ref actual().")).toEqual(["actual"])
    expect(findRefs("``@ref example() and `literal` here`` then @ref actual().")).toEqual(["actual"])
    expect(findRefs("`` @ref unclosed() and `@ref example()`")).toEqual(["unclosed"])
  })

  it("still diagnoses unknown symbols", () => {
    const invalid = "// See @ref gone().\nexport function load() {}\n"
    const { diagnostics } = Validator.validateStructuralInline(invalid, "src/a.ts", Config.defaultConfig)
    expect(diagnostics.map((d) => d.code)).toEqual(["broken-ref"])
    expect(diagnostics[0]?.message).toContain("@ref gone does not match")
  })

  it("keeps argument-bearing expressions distinct from empty calls", () => {
    expect(findRefs("See @ref load(x).")).not.toEqual(["load"])
  })
})

it("preserves both sides of a parsed rename across generated annotations", () => {
  for (let depth = 0; depth < 32; depth++) {
    for (const literal of ["'old'", "\"}\"", "'{'", "'🍃'", "'\\\\'", "'\\'old}'"]) {
      const type = "{" + "{old: ".repeat(depth) + literal + "}".repeat(depth) + "}"
      for (const [prefix, suffix] of [["", ""], ["[", "=old]"], ["...", ".old"], ["[...", "]"]] as const) {
        const tag = (name: string) => `@param ${type} ${prefix}${name}${suffix} Keep old in the notes`
        const fixed = repairParamTags(tag("old"), ["current"])
        expect(fixed).toBe(tag("current"))
        expect(repairParamTags(fixed, ["current"])).toBe(fixed)
      }
    }
  }
})
