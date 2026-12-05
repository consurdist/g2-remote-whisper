// Scores gesture-detector settings against labelled recordings.
//
//   node analysis/tune.ts            # score the defaults, per set
//   node analysis/tune.ts --grid     # search a grid, print the best settings
//
// Labelled data:
// - remote-whisper run 2 (logs/2026-12-05T18-31-43-157Z-dev.jsonl): sets
//   marked with ring long presses. Times are seconds from the first reading.
// - imu-probe run 17-18-38: step 6 = nods, step 7 = shakes.
// - Every other imu-probe recording at P100: nothing should fire.

import { readFileSync, existsSync } from 'node:fs'
import { GestureDetector, DEFAULT_GESTURE_OPTIONS, type GestureOptions } from '../src/gestures.ts'

type Sample = { t: number; x: number; y: number; z: number; label: string }
type Expect = { nod: number; shake: number } // target counts; 0 = must not fire

const PROBE = '../imu-probe/logs'
const RUN2 = 'logs/2026-12-05T18-31-43-157Z-dev.jsonl'

// Run 2 sets, from the ring markers and the motion timeline.
const RUN2_SETS: { label: string; from: number; to: number; expect: Expect | null }[] = [
  { label: 'run2 warm-up', from: 0, to: 73, expect: null }, // unscored
  { label: 'run2 A nods', from: 73, to: 106, expect: { nod: 9, shake: 0 } },
  { label: 'run2 B shakes', from: 113, to: 146, expect: { nod: 0, shake: 10 } },
  { label: 'run2 C talking', from: 146, to: 187, expect: { nod: 0, shake: 0 } },
  { label: 'run2 D double nods', from: 187, to: 217, expect: { nod: 3, shake: 0 } },
]

function loadRun2(): Sample[] {
  const out: Sample[] = []
  for (const line of readFileSync(RUN2, 'utf8').trim().split('\n')) {
    const r = JSON.parse(line)
    if (r.k !== 'imu') continue
    for (const [t, x, y, z] of r.s) out.push({ t, x, y, z, label: '' })
  }
  out.sort((a, b) => a.t - b.t)
  const t0 = out[0].t
  for (const s of out) {
    const sec = (s.t - t0) / 1000
    s.label = RUN2_SETS.find(set => sec >= set.from && sec < set.to)?.label ?? 'run2 after'
  }
  return out
}

function loadProbe(file: string, labelled: boolean): Sample[] {
  const name = file.slice(11, 19)
  return readFileSync(`${PROBE}/${file}`, 'utf8')
    .trim()
    .split('\n')
    .map(l => JSON.parse(l))
    .filter(r => r.k === 'imu' && r.pace === 100)
    .map(r => ({
      t: r.t,
      x: r.x,
      y: r.y,
      z: r.z,
      label: labelled && r.step === 6 ? 'probe nods' : labelled && r.step === 7 ? 'probe shakes' : `probe ${name} other`,
    }))
}

const datasets: Sample[][] = [loadRun2()]
for (const f of ['2026-12-05T17-18-38-637Z.jsonl']) datasets.push(loadProbe(f, true))
for (const f of [
  '2026-12-05T17-07-26-934Z.jsonl',
  '2026-12-05T17-12-22-007Z.jsonl',
  '2026-12-05T17-29-53-372Z.jsonl', // its nod/shake steps contain no motion
  '2026-12-05T17-36-04-967Z.jsonl',
]) {
  if (existsSync(`${PROBE}/${f}`)) datasets.push(loadProbe(f, false))
}

const EXPECT: Record<string, Expect | null> = {
  'probe nods': { nod: 2, shake: 0 },
  'probe shakes': { nod: 0, shake: 2 },
}
for (const s of RUN2_SETS) EXPECT[s.label] = s.expect
function expectFor(label: string): Expect | null {
  if (label in EXPECT) return EXPECT[label]
  return { nod: 0, shake: 0 } // everything else is a negative
}

type Counts = Map<string, { nod: number; shake: number }>

function run(opts: Partial<GestureOptions>): Counts {
  const counts: Counts = new Map()
  for (const data of datasets) {
    const det = new GestureDetector(opts)
    for (const s of data) {
      const g = det.push(s.t, s.x, s.y, s.z)
      if (!counts.has(s.label)) counts.set(s.label, { nod: 0, shake: 0 })
      if (g) counts.get(s.label)![g] += 1
    }
  }
  return counts
}

// Hits count up to the target; anything of the wrong kind, or more than the
// target, is a false positive and costs more than a miss.
function score(counts: Counts): { hits: number; misses: number; fp: number } {
  let hits = 0
  let misses = 0
  let fp = 0
  for (const [label, c] of counts) {
    const e = expectFor(label)
    if (!e) continue
    for (const k of ['nod', 'shake'] as const) {
      hits += Math.min(c[k], e[k])
      misses += Math.max(0, e[k] - c[k])
      fp += Math.max(0, c[k] - e[k]) * (e[k] ? 0.5 : 1) // extra nods in a nod set cost less
    }
  }
  return { hits, misses, fp }
}

function report(opts: Partial<GestureOptions>): void {
  const counts = run(opts)
  for (const [label, c] of counts) {
    const e = expectFor(label)
    const want = e ? `want nod ${e.nod} shake ${e.shake}` : 'unscored'
    console.log(`  ${label.padEnd(26)} nod ${String(c.nod).padStart(2)}  shake ${String(c.shake).padStart(2)}   (${want})`)
  }
  const s = score(counts)
  console.log(`  hits ${s.hits}  misses ${s.misses}  false positives ${s.fp}`)
}

if (!process.argv.includes('--grid')) {
  console.log('defaults:', JSON.stringify(DEFAULT_GESTURE_OPTIONS))
  report({})
} else {
  const grid = {
    startG: [0.05, 0.06],
    quietG: [0.03, 0.04],
    quietMs: [300, 400],
    nodDeg: [3, 4, 5],
    nodMinSpikeReadings: [1, 2],
    nodMaxY: [0.06, 0.08],
    shakeY: [0.04, 0.05, 0.06],
    shakeSides: [2, 3],
    shakeMinRatio: [0.4, 0.6, 0.8],
    nodMaxRatio: [0.4, 0.5],
  }
  const keys = Object.keys(grid) as (keyof typeof grid)[]
  const results: { opts: Partial<GestureOptions>; hits: number; misses: number; fp: number }[] = []
  const walk = (i: number, opts: Partial<GestureOptions>) => {
    if (i === keys.length) {
      results.push({ opts: { ...opts }, ...score(run(opts)) })
      return
    }
    for (const v of grid[keys[i]]) walk(i + 1, { ...opts, [keys[i]]: v })
  }
  walk(0, {})
  // Fewest false positives first (2 misses = 1 false positive), then most hits.
  results.sort((a, b) => a.fp * 2 + a.misses - (b.fp * 2 + b.misses) || b.hits - a.hits)
  console.log(`${results.length} settings tried. Best:`)
  for (const r of results.slice(0, 10)) console.log(`  hits ${r.hits} misses ${r.misses} fp ${r.fp}  ${JSON.stringify(r.opts)}`)
  console.log('\nbest, per set:')
  report(results[0].opts)
}
