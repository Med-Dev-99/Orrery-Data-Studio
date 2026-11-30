#!/usr/bin/env bash
# Break-glass release from this machine: builds the image for the current commit, runs the smoke test and
# deploys it with root SSH through the same gateway and checks as CI. Needs a clean working tree.
#
#   npm run deploy
set -euo pipefail
cd "$(dirname "$0")/.."
[ -z "$(git status --porcelain)" ] || { echo "working tree is not clean: commit first" >&2; exit 1; }
REV="$(git rev-parse HEAD)"
IMAGE="orrery-studio:$REV"
docker build --build-arg "GIT_SHA=$REV" -t "$IMAGE" .
bash deploy/ci/smoke-test.sh "$IMAGE" "$REV"
archive="$(mktemp --suffix=.tar.gz)"; trap 'rm -f "$archive"' EXIT
docker save "$IMAGE" | gzip -n > "$archive"
DEPLOY_HOST="${DEPLOY_HOST:-root@13.140.218.234}" bash deploy/ci/deploy.sh "$archive" "$REV"
