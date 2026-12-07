#!/usr/bin/env bash
# Copy the hosted relay's session logs into logs/ for the analysis scripts.
set -euo pipefail
cd "$(dirname "$0")/.."
IP="${WHISPER_IP:-$(cat .server-ip 2>/dev/null || true)}"
[ -n "$IP" ] || { echo "Put the Nanode's IP in .server-ip (or set WHISPER_IP)"; exit 1; }
rsync -az -e "ssh -i ${WHISPER_SSH_KEY:-$HOME/.ssh/whisper} -o BatchMode=yes" "root@$IP:/opt/whisper/logs/" logs/
