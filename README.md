# Remote Whisper

A second person listens to your G2 microphone live and types to your glasses.
You acknowledge with a tap or a nod, or say "no" with a head shake. They see
when each message reached the glasses and how you answered.

![What the wearer sees](docs/wearer-view.png)

```
G2 mic ──PCM──▶ wearer app (phone) ──WS──▶ relay ──▶ whisperer page (plays audio)
G2 display ◀── wearer app ◀──WS── relay ◀── whisperer types
```

## Parts

| Path | What it is |
|---|---|
| `src/main.ts` | Wearer app (Even Hub plugin). Streams the glasses mic, shows messages, sends acks. |
| `src/gestures.ts` | Nod / shake detector for the accelerometer at P100, from `imu-probe/FINDINGS.md`. |
| `whisper.html`, `src/whisper.ts` | Whisperer page: audio playback, typing, quick prompts, delivery and ack status. |
| `src/protocol.ts` | Message types shared by both sides. |
| `analysis/replay.ts` | Replays recorded accelerometer data (relay logs or `imu-probe` logs) through the gesture detector: `node analysis/replay.ts logs/<file>.jsonl`. |
| `analysis/tune.ts` | Scores detector settings against the labelled runs (`node analysis/tune.ts`), or grid-searches them (`--grid`). |
| `relay/relay.ts` | Dev relay: a WebSocket at `/relay` on the Vite dev server. Logs messages, audio gaps and the raw accelerometer stream to `logs/<start>-<room>.jsonl`. |

Audio is raw 16 kHz s16le mono, 32 KB/s. The G2 sends it in 50 ms chunks
(1600 B, 20 per second), not the 100 ms the docs describe. No speech
recognition, no backend beyond the relay.

## Run it

```bash
npm install
npm run dev
```

- **Simulator:** `npm run simulate`. `?fake` swaps the mic for a warbling
  tone; the simulator has no IMU, so only tap acks work there.
- **Glasses:** `npx evenhub qr --url http://$(ipconfig getifaddr en0):5173/ -e`
  and scan it from Developer Mode in the Even Realities App.
- **Whisperer:** open `http://<mac-ip>:5173/whisper.html` on any device on the
  same network, then **Start listening**.
- **Rooms:** add `?room=<name>` to both URLs. The default is `dev`.

## Sharing with a remote whisperer (Cloudflare tunnel)

`whisper.lophian.dev` is a Cloudflare Tunnel (`g2-remote-whisper`, remotely
managed) that forwards to the dev server on this Mac. Nothing is hosted
remotely: when the Mac or `npm run dev` is off, the page is down.

```bash
brew install cloudflared   # once
npm run dev                # in one terminal
npm run tunnel             # in another; reads the token from .tunnel-token
npm run link               # prints the secret link to send your friend
```

- **Secret link:** requests through the tunnel need the key from
  `.whisper-key`, once in the URL (it becomes a 30-day cookie), else 404.
  Public visitors only get the whisperer page and can only join the relay
  as a whisperer. See `relay/gate.ts`.
- **Revoke all links:** delete `.whisper-key` and restart `npm run dev`.
- **Secrets:** `.tunnel-token` and `.whisper-key` are git-ignored. A new
  tunnel token comes from the Cloudflare dashboard (Zero Trust → Networks →
  Tunnels) or the API.
- The phone keeps using the LAN URL; only the whisperer goes through the
  tunnel.

## On the glasses

| Input | Does |
|---|---|
| Tap (ring or temple) | "got it" |
| Nod | "got it (nod)" |
| Shake | "no" |
| Long press | "need help" (the OS may claim it) |
| Swipe up / down | earlier / later messages |
| Double tap | exit (system confirm dialog) |

The header shows the relay link, whether mic audio is flowing, and how many
people are listening. The latest message dims after 20 s.

## Gesture detection (from hardware run 2)

Real gestures are gentler than the `imu-probe` recordings suggested: nods
were 4–13 deg pitch spikes (not 16–22), shakes swung y only +-0.1–0.2 g. Talking
with natural head movement produced almost no motion. The detector waits for
a movement to settle, then classifies it: y swinging to both sides about as
much as x = shake; short pitch spikes that return to rest with little y = nod.
On the labelled data: nods 9/9, shakes 8/10, double nods 3/3, no false
triggers while talking, one false nod in ~13 min of other recordings. To
retune, record a run (the relay logs raw readings), add its sets to
`analysis/tune.ts`, and run `--grid`.

## Open questions for the first hardware run

1. **Delay:** mouth to whisperer's ears, and whisperer's Enter to glasses. The
   page shows "on glasses in N ms"; audio delay needs a clap test.
2. **Phone locked:** does the mic stream stop like the IMU does (~3 min)? The
   relay logs `audioGap` and the wearer sends "mic paused / resumed".
3. **Gestures:** tuned on one wearer (see above); check on other people.
4. **WebSocket from the Even App WebView:** same-origin, so no whitelist
   entry should be needed. Confirm.

## Consent

This streams other people's voices to a third party. Only use it where
everyone in the conversation knows and agrees; in some places doing otherwise
is illegal.
