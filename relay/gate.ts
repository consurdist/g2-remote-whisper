// Secret-link gate for the hosted relay (server/serve.ts).
//
// Two keys, one per role:
//   - whisperer key: `/?key=<k>` sets a 30-day cookie, redirects to the clean
//     URL and serves the whisperer page. The page's relay socket rides on the
//     cookie.
//   - wearer key: `/?key=<k>` serves the wearer app and leaves the key in the
//     URL (the Even App's WebView may not keep cookies); the app passes it on
//     to its relay socket (see relayUrl in src/protocol.ts).
// A key only lets you join the relay in its own role. Without a valid key,
// pages and the relay answer 404. /assets/* (the built JS, no secrets) is
// served to anyone, so the wearer app loads without cookies.
//
// Locally the keys live in .whisper-key and .wearer-key (git-ignored);
// deploy/deploy.sh copies them to the server. Delete one and redeploy to
// revoke every link that uses it.
//
// The Vite dev server (LAN only) is not gated.

import type { IncomingMessage, ServerResponse } from 'node:http'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { Role } from '../src/protocol.ts'
import { parseRequestUrl } from './url.ts'

export const PUBLIC_HOST = 'whisper.lophian.dev'
const COOKIE = 'rw_key'
const COOKIE_MAX_AGE_S = 30 * 24 * 3600

export type Keys = { whisperer: string; wearer: string }

/** Reads a key file, creating it with a fresh random key if missing or short. */
export function loadKey(file: string): string {
  if (existsSync(file)) {
    const key = readFileSync(file, 'utf8').trim()
    if (key.length >= 20) return key
  }
  const key = randomBytes(24).toString('base64url')
  writeFileSync(file, key + '\n', { mode: 0o600 })
  return key
}

export function shareLink(key: string, room?: string): string {
  return `https://${PUBLIC_HOST}/?key=${key}` + (room ? `&room=${encodeURIComponent(room)}` : '')
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

function roleFor(keys: Keys, key: string | null): Role | null {
  if (!key) return null
  if (same(key, keys.whisperer)) return 'whisperer'
  if (same(key, keys.wearer)) return 'wearer'
  return null
}

function cookieKey(req: IncomingMessage): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [name, ...rest] = part.trim().split('=')
    if (name === COOKIE) return rest.join('=')
  }
  return null
}

function notFound(res: ServerResponse): void {
  res.statusCode = 404
  res.setHeader('Content-Type', 'text/plain')
  res.end('Not found')
}

export function badRequest(res: ServerResponse): void {
  res.statusCode = 400
  res.setHeader('Content-Type', 'text/plain')
  res.end('Bad request')
}

const PAGES = new Set(['/', '/index.html', '/whisper.html'])

/**
 * HTTP gate. Calls next() with req.url rewritten to the page for the
 * caller's role, passes /assets/* through, and answers 404 to the rest.
 */
export function gateRequest(keys: Keys, req: IncomingMessage, res: ServerResponse, next: () => void): void {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow')
  const url = parseRequestUrl(req)
  if (!url) return badRequest(res)
  if (url.pathname.startsWith('/assets/')) return next()
  if (!PAGES.has(url.pathname)) return notFound(res)

  const given = url.searchParams.get('key')
  const role = given !== null ? roleFor(keys, given) : roleFor(keys, cookieKey(req))
  if (!role) return notFound(res)
  res.setHeader('Cache-Control', 'no-store')

  if (role === 'whisperer') {
    if (given !== null) {
      // Swap the key in the URL for a cookie, and drop it from the address bar.
      url.searchParams.delete('key')
      res.statusCode = 302
      res.setHeader('Set-Cookie', `${COOKIE}=${given}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE_S}`)
      res.setHeader('Location', '/' + url.search)
      res.end()
      return
    }
    req.url = '/whisper.html' + url.search
  } else {
    req.url = '/index.html' + url.search
  }
  next()
}

/** May this upgrade request join the relay as `role`? Key from ?key= or the cookie. */
export function mayJoin(keys: Keys, req: IncomingMessage, role: Role): boolean {
  const url = parseRequestUrl(req)
  if (!url) return false
  const key = url.searchParams.get('key') ?? cookieKey(req)
  return roleFor(keys, key) === role
}
