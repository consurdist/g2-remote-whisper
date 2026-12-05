import { defineConfig, type Plugin } from 'vite'
import type { Server } from 'node:http'
import { join } from 'node:path'
import { attachRelay } from './relay/relay.ts'
import { PUBLIC_HOST, gateMiddleware, gateUpgrades, loadKey, shareLink } from './relay/gate.ts'

// Dev-only: the dev server doubles as the relay. The phone loads the wearer
// app from this server, so its WebSocket to /relay is same-origin and needs no
// network whitelist entry. The whisperer page is /whisper.html on the same
// server, on the LAN or through the Cloudflare tunnel at PUBLIC_HOST
// (`npm run tunnel`), where it needs the secret link (see relay/gate.ts).
function relay(): Plugin {
  return {
    name: 'remote-whisper-relay',
    configureServer(server) {
      const key = loadKey(join(process.cwd(), '.whisper-key'))
      server.middlewares.use(gateMiddleware(key))
      const http = server.httpServer as Server | null
      if (http) {
        gateUpgrades(http, key)
        attachRelay(http, join(process.cwd(), 'logs'))
        http.once('listening', () => server.config.logger.info(`  ➜  Whisperer link: ${shareLink(key)}`))
      }
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [relay()],
  server: { host: true, port: 5173, strictPort: true, allowedHosts: [PUBLIC_HOST] },
  build: { target: 'esnext' },
})
