// Nod / shake detection from the G2 accelerometer at P100 (10 Hz).
//
// Axes are x forward, y left, z up, in g (imu-probe/FINDINGS.md). The rest
// pose has pitch ~3-5 deg and y ~-0.06 g, and changes each time the glasses
// go on, so everything is measured against a rest pose that is learned while
// the head is still.
//
// What gestures look like (imu-probe run 17-18-38, remote-whisper run 2):
// - Nod: a short pitch spike (x goes negative) of 5-22 deg that lasts 2-4
//   readings and comes back to rest. y barely moves.
// - Shake: y swings to both sides at ~2-2.5 Hz, +-0.1-0.5 g, with x swinging
//   the opposite way, so pitch jumps too. A pitch spike alone can't tell them
//   apart; sideways swing to both sides can.
//
// So the detector waits for a movement to settle, then classifies the whole
// movement. Holding a new pose (looking down at the phone) is neither,
// because its pitch excursion lasts too long and doesn't come back.

export type Gesture = 'nod' | 'shake'

export type GestureOptions = {
  /** Deviation from rest (g, any axis) that starts a movement. */
  startG: number
  /** Deviation (from rest, or reading to reading while moving) below which
   * the head counts as still. */
  quietG: number
  /** Still this long = movement over. */
  quietMs: number
  /** Longer movements are ignored and the rest pose re-learned. */
  maxMoveMs: number
  /** A rest pose with less z than this isn't an upright head: not worn. */
  wornMinZ: number
  /** Pitch away from rest that counts as a nod spike. */
  nodDeg: number
  /** A single spike longer than this is a pose change. */
  nodMaxSpikeMs: number
  /** Readings a spike must stay past nodDeg (filters one-reading jitter). */
  nodMinSpikeReadings: number
  /** More sideways motion than this is not a nod. */
  nodMaxY: number
  /** A nod ends this close to rest; a pose change doesn't. */
  nodEndDeg: number
  /** y swing (g) needed on each side for a shake. */
  shakeY: number
  /** Sides visited, alternating: 3 = left-right-left. */
  shakeSides: number
  /** A shake's y range is at least this fraction of its x range. */
  shakeMinRatio: number
  /** A nod's y range is at most this fraction of its x range. */
  nodMaxRatio: number
  baselineAlpha: number
  /** Still this long before the rest pose is trusted. */
  settleMs: number
  cooldownMs: number
}

// Tuned with analysis/tune.ts (grid search) on remote-whisper run 2 and the
// imu-probe recordings. Result: run 2 nods 9/9, shakes 8/10, double nods 3/3,
// imu-probe nods and shakes 2/2 each, talking 0, and one false nod (a 4 deg
// jiggle) in ~13 min of other recordings. nodDeg 5 removes that false nod but
// misses 2 of the 9 nods; we chose sensitivity.
export const DEFAULT_GESTURE_OPTIONS: GestureOptions = {
  startG: 0.05,
  quietG: 0.03,
  quietMs: 300,
  maxMoveMs: 3000,
  wornMinZ: 0.8,
  nodDeg: 4,
  nodMaxSpikeMs: 650,
  nodMinSpikeReadings: 1,
  nodMaxY: 0.06,
  nodEndDeg: 4,
  shakeY: 0.04,
  shakeSides: 3,
  shakeMinRatio: 0.6,
  nodMaxRatio: 0.4,
  baselineAlpha: 0.05,
  settleMs: 500,
  cooldownMs: 800,
}

type Rec = { t: number; dx: number; dy: number; dz: number; dp: number }

export class GestureDetector {
  private o: GestureOptions
  private base: { x: number; y: number; z: number; p: number } | null = null
  private move: Rec[] | null = null
  private restSince = 0
  private coolUntil = 0

  constructor(options: Partial<GestureOptions> = {}) {
    this.o = { ...DEFAULT_GESTURE_OPTIONS, ...options }
  }

