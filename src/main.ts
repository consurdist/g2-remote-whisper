// Wearer app: streams the glasses mic to the relay and shows whatever the
// whisperer types. Tap or nod acknowledges the current message, shake says
// "no", ring swipes page through earlier messages.

import {
  waitForEvenAppBridge,
  TextContainerProperty,
  CreateStartUpPageContainer,
  RebuildPageContainer,
  TextContainerUpgrade,
  OsEventTypeList,
  AudioInputSource,
  ImuReportPace,
  type EvenAppBridge,
} from '@evenrealities/even_hub_sdk'
import { GestureDetector } from './gestures'
import { relayUrl, SAMPLE_RATE, type AckKind, type FromWearer, type ToWearer } from './protocol'

const params = new URLSearchParams(location.search)
const FAKE = params.has('fake') // simulator: synthetic mic, no IMU
const ROOM = params.get('room') ?? 'dev'

const DIM_AFTER_MS = 20_000 // a message this old is shown dimmed
const FEEDBACK_MS = 2500 // how long the footer shows "sent: ..."
const PING_MS = 5000
const GAP_MS = 1500 // no mic / IMU data for this long counts as paused
const HISTORY = 20

const FOOTER = 'tap/nod: ok   shake: no   swipe: earlier'
const ACK_LABEL: Record<AckKind, string> = { tap: 'got it', nod: 'got it (nod)', shake: 'no (shake)', hold: 'need help' }

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
type Msg = { id: string; text: string; at: number }
const state = {
  link: false,
  rtt: null as number | null,
  whisperers: 0,
  mic: false,
  imu: false,
  lastAudio: 0,
  lastImu: 0,
  audioFrames: 0,
  history: [] as Msg[],
  view: -1, // index into history; -1 = nothing yet
  feedback: '',
  feedbackUntil: 0,
  errors: [] as string[],
}

const bridge: EvenAppBridge = await waitForEvenAppBridge()

// ---------------------------------------------------------------------------
// Glasses page: header, message (captures input), footer.
// ---------------------------------------------------------------------------
type Box = { id: number; name: string; x: number; y: number; w: number; h: number }
const BOX = {
  hdr: { id: 1, name: 'hdr', x: 0, y: 0, w: 576, h: 36 },
  msg: { id: 2, name: 'msg', x: 0, y: 40, w: 576, h: 204 },
  foot: { id: 3, name: 'foot', x: 0, y: 248, w: 576, h: 40 },
} satisfies Record<string, Box>

type Shown = { content: string; color: number }
const shown = new Map<number, Shown>()

function textBox(b: Box, content: string, capture = false): TextContainerProperty {
  shown.set(b.id, { content, color: 4 })
  return new TextContainerProperty({
    xPosition: b.x,
    yPosition: b.y,
    width: b.w,
    height: b.h,
    borderWidth: b === BOX.msg ? 1 : 0,
    borderColor: 6,
    borderRadius: 6,
    paddingLength: b === BOX.msg ? 10 : 4,
    containerID: b.id,
    containerName: b.name,
    content,
    isEventCapture: capture ? 1 : 0,
  })
}

function pageTexts(): TextContainerProperty[] {
  return [
    textBox(BOX.hdr, header()),
    textBox(BOX.msg, `Waiting for your whisperer...\n\nRoom: ${ROOM}`, true),
    textBox(BOX.foot, FOOTER),
  ]
}

// The startup page can only be created once per app session. A dev reload
// (Vite HMR) runs this again while the page still exists, so creation fails;
// rebuild the existing page instead, or the mic and text updates stay dead.
const created = await bridge.createStartUpPageContainer(
  new CreateStartUpPageContainer({ containerTotalNum: 3, textObject: pageTexts() }),
)
if (created !== 0) {
  const rebuilt = await bridge.rebuildPageContainer(
    new RebuildPageContainer({ containerTotalNum: 3, textObject: pageTexts() }),
  )
  if (!rebuilt) note(`page create failed (${created}) and rebuild failed`)
}

// Text upgrades go out one at a time; a newer value replaces a queued one.
// `done` callbacks run once that exact content has been accepted.
const pending = new Map<number, Shown & { done?: () => void }>()
let flushing = false
function setText(b: Box, content: string, color = 4, done?: () => void): void {
  const cur = shown.get(b.id)
  if (cur && cur.content === content && cur.color === color) {
    pending.delete(b.id)
    done?.()
    return
  }
  pending.set(b.id, { content, color, done })
  void flush()
}
async function flush(): Promise<void> {
  if (flushing) return
  flushing = true
  try {
    while (pending.size) {
      const [id, next] = pending.entries().next().value as [number, Shown & { done?: () => void }]
      pending.delete(id)
      const b = Object.values(BOX).find(x => x.id === id)!
      const ok = await bridge.textContainerUpgrade(
        new TextContainerUpgrade({ containerID: b.id, containerName: b.name, content: next.content, textColor: next.color }),
      )
      if (!ok) note(`text upgrade failed (${b.name})`)
      shown.set(id, { content: next.content, color: next.color })
      next.done?.()
    }
  } finally {
    flushing = false
  }
}

