#!/usr/bin/env bash
# Prepares the updater for this installation: its folder, its read-only key and its settings.
# It changes nothing that is running. See "Updates" in deploy/README.md.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
home=$PWD
generated=$home/deploy/generated
env=$generated/.env
[[ -f $env ]] || { echo "Run ./setup.sh first."; exit 1; }
umask 077
mkdir -p "$generated/updater" "$generated/backups"
[[ -f $generated/updater/deploy_key ]] || ssh-keygen -q -t ed25519 -N '' -C iaut-updater -f "$generated/updater/deploy_key"

put() { grep -q "^$1=" "$env" || printf '%s=%s\n' "$1" "$2" >> "$env"; }
repo=$(git remote get-url origin)
put IAUT_HOME "$home"
put IAUT_UPDATER_USER "$(id -u):$(stat -c %g /var/run/docker.sock)"
put IAUT_UPDATE_REPO "$(sed -E 's#^https://github.com/(.+)$#git@github.com:\1#' <<< "$repo")"
put IAUT_TIMEZONE "$(cat /etc/timezone 2>/dev/null || echo UTC)"

cat <<TEXT
Ready. Two steps are left:
1. If the repository is private, add this key to it under Settings -> Deploy keys.
   Leave "Allow write access" off:
   $(cat "$generated/updater/deploy_key.pub")
2. Add the updater to compose.override.yaml as deploy/README.md shows, then run:
   deploy/generated/compose.sh build updater
   deploy/generated/compose.sh up -d updater
   deploy/generated/compose.sh up -d --no-deps --wait iaut
TEXT
