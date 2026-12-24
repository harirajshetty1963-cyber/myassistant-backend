#!/usr/bin/env bash
# CAN THE BACKUP BE READ BACK? Restores a dump into a throwaway Postgres of
# its own and counts what is in it. The live database is never touched.
#
#   ./restore-check.sh [dump.sql.gz | dump.sql.gz.enc]
#
# Without a name: the newest nightly dump. An .enc file (a copy fetched from
# the off-server storage) needs BACKUP_PASSPHRASE_FILE. Run it monthly and
# after any change to backup.sh. A backup nobody has restored is a hope.
set -euo pipefail
FILE=${1:-$(ls -1t /opt/myassistant/backups/nightly-*.sql.gz | head -1)}
[ -s "$FILE" ] || { echo "no such dump: $FILE" >&2; exit 1; }
BOX=restore-check-$$
# -v: the copy of everyone's data goes with the container.
trap 'docker rm -fv "$BOX" >/dev/null 2>&1 || true' EXIT

docker run -d --name "$BOX" --memory 512m -e POSTGRES_USER=myassistant \
  -e POSTGRES_HOST_AUTH_METHOD=trust postgres:16-alpine >/dev/null
# Over TCP: the image's first, temporary server listens on its socket only.
for _ in $(seq 1 60); do
  docker exec "$BOX" pg_isready -q -h 127.0.0.1 -U myassistant && break
  sleep 1
done

read_dump() {
  case "$FILE" in
    *.enc) openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass "file:${BACKUP_PASSPHRASE_FILE:?needed for an .enc file}" -in "$FILE" ;;
    *) cat "$FILE" ;;
  esac
}
db() { docker exec -i "$BOX" psql -h 127.0.0.1 -U myassistant -d myassistant -v ON_ERROR_STOP=1 "$@"; }
read_dump | gunzip | db -q >/dev/null

tables=$(db -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'" | tr -d '\r')
users=$(db -tAc "SELECT count(*) FROM users" | tr -d '\r')
[ "$tables" -gt 20 ] || { echo "RESTORE FAILED: only $tables tables" >&2; exit 1; }
[ "$users" -gt 0 ] || { echo "RESTORE FAILED: no users in the dump" >&2; exit 1; }
echo "restore ok: $(basename "$FILE"), $tables tables, $users users"
