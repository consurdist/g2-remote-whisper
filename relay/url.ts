import type { IncomingMessage } from 'node:http'

/**
 * Parses a request's path and query, or returns null if they are malformed
 * (e.g. `//[`, which `new URL` rejects). Only origin-form targets (`/...`,
 * not `//...`) are accepted, so the host can never come from the request
 * line. Callers answer null with 400 instead of throwing: an uncaught throw
 * in a request or upgrade handler kills the whole relay.
 */
export function parseRequestUrl(req: IncomingMessage): URL | null {
  const target = req.url ?? '/'
  if (!target.startsWith('/') || target.startsWith('//')) return null
  try {
    return new URL(target, 'http://x')
  } catch {
    return null
  }
}
