import { WebSocket } from 'ws'
const s = new WebSocket('ws://localhost:8099/relay?room=dev&role=wearer&key=' + process.argv[2])
s.on('message', d => { const m = JSON.parse(d); if (m.type === 'say') { console.log('SAY:', m.text); s.send(JSON.stringify({ type: 'shown', id: m.id })) } })
setTimeout(() => process.exit(0), 40000)
