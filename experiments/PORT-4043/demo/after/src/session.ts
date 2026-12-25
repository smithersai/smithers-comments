
import { SKEW_MS } from "./limits.ts"

export interface SessionOptions {
  readonly issuer: string
  readonly audience?: string
}

/** Accepts a session until 30 seconds after it expires, to absorb clock drift. */
export function isLive(expiresAt: number, now: number): boolean {
  return now < expiresAt + SKEW_MS
}

/**
 * Opens a session.
 * @param {SessionOptions} options - settings
 * @param {string} options.issuer - who signed it
 */
export function open(options: SessionOptions): string {
  return options.issuer
}

/** Closes the session. */
export function close(): void {}
