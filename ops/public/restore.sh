#!/bin/sh
# Puts a backup back in an empty node. Stop api, worker, web and mcp first:
#
#   sh ops/public/node.sh restore 20260101T030000Z
set -eu
from="/backups/${1:?say which backup}"
repository=/var/lib/akp/managed-knowledge
(cd "$from" && sha256sum -c --quiet SHA256SUMS)
if [ -n "$(psql -Atqc "select 1 from pg_tables where schemaname='public' limit 1")" ] &&
  [ "${2:-}" != replace ]; then
  echo "This node holds data. Add 'replace' to lose it and put the backup in its place." >&2
  exit 1
fi
psql -q -v ON_ERROR_STOP=1 -c "drop schema public cascade; create schema public"
pg_restore --no-owner --exit-on-error -d "$PGDATABASE" "$from/postgres.dump"
find /minio -mindepth 1 -delete
tar -xf "$from/minio-data.tar" -C /minio
if [ -f "$from/managed-knowledge.bundle" ]; then
  owner=$(stat -c %u:%g "$repository")
  find "$repository" -mindepth 1 -delete
  git clone -q "$from/managed-knowledge.bundle" /tmp/restored
  git -C /tmp/restored remote remove origin
  cp -a /tmp/restored/. "$repository/"
  rm -rf /tmp/restored
  chown -R "$owner" "$repository"
fi
echo "Restored. Start the node, and rebuild the search indexes of each base: akp base rebuild."
