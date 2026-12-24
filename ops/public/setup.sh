#!/bin/sh
# Prepares and starts a public node: sh ops/public/setup.sh <domain> <e-mail>
# The domain has to point to this server already. It never changes passwords
# that exist: running it again only starts the node.
set -eu
cd "$(dirname "$0")/../.."
domain=${1:?say the domain, such as akp.example.com}
email=${2:?say an e-mail for the certificate}
case "$domain" in *[!a-zA-Z0-9.-]*) echo "That is not a domain." >&2; exit 2 ;; esac
random() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
if [ ! -f .env.public ]; then
  umask 077
  cat > .env.public <<SETTINGS
AKP_DOMAIN=$domain
AKP_CONTACT_EMAIL=$email
AKP_CONTEXT_FABRIC_NODE_ID=node-$(random | cut -c1-12)
AKP_DATABASE_PASSWORD=$(random)
AKP_RAW_SECRET_KEY=$(random)
AKP_EXTRACTOR_TOKEN=$(random)
AKP_CREDENTIALS_KEY=$(random)
AKP_BUILD_COMMIT_SHA=$(git rev-parse HEAD)
SETTINGS
  echo "Passwords written to .env.public. Keep a copy somewhere else: without it a backup cannot be used on another server, and connected tools would need their tokens again."
fi
# A node made before tools were connected from the console has no key for them.
if ! grep -q '^AKP_CREDENTIALS_KEY=' .env.public; then
  echo "AKP_CREDENTIALS_KEY=$(random)" >> .env.public
fi
sh ops/public/node.sh start
echo "Set the password of the administrator: sh ops/public/node.sh password admin@localhost"
echo "Then open https://$domain"
