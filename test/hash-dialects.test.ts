import { describe, expect, it } from "@effect/vitest"
import { Config, Extract } from "../src/index.ts"

/** Real comments have the body REAL. Every other `#` is ordinary text that extraction must keep. */
const cases: ReadonlyArray<readonly [name: string, file: string, lines: ReadonlyArray<string>]> = [
  ["YAML scalars", "a.yaml", [
    "url: http://x/#kept # REAL",
    "say: don't # REAL",
    "next: 'it''s # kept' # REAL",
    "wrapped: it",
    "  'twas # REAL",
    "list: [a#kept, \"# kept\", 'c # kept'] # REAL",
    "map: {a: 'b # kept', \"k\":'# kept'}"
  ]],
  ["YAML block scalars", "a.yml", [
    "steps:",
    "  - run: | # REAL",
    "      # kept",
    "",
    "      echo hi # kept",
    "    name: x # REAL",
    "  - >-",
    "    # kept",
    "  # REAL",
    "deep: |2",
    "    text",
    "  # kept",
    "end: 1 # REAL"
  ]],
  ["shell words", "a.sh", [
    "n=${#kept[@]} # REAL",
    "if [ $# -gt 0 ]; then echo a#kept ${v#kept} \"${v##*/}\"; fi # REAL",
    "x=$((16#ff)) y=\\#kept z=a\\ #kept",
    "echo hi;# REAL"
  ]],
  ["shell quotes", "a.bash", [
    "a='C:\\' b=\"x",
    "# kept",
    "\" # REAL",
    "c=\"$(grep -v \"^ # kept\" f)\" d=$'it\\'s # kept' # REAL",
    "e=$(case $a in x) echo ' # kept' ;; esac) # REAL",
    "f=`echo 1 # kept`"
  ]],
  ["single-quoted delimiter with a backslash", "a.sh", ["cat <<'A\\B'", "AB", "# kept", "A\\B", "# REAL"]],
  ["double-quoted delimiter with a literal backslash", "a.bash", ["cat <<\"A\\B\"", "AB", "# kept", "A\\B", "# REAL"]],
  ["literal quote in a delimiter", "a.sh", ["cat <<'A\"B'", "AB", "# kept", "A\"B", "# REAL"]],
  ["escaped double quote in a delimiter", "a.bash", ["cat <<\"A\\\"B\"", "AB", "# kept", "A\"B", "# REAL"]],
  ["mixed quoted delimiter and two heredocs", "a.sh", [
    "cat <<'E'\\N\"D\" <<B # REAL",
    "# kept",
    "END",
    "# kept",
    "B",
    "# REAL"
  ]],
  ["shell heredocs", "a.zsh", [
    "cat <<EOF | tr a b # REAL",
    "# kept",
    "EOF",
    "cat <<-'END' && cat <<< \"# kept\"",
    "\t# kept don't",
    "\tEND",
    "echo $((1<<2)) # REAL"
  ]]
]

describe("`#` in text that is not a comment", () => {
  it.each(cases)("extract keeps %s", (_name, file, lines) => {
    const source = `${lines.join("\n")}\n`
    const result = Extract.extractFile(source, file, Config.defaultConfig)
    expect(result.sidecar?.entries.map((entry) => entry.body)).toEqual(source.match(/REAL/g))
    expect(result.cleanCode.replace(/\s+/g, " ")).toBe(source.replace(/# REAL/g, "").replace(/\s+/g, " "))
  })

  it("keeps the BOM and the complete quoted first YAML key", () => {
    const source = "\uFEFF\"a # kept\": value # REAL\n"
    const result = Extract.extractFile(source, "a.yaml", Config.defaultConfig)
    expect(result.cleanCode).toBe("\uFEFF\"a # kept\": value\n")
    expect(result.sidecar?.entries.map((entry) => entry.body)).toEqual(["REAL"])
  })

  it.each(
    [
      ["unquoted", ["cat <<EOF", "prefix\\", "EOF", "# kept", "EOF"]],
      ["split terminator", ["cat <<EOF", "# kept", "EO\\", "F"]],
      ["even backslashes", ["cat <<EOF", "prefix\\\\", "EOF"]],
      ["quoted", ["cat <<'EOF'", "prefix\\", "EOF"]],
      ["partially quoted", ["cat <<E\"O\"F", "prefix\\", "EOF"]],
      ["escaped delimiter", ["cat <<\\EOF", "prefix\\", "EOF"]],
      ["continued delimiter", ["cat <<EO\\", "F", "EO", "# kept", "EOF"]],
      ["tab stripping", ["cat <<-EOF", "\tprefix\\", "\tEOF", "# kept", "\tEOF"]]
    ] as const
  )("keeps heredoc bytes with %s", (_name, lines) => {
    const body = lines.join("\n")
    const result = Extract.extractFile(body + "\necho done # REAL\n", "a.bash", Config.defaultConfig)
    expect(result.cleanCode).toBe(body + "\necho done\n")
    expect(result.sidecar?.entries.map((entry) => entry.body)).toEqual(["REAL"])
  })

  it("extract keeps everything after a shell quote that never closes", () => {
    const source = "a=1 # real\necho \"$(b # doubtful\n"
    expect(Extract.extractFile(source, "a.sh", Config.defaultConfig).cleanCode).toBe("a=1\necho \"$(b # doubtful\n")
  })
})