// ---------------------------------------------------------------------------
// Relay connection
// ---------------------------------------------------------------------------
let ws: WebSocket | null = null
let retryMs = 1000

function connect(): void {
  if (ws && ws.readyState <= WebSocket.OPEN) return
  const sock = new WebSocket(relayUrl('wearer', ROOM))
  sock.binaryType = 'arraybuffer'
  ws = sock
  sock.onopen = () => {
    retryMs = 1000
    state.link = true
    sendStatus()
    render()
  }
  sock.onclose = () => {
    if (ws === sock) ws = null
    state.link = false
    state.whisperers = 0
    state.rtt = null
    render()
    setTimeout(connect, retryMs)
    retryMs = Math.min(retryMs * 2, 10_000)
  }
  sock.onerror = () => sock.close()
  sock.onmessage = ev => {
    if (typeof ev.data !== 'string') return
    const msg = JSON.parse(ev.data) as ToWearer
    if (msg.type === 'say') onSay(msg.id, msg.text)
    else if (msg.type === 'presence') {
      // A whisperer who just joined missed earlier status messages.
      if (msg.whisperers > state.whisperers) sendStatus()
      state.whisperers = msg.whisperers
    }
    else if (msg.type === 'pong') state.rtt = Math.round(performance.now() - msg.t)
    render()
  }
}

function send(msg: FromWearer): void {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg))
}

function sendStatus(noteText?: string): void {
  send({ type: 'status', mic: state.mic, imu: state.imu, fake: FAKE, note: noteText })
}

setInterval(() => send({ type: 'ping', t: performance.now() }), PING_MS)

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------
function onSay(id: string, text: string): void {
  state.history.push({ id, text, at: Date.now() })
  if (state.history.length > HISTORY) state.history.shift()
  state.view = state.history.length - 1
  showCurrent(() => send({ type: 'shown', id }))
}

function showCurrent(done?: () => void): void {
  applyMsg(done)
  render()
}

// The latest message is bright until it goes stale; older ones are dimmed.
function applyMsg(done?: () => void): void {
  const m = state.history[state.view]
  if (!m) return
  const fresh = Date.now() - m.at <= DIM_AFTER_MS
  const latest = state.view === state.history.length - 1
  setText(BOX.msg, m.text, latest && fresh ? 4 : 2, done)
}

function ack(kind: AckKind): void {
  const m = state.history[state.view]
  send({ type: 'ack', id: m?.id ?? null, kind })
  state.feedback = `> sent: ${ACK_LABEL[kind]}`
  state.feedbackUntil = Date.now() + FEEDBACK_MS
  render()
}

function browse(delta: number): void {
  if (!state.history.length) return
  state.view = Math.max(0, Math.min(state.history.length - 1, state.view + delta))
  showCurrent()
}

// ---------------------------------------------------------------------------
// Mic + IMU
// ---------------------------------------------------------------------------
let fakeMic: ReturnType<typeof setInterval> | undefined
let fakePhase = 0

async function startMic(): Promise<void> {
  if (FAKE) {
    clearInterval(fakeMic)
    fakeMic = setInterval(() => onAudio(fakePcm()), 100)
    state.mic = true
  } else {
    try {
      state.mic = await bridge.audioControl(true, AudioInputSource.Glasses)
      if (!state.mic) note('audioControl returned false')
    } catch (err) {
      state.mic = false
      note(`audioControl threw: ${err}`)
    }
  }
  sendStatus()
}

async function stopMic(): Promise<void> {
  clearInterval(fakeMic)
  state.mic = false
  if (!FAKE) await bridge.audioControl(false).catch(() => false)
}

// A warbling tone, so the whisperer page has something to play in the simulator.
function fakePcm(): Uint8Array {
  const n = SAMPLE_RATE / 10
  const out = new Int16Array(n)
  for (let i = 0; i < n; i++) {
    fakePhase += (2 * Math.PI * (330 + 110 * Math.sin(Date.now() / 700))) / SAMPLE_RATE
    out[i] = Math.round(4000 * Math.sin(fakePhase))
  }
  return new Uint8Array(out.buffer)
}

function onAudio(pcm: Uint8Array): void {
  state.lastAudio = Date.now()
  state.audioFrames += 1
  if (ws?.readyState === WebSocket.OPEN) ws.send(pcm) // live audio: drop when offline
}

const gestures = new GestureDetector()

// Raw readings go to the relay log once a second, so a hardware run can be
// replayed against the gesture detector afterwards.
let imuBatch: [number, number, number, number][] = []
setInterval(() => {
  if (!imuBatch.length) return
  send({ type: 'imu', s: imuBatch })
  imuBatch = []
}, 1000)

