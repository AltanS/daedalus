# Deploying Daedalus on a Tailnet (Traefik + Wildcard DNS)

Daedalus is a **tailnet-only** service using subdomain routing (`<slug>.<PREVIEW_BASE_DOMAIN>`).

## 1. DNS Records (DNS only / unproxied)

Point both the hub hostname and wildcard preview domain to the Tailscale IP of the host running Traefik (for example, `100.64.0.10`):

- `A` `daedalus.tailnet.example` -> `100.64.0.10`
- `A` `*.daedalus.tailnet.example` -> `100.64.0.10`

## 2. Traefik Router & Wildcard TLS Certificate

Traefik needs a DNS-01 Let's Encrypt certificate covering both `daedalus.tailnet.example` and `*.daedalus.tailnet.example`, and a router rule matching both:

```yaml
rule: "Host(`daedalus.tailnet.example`) || HostRegexp(`^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\\.daedalus\\.tailnet\\.example$`)"
```

Restrict the router to the tailnet entrypoint / IP allowlist (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`) so Daedalus is never reachable from the public internet.

## 3. Environment Variables

```ini
NODE_ENV=production
APP_URL=https://daedalus.tailnet.example
PREVIEW_BASE_DOMAIN=daedalus.tailnet.example
TRUST_PROXY=1
ALLOW_LOOPBACK_PROXY_TARGETS=false
SESSION_SECRET=<32+ random bytes>
DB_HOST=postgres
DB_PORT=5432
DB_USER=postgres
DB_PASSWORD=<strong password>
DB_NAME=daedalus
DB_SSL=false
```

## 4. Background Worker Process

Run `bun run worker` as a companion process (or separate container built from the same image) alongside the web server (`sh scripts/start.sh`). The worker runs two hourly pg-boss scheduled jobs:

- `daedalus-check-live-playgrounds`: probes registered live servers and refreshes `online` / `offline` health status.
- `daedalus-expire-playgrounds`: archives expired playgrounds (unless marked **Keep Forever**) and purges HTML from revisions archived longer than `ARCHIVE_PURGE_DAYS` while keeping retired slug tombstones.

Give the worker the same `DB_*` and Daedalus environment variables as the web server, plus tailnet reachability so it can probe live fleet servers.

## 5. Tailnet Reachability for Live Servers

For `register_live_app` proxying and worker health checks to work, the containers running Daedalus web and worker must be able to reach fleet machines on `100.64.0.0/10` (for example, via host networking or a Docker network with a route to the host's Tailscale interface). Verify reachability before registering live dev servers from remote machines.
