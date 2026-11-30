#!/usr/bin/env bash
# Installs (or updates) the server side of Orrery's container deployment. Run from a machine with root SSH
# access to the VPS; it is idempotent. Mirrors the portfolio's deploy/server/setup.sh.
#
#   npm run server:setup -- --ci-key ~/.ssh/orrery-ci.pub --proxy https   # first time
#   npm run server:setup                                                 # update gateway / compose only
#
# On the VPS it installs:
#   /usr/local/sbin/orrery-gateway             root-owned deploy gateway (the only thing CI can run)
#   /opt/orrery/compose.yaml                   production service definition
#   user orrery-deploy                         no password, no shell access: its key is forced to the gateway
#   /etc/sudoers.d/orrery-cd                   one NOPASSWD rule: the gateway, without arguments
#   /etc/ssh/sshd_config.d/10-orrery.conf      AllowUsers orrery-deploy (validated before reload)
#   proxy blocks + TLS certificate             with --proxy https (deploy/proxy/install.py)
#
# Env: DEPLOY_HOST (default root@13.140.218.234)
set -euo pipefail

HOST="${DEPLOY_HOST:-root@13.140.218.234}"
CI_KEY=""; PROXY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --ci-key) CI_KEY="${2:?--ci-key needs a public key file}"; shift 2 ;;
    --proxy) PROXY="${2:?--proxy needs http or https}"; shift 2 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
if [ -n "$CI_KEY" ] && ! grep -qE '^ssh-ed25519 [A-Za-z0-9+/=]+( .*)?$' "$CI_KEY"; then
  echo "$CI_KEY is not an ed25519 public key" >&2; exit 2
fi

cd "$(dirname "$0")/../.."
STAGE="$(ssh -o BatchMode=yes "$HOST" 'mktemp -d /tmp/orrery-setup.XXXXXX')"
trap 'ssh -o BatchMode=yes "$HOST" "rm -rf $STAGE" >/dev/null 2>&1 || true' EXIT

echo "▸ uploading server files"
scp -q -o BatchMode=yes deploy/server/orrery-gateway deploy/server/compose.yaml "$HOST:$STAGE/"
[ -n "$CI_KEY" ] && scp -q -o BatchMode=yes "$CI_KEY" "$HOST:$STAGE/ci.pub"
[ -n "$PROXY" ] && scp -q -r -o BatchMode=yes deploy/proxy "$HOST:$STAGE/proxy"

echo "▸ installing on $HOST"
ssh -o BatchMode=yes "$HOST" bash -s -- "$STAGE" "$PROXY" <<'REMOTE'
set -euo pipefail
# ssh joins arguments into one command line, so an empty PROXY arrives as no argument at all.
STAGE="$1"; PROXY="${2:-}"

python3 -c "import ast,sys; ast.parse(open(sys.argv[1]).read())" "$STAGE/orrery-gateway"
install -o root -g root -m 0755 "$STAGE/orrery-gateway" /usr/local/sbin/orrery-gateway
install -d -o root -g root -m 0755 /opt/orrery
install -d -o root -g root -m 0700 /opt/orrery/logs
install -o root -g root -m 0644 "$STAGE/compose.yaml" /opt/orrery/compose.yaml
ORRERY_IMAGE=check docker compose -f /opt/orrery/compose.yaml config --quiet
echo "  ✓ gateway and compose file"

if ! id orrery-deploy >/dev/null 2>&1; then
  useradd --system --create-home --home-dir /var/lib/orrery-deploy --shell /bin/sh \
    --comment 'CI deploys of orrery.mohamedelkorchi.com' orrery-deploy
fi
passwd -l orrery-deploy >/dev/null
echo "  ✓ user orrery-deploy (password locked)"

if [ -f "$STAGE/ci.pub" ]; then
  install -d -o orrery-deploy -g orrery-deploy -m 0700 /var/lib/orrery-deploy/.ssh
  printf 'restrict,command="/usr/bin/sudo -n /usr/local/sbin/orrery-gateway" %s\n' "$(head -1 "$STAGE/ci.pub")" > "$STAGE/authorized_keys"
  install -o orrery-deploy -g orrery-deploy -m 0600 "$STAGE/authorized_keys" /var/lib/orrery-deploy/.ssh/authorized_keys
  echo "  ✓ CI key authorised (forced to the gateway, no tty, no forwarding)"
fi

printf '%s\n' \
  'Defaults:orrery-deploy env_keep += "SSH_ORIGINAL_COMMAND"' \
  'orrery-deploy ALL=(root) NOPASSWD: /usr/local/sbin/orrery-gateway ""' > "$STAGE/sudoers"
visudo -cqf "$STAGE/sudoers"
install -o root -g root -m 0440 "$STAGE/sudoers" /etc/sudoers.d/orrery-cd
echo "  ✓ sudo rule"

# Add orrery-deploy to the users sshd accepts without touching anyone else's file. AllowUsers lines
# accumulate; this is verified before sshd is reloaded (root and every user allowed before must still be
# allowed), and reverted otherwise.
DROPIN=/etc/ssh/sshd_config.d/10-orrery.conf
if ! sshd -T 2>/dev/null | grep -qx 'allowusers orrery-deploy'; then
  before_users="$(sshd -T | grep '^allowusers ' | sort)"
  printf '%s\n' '# orrery.mohamedelkorchi.com CI deploys: the key is forced to /usr/local/sbin/orrery-gateway' 'AllowUsers orrery-deploy' > "$DROPIN"
  chmod 0644 "$DROPIN"
  after_users="$(sshd -T 2>/dev/null | grep '^allowusers ' | sort || true)"
  expected="$(printf '%s\n%s\n' "$before_users" 'allowusers orrery-deploy' | sed '/^$/d' | sort)"
  if ! sshd -t || [ "$after_users" != "$expected" ] || ! sshd -T | grep -qx 'allowusers root'; then
    rm -f "$DROPIN"; echo "  ✗ sshd validation failed; change reverted" >&2; exit 1
  fi
  systemctl reload ssh
fi
echo "  ✓ sshd accepts orrery-deploy (key only)"

if [ -n "$PROXY" ]; then
  rm -rf /opt/orrery/proxy && cp -r "$STAGE/proxy" /opt/orrery/proxy
  python3 /opt/orrery/proxy/install.py "$PROXY"
fi

echo "  current deployment: $(SSH_ORIGINAL_COMMAND=status /usr/local/sbin/orrery-gateway | tr -d '\n' | cut -c1-160)"
REMOTE

echo "✓ server ready"
[ -n "$CI_KEY" ] && echo "  known_hosts line for the DEPLOY_KNOWN_HOSTS variable:" && ssh-keyscan -t ed25519 "${HOST#*@}" 2>/dev/null
exit 0
