// Hosted server: serves the built pages (dist/) behind the secret-link gate
// and runs the relay on the same port. Caddy sits in front for TLS
// (deploy/Caddyfile). Runs with Node's built-in type stripping:
//   node server/serve.ts
//
// Env: WHISPER_KEY, WEARER_KEY (falling back to .whisper-key / .wearer-key),
// PORT (8080), DIST (./dist), LOG_DIR (./logs).

import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, resolve, sep } from 'node:path'
import { attachRelay } from '../relay/relay.ts'
import { badRequest, gateRequest, loadKey, mayJoin, type Keys } from '../relay/gate.ts'
import { parseRequestUrl } from '../relay/url.ts'

const PORT = Number(process.env.PORT ?? 8080)
const DIST = resolve(process.env.DIST ?? 'dist')
const LOG_DIR = resolve(process.env.LOG_DIR ?? 'logs')

const keys: Keys = {
  whisperer: process.env.WHISPER_KEY?.trim() || loadKey('.whisper-key'),
  wearer: process.env.WEARER_KEY?.trim() || loadKey('.wearer-key'),
}
if (keys.whisperer.length < 20 || keys.wearer.length < 20 || keys.whisperer === keys.wearer) {
  throw new Error('WHISPER_KEY and WEARER_KEY must be different and at least 20 characters')
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
}

const server = createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405
    res.end()
    return
  }
  if (req.url === '/healthz') {
    res.end('ok')
    return
  }
  gateRequest(keys, req, res, async () => {
    // The gate has already rejected unparseable URLs, but percent-decoding
    // can still fail (e.g. /assets/%E0%A4%A).
    let path: string
    try {
      path = decodeURIComponent(parseRequestUrl(req)?.pathname ?? '')
    } catch {
      return badRequest(res)
    }
    const file = resolve(join(DIST, path))
    if (!file.startsWith(DIST + sep)) {
      res.statusCode = 404
      res.end('Not found')
      return
    }
    try {
      const body = await readFile(file)
      res.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream')
      if (path.startsWith('/assets/')) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      res.end(req.method === 'HEAD' ? undefined : body)
    } catch {
      res.statusCode = 404
      res.end('Not found')
    }
  })
})

attachRelay(server, LOG_DIR, (req, role) => mayJoin(keys, req, role))
server.listen(PORT, () => console.log(`remote-whisper listening on :${PORT}, logs in ${LOG_DIR}`))
