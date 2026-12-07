#!/usr/bin/env bash
# Build on the Mac, sync to the Nanode and (re)start the stack.
# Usage (repo root): npm run deploy
set -euo pipefail

IP="${WHISPER_IP:-$(cat .server-ip 2>/dev/null || true)}"
[ -n "$IP" ] || { echo "Put the Nanode's IP in .server-ip (or set WHISPER_IP)"; exit 1; }
SSH_KEY="${WHISPER_SSH_KEY:-$HOME/.ssh/whisper}"
REMOTE=/opt/whisper
SSH=(ssh -i "$SSH_KEY" -o BatchMode=yes -o StrictHostKeyChecking=accept-new "root@$IP")

cd "$(dirname "$0")/.."
npm run build
"${SSH[@]}" "mkdir -p $REMOTE"
rsync -az --delete -e "ssh -i $SSH_KEY -o BatchMode=yes" \
  --exclude .env \
  Dockerfile .dockerignore package.json package-lock.json dist relay server deploy \
  "root@$IP:$REMOTE/"
"${SSH[@]}" "bash $REMOTE/deploy/provision.sh"

# Keys come from the Mac's git-ignored key files (created if missing).
node --input-type=module -e "
const { loadKey } = await import('./relay/gate.ts');
console.log('WHISPER_KEY=' + loadKey('.whisper-key'));
console.log('WEARER_KEY=' + loadKey('.wearer-key'));
console.log('DOMAIN=whisper.lophian.dev');
" | "${SSH[@]}" "umask 077 && cat > $REMOTE/deploy/.env"

"${SSH[@]}" "cd $REMOTE/deploy && docker compose up -d --build --remove-orphans && docker compose ps"
