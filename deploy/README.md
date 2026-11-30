# Deployment

Orrery runs at **https://orrery.mohamedelkorchi.com** on the Contabo VPS that also hosts FIREBRIDGE and the portfolio.
It ships as one Docker image (Node 22, the built studio, the CLI). GitHub Actions builds, tests and scans the image,
then deploys it to the VPS. Every push to `main` goes live this way. The design is the same as the portfolio's
(`Med-Dev-99/Portfolio`, `deploy/`), so both projects are operated the same way.

```
push to main
  │
  ├─ Typecheck · tests · web build ── npm run typecheck · npm test (122) · npm run build:web
  ├─ Secret scan ────────────────── gitleaks over the full git history (.gitleaksignore: reviewed false positives)
  └─ Docker image ───────────────── build once → smoke test (19 checks, production hardening)
        │                            → Grype CVE scan (fixable High/Critical fail the build)
        │                            → publish ghcr.io/med-dev-99/orrery-data-studio:<sha> + :latest, read its digest
        ▼
     Deploy (environment: production)
        ssh orrery-deploy@VPS ──▶ orrery-gateway (root-owned, the only command the key can run)
                                    pull:     docker pull ghcr.io/med-dev-99/orrery-data-studio@sha256:<digest>,
                                              tag orrery-studio:<sha>, OCI label check
                                    activate: blue/green switch, verified through the real proxy
        then: https://orrery.mohamedelkorchi.com/api/health must report the commit SHA
```

## On the server

```
Internet ─▶ Cloudflare ─443─▶ firebridge-webapp-proxy (Nginx, TLS, HSTS, CSP)
                                ├─ ogote.com, astramind.solutions ─▶ FIREBRIDGE (unchanged)
                                ├─ mohamedelkorchi.com ────────────▶ portfolio-site:8080 (unchanged)
                                └─ orrery.mohamedelkorchi.com ─────▶ orrery-app:4173
                                                                       ├─ orrery-blue   (one of the two is live;
                                                                       └─ orrery-green   both during a switch)
                                                                       Docker network: firebridge-webapp_web
```

| Path | What |
| --- | --- |
| `/usr/local/sbin/orrery-gateway` | Deploy gateway, from [`server/orrery-gateway`](server/orrery-gateway) |
| `/opt/orrery/compose.yaml` | Service definition, from [`server/compose.yaml`](server/compose.yaml): read-only filesystem, no capabilities, uid 1000, 384 MB, 1 CPU, no published port, no API key |
| `/opt/orrery/deployment.json` | Receipt: live revision, colour, time and history (used for rollback) |
| `/opt/orrery/logs/gateway.log` | Every gateway step and failure |
| `/etc/sudoers.d/orrery-cd` | `orrery-deploy` may run the gateway as root, without arguments, and nothing else |
| `/etc/ssh/sshd_config.d/10-orrery.conf` | Adds `orrery-deploy` to the accepted users (key only) |
| `/var/lib/orrery-deploy/.ssh/authorized_keys` | The CI key, `restrict,command="sudo -n /usr/local/sbin/orrery-gateway"` |

**How a switch works:** the new release starts as the other colour, on the same network alias as the live one. Once it
is healthy and reports the right revision from `/api/health`, the gateway waits for the proxy's DNS cache to refresh,
then stops the old release. It then checks the site through the proxy itself. If that check fails, it restarts the
old release and removes the new one. The last 3 images are kept for rollbacks.

**What the CI key can do:** only the gateway's five commands (`status`, `pull`, `image`, `activate`, `rollback`).
`pull` only takes a digest: the repository (`ghcr.io/med-dev-99/orrery-data-studio`) is fixed in the gateway, and the
pulled image must carry this repository's source label and the revision being deployed. An uploaded archive
(`image`, used by break-glass releases) is rejected unless it contains exactly `orrery-studio:<revision>` with the same
labels. So the key can never replace another image on the host (FIREBRIDGE's or the portfolio's) or run anything else.
Verified after setup: any other command is rejected and an interactive shell is refused.

**Why pull and not upload:** the VPS downloads at ~45 MB/s but receives uploads at ~50 KB/s from GitHub's runners
(0.5 MB/s from a laptop). The 118 MB image took 11 s to pull instead of ~40 minutes to upload. The GHCR package must
stay **public** (it is, like the repository) so the server can pull without credentials.

**The AI architect is off in production on purpose.** `/api/agent` would spend the server's Anthropic key for anyone
on the internet, so the service gets no `ANTHROPIC_API_KEY`. The panel explains that it needs a key; the simulator,
review, optimizer, exports and everything else run in the visitor's browser. Run the AI architect locally
(`npm run serve` with your key) or through the CLI / MCP server.

## First-time setup (done on 2026-11-30)

1. **DNS (Cloudflare).** `A orrery → 13.140.218.234`, proxied (orange cloud). Cloudflare's SSL mode stays as it is for
   the portfolio; the origin has its own Let's Encrypt certificate.
