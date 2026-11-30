# From `git push` to live: how Orrery is deployed, line by line

This guide follows the whole path a commit takes, from your laptop to https://orrery.mohamedelkorchi.com. It explains
every file involved and every important line in it. It also covers why things are done this way, so you can rebuild
it for another project. The guide ends with practice exercises, ordered from "completely safe" to "touches production".

The short reference (commands only) is [deploy/README.md](../deploy/README.md). This file is the long version.

---

## Contents

0. [The big picture and the vocabulary](#0-the-big-picture-and-the-vocabulary)
1. [Step 1: look before you touch (inspecting the server)](#1-step-1-look-before-you-touch)
2. [Step 2: package the app as an image (Dockerfile)](#2-step-2-package-the-app-as-an-image)
3. [Step 3: let the app say which version it is (`/api/health`)](#3-step-3-let-the-app-say-which-version-it-is)
4. [Step 4: test the image like production (smoke test)](#4-step-4-test-the-image-like-production)
5. [Step 5: the CI/CD pipeline (`.github/workflows/ci.yml`)](#5-step-5-the-cicd-pipeline)
6. [Step 6: scanners (gitleaks for secrets, Grype for CVEs)](#6-step-6-scanners)
7. [Step 7: giving CI a key that can do only one thing (SSH, sudo)](#7-step-7-giving-ci-a-key-that-can-do-only-one-thing)
8. [Step 8: the deploy gateway (blue/green switch)](#8-step-8-the-deploy-gateway)
9. [Step 9: how the container runs in production (`compose.yaml`)](#9-step-9-how-the-container-runs-in-production)
10. [Step 10: the reverse proxy and HTTPS (Nginx, Let's Encrypt)](#10-step-10-the-reverse-proxy-and-https)
11. [Step 11: installing all of that on the server (`setup.sh`)](#11-step-11-installing-it-on-the-server)
12. [Step 12: DNS on Cloudflare](#12-step-12-dns-on-cloudflare)
13. [Step 13: GitHub environment, secrets and variables](#13-step-13-github-environment-secrets-and-variables)
14. [Step 14: the first deploy, minute by minute](#14-step-14-the-first-deploy-minute-by-minute)
15. [Day-to-day operations](#15-day-to-day-operations)
16. [Practice exercises](#16-practice-exercises)
17. [Troubleshooting](#17-troubleshooting)
18. [Glossary](#18-glossary)

---

## 0. The big picture and the vocabulary

```
 your laptop                GitHub                                   Contabo VPS (13.140.218.234)
 ───────────                ──────                                   ────────────────────────────
 git push ───────────▶  Actions runner (a fresh Ubuntu VM)
                          1. typecheck · 122 tests · web build        (CI: "is this commit good?")
                          2. gitleaks: no secrets in git history
                          3. docker build → smoke test → Grype CVE scan
                          4. push the tested image to ghcr.io, note its digest
                          5. deploy job ──── ssh orrery-deploy@VPS ──▶ orrery-gateway (root, restricted)
                                                                         • pull ghcr.io/…@sha256:<digest>, verify it
                                                                         • start new container (green)
                                                                         • check it, switch, stop old (blue)
                                                                         • check the public site
                          6. curl https://orrery…/api/health = commit?   (CD: "put the good commit live")

 visitor's browser ──▶ Cloudflare ──▶ VPS :443 ──▶ Nginx proxy container ──▶ orrery-app:4173 (the studio)
```

| Word | Meaning here |
|---|---|
| **CI** (continuous integration) | Every push is automatically built and tested, so broken code is caught before it ships. |
| **CD** (continuous delivery/deployment) | A commit that passed CI is put live automatically, with no manual steps. |
| **Image** | A frozen file system plus a start command: Node, the built app and its dependencies. Built once and run anywhere. |
| **Container** | A running instance of an image, isolated from the rest of the server. |
| **Registry** | A place that stores images (we use GitHub's, `ghcr.io`). |
| **Reverse proxy** | The one program listening on ports 80/443. It reads the domain name of each request and forwards it to the right container. Here it is Nginx, inside the `firebridge-webapp-proxy-1` container. |
| **TLS / HTTPS certificate** | Proves the server really is `orrery.mohamedelkorchi.com` and encrypts traffic. Issued free by Let's Encrypt. |
| **Blue/green** | Two slots ("blue", "green"). The new version starts in the empty slot. Traffic moves only once it is healthy, and the old slot is removed afterwards. No downtime, and the old version is still there for a rollback. |
| **Revision** | The 40-character git commit SHA. It is used everywhere as the version number, so you can always prove which code is live. |

**The one design rule behind everything:** each step checks the previous one, and nothing reaches production
unless it was proven to work. Each layer also has as few permissions as possible.

---

## 1. Step 1: look before you touch

The server was not empty. Before writing anything, I inspected it **read-only**. This is the most important habit in
operations: never change a server you have not looked at.

```bash
ssh -o BatchMode=yes -o ConnectTimeout=10 root@13.140.218.234 '…'
```
- `BatchMode=yes`: never ask for a password interactively; fail instead. Scripts must not hang.
- `ConnectTimeout=10`: give up after 10 s if the server does not answer.
- Everything inside `'…'` runs on the server, not on your laptop.

What I ran there, and why:

| Command | Question it answers |
|---|---|
| `. /etc/os-release; echo "$PRETTY_NAME"` | Which OS? (Ubuntu 24.04 → `apt`, `systemd`) |
| `nproc`, `free -h`, `df -h /` | How many CPUs, how much RAM and disk are left? (6 CPU, 11 GB RAM, 202 GB free) |
| `docker --version; docker compose version` | Is Docker installed? (yes) |
| `ss -tlnp` | **Who listens on which port?** This revealed that ports 80/443 were already taken by a Docker container. |
| `docker ps --format "{{.Names}} {{.Image}} {{.Ports}}"` | Which containers run? FIREBRIDGE (many), and `portfolio-blue-site-1`. |
| `systemctl is-active nginx caddy apache2` | Is a web server installed directly on the host? (no, all inactive) |
| `ufw status` | Firewall rules (SSH allowed, Docker publishes 80/443 itself) |

Then I followed the trail:

```bash
docker inspect firebridge-webapp-proxy-1 --format "project=… dir=… files=… nets=…"
```
`docker inspect` shows a container's labels. Docker Compose writes the project name, folder and compose file into
labels, which is how I found `/opt/firebridge/webapp/compose.yaml` and the proxy config file
`/opt/firebridge/webapp/nginx.proxy.conf`. The mounts list showed `/etc/letsencrypt` (the certificates).

Reading `nginx.proxy.conf` showed that the portfolio adds its own blocks between `# >>> portfolio … <<<` markers,
"managed by github.com/Med-Dev-99/Portfolio deploy/". So I read that repository's `deploy/` folder with
`gh api repos/Med-Dev-99/Portfolio/contents/<file>` and **copied its design**. Two projects deployed the same way are
much easier to operate than two clever, different systems.

**Lesson:** the conclusion of step 1 was "do not take ports 80/443, plug into the existing proxy", and it came only
from looking first. Taking those ports would have taken your portfolio and FIREBRIDGE offline.

---

## 2. Step 2: package the app as an image

File: [`Dockerfile`](../Dockerfile). It is a **multi-stage build**: several `FROM` sections, where later stages copy only
what they need from earlier ones. The final image does not contain compilers, dev tools or the source of the web app.

### Stage 1: dependencies

```dockerfile
# syntax=docker/dockerfile:1.7
```
Selects the Dockerfile language version. 1.7 enables `RUN --mount=type=cache` (used below).

```dockerfile
ARG NODE_IMAGE=node:22-bookworm-slim
```
A build-time variable holding the base image name: Node 22 on Debian 12 "bookworm", "slim" variant (fewer packages,
smaller and with less to attack). Declared once and reused by all stages.

```dockerfile
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
```
Starts a stage named `deps` from that base image. `WORKDIR /app` creates `/app` and makes it the current directory for
the following lines.

```dockerfile
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
…                                                   (one line per workspace)
COPY apps/web/package.json apps/web/
```
Copies **only the dependency manifests**, not the code. Docker caches each step and reuses the cache until a copied
file changes. Since manifests change rarely, the slow `npm ci` below is skipped on most builds. This is the single
biggest speed trick in Dockerfiles.

```dockerfile
RUN --mount=type=cache,target=/root/.npm npm ci --legacy-peer-deps --no-audit --no-fund
```
- `npm ci` installs exactly what `package-lock.json` says (reproducible, unlike `npm install`).
- `--mount=type=cache,target=/root/.npm` keeps npm's download cache between builds without putting it in the image.
- `--legacy-peer-deps` works around npm's resolver crashing on vitest's peer dependencies (see CLAUDE.md).
- `--no-audit --no-fund` skips network calls that only print messages.

### Stage 2: build

```dockerfile
FROM deps AS build
COPY . .
RUN npm run build:web \
 && npm prune --omit=dev --legacy-peer-deps --no-audit --no-fund
```
- `FROM deps`: starts from the previous stage, so `node_modules` is already there.
- `COPY . .` copies the source code. `.dockerignore` decides what is excluded (see below).
- `npm run build:web` runs Vite and produces the static site in `apps/web/dist`.
- `npm prune --omit=dev` then deletes development-only packages (Vite, vitest, TypeScript…) from `node_modules`.
- `&&` chains commands: if one fails, the build stops. `\` continues the line.

### Stage 3: runtime (the image that ships)

```dockerfile
FROM ${NODE_IMAGE} AS runtime
```
A **fresh** base image: nothing from the previous stages comes along unless it is copied explicitly.

```dockerfile
ARG GIT_SHA=dev
```
The commit SHA, passed by CI with `--build-arg GIT_SHA=<sha>`. It defaults to `dev` for local builds.

```dockerfile
LABEL org.opencontainers.image.title="Orrery Data Studio" \
      org.opencontainers.image.description="…" \
      org.opencontainers.image.source="https://github.com/Med-Dev-99/Orrery-Data-Studio" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.revision="${GIT_SHA}"
```
Labels are metadata stored in the image, using standard OCI names. Two of them are **security checks**: the
server-side gateway refuses any image whose `source` is not this repository or whose `revision` is not the commit
being deployed. GitHub also uses `source` to link the package to the repository.

```dockerfile
ENV NODE_ENV=production \
    ORRERY_PORT=4173 \
    ORRERY_REVISION=${GIT_SHA}
```
Environment variables visible to the running app. `ORRERY_REVISION` is what `/api/health` reports (step 3).

```dockerfile
RUN --mount=type=cache,target=/root/.npm npm install -g tsx@4.23.15 --no-audit --no-fund \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
 && apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --no-install-recommends \
 && rm -rf /var/lib/apt/lists/*
```
- `npm install -g tsx@4.23.15`: the CLI runs TypeScript directly through `tsx`, pinned to an exact version.
- `rm -rf …npm …corepack`: **removes npm itself**. The vulnerability scanner found that every vulnerable npm
  package in the image belonged to npm's own internals (step 6). The app never runs npm, so deleting it removes the
  problem instead of hiding it.
- `apt-get update` downloads the list of current Debian packages.
- `apt-get upgrade -y` installs Debian's security fixes (libpam and zlib were outdated in the base image).
  `DEBIAN_FRONTEND=noninteractive` stops apt from asking questions; `-y` answers "yes";
  `--no-install-recommends` avoids extra packages.
- `rm -rf /var/lib/apt/lists/*` deletes the downloaded package lists (about 20 MB nobody needs at runtime).
- It is all one `RUN`: each `RUN` creates an image layer, and files deleted in a later layer still take space in the
  earlier one.

```dockerfile
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/packages ./packages
COPY --from=build --chown=node:node /app/apps/cli ./apps/cli
COPY --from=build --chown=node:node /app/apps/web/dist ./apps/web/dist
…
```
`--from=build` copies from the build stage, `--chown=node:node` makes the files owned by the unprivileged `node`
user. Only the runtime pieces are copied: production `node_modules`, the packages, the CLI, the **built** website
(`dist`, not its source) and the examples.

```dockerfile
USER node
```
Everything from here on, including the running app, runs as `node` (uid 1000), not root. If the app were ever
compromised, the attacker would not be root inside the container.

```dockerfile
EXPOSE 4173
```
Documentation only: says the app listens on 4173. It does not publish the port (compose decides that, and in
production nothing is published at all).

```dockerfile
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.ORRERY_PORT||4173)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
```
Docker runs this command inside the container every 30 s. Exit code 0 means healthy and 1 means unhealthy; after 3
failures in a row the container is marked `unhealthy`. `--start-period=20s` gives the app time to boot. It uses
`node` because the slim image has no `curl`/`wget`. `docker compose up --wait` (in the gateway) waits for this to
report healthy.

```dockerfile
ENTRYPOINT ["tsx", "apps/cli/src/main.ts"]
CMD ["serve", "--host", "0.0.0.0", "--port", "4173"]
```
- `ENTRYPOINT` is the program that always runs: the Orrery CLI.
- `CMD` holds the default arguments: `serve` on all interfaces (`0.0.0.0`, so other containers can reach it).
- `docker run image review x.yaml` replaces `CMD`, which is how the same image is also a CLI.
- The JSON-array form runs the program directly, without a shell in between, so signals like "stop" reach Node.

### `.dockerignore`

The list of things never sent to the build: `.git`, `node_modules` (rebuilt inside), `dist`, `.env` files (secrets!),
screenshots, and `deploy/`. A smaller build context means faster builds, and no chance of baking a secret into an
image.

---

## 3. Step 3: let the app say which version it is

File: [`apps/cli/src/server.ts`](../apps/cli/src/server.ts), one changed line:

```ts
json(res, 200, { ok: true, version: "0.1.0", revision: process.env.ORRERY_REVISION ?? "dev", agent: { configured: … } });
```
`GET /api/health` now answers, for example:
```json
{"ok":true,"version":"0.1.0","revision":"f67f98a…","agent":{"configured":false,…}}
```
Why it matters: "the deploy succeeded" is only provable if the live site can say *which commit it is running*. The
smoke test, the gateway and the CI deploy step all compare this value with the commit they expect. `?? "dev"`
returns "dev" when the variable is missing (local runs).

---

## 4. Step 4: test the image like production

File: [`deploy/ci/smoke-test.sh`](../deploy/ci/smoke-test.sh). Unit tests check the code, but a smoke test checks the
**packaged image**, started the way production starts it. It catches problems like "works on my machine, crashes on a
read-only filesystem".

```bash
#!/usr/bin/env bash
set -euo pipefail
```
- `#!/usr/bin/env bash`: run with bash.
- `set -e`: stop at the first failing command. `-u`: an unset variable is an error, not an empty string.
  `-o pipefail`: a pipeline `a | b` fails if `a` fails, not only if `b` fails.
- Put these two lines at the top of every bash script you write.

```bash
IMAGE="${1:?usage: smoke-test.sh <image> <revision>}"
REVISION="${2:?usage: …}"
```
`$1` is the first argument. `${1:?message}` stops with that message if it is missing.

```bash
pass() { echo "  ✓ $*"; }
fail() { echo "  ✗ $*" >&2; fails=$((fails + 1)); }
check() { local what="$1"; shift; if "$@" >/dev/null 2>&1; then pass "$what"; else fail "$what"; fi; }
```
- Tiny helpers. `check "description" command args…` runs the command and prints ✓ or ✗.
- It also counts failures instead of stopping, so you see every problem in one run.
- `shift` drops the description, leaving `"$@"` = the command.

```bash
trap cleanup EXIT
```
`trap … EXIT` runs `cleanup` (remove the test container) however the script ends, even on failure.

```bash
docker run -d --name "$NAME" -p "127.0.0.1:$PORT:4173" \
  --read-only --tmpfs /tmp:size=64m,mode=1777 --cap-drop ALL --security-opt no-new-privileges:true \
  --user 1000:1000 --memory 384m --pids-limit 128 -e NODE_ENV=production "$IMAGE"
```
Starts the image **with exactly the production restrictions** (they mirror `compose.yaml`, step 9):

| Flag | What it does |
|---|---|
| `-d` | detached (in the background) |
| `-p 127.0.0.1:14173:4173` | reachable from this machine only, on port 14173 |
| `--read-only` | the container cannot write to its own filesystem |
| `--tmpfs /tmp:size=64m` | except `/tmp`, an in-memory folder of 64 MB (tsx caches compiled files there) |
| `--cap-drop ALL` | removes every Linux "capability" (special root powers) |
| `--security-opt no-new-privileges:true` | no program inside can gain privileges (e.g. via setuid binaries) |
| `--user 1000:1000` | run as the `node` user |
| `--memory 384m --pids-limit 128` | resource ceilings: a bug cannot eat the whole server |
| no `ANTHROPIC_API_KEY` | the public AI endpoint stays off |

```bash
for _ in $(seq 1 60); do curl -fsS "$BASE/api/health" >/dev/null 2>&1 && break; sleep 1; done
```
Waits up to 60 s for the app to answer. `curl -f` fails on HTTP errors, `-s` silent, `-S` still show errors.

Then 19 checks in four groups:
1. **Image metadata:** OCI labels match the repo and revision, size < 1 GB, `--version` works.
2. **Runtime:** health answers, reports the right revision, the AI agent is *not* configured, runs as uid 1000, and the
   root filesystem is really read-only (`touch /app/x` must fail).
3. **Pages:** `/` has a `<title>`, `/studio` returns the app (single-page-app fallback), favicon is SVG, a vendor logo PNG
   is served, hashed JS bundles are cached for a year, `index.html` is never cached (so new deploys show up
   immediately).
4. **Hardening:** a path-traversal request (`/..%2f..%2fetc%2fpasswd`) must not return `/etc/passwd`, an unknown API
   path is a 404, a cross-origin POST to `/api/agent` is refused (403), and the container is still running.

```bash
if [ "$fails" -gt 0 ]; then … docker logs "$NAME" | tail -30; exit 1; fi
```
On failure it prints the container's last log lines (so CI shows *why*) and exits 1, which fails the CI job.

---

## 5. Step 5: the CI/CD pipeline

File: [`.github/workflows/ci.yml`](../.github/workflows/ci.yml). GitHub Actions reads every YAML file in
`.github/workflows/` and runs it when its trigger fires. A **workflow** has **jobs**, a job runs on a fresh virtual
machine (a "runner"), and a job has **steps**.

### Header

```yaml
name: CI/CD
```
Display name in the Actions tab.

```yaml
on:
  push:
    branches: [main]
  pull_request:
  workflow_dispatch:
```
**When it runs:** on every push to `main`, on every pull request (any branch), and manually (`workflow_dispatch`
adds a "Run workflow" button; I used it with `gh workflow run ci.yml` for the first deploy).

```yaml
permissions:
  contents: read
```
The automatic `GITHUB_TOKEN` given to the jobs can only *read* the repository by default. Jobs that need more ask for
it explicitly (the image job asks for `packages: write`). This is least privilege again: a compromised step cannot
push code.

```yaml
concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
```
Only one run per branch at a time. For pull requests, a new push cancels the old run (no point testing an outdated
commit). For `main` it is `false`: a running deploy is never cancelled halfway.
`${{ … }}` is a GitHub expression, evaluated before the job starts.

```yaml
env:
  IMAGE: orrery-studio
  GITLEAKS: ghcr.io/gitleaks/gitleaks:v8.30.1@sha256:c00b6bd…
  GRYPE: anchore/grype:v0.121.3@sha256:13113ee…
```
Variables for all jobs. The two tool images are pinned by **digest** (`@sha256:…`), not just tag. A tag like `v8.30.1`
can be moved by whoever controls it; a digest is the hash of the exact bytes, so nobody can swap the tool under you.

### Job 1: test

```yaml
  test:
    name: Typecheck · tests · web build
    runs-on: ubuntu-24.04
    timeout-minutes: 15
```
- `test` is the job id (used in `needs:`) and `name` is what you see.
- `runs-on` picks the runner VM.
- `timeout-minutes` kills a stuck job instead of burning 6 hours.

```yaml
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
```
- `uses:` runs a published action. `actions/checkout` clones the repository into the runner.
- It is pinned to a **full commit SHA** for the same reason as the digests. The `# v7.0.1` comment is for humans.
- `persist-credentials: false` makes checkout forget the token afterwards, so later steps cannot reuse it to push.

```yaml
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: 22
          cache: npm
```
Installs Node 22 and caches npm downloads between runs (keyed on `package-lock.json`).

```yaml
      - run: npm ci --no-audit --no-fund --legacy-peer-deps
      - run: npm run typecheck
      - run: npm test
      - run: npm run build:web
```
`run:` executes a shell command. If any exits non-zero, the job fails and everything that `needs` it is skipped.

### Job 2: secrets

```yaml
  secrets:
    …
      - uses: actions/checkout@… # v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - name: gitleaks over the full history …
        run: |
          docker run --rm -v "$PWD:/repo:ro" \
            -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e GIT_CONFIG_VALUE_0='*' \
            "$GITLEAKS" git /repo --redact --no-banner --exit-code 1
```
- `fetch-depth: 0` clones **all** history (the default is only the last commit). A secret committed and then deleted
  is still in history, so the whole history is scanned.
- `run: |` starts a multi-line script.
- `-v "$PWD:/repo:ro"` mounts the repository read-only into the gitleaks container.
- The three `GIT_CONFIG_*` variables tell git inside the container to trust the mounted folder (its owner differs).
- `git /repo` scans the history, `--redact` hides found secrets in the log, and `--exit-code 1` fails the job if
  anything is found.
- This job has no `needs:`, so it runs **in parallel** with `test`.

### Job 3: image

```yaml
  image:
    name: Docker image · smoke test · CVE scan
    needs: test
    timeout-minutes: 30
    permissions:
      contents: read
      packages: write
```
`needs: test` means it waits for `test` and is skipped if it failed. `packages: write` lets this job (only this one)
push to ghcr.io.

```yaml
      - uses: docker/setup-buildx-action@… # v4.4.1
```
Sets up BuildKit (Docker's modern builder), needed for the cache and `--mount` features.

```yaml
      - name: Build the image once
        uses: docker/build-push-action@… # v7.4.0
        with:
          context: .
          load: true
          provenance: false
          tags: ${{ env.IMAGE }}:${{ github.sha }}
          build-args: GIT_SHA=${{ github.sha }}
          cache-from: type=gha
          cache-to: type=gha,mode=max
```
- `context: .` builds from the repository root.
- `load: true` keeps the image in the runner's Docker (to test it), and it is not pushed yet.
- `provenance: false` skips an extra attestation manifest. It would add a second entry to `docker save`, and the
  gateway accepts exactly one image.
- `tags`: `orrery-studio:<commit sha>`. `github.sha` is the commit being built.
- `build-args`: the `GIT_SHA` used by the Dockerfile labels and `ORRERY_REVISION`.
- `cache-from/to: type=gha`: stores Docker layer cache in GitHub's cache, so unchanged layers (like `npm ci`) are
  reused next time.

**Build once, test it, and ship those exact bytes.** The image that was smoke-tested and scanned is the very image
that reaches the server (pinned by its digest, below). Nothing is rebuilt later.

```yaml
      - name: Smoke test (production hardening)
        run: bash deploy/ci/smoke-test.sh "$IMAGE:$GITHUB_SHA" "$GITHUB_SHA"
```
Step 4's script. `$GITHUB_SHA` is the same commit SHA, available as a normal shell variable.

```yaml
      - name: Vulnerability scan (fixable High/Critical fail the build)
        run: |
          docker run --rm -v /var/run/docker.sock:/var/run/docker.sock \
            "$GRYPE" "$IMAGE:$GITHUB_SHA" --only-fixed --fail-on high
```
- Grype runs in a container and reads our image through the Docker socket.
- `--only-fixed` considers only vulnerabilities that have a fix available, since you cannot act on the others.
- `--fail-on high` makes any fixable High or Critical vulnerability fail the job (step 6).

```yaml
    outputs:
      digest: ${{ steps.publish.outputs.digest }}
```
(At the top of the job.) A job can hand values to later jobs. This one hands over the image **digest**.

```yaml
      - name: Publish to GHCR
        id: publish
        if: github.ref == 'refs/heads/main' && github.event_name != 'pull_request'
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
        run: |
          registry="ghcr.io/${GITHUB_REPOSITORY,,}"
          printf '%s' "$GH_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin
          for tag in "$GITHUB_SHA" latest; do
            docker tag "$IMAGE:$GITHUB_SHA" "$registry:$tag"
            docker push --quiet "$registry:$tag"
          done
          digest="$(docker buildx imagetools inspect "$registry:$GITHUB_SHA" --format '{{json .Manifest}}' | jq -r .digest)"
          [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "could not read the pushed digest: $digest" >&2; exit 1; }
          echo "digest=$digest" >> "$GITHUB_OUTPUT"
          docker logout ghcr.io
```
- `id: publish` names the step so its outputs can be referenced (`steps.publish.outputs.digest`).
- `if:` restricts this step to pushes on `main`; pull requests are tested but never published or shipped.
- `${GITHUB_REPOSITORY,,}` is bash for "lowercase": `med-dev-99/orrery-data-studio` (registry names must be lowercase).
- `--password-stdin` passes the token through a pipe instead of the command line, so it never appears in process
  lists or logs.
- It tags the image twice, `:<sha>` (permanent) and `:latest` (moves), and pushes both. Anyone can
  `docker run ghcr.io/med-dev-99/orrery-data-studio` (the package is public because the repository is).
- `docker buildx imagetools inspect … | jq -r .digest` asks the registry for the **digest** of what it now stores
  under that tag: `sha256:` plus 64 hex characters, the hash of the exact image. Unlike a tag, a digest can never point
  to anything else.
- `[[ … =~ … ]]` refuses to continue if the value does not look like a digest.
- `echo "digest=…" >> "$GITHUB_OUTPUT"` is how a step publishes an output.

> **Why the server pulls instead of receiving a file (a real lesson from this deploy).** The first version uploaded
> a `docker save` archive (118 MB) over SSH, like the portfolio does with its 20 MB image. The first real deploy
> crawled. Measuring showed the cause: uploads *to* the VPS ran at about **50 KB/s** from GitHub's runners (0.5 MB/s from
> a laptop), while downloads *from* the internet ran at **45 MB/s**. The upload would have taken 40 minutes. Pulling
> the same image by digest takes **11 seconds**. Security is unchanged: the digest pins the exact bytes CI tested, the
> gateway only pulls from one fixed repository, and it still checks the image's labels. **Lesson: when something is
> slow, measure each leg before redesigning.** `stat` on the partial file twice, 20 s apart, gave the rate.

### Job 4: deploy

```yaml
  deploy:
    name: Deploy to production
    needs: [image, secrets]
    if: github.ref == 'refs/heads/main' && github.event_name != 'pull_request' && vars.DEPLOY_ENABLED == 'true'
```
- Runs only if **both** the image job and the secret scan passed.
- Runs only for `main` and never for pull requests.
- Runs only when the repository variable `DEPLOY_ENABLED` is `true`: a kill switch you can flip in Settings without
  touching code. It had to stay off until HTTPS existed.

```yaml
    environment:
      name: production
      url: https://orrery.mohamedelkorchi.com
```
A GitHub **environment**:
- Its secrets (the SSH key) are only given to jobs that declare it.
- It is restricted to the `main` branch (step 13).
- The URL appears as a link on the run page.

```yaml
    concurrency:
      group: production
      cancel-in-progress: false
```
Only one job may touch production at a time, across all workflows (the Rollback workflow uses the same group). A
second deploy waits; it does not interrupt the first.

```yaml
    steps:
      - uses: actions/checkout@…
        with:
          persist-credentials: false
          sparse-checkout: deploy/ci
      - name: Pull by digest, switch blue/green, verify
        env:
          DEPLOY_HOST: ${{ vars.DEPLOY_HOST }}
          DEPLOY_KNOWN_HOSTS: ${{ vars.DEPLOY_KNOWN_HOSTS }}
          DEPLOY_SSH_KEY: ${{ secrets.DEPLOY_SSH_KEY }}
          DIGEST: ${{ needs.image.outputs.digest }}
        run: bash deploy/ci/deploy.sh "$DIGEST" "$GITHUB_SHA"
```
- `sparse-checkout: deploy/ci`: only the deploy scripts are needed, not the whole repo.
- `needs.image.outputs.digest` is the digest the image job published.
- `vars.*` are plain configuration values, while `secrets.*` are encrypted and masked as `***` in logs.

### `deploy/ci/deploy.sh`, line by line

```bash
SOURCE="${1:?…}"; REVISION="${2:?…}"          # sha256:<digest> (CI) or image.tar.gz (break-glass)
HOST="${DEPLOY_HOST:?DEPLOY_HOST is not set}"          # orrery-deploy@13.140.218.234
SITE="https://orrery.mohamedelkorchi.com"
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=15)
```
`SSH=(…)` is a bash **array**, so options with spaces stay intact. `ServerAliveInterval=15` keeps the connection
alive during the long upload.

```bash
if [ -n "${DEPLOY_SSH_KEY:-}" ]; then
  keys="$(mktemp -d)"; trap 'rm -rf "$keys"' EXIT
  printf '%s\n' "$DEPLOY_SSH_KEY" > "$keys/id"; chmod 600 "$keys/id"
  printf '%s\n' "${DEPLOY_KNOWN_HOSTS:?…}" > "$keys/known_hosts"
  SSH+=(-i "$keys/id" -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$keys/known_hosts")
  gateway() { "${SSH[@]}" "$HOST" "$*"; }
else
  gateway() { "${SSH[@]}" "$HOST" "SSH_ORIGINAL_COMMAND='$*' /usr/local/sbin/orrery-gateway"; }
fi
```
- **In CI** (a key is present):
  - write the key to a temporary private folder (deleted on exit by `trap`), readable only by us (`chmod 600`);
  - `IdentitiesOnly=yes` uses only this key;
  - `StrictHostKeyChecking=yes` with our own `known_hosts` means **refuse to connect if the server's identity is not
    exactly the one we recorded**. Without that, a fake server could receive the deploy (a man-in-the-middle attack).
- **Locally** (no key, root SSH): call the same gateway directly, faking the variable the restricted key would have
  set.

```bash
if [[ "$SOURCE" =~ ^sha256:([0-9a-f]{64})$ ]]; then
  gateway pull "$REVISION" "${BASH_REMATCH[1]}" </dev/null
else
  sum="$(sha256sum "$SOURCE" | cut -d' ' -f1)"
  gateway image "$REVISION" "$sum" < "$SOURCE"
fi
```
- **CI path:** `=~` matches a regular expression, and `BASH_REMATCH[1]` is the part in parentheses (the 64 hex
  characters). The server is told `pull <rev> <digest>` and downloads the image itself.
- **Break-glass path** (`npm run deploy` from your laptop): computes the archive's SHA-256 fingerprint, then sends
  `image <rev> <sum>` as the command and the archive as **stdin** (`<`). The server recomputes the hash and rejects
  the file if a single bit changed on the way. (This is how the cancelled first deploy ended: the cut-off upload was
  rejected with "archive checksum mismatch" and deleted, and nothing changed.)

```bash
gateway activate "$REVISION" </dev/null
```
Triggers the blue/green switch (step 8). `</dev/null` gives ssh an empty input, so it does not wait for keyboard
input.

```bash
for _ in $(seq 1 20); do
  served="$(curl -fsS --max-time 10 "$SITE/api/health?check=$REVISION" … | sed -n 's/.*"revision":"\([0-9a-f]*\)".*/\1/p' || true)"
  [ "$served" = "$REVISION" ] && break
  sleep 3
done
```
- Checks **from the outside world** (through Cloudflare, DNS and TLS) that the public site reports the new commit.
- `?check=…` makes the URL unique so no cache can answer with an old copy.
- `sed -n 's/…/\1/p'` extracts the revision value from the JSON. It retries for up to 60 s.

```bash
if [ "$served" != "$REVISION" ]; then echo "✗ …" >&2; exit 1; fi
curl -fsS --max-time 10 -o /dev/null "$SITE/"
curl -fsS --max-time 10 -o /dev/null "$SITE/studio"
```
Fails the job if the wrong version is live, and checks that the home page and the studio load (`-f` fails on an
HTTP error status). A failed job shows a red ✗ and GitHub emails you.

### `rollback.yml`

A second workflow with only `workflow_dispatch` (a manual button). It builds the same temporary key files and sends
the gateway `rollback`, then `status`. It uses the same `production` environment and concurrency group, so it can
never run at the same time as a deploy.

---

## 6. Step 6: scanners

### gitleaks: secrets in git history

gitleaks matches every line of every commit against patterns (AWS keys, private keys, "api_key = …", high-entropy
strings). The first scan reported one finding:

```
RuleID: generic-api-key   File: packages/core/src/catalog/defs/warehouses.ts   Line: 134
```
Reading the line showed `{ key: "scanThroughput2XS", label: "Throughput of a 2XS", … }`. It is a catalog parameter
**named** `key`, so it is a false positive. The fix is to allowlist **that exact finding**, not to turn the rule off.

File: [`.gitleaksignore`](../.gitleaksignore)
```
796e8fd22b4c9ba9cb2d24f7fe1f7f4d6851cf4d:packages/core/src/catalog/defs/warehouses.ts:generic-api-key:134
```
The format is `commit:file:rule:line`. Any *new* secret anywhere else still fails the build.

This guide itself then tripped the scanner. It quotes that same catalog line (section 6, above), and the next push
failed the Secret scan with `File: docs/DEPLOYMENT_GUIDE.md … generic-api-key`, which blocked the deploy. Its exact
fingerprint went into `.gitleaksignore` the same way, after checking that it was only the quote. That is the scanner
doing its job: it does not know the difference between a key and a document *about* a key, so a human decides,
for that one line only.

### Grype: known vulnerabilities (CVEs) in the image

Grype lists every package in the image (Debian packages and npm packages) and compares versions with vulnerability
databases. The first scan failed with High findings such as:

```
NAME             INSTALLED        FIXED-IN         TYPE  VULNERABILITY        SEVERITY
libpam0g         1.5.2-6+deb12u2  1.5.2-6+deb12u3  deb   CVE-2025-6020        High
sigstore         3.1.0            4.1.1            npm   GHSA-52v5-jr5w-gjxr  High
ip-address       10.1.0           10.3.1           npm   GHSA-mwp4-54f8-5fhr  High
```
How to read it:
- `INSTALLED` is what the image has, and `FIXED-IN` is the first safe version.
- `deb` packages come from Debian, `npm` packages from Node.

The investigation used `grype … -o json` to see **where** each package lives. Every npm finding was under
`/usr/local/lib/node_modules/npm/…`, which is npm's own internals bundled in the Node base image, and none were in
Orrery's dependencies. The fixes:
- **npm packages:** delete npm from the runtime image, since nothing uses it.
- **Debian packages:** `apt-get upgrade` pulls Debian's fixed versions.

The result was `No vulnerabilities found`.

**Lesson:** before suppressing a scanner finding, find out where it lives. Usually you can remove the thing instead of
ignoring it.

---

## 7. Step 7: giving CI a key that can do only one thing

The deploy job needs to log into the server. Giving GitHub the **root** key would mean that a leaked secret, or a
malicious change to a workflow, owns the server, including FIREBRIDGE and the portfolio. Instead there are four layers,
the same ones the portfolio uses:

### 7.1 A dedicated key pair

```bash
ssh-keygen -t ed25519 -N '' -C 'github-actions:Med-Dev-99/Orrery-Data-Studio' -f ~/.ssh/orrery-ci
```
- `-t ed25519`: a modern, short, strong key type.
- `-N ''`: no passphrase (a robot cannot type one; the secret store protects it instead).
- `-C …`: a comment, so you know later what the key is for.
- `-f`: the output file. `orrery-ci` is the **private** key (goes to GitHub, never shared otherwise) and
  `orrery-ci.pub` is the **public** key (goes to the server).

### 7.2 A user that can do nothing by itself

```bash
useradd --system --create-home --home-dir /var/lib/orrery-deploy --shell /bin/sh \
  --comment 'CI deploys of orrery.mohamedelkorchi.com' orrery-deploy
passwd -l orrery-deploy
```
- `--system` creates a service account (low uid, not a person).
- `passwd -l` locks the password, so key login is the only way in.
- The user is not in the `docker` group. Being in that group is equivalent to root, because Docker can mount the
  host's disk.

### 7.3 The key may run exactly one command

`/var/lib/orrery-deploy/.ssh/authorized_keys` contains one line:
```
restrict,command="/usr/bin/sudo -n /usr/local/sbin/orrery-gateway" ssh-ed25519 AAAA… github-actions:Med-Dev-99/Orrery-Data-Studio
```
- `restrict`: no terminal, no port forwarding, no agent forwarding, no X11. The key cannot be used to tunnel anywhere.
- `command="…"`: **whatever the client asks to run, sshd runs this instead.** The client's requested text is not
  executed. It is placed in the variable `SSH_ORIGINAL_COMMAND`, which the gateway reads and validates.
- `sudo -n`: run as root, and fail instead of prompting for a password (`-n` = non-interactive).

### 7.4 sudo allows exactly one program, with no arguments

`/etc/sudoers.d/orrery-cd`:
```
Defaults:orrery-deploy env_keep += "SSH_ORIGINAL_COMMAND"
orrery-deploy ALL=(root) NOPASSWD: /usr/local/sbin/orrery-gateway ""
```
- Line 1: sudo normally wipes environment variables, so this keeps the one variable the gateway needs.
- Line 2: user `orrery-deploy`, on any host (`ALL`), may run as `root`, without a password, **only**
  `/usr/local/sbin/orrery-gateway`, and the trailing `""` means "with no arguments".
- The file is installed only after `visudo -cqf` validated its syntax. A broken sudoers file can lock you out of sudo
  entirely.

### 7.5 sshd accepts the user

The server's sshd only lets in users listed in `AllowUsers` (root, dataadmin, the FIREBRIDGE and portfolio deploy users).
`/etc/ssh/sshd_config.d/10-orrery.conf`:
```
# orrery.mohamedelkorchi.com CI deploys: the key is forced to /usr/local/sbin/orrery-gateway
AllowUsers orrery-deploy
```
Before reloading sshd, `setup.sh` checks three things and reverts the file if any fails:
- `sshd -t`: the configuration is valid;
- the set of allowed users is exactly *the previous set + orrery-deploy*;
- `root` is still allowed.

A bad sshd config can lock **you** out of your server, which is why every check exists. `systemctl reload ssh` keeps
existing sessions open, unlike a restart.

### 7.6 Proof

After setup I tested the CI key directly:
```bash
ssh -i ~/.ssh/orrery-ci orrery-deploy@13.140.218.234 status          → {"state": "not_deployed", …}
ssh -i ~/.ssh/orrery-ci orrery-deploy@13.140.218.234 'id; cat /etc/shadow'
                                                                       → rejected: unsupported command
ssh -i ~/.ssh/orrery-ci orrery-deploy@13.140.218.234 -tt               → PTY allocation request failed
```
**Always test a restriction by trying to break it.**

### 7.7 Trusting the server: `known_hosts`

The other direction matters too: CI must be sure it talks to *your* server. The server's public host key
(`/etc/ssh/ssh_host_ed25519_key.pub`) is stored in the GitHub variable `DEPLOY_KNOWN_HOSTS`. I compared it with the key
my own machine already trusted before saving it.

---

## 8. Step 8: the deploy gateway

File: [`deploy/server/orrery-gateway`](../deploy/server/orrery-gateway), a Python script installed root-owned at
`/usr/local/sbin/orrery-gateway`. It is the only thing CI can run, so it must check everything.

### Constants

```python
ROOT = Path('/opt/orrery')                      # everything Orrery owns on the server
COMPOSE = ROOT / 'compose.yaml'                 # how to run the container (step 9)
RECEIPT = ROOT / 'deployment.json'              # what is live + history
LOG = ROOT / 'logs' / 'gateway.log'             # every step, for debugging
REPO = 'https://github.com/Med-Dev-99/Orrery-Data-Studio'   # expected OCI source label
IMAGE = 'orrery-studio'                         # the only image name it will ever load
COLOURS = ('orrery-blue', 'orrery-green')       # the two slots
SITE = 'orrery.mohamedelkorchi.com'
MAX_BYTES = 512 * 1024**2                       # refuse uploads over 512 MB
KEEP_IMAGES = 3                                 # images kept for rollback
REVISION = re.compile(r'[0-9a-f]{40}')          # a revision must be a 40-char hex SHA
ENV = {'PATH': '/usr/local/sbin:…', 'HOME': '/root'}   # clean environment for every command
```

### `main()`: validating the request

```python
if os.geteuid() != 0: raise PermissionError(...)
args = shlex.split(os.environ.get('SSH_ORIGINAL_COMMAND', ''))
```
- It must run as root (through sudo).
- `shlex.split` turns the client's text into a list of words safely, the way a shell would, but **without** running
  a shell. So `"; rm -rf /"` is just a weird word, never a command.

```python
if args == ['status']: print(receipt()); return
with (ROOT / 'deployment.lock').open('a') as lock:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)      # → "another deployment is in progress"
```
`status` is read-only and needs no lock. Everything else takes an **exclusive lock** first, so two deploys can never
run at once (`LOCK_NB` fails immediately instead of waiting).

```python
if len(args) == 3 and args[0] == 'pull' and REVISION.fullmatch(args[1]) and re.fullmatch(r'[0-9a-f]{64}', args[2]):
    pull(args[1], args[2])
elif len(args) == 3 and args[0] == 'image' and REVISION.fullmatch(args[1]) and re.fullmatch(r'[0-9a-f]{64}', args[2]):
    receive(args[1], args[2])
elif len(args) == 2 and args[0] == 'activate' and REVISION.fullmatch(args[1]):
    activate(args[1])
elif args == ['rollback']: …
else: raise ValueError('unsupported command …')
```
An **allowlist**: exactly these five shapes, with each argument matched against a strict pattern
(`fullmatch` = the whole string). Anything else is rejected. This is the "unsupported command" you saw in 7.6.

### `pull(rev, digest)`: how CI's image arrives

```python
REGISTRY = 'ghcr.io/med-dev-99/orrery-data-studio'
ref = f'{REGISTRY}@sha256:{digest}'
run('docker', 'pull', '--quiet', ref, timeout=900)
run('docker', 'tag', ref, f'{IMAGE}:{rev}')
verify_image(rev)          # on failure the new tag is removed again
run('docker', 'image', 'rm', ref, check=False)
```
- The **repository is hard-coded**. CI only chooses the digest, so the key cannot make the server pull some other
  image from the internet.
- Pulling `@sha256:<digest>` downloads exactly the bytes CI tested, no matter what anyone did to the tags since.
- It tags the result `orrery-studio:<rev>`, the only name the rest of the gateway uses.
- It verifies the OCI labels (the same check as for uploads), then drops the long registry name.

### `receive(rev, digest)`: accepting an uploaded image safely (break-glass)

```python
while chunk := sys.stdin.buffer.read(1024**2):
    size += len(chunk)
    if size > MAX_BYTES: raise ValueError('image archive exceeds the size limit')
    sha.update(chunk); out.write(chunk)
if sha.hexdigest() != digest: raise ValueError('archive checksum mismatch')
```
Reads the upload 1 MB at a time while counting (so a huge upload cannot fill the disk) and hashing. If the hash does
not equal what CI announced, the file is rejected.

```python
check_archive(partial, rev)
```
Opens the tar and reads `manifest.json`, which lists the images inside. It must contain **exactly one** image tagged
`orrery-studio:<rev>`. Without this, an archive could carry an image tagged e.g. `firebridge-airflow:…`, and
`docker load` would silently replace FIREBRIDGE's image. The `index.json` check covers the newer archive format the
same way.

```python
run('docker', 'load', '--input', str(partial), timeout=600)
verify_image(rev)
```
Loads it into Docker, then reads the image's labels: `source` must be this repository and `revision` must be `rev`
(the labels from the Dockerfile, step 2). The temporary file is deleted in `finally:` whatever happens.

### `activate(rev)`: the blue/green switch

```python
old = [p for p in COLOURS if containers(p, running_only=True)]
target = 'orrery-green' if 'orrery-blue' in old else 'orrery-blue'
```
If blue is running, the new version goes to green, and vice versa. On the first deploy nothing runs, so it uses blue.

```python
run('docker', 'compose', '-p', target, '-f', str(COMPOSE), 'up', '-d', '--wait', '--wait-timeout', '120',
    env={'ORRERY_IMAGE': image}, timeout=180)
```
- Starts the new container from `compose.yaml` under project name `orrery-green` (or blue).
- `ORRERY_IMAGE` fills in `${ORRERY_IMAGE}` in the compose file.
- `--wait` returns only once the **healthcheck** passes, or fails after 120 s.

```python
if run('docker', 'exec', cid, 'node', '-e', READ_REVISION) != rev: raise RuntimeError(...)
```
Asks the new container itself which revision it reports, before any user can see it. If anything fails here, the
new container is removed (`except:` block) and the old one was never touched.

```python
time.sleep(12)
```
Both containers now share the network alias `orrery-app`. Nginx re-resolves that name every 10 s (`valid=10s` in the
proxy config), so after 12 s Nginx knows about the new container.

```python
run('docker', 'stop', '-t', '10', *stopped)
```
Stops the old colour, giving it 10 s to finish in-flight requests. From now on only the new container answers.

```python
while (served := public_revision()) != rev and time.monotonic() < deadline: time.sleep(2)
```
`public_revision()` runs `curl --resolve orrery.mohamedelkorchi.com:443:127.0.0.1 https://…/api/health`. That means
"connect to this machine's port 443 but behave as if DNS said so". It tests the **real proxy, real TLS and real
routing** without depending on Cloudflare, and it retries for up to 45 s.

```python
if served != rev:
    run('docker', 'start', *stopped)          # bring the old version back
    run('docker', 'rm', '-f', *containers(target))
    raise RuntimeError('… previous release restored')
```
**Automatic rollback:** if the site does not serve the new version through the proxy, the old container is restarted
and the new one removed. Users get the previous version back within seconds.

```python
run('docker', 'rm', *stopped)
RECEIPT.write_text(json.dumps({'state': 'active', 'revision': rev, 'project': target, 'history': history, …}))
prune(history[:KEEP_IMAGES])
```
Removes the old container, but keeps its **image**, so a rollback is instant. It writes the receipt (newest revision
first in `history`) and deletes images older than the last three.

### `rollback`

Reads `history`, takes the second entry (the previous revision) and calls `activate()` on it, with the same checks.

---

## 9. Step 9: how the container runs in production

File: [`deploy/server/compose.yaml`](../deploy/server/compose.yaml), installed at `/opt/orrery/compose.yaml`.

```yaml
services:
  studio:
    image: ${ORRERY_IMAGE:?set by orrery-gateway}
```
The image comes from a variable set by the gateway. `:?` makes compose refuse to start if it is missing, so nobody
can accidentally run "some" image.

```yaml
    restart: unless-stopped
```
If the app crashes or the server reboots, Docker restarts it, unless it was stopped on purpose (as the gateway does).

```yaml
    user: '1000:1000'
    read_only: true
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    tmpfs: ['/tmp:size=64m,mode=1777']
```
The hardening from step 4, now enforced for real. `mode=1777` is the standard permission of `/tmp`: everyone can write,
but only owners can delete their files.

```yaml
    environment:
      NODE_ENV: production
```
Deliberately **no `ANTHROPIC_API_KEY`**. `/api/agent` is reachable by the whole internet, so with a key anyone could
spend your money.

```yaml
    networks:
      web:
        aliases: [orrery-app]
```
- Joins the network the Nginx proxy is on, under the DNS name `orrery-app`.
- Blue and green both use this alias, so Nginx does not need to know which colour is live. Docker's DNS answers with
  whichever containers exist.

```yaml
    mem_limit: 384m
    cpus: 1.0
    pids_limit: 128
```
Limits: at most 384 MB of RAM, one CPU and 128 processes. Your server is shared, so a bug in Orrery must not slow down
FIREBRIDGE.

```yaml
    healthcheck:
      test: [CMD, node, -e, "fetch('http://127.0.0.1:4173/api/health')…"]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 20s
      start_interval: 1s
```
Same idea as the Dockerfile `HEALTHCHECK`. `start_interval: 1s` checks every second during startup, so `--wait`
returns as soon as the app is up instead of after 30 s.

```yaml
    logging:
      driver: json-file
      options: {max-size: '10m', max-file: '3'}
```
Container logs rotate: at most 3 files of 10 MB. Without this, logs grow until the disk is full.

```yaml
networks:
  web:
    external: true
    name: firebridge-webapp_web
```
`external: true` means "this network already exists (FIREBRIDGE created it); join it, never create or delete it".

**Note what is missing:** there is no `ports:` section. The container is not reachable from the internet directly, only
through the proxy.

---

## 10. Step 10: the reverse proxy and HTTPS

### How a request reaches the studio

1. A browser asks DNS for `orrery.mohamedelkorchi.com` and gets Cloudflare's IPs (step 12).
2. Cloudflare connects to your server on port 443.
3. Docker forwards host port 443 to port 8443 in the `firebridge-webapp-proxy-1` container (Nginx).
4. Nginx picks the `server { }` block whose `server_name` matches the requested host name.
5. That block forwards the request to `orrery-app:4173`.

### `deploy/proxy/http.conf` (port 80, plain HTTP)

```nginx
    # >>> orrery: orrery.mohamedelkorchi.com (http) >>> managed by github.com/Med-Dev-99/Orrery-Data-Studio deploy/
```
A **marker**. The installer searches for it to know whether the block is already installed, and a human reading the
shared file knows who owns this part.

```nginx
    server {
        listen 8080;
        server_name orrery.mohamedelkorchi.com;
```
The proxy container listens on 8080 internally (Docker maps host port 80 to it). This block handles requests for our
host name only.

```nginx
        location ^~ /.well-known/acme-challenge/ { root /var/www/letsencrypt; }
```
Let's Encrypt proves you control the domain by asking for a file at
`http://orrery.mohamedelkorchi.com/.well-known/acme-challenge/<token>`. `certbot` writes that file into
`/var/www/letsencrypt` and Nginx serves it. `^~` means "if the path starts with this, stop looking at other rules".

```nginx
        location / { return 308 https://orrery.mohamedelkorchi.com$request_uri; }
    }
```
Everything else is redirected to HTTPS. `308` is a permanent redirect that keeps the method (a POST stays a POST), and
`$request_uri` keeps the path and query.

### `deploy/proxy/https.conf` (port 443)

```nginx
    server {
        listen 8443 ssl;
        http2 on;
        server_name orrery.mohamedelkorchi.com;
        ssl_certificate /etc/letsencrypt/live/orrery.mohamedelkorchi.com/fullchain.pem;
        ssl_certificate_key /etc/letsencrypt/live/orrery.mohamedelkorchi.com/privkey.pem;
```
- HTTPS on internal port 8443 (host 443), with HTTP/2.
- `fullchain.pem` is our certificate plus Let's Encrypt's intermediate certificate, and `privkey.pem` is the secret
  key. `live/` always points to the newest files after a renewal.

Security headers (the browser enforces them):
```nginx
        add_header Strict-Transport-Security 'max-age=31536000' always;
```
HSTS: "for one year, only ever connect to me over HTTPS". It defeats downgrade attacks. `always` adds the header even
on error pages.
```nginx
        add_header X-Content-Type-Options nosniff always;
```
The browser must trust the declared content type and never guess (stops a disguised file from running as a script).
```nginx
        add_header X-Frame-Options DENY always;
```
No other site may embed the studio in an `<iframe>` (prevents click-jacking).
```nginx
        add_header Referrer-Policy strict-origin-when-cross-origin always;
        add_header Permissions-Policy 'camera=(), microphone=(), geolocation=()' always;
```
Send only the domain (not full URLs) to other sites. The page can never ask for the camera, microphone or location.
```nginx
        add_header Content-Security-Policy "default-src 'self'; script-src 'self' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' https://cloudflareinsights.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'" always;
```
CSP is an allowlist of where the page may load things from. Even if an attacker managed to inject HTML, the browser
would refuse to run scripts from anywhere else.

| Directive | Why this value |
|---|---|
| `default-src 'self'` | By default, only this origin. |
| `script-src 'self' https://static.cloudflareinsights.com` | Our bundled JS, plus the Cloudflare Web Analytics beacon (see below). No inline scripts, no other CDNs. |
| `style-src 'self' 'unsafe-inline'` | React sets inline `style=""` attributes, so they must be allowed. |
| `img-src 'self' data: blob:` | Our images, inline `data:` images and generated blobs (exports). |
| `font-src 'self' data:` | IBM Plex is bundled with the app. |
| `worker-src 'self' blob:` | The simulation engine runs in a Web Worker. |
| `connect-src 'self' https://cloudflareinsights.com` | `fetch` may only call our own API, plus the analytics beacon's report endpoint. |
| `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`, `form-action 'self'` | Close old attack paths: plugins, `<base>` tricks, embedding, posting forms elsewhere. |

> **How the Cloudflare exception was found.** The first version allowed only `'self'`. After the first deploy, a
> headless browser opened the live site and printed the console errors. There were two:
> `Loading the script 'https://static.cloudflareinsights.com/beacon.min.js…' violates … "script-src 'self'"`.
> Cloudflare Web Analytics is enabled for the whole `mohamedelkorchi.com` zone, so Cloudflare **injects** its beacon
> into every HTML page it proxies, even though our code never includes it. The fix allows exactly that one script
> origin and its report endpoint, nothing wider. **Lesson: test the real public URL in a real browser and read the
> console; CSP problems only show up there.**

```nginx
        location ^~ /.well-known/acme-challenge/ { root /var/www/letsencrypt; }
```
Also served over HTTPS, so renewals still work if Cloudflare ever redirects HTTP to HTTPS.

```nginx
        location / {
            resolver 127.0.0.11 valid=10s ipv6=off;
            set $orrery_upstream http://orrery-app:4173;
            proxy_pass $orrery_upstream;
```
- `127.0.0.11` is Docker's internal DNS server. With the address in a **variable**, Nginx looks up `orrery-app` when a
  request arrives (cached 10 s), not once at startup.
- That has two effects:
  1. Nginx starts even if Orrery is down (otherwise one missing app would break the proxy for *every* site);
  2. it notices the blue/green switch within 10 s.

```nginx
            proxy_http_version 1.1;
            proxy_set_header Connection '';
```
HTTP/1.1 with an empty `Connection` header lets Nginx reuse connections to the app (keep-alive).

```nginx
            proxy_set_header Host $host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $remote_addr;
            proxy_set_header X-Forwarded-Proto https;
```
Tells the app the original host name, client IP and that the visitor used HTTPS. Without `Host`, the app's
same-origin check for `/api/agent` would see the wrong host.

```nginx
            proxy_connect_timeout 1s;
            proxy_next_upstream error timeout;
            proxy_read_timeout 60s;
        }
```
- `proxy_connect_timeout 1s`: give up connecting to an address after 1 s. Containers on the same host connect in
  well under a millisecond, so 1 s only ever expires for a container that no longer exists.
- `proxy_next_upstream error timeout`: if that happens, try the next address the name resolved to.
- `proxy_read_timeout 60s`: give up on a silent app after 60 s.

> **Why 1 s and not 5 s: measured, not guessed.** The first version used 5 s. During the first blue → green deploy, a
> probe hit the site every second, and two requests failed right after the old colour stopped. The proxy log said
> `upstream timed out (110: Operation timed out) while connecting to upstream … upstream: "http://172.20.0.6:4173/"`:
> that was blue's address. Nginx still had it cached (the resolver keeps answers for 10 s), so it waited 5 s on a
> container that was gone before trying green. With 1 s, the next deploy (green → blue) was probed **from the server
> itself** every half second: **767 requests, 0 errors**; four requests right after the switch took about 1 s, all
> others were instant. (Probing from the server removes the internet from the measurement. From a laptop, even with
> no deploy running, about 2 in 60 requests timed out on the way, which says nothing about the server.)

```nginx
        location = /api/agent {
            …
            proxy_buffering off;
            proxy_read_timeout 600s;
        }
```
`= /api/agent` is an exact match. The AI architect streams events (server-sent events). With `proxy_buffering off`,
Nginx forwards each event immediately instead of collecting the whole response, and the timeout is 10 minutes
because a design session is long.

### `deploy/proxy/install.py`: changing a shared file safely

The proxy file also serves FIREBRIDGE and your portfolio. One typo would take all three sites down. The installer
therefore follows this exact procedure:

1. **Check the neighbours first.** `ogote.com` and `mohamedelkorchi.com` must answer 200 *before* anything changes.
   Otherwise it stops, so you never get blamed for, or confused by, an outage that already existed.
2. **Insert the block** before the final `}` of the `http { }` section. If the marker is already there, it compares
   the installed block (from its `>>>` line to its `<<<` line) with the file in the repo. If they are the same,
   nothing changes; if they differ, the old block is replaced. That is how the CSP change above was rolled out.
   Running it twice changes nothing (idempotent).
3. **Test in a throwaway container:** it runs `nginx -t` (syntax and certificate check) on the *candidate* file using
   the proxy's own image, attached to the same network. The live proxy is not touched yet.
4. **Back up** the live file as `nginx.proxy.conf.bak-orrery-<timestamp>`.
5. **Write in place.** The proxy container mounts this single file, and writing a new file (new inode) would leave
   the container reading the old one.
6. `nginx -t` again **inside the running proxy**, then `nginx -s reload`: a graceful reload where new workers start
   with the new config while old ones finish their requests. Zero downtime.
7. **Check the neighbours again.** If either fails, it restores the old text, reloads and exits with an error.

For the `https` phase it first runs certbot if the certificate is missing:
```bash
certbot certonly --non-interactive --agree-tos --register-unsafely-without-email \
  --webroot -w /var/www/letsencrypt --cert-name orrery.mohamedelkorchi.com -d orrery.mohamedelkorchi.com
```
- `certonly` gets the certificate but does not edit any web server config (we manage the config ourselves).
- `--webroot -w …` puts the challenge file in the folder Nginx serves (the `acme-challenge` block above).
- `--cert-name` gives it its own name, so the portfolio's certificate is never touched.
- The server's `certbot.timer` renews all certificates automatically. A deploy hook
  (`/etc/letsencrypt/renewal-hooks/deploy/firebridge-proxy`) then reloads the proxy.
- I verified renewal with `certbot renew --cert-name orrery.mohamedelkorchi.com --dry-run`:
  "all simulated renewals succeeded".

---

## 11. Step 11: installing it on the server

File: [`deploy/server/setup.sh`](../deploy/server/setup.sh), run from your laptop with root SSH
(`npm run server:setup`). It is **idempotent**: you can run it any number of times, and it only changes what is
missing or different.

```bash
HOST="${DEPLOY_HOST:-root@13.140.218.234}"
```
`:-` gives a default. You can target another server with `DEPLOY_HOST=root@x npm run server:setup`.

```bash
while [ $# -gt 0 ]; do case "$1" in --ci-key) CI_KEY="$2"; shift 2 ;; --proxy) PROXY="$2"; shift 2 ;; … esac; done
```
Simple option parsing: `$#` is the number of arguments, `shift 2` consumes an option and its value.

```bash
STAGE="$(ssh "$HOST" 'mktemp -d /tmp/orrery-setup.XXXXXX')"
trap 'ssh "$HOST" "rm -rf $STAGE"' EXIT
scp deploy/server/orrery-gateway deploy/server/compose.yaml "$HOST:$STAGE/"
```
Creates a random temporary folder on the server, removed at the end, and uploads the files there first. Nothing is
installed until it has been checked.

```bash
ssh "$HOST" bash -s -- "$STAGE" "$PROXY" <<'REMOTE'
…
REMOTE
```
Runs the block between the `REMOTE` markers on the server as a bash script (`bash -s` reads the script from stdin;
`--` then passes arguments). The quotes around `'REMOTE'` stop your *local* shell from expanding `$` variables inside.

Inside, in order:

| Command | Effect |
|---|---|
| `python3 -c "import ast…; ast.parse(…)"` | The gateway must at least be valid Python before it replaces the old one. |
| `install -o root -g root -m 0755 … /usr/local/sbin/orrery-gateway` | Copies with owner root and mode `rwxr-xr-x`: everyone can run it, only root can change it. `install` sets owner, mode and content in one step. |
| `install -d -m 0700 /opt/orrery/logs` | Creates the log folder, readable by root only. |
| `ORRERY_IMAGE=check docker compose -f /opt/orrery/compose.yaml config --quiet` | Validates the compose file without starting anything. |
| `useradd …` / `passwd -l` | The deploy user (7.2), created only if missing. |
| `authorized_keys` with `restrict,command=…` | The CI key (7.3), mode 0600 owned by the user, as sshd requires. |
| `visudo -cqf` then `install -m 0440 … /etc/sudoers.d/orrery-cd` | The sudo rule (7.4), validated first. 0440 is the mode sudo requires. |
| `sshd -T`, `sshd -t`, compare user sets, `systemctl reload ssh` | The sshd change (7.5) with automatic revert. |
| `python3 /opt/orrery/proxy/install.py "$PROXY"` | With `--proxy`, the safe proxy install (step 10). |

At the end it prints the server's host-key line for `DEPLOY_KNOWN_HOSTS`.

I ran it twice:
1. `--ci-key ~/.ssh/orrery-ci.pub --proxy http` (before DNS existed: the HTTP block works without a certificate);
2. `--proxy https` once DNS existed: certificate plus HTTPS block.

---

## 12. Step 12: DNS on Cloudflare

You added: **A `orrery` → `13.140.218.234`, proxied (orange cloud).**

- **A record:** "this name resolves to this IPv4 address". `orrery` means `orrery.mohamedelkorchi.com`.
- **Proxied:** visitors actually receive Cloudflare's addresses (`dig` showed `172.67.175.44`, `104.21.40.37`).
  Cloudflare receives the traffic, filters attacks, caches static files and forwards to your server. It also hides
  your server's real IP.
- Cloudflare's certificate covers the browser ↔ Cloudflare connection. Our Let's Encrypt certificate covers the
  Cloudflare ↔ server connection, so traffic is encrypted end to end.

How I checked it before requesting the certificate:
```bash
dig +short A orrery.mohamedelkorchi.com                     # does the name exist yet?
curl -s -o /dev/null -w "%{http_code}" --resolve orrery.mohamedelkorchi.com:80:172.67.175.44 \
  http://orrery.mohamedelkorchi.com/.well-known/acme-challenge/probe          # → 404
```
- `--resolve name:port:ip` skips DNS. My laptop had cached the earlier "this name does not exist" answer, so I
  pointed curl at Cloudflare's IP directly.
- A **404 from Nginx** on the challenge path proved the whole chain worked: Cloudflare → server → our HTTP block →
  webroot folder. "Not found" was the expected answer for a fake token, which made it safe to ask Let's Encrypt.

---

## 13. Step 13: GitHub environment, secrets and variables

```bash
R=Med-Dev-99/Orrery-Data-Studio
echo '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}' \
  | gh api -X PUT repos/$R/environments/production --input -
gh api -X POST repos/$R/environments/production/deployment-branch-policies -f name=main -f type=branch
```
Creates the `production` environment and allows **only the `main` branch** to deploy to it. A workflow running for
any other branch cannot read its secret, even if someone edits the YAML in a pull request.

```bash
gh secret set DEPLOY_SSH_KEY --env production -R $R < ~/.ssh/orrery-ci
```
Uploads the private key as an encrypted **environment secret**. GitHub never shows it again, and it is masked in logs.

```bash
gh variable set DEPLOY_HOST --env production -R $R --body 'orrery-deploy@13.140.218.234'
gh variable set DEPLOY_KNOWN_HOSTS --env production -R $R --body "13.140.218.234 ssh-ed25519 AAAA…"
gh variable set DEPLOY_ENABLED -R $R --body true
```
Variables are not secret, just configuration. `DEPLOY_ENABLED` is a **repository** variable, not an environment one.
GitHub evaluates the deploy job's `if:` before the job enters the environment, so environment variables are not
visible at that point.

You can see all of this in GitHub → Settings → Environments → production, and Settings → Secrets and variables →
Actions.

---

## 14. Step 14: the first deploy, minute by minute

What happened when I ran `gh workflow run ci.yml --ref main` after enabling deploys:

| Time | Where | What |
|---|---|---|
| 0:00 | GitHub | Three runners start: **test** and **secrets** in parallel; **image** waits for test. |
| ~1:30 | test | `npm ci`, typecheck, 122 tests, web build → ✓ |
| ~0:30 | secrets | gitleaks scans ~350 commits → no leaks ✓ |
| ~2–3 min | image | Docker build (cached layers), smoke test 19/19 ✓, Grype: no vulnerabilities ✓, push to ghcr.io, read the digest |
| next | deploy | Waits for image **and** secrets, enters `production` |
| ~3 s | → server | `ssh orrery-deploy@… pull <sha> <digest>`: the gateway pulls `ghcr.io/…@sha256:<digest>`, tags it, checks labels → `{"image": "pulled", …}` |
| | → server | `activate <sha>`: nothing running yet, so the target is **orrery-blue**. `docker compose up --wait` → healthy → in-container revision ✓ → 12 s wait → public check through the proxy ✓ → receipt written |
| last | runner | `curl https://orrery.mohamedelkorchi.com/api/health` reports the commit ✓, `/` ✓, `/studio` ✓ → **job green** |

The real first deploy (commit `b6f08b7`, 2026-11-30): test 38 s and secret scan 14 s (in parallel), image job
2 min 16 s, deploy job **35 s** (pull 19:02:56, blue started 19:02:59, live and verified 19:03:15).

From then on: **every `git push` to `main` repeats this table**, and the next deploy goes to **green**, then blue,
and so on.

---

## 15. Day-to-day operations

| I want to… | Do this |
|---|---|
| Ship a change | `git push` (to `main`). Watch it: `gh run watch` or the Actions tab. |
| Test a change without shipping | Push a branch and open a pull request: everything runs except publish and deploy. |
| Know what is live | `curl -s https://orrery.mohamedelkorchi.com/api/health` (the `revision` field), or `ssh root@13.140.218.234 'SSH_ORIGINAL_COMMAND=status /usr/local/sbin/orrery-gateway'` |
| Go back to the previous version | GitHub → Actions → **Rollback** → Run workflow |
| See why a deploy failed | The red job's log in Actions, then `ssh root@13.140.218.234 'tail -50 /opt/orrery/logs/gateway.log'` |
| See the app's own logs | `ssh root@13.140.218.234 'docker logs --tail 50 $(docker ps -q --filter label=com.docker.compose.project=orrery-blue --filter label=com.docker.compose.project=orrery-green)'` |
| Pause automatic deploys | Settings → Variables → `DEPLOY_ENABLED` = `false` |
| Deploy when GitHub is down | `npm run deploy` (needs a clean git tree; same smoke test and gateway) |
| Change the server-side files | Edit `deploy/server/*`, commit, then `npm run server:setup` |
| Revoke CI's access | Delete `/var/lib/orrery-deploy/.ssh/authorized_keys` on the server and the `DEPLOY_SSH_KEY` secret |

---

## 16. Practice exercises

Ordered from completely safe to touching production. Do them in order. Each has a goal, the steps, and what you
should observe.

### Level 1: on your laptop only (nothing can break)

**1. Build and run the production image yourself.**
```bash
docker build --build-arg GIT_SHA=$(git rev-parse HEAD) -t orrery-studio:test .
docker run --rm -p 4173:4173 orrery-studio:test
curl -s localhost:4173/api/health          # in another terminal: revision = your commit
```
Observe: the second build is much faster (layer cache). Change one `.ts` file and rebuild: which steps re-run? Why
not `npm ci`?

**2. Run the smoke test, then make it fail on purpose.**
```bash
bash deploy/ci/smoke-test.sh orrery-studio:test $(git rev-parse HEAD)          # 19 ✓
bash deploy/ci/smoke-test.sh orrery-studio:test 0000000000000000000000000000000000000000
```
Observe: the revision checks fail and the container log is printed. That is exactly what would stop a bad deploy.

**3. Feel the hardening.**
```bash
docker run --rm --read-only --user 1000:1000 --entrypoint sh orrery-studio:test -c 'touch /app/x; id'
```
Observe: "Read-only file system" and `uid=1000`. Now remove `--read-only` and run it again. What changed?

**4. Run the scanners locally.**
```bash
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock anchore/grype:v0.121.3 orrery-studio:test --only-fixed
docker run --rm -v "$PWD:/repo:ro" -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory \
  -e GIT_CONFIG_VALUE_0='*' ghcr.io/gitleaks/gitleaks:v8.30.1 git /repo --redact
```
Then build the image **without** the `rm -rf …npm` line (comment it out in a copy of the Dockerfile) and scan again:
the npm CVEs come back.

**5. Read a real gateway with fake input.** Without running it, read `deploy/server/orrery-gateway` and predict what
happens for each `SSH_ORIGINAL_COMMAND`: `status`, `image abc def`, `activate $(sha) ; reboot`, `rollback` on a fresh
server. Check your answers against the code (`REVISION.fullmatch`, `shlex.split`, the `history` length check).

### Level 2: GitHub only (production untouched)

**6. Open a pull request.** Create a branch, change a word in the landing page, push, and open a PR.
Observe: test, secrets and image run, but *Package*, *Publish* and *Deploy* are skipped (the `if:` conditions).

**7. Break CI on purpose in that PR.** Make a test fail (e.g. change an expected number in a test), push.
Observe: test is red, so image never runs (`needs: test`) and nothing could ship. Revert.

**8. Pretend to leak a secret in the PR.** Add a file containing a fake key, e.g. `aws_secret_access_key =
"AKIAIOSFODNN7EXAMPLE"`. Observe: Secret scan fails. Then **close the PR without merging and delete the branch**. Ask
yourself: is the fake key still in the git history of that branch? (Yes, which is why real secrets must be *rotated*,
not just deleted.)

### Level 3: read-only on the server

**9. Explore without changing anything.**
```bash
ssh root@13.140.218.234
cat /opt/orrery/deployment.json                          # what is live, history
tail -30 /opt/orrery/logs/gateway.log                    # the last deploy, step by step
docker ps --filter label=com.docker.compose.project=orrery-blue --filter label=com.docker.compose.project=orrery-green
docker inspect $(docker ps -q --filter label=com.docker.compose.project=orrery-blue) --format '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.Memory}} {{.Config.User}}'
grep -n ">>> orrery" -A3 /opt/firebridge/webapp/nginx.proxy.conf
cat /var/lib/orrery-deploy/.ssh/authorized_keys | cut -c1-90
cat /etc/sudoers.d/orrery-cd
```
Observe each item from steps 7–10 for real.

**10. Try to misuse the CI key** (you still have `~/.ssh/orrery-ci` until you delete it):
```bash
ssh -i ~/.ssh/orrery-ci orrery-deploy@13.140.218.234 status
ssh -i ~/.ssh/orrery-ci orrery-deploy@13.140.218.234 'docker ps'
ssh -i ~/.ssh/orrery-ci -L 8080:localhost:8080 orrery-deploy@13.140.218.234 status    # port forward refused
```

### Level 4: production (safe, reversible)

**11. Ship a visible change.** Change a word on the landing page, commit, push to `main`. Watch the run
(`gh run watch`). When it is green, reload the site. Then check the colour switched:
`cat /opt/orrery/deployment.json` → `project` changed from blue to green (or back).

**12. Watch a zero-downtime switch.** Before pushing your next change, run this in a terminal and leave it running:
```bash
while true; do printf '%s ' "$(date +%T)"; curl -s https://orrery.mohamedelkorchi.com/api/health | grep -o '"revision":"[0-9a-f]\{7\}'; sleep 1; done
```
Push. Observe: the revision changes from old to new **without a single failed line**. For a few seconds both revisions
alternate (both colours answer during the overlap), and one or two requests may take about 1 s (the proxy moving off
the stopped colour). If you see an occasional failure *outside* the switch, it is your connection. Run the loop on the
server with `--resolve orrery.mohamedelkorchi.com:443:127.0.0.1` to take the internet out of the test (section 10).

**13. Roll back and forward.** Actions → Rollback → Run workflow. Check `/api/health` (old revision is back). Then
Actions → CI/CD → Run workflow on `main` to redeploy the latest.

**14. Watch the automatic rollback protect you** (advanced). On a branch, make the server answer the wrong revision
(e.g. in `server.ts` return `revision: "broken"`), merge to `main`. Observe: the smoke test already fails in CI
(revision mismatch), so it never reaches the server. That is the first safety net. The gateway's public check is the
second net, for problems that only appear behind the real proxy. Revert the change.

### Level 5: rebuild it yourself

**15. Deploy a second toy app the same way**, e.g. `hello.mohamedelkorchi.com` serving a one-page Nginx image. You
will need: a Dockerfile with OCI labels, a compose file on the shared network with its own alias, a copy of the
gateway with different constants, a deploy user, a sudo rule, an sshd drop-in, proxy blocks with their own markers, a
certificate, a DNS record, a workflow and an environment. If you can do this alone, you understand the whole system.
Then remove it completely with the commands at the end of `deploy/README.md`, which is a good exercise too.

---

## 17. Troubleshooting

| Symptom | Likely cause | Where to look / fix |
|---|---|---|
| CI red at **Typecheck · tests** | Code problem | The failing step's log; reproduce with `npm test` locally |
| CI red at **Secret scan** | Something secret-looking was committed | gitleaks output (file, line, commit). If real: rotate the secret. If false positive: add its fingerprint to `.gitleaksignore` |
| CI red at **Vulnerability scan** | A new CVE with a fix in the base image or a dependency | Grype table: `FIXED-IN` column. Update the dependency or base image; `-o json` shows the package path |
| CI red at **Smoke test** | The image does not start or behave under hardening | The printed container log, e.g. writing outside `/tmp` on a read-only FS |
| Deploy: `Host key verification failed` | The server was reinstalled or `DEPLOY_KNOWN_HOSTS` is wrong | Re-read the host key (step 13) |
| Deploy: `Permission denied (publickey)` | The key was revoked or `authorized_keys` changed | `npm run server:setup -- --ci-key …` with a new key, then update the secret |
| Deploy: `step failed: docker pull` | The registry was unreachable or the package became private | `gateway.log`; check the package visibility on GitHub (it must stay public), or deploy with `npm run deploy` |
| Deploy: `another deployment is in progress` | Two deploys overlapped (rare, due to concurrency) | Re-run later |
| Deploy: `public check failed … previous release restored` | New version broke only behind the proxy | `gateway.log`, `docker logs` of the removed colour; the old version is live again |
| Site shows **502 Bad Gateway** | No Orrery container running | `docker ps`; run `status`, then Rollback or redeploy |
| Site shows Cloudflare error **521/522** | The server or proxy is unreachable | Is the proxy container up? `docker ps \| grep proxy` |
| Browser console: `… violates the following Content Security Policy directive` | A script/connection from an origin the CSP does not allow (e.g. something Cloudflare injects) | Decide if it is wanted; if so, add that exact origin in `deploy/proxy/https.conf`, then `npm run server:setup -- --proxy https` |
| Certificate expired | Renewal failed | `certbot renew --dry-run`, check the acme-challenge path still reaches Nginx |
| Other sites broke after editing the proxy | (Should not happen: install.py checks and rolls back) | Restore the newest `nginx.proxy.conf.bak-orrery-*`, then reload the proxy |

---

## 18. Glossary

| Term | Meaning |
|---|---|
| **Job output** (CI) | A value one job publishes (`$GITHUB_OUTPUT`) for later jobs, which run on other VMs; here, the image digest. |
| **Capability** (Linux) | One slice of root's power (e.g. binding low ports). `cap_drop: ALL` removes them all. |
| **CVE / GHSA** | Public identifiers of known vulnerabilities (CVE: general; GHSA: GitHub's advisory database). |
| **Digest** | `sha256:…` hash identifying exact image bytes; unlike a tag, it can never point to something else. |
| **Forced command** | `command="…"` in `authorized_keys`: the key can only run that program. |
| **Idempotent** | Running it again gives the same result and does no harm. |
| **Inode** | The file's identity on disk. Replacing a file creates a new inode; a bind mount keeps the old one. |
| **Least privilege** | Give each component only the permissions it needs, nothing more. |
| **OCI** | Open Container Initiative: the standard for image formats and labels. |
| **Runner** | The VM GitHub creates for one job and destroys afterwards. |
| **Smoke test** | A quick check that the built thing starts and its main paths work. |
| **Tag** | A human name for an image (`orrery-studio:<sha>`). |
| **TLS termination** | The proxy decrypts HTTPS and talks plain HTTP to the app on the private network. |
| **Webroot (ACME)** | Proving domain ownership by serving a token file from a folder. |
