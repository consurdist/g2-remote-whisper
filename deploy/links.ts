// Prints the secret links for the hosted server, creating missing key files.
// Usage: npm run link [-- <room>]
import { loadKey, shareLink } from '../relay/gate.ts'

const room = process.argv[2]
const wearer = shareLink(loadKey('.wearer-key'), room)
console.log(`Whisperer (send to your coach): ${shareLink(loadKey('.whisper-key'), room)}`)
console.log(`Wearer (keep private):           ${wearer}`)
console.log(`Wearer QR:  npx evenhub qr --url '${wearer}' -e`)
