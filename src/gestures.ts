// Nod / shake detection from the G2 accelerometer at P100 (10 Hz).
//
// Axes are x forward, y left, z up, in g (imu-probe/FINDINGS.md). Tuned on the
// labelled nods and shakes in imu-probe run 2026-12-05T17-18-38:
// - A nod is a quick pitch spike of 12-22 deg above rest that lasts only 2-3
//   readings, with y barely moving.
// - A shake swings y to both sides (+-0.2-0.5 g) at ~2 Hz. x swings with it,
//   so pitch jumps +-20-30 deg too: a pitch spike alone can't tell them apart.
//
// So the detector waits for a movement to finish, then classifies the whole
// thing: sideways swing to both sides = shake; otherwise short pitch spikes
// that return = nod. Holding a new pose (looking down at the phone) is
// neither, because its pitch excursion lasts too long.

export type Gesture = 'nod' | 'shake'

const START_G = 0.12 // deviation from rest that starts a movement
const WORN_MIN_Z = 0.8 // rest pose with less z than this isn't an upright head
const QUIET_G = 0.08 // ...and below which it counts as settled
const QUIET_MS = 350 // settled this long = movement over
const MAX_MOVE_MS = 3000 // longer movements are ignored

const NOD_DEG = 12 // pitch spike above rest (real nods peak at 16-22)
const NOD_MAX_SPIKE_MS = 650 // a single spike longer than this is a pose change
const NOD_MAX_Y = 0.2 // more sideways motion than this is not a nod
const NOD_END_DEG = 6 // a nod ends back at rest; a pose change doesn't

const SHAKE_Y = 0.15 // y swing needed on each side
const SHAKE_SIDES = 3 // left-right-left (side changes + 1)

const BASELINE_ALPHA = 0.05
const SETTLE_MS = 500 // still this long before the rest pose is trusted
const COOLDOWN_MS = 800

type Rec = { t: number; dx: number; dy: number; dz: number; dp: number }

export class GestureDetector {
  private base: { x: number; y: number; z: number; p: number } | null = null
  private move: Rec[] | null = null
  private quietSince = 0
  private restSince = 0
  private coolUntil = 0

  /** Feed one reading; returns a gesture when a movement completes. */
  push(t: number, x: number, y: number, z: number): Gesture | null {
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
      if (b.z < WORN_MIN_Z) {
        this.base = { x, y, z, p }
        this.restSince = 0
        return null
      }
      if (dev < QUIET_G) {
        // Rest pose drifts with every put-on and posture change.
        if (!this.restSince) this.restSince = t
        b.x += BASELINE_ALPHA * r.dx
        b.y += BASELINE_ALPHA * r.dy
        b.z += BASELINE_ALPHA * r.dz
        b.p += BASELINE_ALPHA * r.dp
        return null
      }
      const settled = this.restSince && t - this.restSince >= SETTLE_MS
      if (!settled) {
        // Still moving into a pose: follow it rather than measure from it.
        this.base = { x, y, z, p }
        this.restSince = 0
        return null
      }
      if (dev >= START_G && t >= this.coolUntil) {
        this.move = [r]
        this.quietSince = 0
      }
      return null
    }

    this.move.push(r)
    if (dev < QUIET_G) {
      if (!this.quietSince) this.quietSince = t
    } else {
      this.quietSince = 0
    }
    const dur = t - this.move[0].t
    if (this.quietSince && t - this.quietSince >= QUIET_MS) {
      const g = classify(this.move)
      this.move = null
      if (g) this.coolUntil = t + COOLDOWN_MS
      return g
    }
    if (dur > MAX_MOVE_MS) {
      // Too long for a gesture (walking, looking around). Re-learn the rest
      // pose from wherever the head ends up.
      this.move = null
      this.base = { x, y, z, p }
      this.restSince = 0
    }
    return null
  }
}

function pitch(x: number, z: number): number {
  return (Math.atan2(-x, z) * 180) / Math.PI
}

function classify(m: Rec[]): Gesture | null {
  // Shake: y goes past +-SHAKE_Y on alternating sides.
  let sides = 0
  let last = 0
  let maxY = 0
  for (const r of m) {
    maxY = Math.max(maxY, Math.abs(r.dy))
    const s = r.dy > SHAKE_Y ? 1 : r.dy < -SHAKE_Y ? -1 : 0
    if (s && s !== last) {
      sides += 1
      last = s
    }
  }
  if (sides >= SHAKE_SIDES) return 'shake'
  if (maxY > NOD_MAX_Y) return null

  // Nod: one or more short pitch spikes away from rest. Pitch is measured
  // both ways so a chin-up nod counts too.
  let spikes = 0
  let spikeStart: number | null = null
  for (const r of m) {
    if (Math.abs(r.dp) >= NOD_DEG) {
      if (spikeStart === null) spikeStart = r.t
      if (r.t - spikeStart > NOD_MAX_SPIKE_MS) return null // held pose, not a nod
    } else if (spikeStart !== null) {
      spikes += 1
      spikeStart = null
    }
  }
  if (Math.abs(m[m.length - 1].dp) > NOD_END_DEG) return null
  return spikes > 0 ? 'nod' : null
}
