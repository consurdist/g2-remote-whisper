// Secret-link gate for requests that arrive through the Cloudflare tunnel.
//
// The wearer's phone talks to the dev server over the LAN and is never gated.
// Anything coming in through the tunnel (public hostname, or the
// Cf-Connecting-Ip header cloudflared adds) must carry the key: once in the
// URL (?key=...), which sets a cookie and redirects to the clean URL, then
// via that cookie. Without it the server answers 404, so the page and the
// relay (live mic audio) stay invisible. Public visitors land on the
// whisperer page and may only join the relay as a whisperer.
//
// The key lives in .whisper-key (git-ignored). Delete it and restart the dev
// server to revoke every link handed out so far.

import type { IncomingMessage, ServerResponse, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes, timingSafeEqual } from 'node:crypto'

export const PUBLIC_HOST = 'whisper.lophian.dev'
const COOKIE = 'rw_key'
const COOKIE_MAX_AGE_S = 30 * 24 * 3600

export function loadKey(file: string): string {
  if (existsSync(file)) {
    const key = readFileSync(file, 'utf8').trim()
    if (key.length >= 20) return key
  }
  const key = randomBytes(24).toString('base64url')
  writeFileSync(file, key + '\n', { mode: 0o600 })
  return key
}

export function shareLink(key: string): string {
  return `https://${PUBLIC_HOST}/?key=${key}`
}

function isPublic(req: IncomingMessage): boolean {
  const host = (req.headers.host ?? '').split(':')[0].toLowerCase()
  return host === PUBLIC_HOST || req.headers['cf-connecting-ip'] !== undefined
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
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

/** Connect middleware for HTTP requests. Install before everything else. */
export function gateMiddleware(key: string) {
  return (req: IncomingMessage, res: ServerResponse, next: () => void): void => {
    if (!isPublic(req)) return next()
    res.setHeader('X-Robots-Tag', 'noindex, nofollow')
    const url = new URL(req.url ?? '/', 'http://x')
    const given = url.searchParams.get('key')
    if (given !== null) {
      if (!same(given, key)) return notFound(res)
      // Swap the key in the URL for a cookie, and drop it from the address bar.
      url.searchParams.delete('key')
      res.statusCode = 302
      res.setHeader('Set-Cookie', `${COOKIE}=${key}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE_S}`)
      res.setHeader('Location', url.pathname + url.search)
      res.setHeader('Cache-Control', 'no-store')
      res.end()
      return
    }
    const cookie = cookieKey(req)
    if (!cookie || !same(cookie, key)) return notFound(res)
    // Public visitors are whisperers: the root is the whisperer page.
    if (url.pathname === '/' || url.pathname === '/index.html') req.url = '/whisper.html' + url.search
    next()
  }
}

/**
 * Rejects public WebSocket upgrades (relay and Vite's HMR socket) without the
 * cookie, and public attempts to join the relay as the wearer. Registered
 * ahead of every other upgrade listener.
 */
export function gateUpgrades(server: Server, key: string): void {
  server.prependListener('upgrade', (req: IncomingMessage, socket: Duplex) => {
    if (!isPublic(req)) return
    const cookie = cookieKey(req)
    const url = new URL(req.url ?? '/', 'http://x')
    const wearer = url.pathname === '/relay' && url.searchParams.get('role') !== 'whisperer'
    if (!cookie || !same(cookie, key) || wearer) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      socket.destroy()
    }
  })
}
