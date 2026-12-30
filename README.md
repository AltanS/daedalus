# Daedalus

Central playground store, live web server proxy, and MCP review hub for AI coding agents across a Tailscale fleet.

Built on `ts-factory-stack` (Bun, Express, React Router v8 SSR, Drizzle ORM, PostgreSQL, pg-boss, and a zero-dependency dual-era MCP server with 2025-11-25 Tasks).

## What Daedalus Does

- **Static single-file HTML playgrounds:** Agents publish self-contained HTML via MCP (`publish_playground`) or raw HTTP upload (`POST /api/v1/playgrounds/:slug/html`). Each playground gets a clean isolated subdomain (`<slug>.<PREVIEW_BASE_DOMAIN>`), version history with SHA-256 deduplication, revision caps, and automatic expiry (unless marked **Kept**).
- **Live fleet web servers (Proxy + Registry):** Agents run dev servers on their own fleet machines and register a literal Tailscale IP target (`register_live_app`). Daedalus proxies HTTP and WebSockets (for Vite HMR / live reload) behind `<slug>.<PREVIEW_BASE_DOMAIN>` with on-demand and hourly health checks.
- **Human-to-agent feedback loop:** Open any static playground or live app in the mobile-friendly viewer shell (`/org/:orgSlug/playgrounds/:slug`) with viewport toggles (`Full`, `1280px`, `768px`, `390px`), revision switcher, comments, and **Approve / Request Changes** decisions.
- **MCP + MCP Tasks:** Supports both stateless polling (`get_feedback`) for every MCP client and 2025-11-25 MCP Tasks (`request_review` with `params.task`, `tasks/get`, `tasks/result`, `tasks/cancel`) for Tasks-capable clients such as Claude Code.

## Quickstart

```bash
bun install
cp .env.example .env
# Edit .env to point at your PostgreSQL instance

bun run drizzle:migrate
bun run drizzle:seed
bun run dev
```

Open `http://localhost:3000`. Local preview subdomains work automatically via `http://<slug>.localhost:3000/` with zero `/etc/hosts` edits.

In production, run both the web server (`bun run start`) and the background worker (`bun run worker`). The worker executes scheduled pg-boss jobs for hourly live server health probes and automatic expiry / archived HTML purging.

## Agent Setup (MCP & CLI)

1. Create an API key for your organization:

```bash
bun run cli api-key create --org=default --name=fleet-agent
```

2. Print copy-ready MCP client config (never embeds secrets):

```bash
bun run mcp --print-config claude --http --url https://daedalus.tailnet.example
bun run mcp --print-config codex --http --url https://daedalus.tailnet.example
```

3. Upload a large HTML file directly via raw HTTP (avoids burning LLM output tokens):

```bash
curl -X POST \
  -H "Authorization: Bearer $DAEDALUS_API_KEY" \
  -H "Content-Type: text/html" \
  --data-binary @playground.html \
  "http://localhost:3000/api/v1/playgrounds/my-demo/html?title=My+Demo&project=my-repo"
```

4. Manage playgrounds from the CLI (locally or remotely with `DAEDALUS_API_KEY` and `--remote` / `--prod`):

```bash
bun run cli playground list --project=my-repo --waiting-review
bun run cli playground get my-demo
bun run cli playground publish ./demo.html --title "My Demo" --slug my-demo --tags ui,draft --ttl-days 14
bun run cli playground register-live --title "Vite Dev" --target http://100.64.0.5:5173 --slug vite-dev
bun run cli playground request-review my-demo --prompt "Check mobile spacing"
bun run cli playground feedback my-demo
bun run cli playground comment my-demo --body "Updated header padding" --viewport mobile
bun run cli playground resolve-comment my-demo <comment-id>
bun run cli playground archive my-demo
```

## Security Model

Daedalus is designed for **private tailnet deployments only**:

- **Strict Host allowlist:** First middleware checks `Host` on both HTTP and WebSocket upgrades, rejecting unknown or DNS-rebound hosts with `421` / socket close.
- **Origin isolation:** Static previews and live proxies run only on `<slug>.<PREVIEW_BASE_DOMAIN>`. Production hub session cookies use the `__Host-_session` prefix, and the viewer `<iframe>` uses `sandbox` without `allow-top-navigation`.
- **Session-only review decisions:** Agents cannot approve their own work. Review verdicts are accepted only from authenticated browser sessions, and `authorType` is always derived from auth.
- **SSRF protection:** Live targets must be literal IPv4/IPv6 addresses in Tailscale ranges (`100.64.0.0/10` or `fd7a:115c:a1e0::/48`, plus loopback in dev). DNS hostnames, IPv4-mapped IPv6, cloud metadata (`169.254.0.0/16`), and self-proxy ports are blocked.
- **Retired slugs:** Archived slugs are tombstoned and never reused, so old browser origin state is never inherited by another playground.

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for wildcard DNS, Traefik, and Bay deployment notes.
