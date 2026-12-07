import { defineConfig, type Plugin } from 'vite'
import type { Server } from 'node:http'
import { join } from 'node:path'
import { attachRelay } from './relay/relay.ts'

// Dev-only: the dev server doubles as the relay, open to the LAN with no
// keys. The phone loads the wearer app from this server, so its WebSocket to
// /relay is same-origin and needs no network whitelist entry. The whisperer
// page is /whisper.html. The hosted version (gated) is server/serve.ts.
function relay(): Plugin {
  return {
    name: 'remote-whisper-relay',
    configureServer(server) {
      const http = server.httpServer as Server | null
      if (http) attachRelay(http, join(process.cwd(), 'logs'))
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [relay()],
  server: { host: true, port: 5173, strictPort: true },
  build: {
    target: 'esnext',
    rollupOptions: { input: { main: 'index.html', whisper: 'whisper.html' } },
  },
})
