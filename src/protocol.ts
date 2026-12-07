// Messages between the wearer app, the relay and the whisperer page.
//
// Audio goes wearer -> whisperers as binary WebSocket frames: raw PCM,
// 16 kHz, signed 16-bit little-endian, mono. The G2 sends 50 ms chunks
// (1600 bytes, 20 per second); the docs say 100 ms.
// Everything else is JSON text frames. The relay forwards wearer messages to
// whisperers and whisperer messages to wearers, except ping (answered by the
// relay itself) and imu (only written to the relay log).

export type Role = 'wearer' | 'whisperer'

/** How the wearer acknowledged a message. */
export type AckKind = 'tap' | 'nod' | 'shake' | 'hold'

export type Presence = { type: 'presence'; wearers: number; whisperers: number }
export type Ping = { type: 'ping'; t: number }
export type Pong = { type: 'pong'; t: number }

/** Whisperer -> wearer. */
export type Say = { type: 'say'; id: string; text: string }

/** Wearer -> whisperers. */
export type Shown = { type: 'shown'; id: string }
export type Ack = { type: 'ack'; id: string | null; kind: AckKind }
export type Status = { type: 'status'; mic: boolean; imu: boolean; fake: boolean; note?: string }
/** Raw accelerometer readings for the relay log only: [ms since app start, x, y, z]. */
export type Imu = { type: 'imu'; s: [number, number, number, number][] }

export type FromWhisperer = Say | Ping
export type FromWearer = Shown | Ack | Status | Imu | Ping
export type ToWearer = Say | Presence | Pong
export type ToWhisperer = Shown | Ack | Status | Presence | Pong

export const SAMPLE_RATE = 16000

/**
 * The relay socket on this page's own server. A `key` in the page URL (the
 * wearer's link on the hosted server) is passed on; the whisperer's key
 * travels as a cookie instead. See relay/gate.ts.
 */
export function relayUrl(role: Role, room: string): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const key = new URLSearchParams(location.search).get('key')
  const keyParam = key ? `&key=${encodeURIComponent(key)}` : ''
  return `${proto}//${location.host}/relay?role=${role}&room=${encodeURIComponent(room)}${keyParam}`
}