2. **Server.** A key for CI, then the server side, then the HTTPS proxy block and certificate:
   ```bash
   ssh-keygen -t ed25519 -N '' -C 'github-actions:Med-Dev-99/Orrery-Data-Studio' -f ~/.ssh/orrery-ci
   npm run server:setup -- --ci-key ~/.ssh/orrery-ci.pub --proxy http    # works before DNS exists
   npm run server:setup -- --proxy https                                 # after DNS: certbot + HTTPS block
   ```
   The script is idempotent. It validates the sudo rule (`visudo -c`) and the sshd change (`sshd -t`, and checks that
   root and every user allowed before are still allowed) before reloading sshd. The proxy installer tests the new
   config in a throwaway container, keeps a timestamped backup (`nginx.proxy.conf.bak-orrery-*`), reloads gracefully,
   checks that `ogote.com` and `mohamedelkorchi.com` still answer 200, and rolls back on any failure.
3. **GitHub.** Environment `production`, restricted to `main`, with:
   - environment secret `DEPLOY_SSH_KEY`: the private key `~/.ssh/orrery-ci` (delete the local copy afterwards);
   - environment variable `DEPLOY_HOST`: `orrery-deploy@13.140.218.234`;
   - environment variable `DEPLOY_KNOWN_HOSTS`: the server's ed25519 host-key line;
   - **repository** variable `DEPLOY_ENABLED` = `true` (it must be a repository variable: the deploy job's `if:` is
     evaluated before the job enters the environment).
   ```bash
   R=Med-Dev-99/Orrery-Data-Studio
   echo '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}' | gh api -X PUT repos/$R/environments/production --input -
   gh api -X POST repos/$R/environments/production/deployment-branch-policies -f name=main -f type=branch
   gh secret set DEPLOY_SSH_KEY --env production -R $R < ~/.ssh/orrery-ci
   gh variable set DEPLOY_HOST --env production -R $R --body 'orrery-deploy@13.140.218.234'
   gh variable set DEPLOY_KNOWN_HOSTS --env production -R $R --body "13.140.218.234 $(ssh root@13.140.218.234 'cut -d" " -f1,2 /etc/ssh/ssh_host_ed25519_key.pub')"
   gh variable set DEPLOY_ENABLED -R $R --body true
   ```

## Day to day

```bash
git push                        # CI tests, scans and deploys main automatically
npm run deploy                  # break-glass deploy from this machine (uploads the archive: ~4 min; same checks)
npm run server:setup            # after changing deploy/server/* (gateway or compose file)
docker compose up -d --build    # local container on http://localhost:4173 (not production)
```

**Rollback:** run **Actions → Rollback → Run workflow**, or from a root shell:

```bash
ssh root@13.140.218.234 'SSH_ORIGINAL_COMMAND=rollback /usr/local/sbin/orrery-gateway'
```

**Status and logs:**

```bash
ssh root@13.140.218.234 'SSH_ORIGINAL_COMMAND=status /usr/local/sbin/orrery-gateway'
ssh root@13.140.218.234 'tail -50 /opt/orrery/logs/gateway.log'
ssh root@13.140.218.234 'docker logs --tail 50 $(docker ps -q --filter label=com.docker.compose.project=orrery-blue --filter label=com.docker.compose.project=orrery-green)'
curl -s https://orrery.mohamedelkorchi.com/api/health   # includes the live commit SHA
```

**Revoke CI access:** delete `/var/lib/orrery-deploy/.ssh/authorized_keys` on the server and the `DEPLOY_SSH_KEY`
secret on GitHub.

## Proxy and TLS

Orrery's blocks in `/opt/firebridge/webapp/nginx.proxy.conf` are marked `>>> orrery … <<<` and come from
[`proxy/http.conf`](proxy/http.conf) and [`proxy/https.conf`](proxy/https.conf). The HTTPS block adds HSTS, a strict
Content-Security-Policy (same-origin scripts, fonts and workers only), `X-Frame-Options: DENY` and no-sniff, and turns
off buffering for the `/api/agent` event stream.

TLS uses its own Let's Encrypt certificate, `orrery.mohamedelkorchi.com` (webroot challenge, so the portfolio's
certificate is untouched). The existing `certbot.timer` renews it and the existing deploy hook reloads the proxy.

> **If FIREBRIDGE is ever re-provisioned** (its provisioning copies a fresh `nginx.proxy.conf`), run
> `npm run server:setup -- --proxy https` here (and the same in the portfolio repo) to re-add the blocks.

## Remove Orrery from the server

Delete the `>>> orrery … <<<` blocks from `/opt/firebridge/webapp/nginx.proxy.conf` and reload the proxy, then:

```bash
docker rm -f $(docker ps -aq --filter label=com.docker.compose.project=orrery-blue --filter label=com.docker.compose.project=orrery-green)
docker image rm $(docker image ls orrery-studio -q)
rm -rf /opt/orrery /usr/local/sbin/orrery-gateway /etc/sudoers.d/orrery-cd /etc/ssh/sshd_config.d/10-orrery.conf
userdel -r orrery-deploy && systemctl reload ssh
certbot delete --cert-name orrery.mohamedelkorchi.com
```
