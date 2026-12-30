# AGENTS.md

Daedalus: central playground store, live web server proxy, and MCP review hub built on Bun + Express + React Router v8 SSR + Drizzle/Postgres.

## Commands

```bash
bun run dev              # server.ts + worker.ts
bun run lint             # oxlint --max-warnings 0
bun run typecheck        # react-router typegen && tsc
bun run test:unit        # bun test tests/unit
bun run build            # production build
bun run cli              # CLI (DirectTransport or --remote=<url> / --prod)
bun run mcp              # MCP stdio server or --print-config <client>
bun run drizzle:migrate  # apply schema migrations
```

## Architecture & Security Invariants

- **Strict Host allowlist & preview dispatch (`app/lib/preview-server.server.ts`, `server.ts`):** Must run FIRST in `server.ts` before `compression()`, Vite dev middleware, static assets, and React Router SSR. Both HTTP and `server.on('upgrade')` share `classifyRequestHost()`.
- **Multi-tenancy (`drizzle/tenant-db.ts`):** Tenant tables (`apiKeys`, `playgrounds`, `playgroundRevisions`, `playgroundReviews`, `playgroundComments`) use `tenantDb(ctx)`. Global slug lookups (`getPlaygroundForPreviewBySlug`) are strictly for subdomain preview dispatch; upserts enforce same-org ownership and return `409 Conflict` on cross-org or archived slug collision.
- **Session-only review decisions:** Never add a review `decide` endpoint to `/api/v1/*` or MCP. Only browser route actions (`/org/:orgSlug/playgrounds/:slug`) may call `decidePlaygroundReview()`. Always derive `authorType` from auth (`human` for browser session, `agent` for API key / MCP).
- **SSRF protection (`app/lib/playground-security.server.ts`):** Live server targets accept literal Tailscale IPs (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`; plus loopback when `ALLOW_LOOPBACK_PROXY_TARGETS=true` in dev). Never allow DNS hostnames or redirect following on probes/proxy.
- **MCP server (`app/lib/mcp/protocol.server.ts`, `app/mcp/tools.server.ts`):** Dual-era JSON-RPC 2.0 plus 2025-11-25 Tasks (`tasks/get`, `tasks/result`, `tasks/cancel`) backed by `playground_reviews`. Body limit is 4 MiB; raw HTML uploads use `POST /api/v1/playgrounds/:slug/html`.
- **Linting:** `.oxlintrc.json` + vendored `tools/oxlint/anti-slop/`. Never downgrade rules or add suppression comments.
