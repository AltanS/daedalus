# 0008 — MCP server over the API layer

- **Status:** Accepted
- **Date:** 2026-12-17
- **Deciders:** Altan

## Context

Applications scaffolded from TS Factory Stack are built API-first so the web UI, CLI, and external scripts share one set of models, auth rules, and tenant scoping (ADR-0001). AI coding agents (Claude Code, Codex, opencode, Gemini CLI) increasingly connect through the Model Context Protocol (MCP) in addition to invoking a CLI.

Two MCP protocol eras are currently in active use:

- **Legacy (2025-03-26, 2025-06-18, 2025-11-25):** stateful-style `initialize` handshake, `notifications/initialized`, `ping`, `tools/list`, `tools/call`.
- **Modern (2026-07-28):** stateless requests carrying `params._meta["io.modelcontextprotocol/protocolVersion"]` and `clientCapabilities`, matching HTTP headers (`MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`), `server/discover`, and `resultType: "complete"`.

We want every new app built on TS Factory Stack to ship a working, secure, multi-tenant MCP server out of the box without pulling in heavy SDK dependencies or duplicating authentication logic.

## Decision

1. **Zero-dependency, dual-era MCP engine (`app/lib/mcp/protocol.server.ts`):**
   - Implements JSON-RPC 2.0 over a stateless JSON-only contract (one message per request, no SSE streams, no session IDs, no batch arrays).
   - Serves both legacy `2025-*` clients and modern `2026-07-28` clients from a single handler.
   - Tools are declared via `defineMcpTool` with Zod v4 schemas; JSON Schema 2020-12 input schemas are derived directly via `z.toJSONSchema(schema, { io: 'input' })` so validation and schema documentation stay in sync.
2. **Mounted on the Express entry (`app/lib/mcp/express.server.ts`, `server.ts`):**
   - `POST /api/mcp` runs ahead of React Router SSR, validates `Origin` when present, rejects non-POST methods with `405 Allow: POST`, and authenticates with the exact same `Authorization: Bearer <api-key>` API keys used by `/api/v1/*` (`authenticateBearerToken` in `app/lib/api-auth.server.ts`).
   - Auth failures return JSON-RPC error `-32001` with **no** `WWW-Authenticate` header, and `/.well-known/oauth-*` returns JSON `404`, so MCP clients use static bearer keys instead of entering broken OAuth discovery flows.
   - Tool visibility is enforced per caller: superadmin-only tools are omitted from `tools/list` and return `-32602 Unknown tool` when called by a non-superadmin key.
3. **Starter tool registry (`app/mcp/tools.server.ts`):**
   - Exposes read-only starter tools (`whoami`, `list_api_keys`, `list_data_sources`, `list_metric_events`, `list_workflows`, `get_workflow`, plus superadmin `list_organizations`, `list_users`, `db_check`) calling the existing `app/models/*.server.ts` functions directly.
   - Derived apps add or replace domain tools in `app/mcp/tools.server.ts`.
4. **Stdio bridge & client config generator (`cli/commands/mcp.ts`, `pnpm mcp`):**
   - `pnpm cli mcp` runs in-process against the local DB by default, or acts as a stdio-to-HTTP proxy when `--remote <url>`, `--prod`, or `FACTORY_MCP_URL` is set (reading the bearer key from `FACTORY_API_KEY` or `--token-file <path>`).
   - `pnpm cli mcp --print-config claude|codex|opencode|gemini [--http]` prints copy-ready client config referencing `${FACTORY_API_KEY}` and never embeds a raw token.

## Alternatives Considered

- **Adopt `@modelcontextprotocol/sdk`:** Rejected. Adds a large dependency surface that lags or splits across v1/v2 protocol eras, forces SSE/session machinery we do not need for request/response tools, and introduces loose types that fight `oxlint` + `anti-slop`. A small, tested protocol module (~350 lines) covers both eras cleanly with zero extra packages.
- **Mount MCP as a React Router route instead of Express middleware:** Rejected. Express middleware in `server.ts` guarantees raw text parsing (giving proper JSON-RPC `-32700` parse errors), `Origin` checks, `405` on `GET`/`DELETE`, and `/.well-known/oauth-*` JSON `404`s without any risk of SSR HTML fallbacks.
- **Separate MCP process with its own auth tokens:** Rejected. Duplicating auth and tenancy across two processes creates drift and weakens tenant isolation.

## Consequences

- Every app forked from `ts-factory-stack` inherits a production-ready `/api/mcp` endpoint, stdio bridge, and `--print-config` helper.
- Adding an MCP tool takes one `defineMcpTool(...)` declaration in `app/mcp/tools.server.ts` reusing the existing model functions and Zod schemas.
- Streaming server-initiated notifications and OAuth 2.1 browser sign-in are intentionally out of scope; apps that later need them can extend `app/lib/mcp/`.

## References

- `app/lib/mcp/protocol.server.ts`
- `app/lib/mcp/express.server.ts`
- `app/mcp/tools.server.ts`
- `cli/commands/mcp.ts`
- `tests/unit/mcp-protocol.test.ts`
