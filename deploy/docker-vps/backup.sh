#!/usr/bin/env bash
# NIGHTLY POSTGRES BACKUP on the production VPS (api.myassistantapp.tech).
#
# Lives at /opt/myassistant/backup.sh and runs from root's crontab:
#   0 21 * * * /opt/myassistant/backup.sh >> /opt/myassistant/backups/nightly.log 2>&1
# (21:00 UTC = 02:30 IST.)
#
# The dump must gunzip cleanly and end with pg_dump's completion marker
# before anything is rotated, so a run of bad dumps never pushes the good
# ones out. Nightly dumps rotate only among themselves (newest 14); the
# predeploy-* dumps written by deploy.sh are rotated by deploy.sh.
#
# OFF-SERVER COPY: on this disk alone the backups cover a bad deploy or a
# mistaken DELETE, not the loss of the server. When backup.env names a place,
# the night's dump and the uploaded files (./data) also go there, encrypted
# before they leave. Without backup.env nothing is sent, and the log says so.
#
#   /opt/myassistant/backup.env (chmod 600):
#     BACKUP_REMOTE=r2:myassistant-backups      # an rclone remote and folder
#     BACKUP_PASSPHRASE_FILE=/root/backup.pass  # keep a copy OFF the server:
#                                               # without it no copy can be read
#
# Prove that a backup can be read back: restore-check.sh.
#
# Editing this copy does not change the server: copy it to
# /opt/myassistant/backup.sh by hand (deploy/docker-vps/README.md).
set -euo pipefail
cd /opt/myassistant
export COMPOSE_FILE=compose.yml
umask 077
mkdir -p backups && chmod 700 backups

TS=$(date +%Y%m%d-%H%M%S)
OUT="backups/nightly-$TS.sql.gz"
trap 'rm -f "$OUT.partial"' EXIT # a failed dump leaves nothing behind

docker compose exec -T postgres pg_dump -U myassistant myassistant | gzip > "$OUT.partial"
gzip -t "$OUT.partial"
if ! zcat "$OUT.partial" | tail -c 2000 | grep -q "PostgreSQL database dump complete"; then
  echo "$(date -u +%FT%TZ) backup INCOMPLETE; previous backups left untouched" >&2
  exit 1
fi
mv "$OUT.partial" "$OUT"
ls -1t backups/nightly-*.sql.gz | tail -n +15 | xargs -r rm -f --
echo "$(date -u +%FT%TZ) backup done: $(basename "$OUT") ($(ls backups/nightly-*.sql.gz | wc -l) kept)"

# Last, so that a storage problem never costs the backup on this disk.
[ -f backup.env ] && . ./backup.env
if [ -z "${BACKUP_REMOTE:-}" ]; then
  echo "$(date -u +%FT%TZ) WARNING: no off-server copy (backup.env has no BACKUP_REMOTE)"
  exit 0
fi
[ -s "${BACKUP_PASSPHRASE_FILE:-}" ] || { echo "BACKUP_PASSPHRASE_FILE is missing or empty: nothing sent" >&2; exit 1; }
seal() { openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass "file:$BACKUP_PASSPHRASE_FILE"; }
seal < "$OUT" | rclone rcat "$BACKUP_REMOTE/db/$(basename "$OUT").enc"
# Status 1 is "a file changed while it was read" (a recording being saved): fine.
{ tar -cz --warning=no-file-changed data || [ $? -eq 1 ]; } | seal | rclone rcat "$BACKUP_REMOTE/files/data-$TS.tar.gz.enc"
# What arrived is read back and must match, before old copies are let go.
unseal() { openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass "file:$BACKUP_PASSPHRASE_FILE"; }
sum() { sha256sum | cut -d' ' -f1; }
sent=$(rclone cat "$BACKUP_REMOTE/db/$(basename "$OUT").enc" | unseal | sum)
[ "$sent" = "$(sum < "$OUT")" ] || { echo "$(date -u +%FT%TZ) off-server copy does NOT match; old copies kept" >&2; exit 1; }
rclone cat "$BACKUP_REMOTE/files/data-$TS.tar.gz.enc" | unseal | tar -tz >/dev/null ||
  { echo "$(date -u +%FT%TZ) off-server files archive can NOT be read; old copies kept" >&2; exit 1; }
rclone delete --min-age 30d "$BACKUP_REMOTE/db"
rclone delete --min-age 7d "$BACKUP_REMOTE/files"
echo "$(date -u +%FT%TZ) off-server copy done and read back"
