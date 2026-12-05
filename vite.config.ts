import { defineConfig, type Plugin } from 'vite'
import { join } from 'node:path'
import { attachRelay } from './relay/relay.ts'

// Dev-only: the dev server doubles as the relay. The phone loads the wearer
// app from this server, so its WebSocket to /relay is same-origin and needs no
// network whitelist entry. The whisperer page is /whisper.html on the same
// server.
function relay(): Plugin {
  return {
    name: 'remote-whisper-relay',
    configureServer(server) {
      if (server.httpServer) attachRelay(server.httpServer as import('node:http').Server, join(process.cwd(), 'logs'))
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [relay()],
  server: { host: true, port: 5173, strictPort: true },
  build: { target: 'esnext' },
})
