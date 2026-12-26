/**
 * Shared scanning for JavaScript regex literals in comments and signatures.
 *
 * @since 1.0.0
 */

const REGEX_PRECEDER_CODES = new Set(
  "(=,:![&|?{};~^+-*%<>".split("").map((c) => c.charCodeAt(0))
)
const REGEX_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "typeof",
  "void",
  "delete",
  "in",
  "of",
  "yield",
  "await",
  "new",
  "else",
  "do"
])

const isIdentChar = (code: number): boolean =>
  (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 95 || code === 36

const canStartRegex = (source: string, slashIndex: number): boolean => {
  let i = slashIndex - 1
  while (i >= 0) {
    const c = source.charCodeAt(i)
    if (c === 32 || c === 9 || c === 13 || c === 10) i--
    else break
  }
  if (i < 0) return true
  const ch = source.charCodeAt(i)
  if (REGEX_PRECEDER_CODES.has(ch)) return true
  if (isIdentChar(ch)) {
    let j = i
    while (j >= 0 && isIdentChar(source.charCodeAt(j))) j--
    return REGEX_KEYWORDS.has(source.slice(j + 1, i + 1))
  }
  return false
}

/**
 * Returns the end offset of a regex literal starting at the given slash.
 *
 * @since 1.0.0
 * @private
 */
export const regexLiteralEnd = (source: string, start: number): number | undefined => {
  if (!canStartRegex(source, start)) return undefined
  let inClass = false
  for (let i = start + 1; i < source.length; i++) {
    const code = source.charCodeAt(i)
    if (code === 10 || code === 13) break
    if (code === 92) {
      i++
      continue
    }
    if (code === 91) inClass = true
    else if (code === 93) inClass = false
    else if (code === 47 && !inClass) {
      i++
      while (
        i < source.length &&
        ((source.charCodeAt(i) >= 65 && source.charCodeAt(i) <= 90) ||
          (source.charCodeAt(i) >= 97 && source.charCodeAt(i) <= 122))
      ) {
        i++
      }
      return i
    }
  }
  return undefined
}
