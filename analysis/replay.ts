// Replays recorded accelerometer data through the gesture detector.
//
//   node analysis/replay.ts logs/<relay-log>.jsonl [more logs...]
//   V=1 node analysis/replay.ts ...   # print every detection
//
// Reads relay logs from this app ({k:'imu', s:[[t,x,y,z],...]}, with the acks
// the app actually sent) and imu-probe logs ({k:'imu', pace, step, x, y, z},
// grouped by the probe's step labels).

import { readFileSync } from 'node:fs'
import { GestureDetector } from '../src/gestures.ts'

type Sample = { t: number; x: number; y: number; z: number; label: string }

for (const file of process.argv.slice(2)) {
  const rows = readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l))
  const samples: Sample[] = []
  const sentAcks: string[] = []
  for (const r of rows) {
    if (r.k === 'imu' && Array.isArray(r.s)) {
      for (const [t, x, y, z] of r.s) samples.push({ t, x, y, z, label: 'run' })
    } else if (r.k === 'imu' && r.pace === 100) {
      samples.push({ t: r.t, x: r.x, y: r.y, z: r.z, label: `step ${r.step}` })
    } else if (r.k === 'msg' && r.msg?.type === 'ack' && r.msg.kind !== 'tap') {
      sentAcks.push(`${r.wall.slice(11, 19)} ${r.msg.kind}`)
    }
  }

  const det = new GestureDetector()
  const counts = new Map<string, Record<string, number>>()
  for (const s of samples) {
    const g = det.push(s.t, s.x, s.y, s.z)
    if (!g) continue
    const c = counts.get(s.label) ?? {}
    c[g] = (c[g] ?? 0) + 1
    counts.set(s.label, c)
    if (process.env.V) console.log(`  ${(s.t / 1000).toFixed(1)} s  ${s.label}: ${g}`)
  }

  console.log(`${file.split('/').pop()}: ${samples.length} readings`)
  for (const [label, c] of counts) console.log(`  ${label}: ${JSON.stringify(c)}`)
  if (!counts.size) console.log('  no gestures')
  if (sentAcks.length) console.log(`  app sent during the run: ${sentAcks.length} (${sentAcks.slice(0, 8).join(', ')}${sentAcks.length > 8 ? ', ...' : ''})`)
}
