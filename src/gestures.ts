// Nod / shake detection from the G2 accelerometer at P100 (10 Hz).
//
// From imu-probe/FINDINGS.md: axes are x forward, y left, z up, in g.
// - A nod is a pitch dip of 20-35 deg and back, mostly on x and z.
// - A shake is a ~2 Hz swing of about +-0.5 g on x and y, with z nearly flat.
// The resting pitch shifts every time the glasses go on, so the baseline is
// tracked continuously while the head is still. Thresholds are first guesses
// from one wearer: tune them on hardware.

export type Gesture = 'nod' | 'shake'

const NOD_DEG = 18 // pitch away from baseline that arms a nod
const NOD_RETURN_DEG = 8 // ...and back within this of the baseline
const NOD_MAX_MS = 1500
const SHAKE_G = 0.3 // y swing that counts as one side of a shake
const SHAKE_FLIPS = 3 // side changes needed
const SHAKE_WINDOW_MS = 1200
const COOLDOWN_MS = 1500
const BASELINE_ALPHA = 0.05

export class GestureDetector {
  private pitchBase: number | null = null
  private yBase = 0
  private nodStart: number | null = null
  private flips: { t: number; side: number }[] = []
  private coolUntil = 0

  /** Feed one reading; returns a gesture when one completes. */
  push(t: number, x: number, y: number, z: number): Gesture | null {
    const pitch = (Math.atan2(-x, z) * 180) / Math.PI
    if (this.pitchBase === null) {
      this.pitchBase = pitch
      this.yBase = y
      return null
    }
    const dev = pitch - this.pitchBase
    const dy = y - this.yBase

    // Baseline follows slow posture changes while the head is roughly still.
    if (Math.abs(dev) < 5 && Math.abs(dy) < 0.1) {
      this.pitchBase += BASELINE_ALPHA * dev
      this.yBase += BASELINE_ALPHA * dy
    }
    if (t < this.coolUntil) return null

    // Shake: the y swing changes side several times within a short window.
    const side = dy > SHAKE_G ? 1 : dy < -SHAKE_G ? -1 : 0
    if (side !== 0) {
      const last = this.flips[this.flips.length - 1]
      if (!last || last.side !== side) this.flips.push({ t, side })
    }
    this.flips = this.flips.filter(f => t - f.t <= SHAKE_WINDOW_MS)
    if (this.flips.length >= SHAKE_FLIPS) return this.fire(t, 'shake')

    // Nod: pitch leaves the baseline by a lot and comes back, without a
    // sideways swing (a shake also moves x, which reads as pitch).
    if (this.nodStart === null) {
      if (Math.abs(dev) >= NOD_DEG && Math.abs(dy) < SHAKE_G) this.nodStart = t
    } else if (t - this.nodStart > NOD_MAX_MS) {
      this.nodStart = null
    } else if (Math.abs(dev) <= NOD_RETURN_DEG) {
      return this.fire(t, 'nod')
    }
    return null
  }

  private fire(t: number, g: Gesture): Gesture {
    this.coolUntil = t + COOLDOWN_MS
    this.nodStart = null
    this.flips = []
    return g
  }
}
