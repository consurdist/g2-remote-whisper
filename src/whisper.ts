// Whisperer page: plays the wearer's mic and sends text to their glasses.

import { relayUrl, SAMPLE_RATE, type AckKind, type FromWhisperer, type Status, type ToWhisperer } from './protocol'

const ROOM = new URLSearchParams(location.search).get('room') ?? 'dev'
const CANNED = ['Slow down', 'Good, keep going', 'Ask them a question', 'Pause. Breathe.', 'Wrap it up', 'Say less', 'Smile']

/** Playback starts this far behind live, to absorb network jitter. */
const JITTER_S = 0.15
/** If the queued audio grows beyond this, skip ahead to stay live. */
const MAX_LAG_S = 0.6

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

type Sent = {
  id: string
  text: string
  at: number
  shownMs?: number
  acks: { kind: AckKind; ms: number }[]
}

const state = {
  link: false,
  rtt: null as number | null,
  wearers: 0,
  whisperers: 0,
  wearer: null as Status | null,
  wearerNote: '',
  bytes: 0,
  /** Share of real-time audio that arrived in the last second (1 = all of it). */
  liveLastSec: 0,
  lastFrame: 0,
  gaps: 0,
  skips: 0,
  sent: [] as Sent[],
}

// ---------------------------------------------------------------------------
// Relay
// ---------------------------------------------------------------------------
let ws: WebSocket | null = null
let retryMs = 1000

function connect(): void {
  const sock = new WebSocket(relayUrl('whisperer', ROOM))
  sock.binaryType = 'arraybuffer'
  ws = sock
  sock.onopen = () => {
    retryMs = 1000
    state.link = true
    render()
  }
  sock.onclose = () => {
    state.link = false
    state.wearers = 0
    render()
    setTimeout(connect, retryMs)
    retryMs = Math.min(retryMs * 2, 10_000)
  }
  sock.onerror = () => sock.close()
  sock.onmessage = ev => {
    if (ev.data instanceof ArrayBuffer) {
      onAudio(ev.data)
      return
    }
    onMessage(JSON.parse(ev.data) as ToWhisperer)
  }
}

function send(msg: FromWhisperer): boolean {
  if (ws?.readyState !== WebSocket.OPEN) return false
  ws.send(JSON.stringify(msg))
  return true
}

setInterval(() => send({ type: 'ping', t: performance.now() }), 5000)

function onMessage(msg: ToWhisperer): void {
  switch (msg.type) {
    case 'presence':
      state.wearers = msg.wearers
      state.whisperers = msg.whisperers
      break
    case 'pong':
      state.rtt = Math.round(performance.now() - msg.t)
      break
    case 'status':
      state.wearer = msg
      if (msg.note) state.wearerNote = `${msg.note} at ${new Date().toLocaleTimeString()}`
      break
    case 'shown': {
      const s = state.sent.find(x => x.id === msg.id)
      if (s && s.shownMs === undefined) s.shownMs = Date.now() - s.at
      break
    }
    case 'ack': {
      const s = (msg.id && state.sent.find(x => x.id === msg.id)) || state.sent[0]
      if (s) s.acks.push({ kind: msg.kind, ms: Date.now() - s.at })
      showReaction(msg.kind) // shown even when no message is pending
      break
    }
  }
  render()
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------
function say(text: string): void {
  text = text.trim()
  if (!text) return
  // Not crypto.randomUUID: it only exists in secure contexts, and this page
  // is usually opened over plain http on the LAN.
  const id = Math.random().toString(36).slice(2, 10)
  if (!send({ type: 'say', id, text })) {
    alert('Not connected to the relay.')
    return
  }
  state.sent.unshift({ id, text, at: Date.now(), acks: [] })
  if (state.sent.length > 50) state.sent.pop()
  render()
}

const textEl = $<HTMLTextAreaElement>('text')
textEl.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    say(textEl.value)
    textEl.value = ''
    updateCount()
  }
})
textEl.addEventListener('input', updateCount)
function updateCount(): void {
  $('count').textContent = `${textEl.value.length} / 400`
}
$('send').addEventListener('click', () => {
  say(textEl.value)
  textEl.value = ''
  updateCount()
  textEl.focus()
})

// Quick prompts: the built-in ones, then the whisperer's own macros, saved
// from the compose box and kept in this browser's localStorage.
const MACROS_KEY = 'rw_macros'
const MAX_MACROS = 30

