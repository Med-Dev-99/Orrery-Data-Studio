#!/usr/bin/env bash
# Gets a tested image onto the VPS through the deploy gateway, activates it and checks the public site.
#
#   deploy/ci/deploy.sh sha256:<digest> <revision>   # CI: the server pulls the image CI published to ghcr.io
#   deploy/ci/deploy.sh <image.tar.gz> <revision>    # break-glass: upload an archive (slow: uploads to the VPS
#                                                    # are ~0.5 MB/s, its downloads ~45 MB/s)
#
# In CI:   DEPLOY_HOST=orrery-deploy@<ip>, DEPLOY_SSH_KEY and DEPLOY_KNOWN_HOSTS are set; the key can only run
#          the gateway, which receives the arguments as SSH_ORIGINAL_COMMAND.
# Locally: `npm run deploy` (deploy/release-local.sh) uses root SSH and calls the same gateway.
set -euo pipefail

SOURCE="${1:?usage: deploy.sh <sha256:digest | image.tar.gz> <revision>}"
REVISION="${2:?usage: deploy.sh <sha256:digest | image.tar.gz> <revision>}"
HOST="${DEPLOY_HOST:?DEPLOY_HOST is not set}"
SITE="https://orrery.mohamedelkorchi.com"
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=15)

if [ -n "${DEPLOY_SSH_KEY:-}" ]; then
  keys="$(mktemp -d)"; trap 'rm -rf "$keys"' EXIT
  printf '%s\n' "$DEPLOY_SSH_KEY" > "$keys/id"; chmod 600 "$keys/id"
  printf '%s\n' "${DEPLOY_KNOWN_HOSTS:?DEPLOY_KNOWN_HOSTS is not set}" > "$keys/known_hosts"
  SSH+=(-i "$keys/id" -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$keys/known_hosts")
  gateway() { "${SSH[@]}" "$HOST" "$*"; }
else
  gateway() { "${SSH[@]}" "$HOST" "SSH_ORIGINAL_COMMAND='$*' /usr/local/sbin/orrery-gateway"; }
fi

if [[ "$SOURCE" =~ ^sha256:([0-9a-f]{64})$ ]]; then
  echo "▸ server pulls $SOURCE for $REVISION"
  gateway pull "$REVISION" "${BASH_REMATCH[1]}" </dev/null
else
  sum="$(sha256sum "$SOURCE" | cut -d' ' -f1)"
  echo "▸ uploading image $REVISION ($(du -h "$SOURCE" | cut -f1))"
  gateway image "$REVISION" "$sum" < "$SOURCE"
fi

echo "▸ activating (blue/green)"
gateway activate "$REVISION" </dev/null

echo "▸ verifying $SITE"
served=""
for _ in $(seq 1 20); do
  served="$(curl -fsS --max-time 10 "$SITE/api/health?check=$REVISION" 2>/dev/null | sed -n 's/.*"revision":"\([0-9a-f]*\)".*/\1/p' || true)"
  [ "$served" = "$REVISION" ] && break
  sleep 3
done
if [ "$served" != "$REVISION" ]; then
  echo "✗ $SITE serves '${served:-nothing}', expected $REVISION" >&2; exit 1
fi
curl -fsS --max-time 10 -o /dev/null "$SITE/"
curl -fsS --max-time 10 -o /dev/null "$SITE/studio"
echo "✓ $SITE is serving $REVISION"
