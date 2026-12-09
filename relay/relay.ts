// Relay: a WebSocket endpoint at /relay, on the Vite dev server (LAN) or the
// hosted server (server/serve.ts).
//
// Peers join a room as `wearer` or `whisperer`. Binary frames (audio) and
// JSON text frames from the wearer go to every whisperer in the room; text
// frames from a whisperer go to every wearer. The relay answers pings itself
// and tells everyone in the room when the head count changes.
//
// Every control message, join, leave and a once-a-second audio summary is
// appended to logs/<start>-<room>.jsonl, so lock and latency tests can be
// reconstructed afterwards.

import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { WebSocketServer, WebSocket, type RawData } from 'ws'
import { parseRequestUrl } from './url.ts'

type Role = 'wearer' | 'whisperer'
type Peer = { ws: WebSocket; role: Role }

/** Gaps between audio frames longer than this are logged on their own. */
const AUDIO_GAP_MS = 500

/** Larger messages close the sender's socket (code 1009). */
const MAX_MESSAGE_BYTES = 64 * 1024

type Log = (rec: Record<string, unknown>) => void

// No constructor parameter properties: server/serve.ts runs this file with
// Node's type stripping, which doesn't support them.
class Room {
  peers = new Set<Peer>()
  private audio = { frames: 0, bytes: 0, maxGap: 0, last: 0 }
  private timer: ReturnType<typeof setInterval> | undefined
  private log: Log

  constructor(log: Log) {
    this.log = log
  }

  add(peer: Peer): void {
    this.peers.add(peer)
    if (!this.timer) this.timer = setInterval(() => this.flushAudio(), 1000)
    this.log({ k: 'join', role: peer.role })
    this.presence()
  }

  remove(peer: Peer): void {
    this.peers.delete(peer)
    this.log({ k: 'leave', role: peer.role })
    this.presence()
    if (!this.peers.size) {
      this.flushAudio()
      clearInterval(this.timer)
      this.timer = undefined
    }
  }

  message(from: Peer, data: RawData, isBinary: boolean): void {
    if (isBinary) {
      if (from.role !== 'wearer') return
      this.countAudio(byteLength(data))
      this.send('whisperer', data, true)
      return
    }
    const text = data.toString()
    let msg: { type?: string; t?: number }
    try {
      msg = JSON.parse(text)
    } catch {
      return
    }
    if (msg.type === 'ping') {
      from.ws.send(JSON.stringify({ type: 'pong', t: msg.t }))
      return
    }
    if (msg.type === 'imu') {
      this.log({ k: 'imu', s: (msg as { s?: unknown }).s })
      return
    }
    this.log({ k: 'msg', from: from.role, msg })
    this.send(from.role === 'wearer' ? 'whisperer' : 'wearer', text, false)
  }

  private send(to: Role, data: RawData | string, binary: boolean): void {
    for (const p of this.peers) {
      if (p.role === to && p.ws.readyState === WebSocket.OPEN) p.ws.send(data, { binary })
    }
  }

  private presence(): void {
    let wearers = 0
    let whisperers = 0
    for (const p of this.peers) p.role === 'wearer' ? wearers++ : whisperers++
    const text = JSON.stringify({ type: 'presence', wearers, whisperers })
    for (const p of this.peers) if (p.ws.readyState === WebSocket.OPEN) p.ws.send(text)
  }

  private countAudio(bytes: number): void {
    const now = Date.now()
    const a = this.audio
    if (a.last) {
      const gap = now - a.last
      a.maxGap = Math.max(a.maxGap, gap)
      if (gap > AUDIO_GAP_MS) this.log({ k: 'audioGap', ms: gap })
    }
    a.last = now
    a.frames += 1
    a.bytes += bytes
  }

  private flushAudio(): void {
    const a = this.audio
    if (!a.frames) return
    this.log({ k: 'audio', frames: a.frames, bytes: a.bytes, maxGap: a.maxGap })
    a.frames = 0
    a.bytes = 0
    a.maxGap = 0
  }
}

function byteLength(data: RawData): number {
  if (Array.isArray(data)) return data.reduce((n, b) => n + b.length, 0)
  return data instanceof ArrayBuffer ? data.byteLength : data.length
}

/**
 * Serves the relay on `server`. `authorize`, if given, decides who may join
 * in which role; refused upgrades get a 404.
 */
export function attachRelay(
  server: Server,
  logDir: string,
  authorize?: (req: IncomingMessage, role: Role) => boolean,
): void {
  mkdirSync(logDir, { recursive: true })
  const started = new Date().toISOString().replace(/[:.]/g, '-')
  const t0 = Date.now()
  const rooms = new Map<string, Room>()
  // Real frames are small: 1600 B of audio, at most ~2 KB of JSON (a second
  // of IMU readings). The ws default allows 100 MiB per message.
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES })

  function roomFor(name: string): Room {
    let room = rooms.get(name)
    if (!room) {
      const file = join(logDir, `${started}-${name}.jsonl`)
      room = new Room(rec => {
        appendFileSync(file, JSON.stringify({ t: Date.now() - t0, wall: new Date().toISOString(), ...rec }) + '\n')
      })
      rooms.set(name, room)
    }
    return room
  }

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = parseRequestUrl(req)
    if (!url) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    if (url.pathname !== '/relay') return // leave Vite's HMR socket alone
    const role = url.searchParams.get('role')
    if ((role !== 'wearer' && role !== 'whisperer') || (authorize && !authorize(req, role))) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    const roomName = (url.searchParams.get('room') ?? 'dev').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'dev'
    wss.handleUpgrade(req, socket, head, ws => {
      const room = roomFor(roomName)
      const peer: Peer = { ws, role }
      room.add(peer)
      ws.on('message', (data, isBinary) => room.message(peer, data, isBinary))
      ws.on('close', () => room.remove(peer))
      ws.on('error', () => ws.close())
    })
  })
}
