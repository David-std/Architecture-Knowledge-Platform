#!/bin/sh
# One backup of the node: database, original files and approved knowledge, of
# the same moment. With "every-day" it goes on, once a day, and keeps the
# last AKP_BACKUP_KEEP.
set -eu
repository=/var/lib/akp/managed-knowledge

once() (
  set -eu
  name=$(date -u +%Y%m%dT%H%M%SZ)
  work="/backups/.$name.partial"
  mkdir -p "$work"
  owner="backup:$name"
  # Nothing is published meanwhile. The key is the one the API locks with.
  key=$(printf %s "$(realpath "$repository")" | sha256sum | cut -d' ' -f1)
  held=$(psql -Atq -v ON_ERROR_STOP=1 -c "insert into repository_publication_locks(repository_key,owner,expires_at) values('$key','$owner',now()+interval '30 minutes') on conflict(repository_key) do update set owner=excluded.owner,expires_at=excluded.expires_at,updated_at=now() where repository_publication_locks.expires_at<now() returning owner")
  if [ "$held" != "$owner" ]; then
    rm -rf "$work"
    echo "Something is being published; the backup will be tried again." >&2
    exit 1
  fi
  trap 'psql -q -c "delete from repository_publication_locks where owner='"'$owner'"'" || true; rm -rf "$work"' EXIT
  pg_dump -Fc --exclude-table-data=repository_publication_locks -f "$work/postgres.dump"
  if git -c safe.directory='*' -C "$repository" rev-parse HEAD >/dev/null 2>&1; then
    git -c safe.directory='*' -C "$repository" bundle create -q "$work/managed-knowledge.bundle" --all
  fi
  tar -cf "$work/minio-data.tar" -C /minio .
  sums=$(cd "$work" && sha256sum -- *)
  printf '%s\n' "$sums" > "$work/SHA256SUMS"
  mv "$work" "/backups/$name"
  echo "Backup $name: $(du -sh "/backups/$name" | cut -f1)"
)

forget() {
  ls -1d /backups/[0-9]*Z 2>/dev/null | sort -r | tail -n +"$((${AKP_BACKUP_KEEP:-14} + 1))" |
    while read -r old; do rm -rf "$old"; done
}

if [ "${1:-}" != every-day ]; then
  once
  forget
  exit
fi
while :; do
  # As a command of its own: a shell does not stop at a failure inside a
  # function called by "if", and half a backup would pass for a good one.
  if sh "$0"; then
    sleep 86400
  else
    echo "The backup did not finish; trying again in 15 minutes." >&2
    sleep 900
  fi
done
