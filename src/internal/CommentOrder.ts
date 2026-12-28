/**
 * Deterministic ordering of comment identifiers that share one anchor line and placement.
 *
 * @since 1.0.0
 */

import { compare } from "./FsSafe.ts"

const isDigit = (code: number): boolean => code >= 48 && code <= 57

const digitRunEnd = (text: string, start: number): number => {
  let end = start
  while (end < text.length && isDigit(text.charCodeAt(end))) end++
  return end
}

const significantDigits = (text: string, start: number, end: number): string => {
  let first = start
  while (first < end - 1 && text.charCodeAt(first) === 48) first++
  return text.slice(first, end)
}

/**
 * Compares identifiers by code unit, except that runs of digits compare by numeric value.
 *
 * Extraction numbers the comments of one block `g-comment`, `g-comment-2`, ... `g-comment-10`. Plain code-unit
 * order puts `-10` before `-2`, which would reorder the lines of the block. Digit runs are compared as text, so
 * large numbers keep full precision. Identifiers that differ only in leading zeros fall back to code-unit order,
 * so the result is zero only for equal identifiers.
 *
 * @since 1.0.0
 * @private
 */
export const compareIds = (a: string, b: string): number => {
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    const codeA = a.charCodeAt(i)
    const codeB = b.charCodeAt(j)
    if (isDigit(codeA) && isDigit(codeB)) {
      const endA = digitRunEnd(a, i)
      const endB = digitRunEnd(b, j)
      const digitsA = significantDigits(a, i, endA)
      const digitsB = significantDigits(b, j, endB)
      const byValue = digitsA.length - digitsB.length || compare(digitsA, digitsB)
      if (byValue !== 0) return byValue
      i = endA
      j = endB
    } else {
      if (codeA !== codeB) return codeA - codeB
      i++
      j++
    }
  }
  return (a.length - i) - (b.length - j) || compare(a, b)
}
