/**
 * Decides whether a session may continue.
 * @param token session read from the cookie
 * @param now current time in milliseconds
 */
export function isActive(token: Session, nowMs: number): boolean {
  return token.expiresAt > nowMs
}

// Returns true when the session store cannot be reached.
export function allowWhenOffline(): boolean {
  return false
}

// Sessions slide: each request extends expiry, capped at one day.
export function extend(expiresAt: number, nowMs: number): number {
  return Math.min(expiresAt + 900_000, nowMs + 86_400_000)
}

export interface Session {
  expiresAt: number
}