  /** Feed one reading; returns a gesture when a movement completes. */
  push(t: number, x: number, y: number, z: number): Gesture | null {
    const o = this.o
    const p = pitch(x, z)
    if (!this.base) {
      this.base = { x, y, z, p }
      return null
    }
    const b = this.base
    const r: Rec = { t, dx: x - b.x, dy: y - b.y, dz: z - b.z, dp: p - b.p }
    const dev = Math.max(Math.abs(r.dx), Math.abs(r.dy), Math.abs(r.dz))

    if (!this.move) {
      // Lying on a table or tilted far over: not worn, so no gestures. Keep
      // following the pose so the rest pose is right once they go back on.
      if (b.z < o.wornMinZ) {
        this.base = { x, y, z, p }
        this.restSince = 0
        return null
      }
      if (dev < o.quietG) {
        // Rest pose drifts with every put-on and posture change.
        if (!this.restSince) this.restSince = t
        b.x += o.baselineAlpha * r.dx
        b.y += o.baselineAlpha * r.dy
        b.z += o.baselineAlpha * r.dz
        b.p += o.baselineAlpha * r.dp
        return null
      }
      const settled = this.restSince && t - this.restSince >= o.settleMs
      if (!settled) {
        // Still moving into a pose: follow it rather than measure from it.
        this.base = { x, y, z, p }
        this.restSince = 0
        return null
      }
      if (dev >= o.startG && t >= this.coolUntil) {
        this.move = [r]
      }
      return null
    }

    this.move.push(r)
    // A movement is over once readings stop changing for quietMs, wherever
    // the head ends up: it often settles a little away from the old rest
    // pose. "Stop changing" = every axis stays within quietG over the window,
    // so a slow drift doesn't count as still.
    const win = this.move.filter(q => q.t >= t - o.quietMs)
    if (t - this.move[0].t >= o.quietMs && win.length >= 3 && spread(win) < o.quietG) {
      const g = classify(this.move.slice(0, this.move.length - win.length + 1), o, z)
      this.move = null
      if (g) this.coolUntil = t + o.cooldownMs
      // The head is still here: this is the new rest pose.
      this.base = { x, y, z, p }
      this.restSince = win[0].t
      return g
    }
    if (t - this.move[0].t > o.maxMoveMs) {
      // Too long for a gesture (walking, looking around). Re-learn the rest
      // pose from wherever the head ends up.
      this.move = null
      this.base = { x, y, z, p }
      this.restSince = 0
    }
    return null
  }
}

/** Largest max-min range over the three axes. */
function spread(rs: Rec[]): number {
  let worst = 0
  for (const k of ['dx', 'dy', 'dz'] as const) {
    let lo = Infinity
    let hi = -Infinity
    for (const r of rs) {
      lo = Math.min(lo, r[k])
      hi = Math.max(hi, r[k])
    }
    worst = Math.max(worst, hi - lo)
  }
  return worst
}

function pitch(x: number, z: number): number {
  return (Math.atan2(-x, z) * 180) / Math.PI
}

function classify(m: Rec[], o: GestureOptions, endZ: number): Gesture | null {
  // Ended up not upright (taken off, turned over): not a gesture.
  if (endZ < o.wornMinZ) return null

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const r of m) {
    minX = Math.min(minX, r.dx)
    maxX = Math.max(maxX, r.dx)
    minY = Math.min(minY, r.dy)
    maxY = Math.max(maxY, r.dy)
  }
  const xRange = maxX - minX
  const yRange = maxY - minY

  // Shake: y goes past +-shakeY on alternating sides, and swings about as
  // much as x does. (A vigorous nod wobbles y a little too, but x dominates.)
  let sides = 0
  let last = 0
  for (const r of m) {
    const s = r.dy > o.shakeY ? 1 : r.dy < -o.shakeY ? -1 : 0
    if (s && s !== last) {
      sides += 1
      last = s
    }
  }
  if (sides >= o.shakeSides && yRange >= o.shakeMinRatio * xRange) return 'shake'
  if (Math.max(Math.abs(minY), Math.abs(maxY)) > o.nodMaxY && yRange > o.nodMaxRatio * xRange) return null

  // Nod: one or more short pitch spikes away from rest that end back at rest.
  // Both directions count, so a chin-up nod works too.
  let spikes = 0
  let spikeStart: number | null = null
  let spikeLen = 0
  for (const r of m) {
    if (Math.abs(r.dp) >= o.nodDeg) {
      if (spikeStart === null) spikeStart = r.t
      spikeLen += 1
      if (r.t - spikeStart > o.nodMaxSpikeMs) return null // held pose, not a nod
    } else if (spikeStart !== null) {
      if (spikeLen >= o.nodMinSpikeReadings) spikes += 1
      spikeStart = null
      spikeLen = 0
    }
  }
  if (Math.abs(m[m.length - 1].dp) > o.nodEndDeg) return null
  return spikes > 0 ? 'nod' : null
}