async function startImu(): Promise<void> {
  if (FAKE) return // simulator 0.9.5 rejects imuControl
  try {
    state.imu = await bridge.imuControl(true, ImuReportPace.P100)
  } catch (err) {
    state.imu = false
    note(`imuControl threw: ${err}`)
  }
  sendStatus()
}

async function stopImu(): Promise<void> {
  state.imu = false
  if (!FAKE) await bridge.imuControl(false).catch(() => false)
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------
function eventTypeOf(envelope?: { eventType?: OsEventTypeList }): OsEventTypeList | null {
  if (!envelope) return null
  return envelope.eventType ?? OsEventTypeList.CLICK_EVENT
}

bridge.onEvenHubEvent(event => {
  if (event.audioEvent) {
    onAudio(event.audioEvent.audioPcm)
    return
  }
  const sys = event.sysEvent
  if (sys?.imuData) {
    state.lastImu = Date.now()
    const t = performance.now()
    const [x, y, z] = [Number(sys.imuData.x), Number(sys.imuData.y), Number(sys.imuData.z)]
    imuBatch.push([Math.round(t), x, y, z])
    const g = gestures.push(t, x, y, z)
    if (g === 'nod') ack('nod')
    else if (g === 'shake') ack('shake')
    return
  }

  const type = eventTypeOf(sys) ?? eventTypeOf(event.textEvent)
  switch (type) {
    case OsEventTypeList.CLICK_EVENT:
      ack('tap')
      break
    case OsEventTypeList.LONG_PRESS_EVENT:
      ack('hold')
      break
    case OsEventTypeList.SCROLL_TOP_EVENT:
      browse(-1)
      break
    case OsEventTypeList.SCROLL_BOTTOM_EVENT:
      browse(+1)
      break
    case OsEventTypeList.DOUBLE_CLICK_EVENT:
      // Opens the system confirm dialog only; teardown waits for SYSTEM_EXIT.
      void bridge.shutDownPageContainer(1)
      break
    case OsEventTypeList.FOREGROUND_ENTER_EVENT:
      // Also fires when the context menu closes: everything here is idempotent.
      connect()
      void startMic()
      void startImu()
      break
    case OsEventTypeList.SYSTEM_EXIT_EVENT:
    case OsEventTypeList.ABNORMAL_EXIT_EVENT:
      void stopMic()
      void stopImu()
      ws?.close()
      break
  }
})

// ---------------------------------------------------------------------------
// Rendering (glasses header/footer + phone page)
// ---------------------------------------------------------------------------
function dot(on: boolean): string {
  return on ? '●' : '○'
}

function header(): string {
  const now = Date.now()
  const micLive = state.mic && now - state.lastAudio < GAP_MS
  const parts = [
    `${dot(state.link)} link`,
    `${dot(micLive)} mic`,
    state.whisperers ? `${state.whisperers} listening` : 'nobody listening',
  ]
  if (state.history.length > 1) parts.push(`${state.view + 1}/${state.history.length}`)
  return parts.join('    ')
}

let lastMicLive = false
function render(): void {
  const now = Date.now()
  setText(BOX.hdr, header())
  setText(BOX.foot, now < state.feedbackUntil ? state.feedback : FOOTER)

  applyMsg() // re-dims the message once it goes stale

  // Tell the whisperer when the mic stream stalls or resumes (e.g. phone lock).
  const micLive = state.mic && now - state.lastAudio < GAP_MS
  if (micLive !== lastMicLive) {
    lastMicLive = micLive
    sendStatus(micLive ? 'mic resumed' : 'mic paused')
  }
  renderPhone()
}

const app = document.getElementById('app')!
function renderPhone(): void {
  const n = Date.now()
  const age = (t: number) => (t ? `${((n - t) / 1000).toFixed(1)} s ago` : 'never')
  app.innerHTML = `
    <h1>Remote Whisper</h1>
    <div class="mono">room       ${esc(ROOM)}${FAKE ? '  (fake mic)' : ''}
relay      ${state.link ? 'connected' : 'offline'}${state.rtt !== null ? `  rtt ${state.rtt} ms` : ''}
listening  ${state.whisperers}
mic        ${state.mic ? 'on' : 'off'}  frames ${state.audioFrames}  last ${age(state.lastAudio)}
imu        ${state.imu ? 'on' : 'off'}  last ${age(state.lastImu)}</div>
    <h2>Messages</h2>
    <div>${state.history.slice().reverse().map(m => `<p>${esc(m.text)}</p>`).join('') || '<p class="dim">none yet</p>'}</div>
    ${state.errors.length ? `<h2>Errors</h2><div class="mono small">${state.errors.map(esc).join('\n')}</div>` : ''}
  `
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
}

function note(text: string): void {
  console.warn('[remote-whisper]', text)
  state.errors.push(`${new Date().toLocaleTimeString()} ${text}`)
  if (state.errors.length > 10) state.errors.shift()
}

setInterval(render, 1000)

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------
connect()
await startMic()
await startImu()
render()
