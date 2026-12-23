#!/bin/sh
# The public node from any folder: start, stop, status, logs, backup, restore,
# password and update.
set -eu
cd "$(dirname "$0")/../.."
compose() {
  docker compose --env-file .env.public -f docker-compose.yml \
    -f docker-compose.team-node.yml -f ops/public/docker-compose.yml "$@"
}
action=${1:-status}
[ $# -gt 0 ] && shift
case "$action" in
  start) compose up -d --build ;;
  stop) compose stop ;;
  status) compose ps ;;
  logs) compose logs --tail 100 "$@" ;;
  compose) compose "$@" ;;
  backup) compose exec backup sh /usr/local/bin/backup.sh ;;
  restore)
    compose stop api worker web mcp
    compose exec backup sh /usr/local/bin/restore.sh "$@"
    compose up -d
    ;;
  password)
    # Asked for on screen, never written in the command.
    compose exec api node_modules/.bin/tsx apps/cli/src/operator/main.ts \
      --allow-remote-database user set-password --email "${1:?say the e-mail}"
    ;;
  update)
    compose exec backup sh /usr/local/bin/backup.sh
    git pull --ff-only
    sed -i "s/^AKP_BUILD_COMMIT_SHA=.*/AKP_BUILD_COMMIT_SHA=$(git rev-parse HEAD)/" .env.public
    compose up -d --build
    ;;
  *)
    echo "start | stop | status | logs | backup | restore <name> [replace] | password <e-mail> | update" >&2
    exit 2
    ;;
esac
