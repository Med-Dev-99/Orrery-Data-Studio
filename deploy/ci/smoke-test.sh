#!/usr/bin/env bash
# Runs the production image with the same hardening as /opt/orrery/compose.yaml (read-only root filesystem, no
# capabilities, uid 1000, tmpfs /tmp, memory and pid limits, no API key) and checks what the public site needs.
#
#   deploy/ci/smoke-test.sh <image> <revision>
set -euo pipefail

IMAGE="${1:?usage: smoke-test.sh <image> <revision>}"
REVISION="${2:?usage: smoke-test.sh <image> <revision>}"
NAME="orrery-smoke-$$"
PORT=14173
BASE="http://127.0.0.1:$PORT"
fails=0
pass() { echo "  ✓ $*"; }
fail() { echo "  ✗ $*" >&2; fails=$((fails + 1)); }
check() { local what="$1"; shift; if "$@" >/dev/null 2>&1; then pass "$what"; else fail "$what"; fi; }

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

echo "▸ image metadata"
labels="$(docker image inspect "$IMAGE" --format '{{json .Config.Labels}}')"
check "OCI source label is this repository" grep -q '"org.opencontainers.image.source":"https://github.com/Med-Dev-99/Orrery-Data-Studio"' <<<"$labels"
check "OCI revision label is $REVISION" grep -q "\"org.opencontainers.image.revision\":\"$REVISION\"" <<<"$labels"
size="$(docker image inspect "$IMAGE" --format '{{.Size}}')"
check "image under 1 GB uncompressed ($((size / 1024 / 1024)) MB)" test "$size" -lt 1073741824
check "CLI entrypoint answers --version" sh -c "docker run --rm --read-only --tmpfs /tmp '$IMAGE' --version | grep -qx 'orrery 0.1.0'"

echo "▸ start with production hardening"
docker run -d --name "$NAME" -p "127.0.0.1:$PORT:4173" \
  --read-only --tmpfs /tmp:size=64m,mode=1777 --cap-drop ALL --security-opt no-new-privileges:true \
  --user 1000:1000 --memory 384m --pids-limit 128 -e NODE_ENV=production "$IMAGE" >/dev/null
for _ in $(seq 1 60); do
  curl -fsS "$BASE/api/health" >/dev/null 2>&1 && break
  sleep 1
done
health="$(curl -fsS "$BASE/api/health" || true)"
check "health endpoint answers" test -n "$health"
check "health reports revision $REVISION" grep -q "\"revision\":\"$REVISION\"" <<<"$health"
check "AI architect has no key (nobody can spend one)" grep -q '"configured":false' <<<"$health"
check "runs as uid 1000" sh -c "[ \"\$(docker exec '$NAME' id -u)\" = 1000 ]"
check "root filesystem is read-only" sh -c "! docker exec '$NAME' sh -c 'touch /app/x' 2>/dev/null"

echo "▸ pages and assets"
check "landing page /" sh -c "curl -fsS '$BASE/' | grep -q '<title>'"
check "studio route /studio (SPA fallback)" sh -c "curl -fsS '$BASE/studio' | grep -q 'id=\"root\"'"
check "favicon is SVG" sh -c "curl -fsS -o /dev/null -w '%{content_type}' '$BASE/favicon.svg' | grep -q svg"
check "vendor logo PNG is served" sh -c "curl -fsS -o /dev/null -w '%{content_type}' '$BASE/brand/confluentinc.png' | grep -q image/png"
asset="$(curl -fsS "$BASE/" | grep -o '/assets/index-[A-Za-z0-9_-]*\.js' | head -1)"
check "hashed JS bundle is long-cached" sh -c "curl -fsSI '$BASE$asset' | grep -qi 'cache-control: public, max-age=31536000, immutable'"
check "index.html is not cached" sh -c "curl -fsSI '$BASE/' | grep -qi 'cache-control: no-cache'"

echo "▸ hardening"
check "path traversal stays inside the web build" sh -c "! curl -s '$BASE/..%2f..%2f..%2fetc%2fpasswd' | grep -q 'root:x:0'"
check "unknown API path is a JSON 404" sh -c "[ \"\$(curl -s -o /dev/null -w '%{http_code}' '$BASE/api/nope')\" = 404 ]"
check "cross-origin agent request is refused" sh -c "[ \"\$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Origin: https://evil.example' -d '{\"requirements\":\"x\"}' '$BASE/api/agent')\" = 403 ]"
check "container stayed healthy" sh -c "[ \"\$(docker inspect -f '{{.State.Running}}' '$NAME')\" = true ]"

if [ "$fails" -gt 0 ]; then
  echo "✗ $fails smoke check(s) failed" >&2
  docker logs "$NAME" 2>&1 | tail -30 >&2
  exit 1
fi
echo "✓ all smoke checks passed"