function loadMacros(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(MACROS_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}
let macros = loadMacros()

function saveMacros(): void {
  localStorage.setItem(MACROS_KEY, JSON.stringify(macros))
}

/** Built-in prompts and macros, in button order (Option+1…9 follow it). */
function prompts(): string[] {
  return [...CANNED, ...macros]
}

const cannedEl = $('canned')
function renderPrompts(): void {
  cannedEl.replaceChildren()
  prompts().forEach((text, i) => {
    const isMacro = i >= CANNED.length
    const b = document.createElement('button')
    b.title = text
    const label = document.createElement('span')
    label.className = 'label'
    label.textContent = text
    b.appendChild(label)
    if (i < 9) {
      const kbd = document.createElement('kbd')
      kbd.textContent = `⌥${i + 1}`
      b.appendChild(kbd)
    }
    b.addEventListener('click', () => say(text))
    if (isMacro) {
      b.classList.add('macro')
      const del = document.createElement('span')
      del.className = 'del'
      del.textContent = '×'
      del.title = 'Remove this button'
      del.setAttribute('role', 'button')
      del.addEventListener('click', e => {
        e.stopPropagation()
        macros = macros.filter(m => m !== text)
        saveMacros()
        renderPrompts()
      })
      b.appendChild(del)
    }
    cannedEl.appendChild(b)
  })
}
renderPrompts()

$('save').addEventListener('click', () => {
  const text = textEl.value.trim()
  const note = $('count')
  if (!text) {
    textEl.focus()
    return
  }
  if (prompts().includes(text)) {
    note.textContent = 'Already a button'
  } else {
    macros.push(text)
    if (macros.length > MAX_MACROS) macros.shift()
    saveMacros()
    renderPrompts()
    note.textContent = 'Saved as a button'
  }
  setTimeout(updateCount, 1500)
  textEl.focus()
})

document.addEventListener('keydown', e => {
  const m = /^Digit([1-9])$/.exec(e.code)
  if (e.altKey && m) {
    const text = prompts()[Number(m[1]) - 1]
    if (text) {
      e.preventDefault()
      say(text)
    }
  }
})

// ---------------------------------------------------------------------------
// Audio playback: each 100 ms PCM chunk becomes a scheduled buffer.
// ---------------------------------------------------------------------------
let ctx: AudioContext | null = null
let gain: GainNode | null = null
let playAt = 0
let level = 0

let listening = false

$('listen').addEventListener('click', async () => {
  // A context created inside a click usually starts out running, so track
  // the user's choice rather than reading ctx.state.
  listening = !listening
  if (!ctx) {
    ctx = new AudioContext()
    gain = ctx.createGain()
    gain.connect(ctx.destination)
  }
  if (listening) {
    playAt = 0
    await ctx.resume()
  } else {
    await ctx.suspend()
  }
  render()
})

function onAudio(buf: ArrayBuffer): void {
  const now = Date.now()
  if (state.lastFrame && now - state.lastFrame > 500) state.gaps += 1
  state.lastFrame = now
  state.bytes += buf.byteLength

  const pcm = new Int16Array(buf, 0, buf.byteLength >> 1)
  const f32 = new Float32Array(pcm.length)
  let sum = 0
  for (let i = 0; i < pcm.length; i++) {
    f32[i] = pcm[i] / 32768
    sum += f32[i] * f32[i]
  }
  level = Math.min(1, Math.sqrt(sum / Math.max(1, pcm.length)) * 4)

  if (!listening || !ctx || !gain || ctx.state !== 'running' || !pcm.length) return
  const ab = ctx.createBuffer(1, f32.length, SAMPLE_RATE)
  ab.copyToChannel(f32, 0)
  const src = ctx.createBufferSource()
  src.buffer = ab
  src.connect(gain)
  const t = ctx.currentTime
  if (playAt < t) playAt = t + JITTER_S // underrun: restart behind live
  else if (playAt - t > MAX_LAG_S) {
    playAt = t + JITTER_S // too far behind: drop the backlog
    state.skips += 1
  }
  src.start(playAt)
  playAt += ab.duration
}

// ---------------------------------------------------------------------------
// Reaction pane: every ack the wearer sends, animated on a little head.
// ---------------------------------------------------------------------------
const REACTION: Record<AckKind, { label: string; mood: 'yes' | 'no' | 'help'; icon: string; mouth: string }> = {
  nod: { label: 'Nod: yes', mood: 'yes', icon: '✓', mouth: 'M40 63 q10 6 20 0' },
  tap: { label: 'Tap: got it', mood: 'yes', icon: '✓', mouth: 'M40 63 q10 6 20 0' },
  shake: { label: 'Shake: no', mood: 'no', icon: '✗', mouth: 'M40 67 q10 -6 20 0' },
  hold: { label: 'Needs help', mood: 'help', icon: '?', mouth: 'M41 65 h18' },
}
/** After this long the latest reaction is shown as stale (grey). */
const REACTION_STALE_MS = 10_000
const reactions: { kind: AckKind; at: number }[] = []

function showReaction(kind: AckKind): void {
  reactions.unshift({ kind, at: Date.now() })
  if (reactions.length > 8) reactions.pop()
  const pane = $('reaction')
  const head = pane.querySelector<SVGGElement>('.head')!
  // Restart the animations even when the same reaction repeats.
  pane.classList.remove('flash')
  head.classList.remove('nod', 'shake', 'tap', 'hold')
  void pane.getBoundingClientRect()
  pane.classList.add('flash')
  head.classList.add(kind)
  renderReaction()
}

function renderReaction(): void {
  const last = reactions[0]
  if (!last) return
  const r = REACTION[last.kind]
  const age = Date.now() - last.at
  const pane = $('reaction')
  pane.classList.remove('yes', 'no', 'help', 'stale')
  pane.classList.add(age > REACTION_STALE_MS ? 'stale' : r.mood)
  $('mouth').setAttribute('d', r.mouth)
  $('r-kind').textContent = r.label
  $('r-ago').textContent = age < 2000 ? 'just now' : `${Math.round(age / 1000)} s ago`
  $('r-history').innerHTML = reactions
    .map(x => `<span class="${REACTION[x.kind].mood}" title="${REACTION[x.kind].label}">${REACTION[x.kind].icon}</span>`)
    .join('')
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
// The glasses send 50 ms chunks (the docs say 100 ms), so count bytes, not
// chunks: 16 kHz x 2 bytes = 32000 bytes per second of audio.
let bytesAtLastSec = 0
setInterval(() => {
  state.liveLastSec = (state.bytes - bytesAtLastSec) / (SAMPLE_RATE * 2)
  bytesAtLastSec = state.bytes
  render()
}, 1000)

function render(): void {
  renderReaction()
  $('room').textContent = ROOM
  const conn = $('conn')
  conn.textContent = state.link ? (state.wearers ? 'wearer connected' : 'waiting for wearer') : 'offline'
  conn.className = state.link ? (state.wearers ? 'ok' : 'warn') : 'bad'

  const w = state.wearer
  const audioAge = state.lastFrame ? (Date.now() - state.lastFrame) / 1000 : null
  const cells: [string, string, string?][] = [
    ['Relay RTT', state.rtt === null ? '–' : `${state.rtt} ms`],
    ['Wearer mic', w ? (w.mic ? 'on' : 'off') + (w.fake ? ' (fake)' : '') : '–', w?.mic ? 'ok' : 'warn'],
    ['Wearer IMU', w ? (w.imu ? 'on' : 'off') : '–', w?.imu ? 'ok' : 'dim'],
    ['Audio', `${Math.round(state.liveLastSec * 100)}% live`, state.liveLastSec >= 0.9 ? 'ok' : state.liveLastSec ? 'warn' : 'bad'],
    ['Last audio', audioAge === null ? 'never' : `${audioAge.toFixed(1)} s ago`],
    ['Gaps / skips', `${state.gaps} / ${state.skips}`],
    ['Wearer note', state.wearerNote || '–'],
  ]
  $('stats').innerHTML = cells
    .map(([k, v, cls]) => `<div><b>${k}</b><span class="${cls ?? ''}">${esc(v)}</span></div>`)
    .join('')

  const playing = listening && ctx?.state === 'running'
  $('listen').textContent = playing ? 'Mute' : 'Start listening'
  ;($('level') as HTMLMeterElement).value = level
  $('buffer').textContent = playing && ctx ? `buffer ${Math.max(0, Math.round((playAt - ctx.currentTime) * 1000))} ms` : ''

  $('log').innerHTML = state.sent
    .map(s => {
      const last = s.acks[s.acks.length - 1]
      const cls = last ? (last.kind === 'shake' ? 'no' : 'acked') : s.shownMs !== undefined ? 'shown' : ''
      const bits = [new Date(s.at).toLocaleTimeString()]
      bits.push(s.shownMs !== undefined ? `on glasses in ${s.shownMs} ms` : 'not shown yet')
      for (const a of s.acks) bits.push(`${ackLabel(a.kind)} after ${(a.ms / 1000).toFixed(1)} s`)
      return `<li class="${cls}"><div>${esc(s.text)}</div><div class="meta">${bits.join(' · ')}</div></li>`
    })
    .join('')
}

function ackLabel(kind: AckKind): string {
  return { tap: '✓ tap', nod: '✓ nod', shake: '✗ shake', hold: '? needs help' }[kind]
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
}

// Surface script errors on the page: a silent failure here means messages
// that never leave the page.
function showError(text: string): void {
  let el = document.getElementById('error')
  if (!el) {
    el = document.createElement('div')
    el.id = 'error'
    el.className = 'panel bad'
    document.querySelector('main')!.prepend(el)
  }
  el.textContent = `Error: ${text}`
}
window.addEventListener('error', e => showError(e.message))
window.addEventListener('unhandledrejection', e => showError(String(e.reason)))

connect()
render()
