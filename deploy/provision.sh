#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 24.04 Nanode. Run on the server as root
# (deploy.sh does this for you on the first deploy).
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
if ! command -v docker >/dev/null; then
  apt-get update -q
  apt-get install -yq docker.io docker-compose-v2 unattended-upgrades
  systemctl enable --now docker
fi
# A 1 GB Nanode has no swap; give it some headroom for image builds.
if [ ! -f /swapfile ]; then
  fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
mkdir -p /opt/whisper/logs
chown 1000:1000 /opt/whisper/logs
