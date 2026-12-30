---
name: daedalus
description: Publish self-contained single-file HTML playgrounds, register live fleet dev servers, request human reviews, and read review feedback via the Daedalus MCP server. Use whenever creating visual previews, demos, copy/layout comparisons, or sharing a running dev server for review instead of starting ad-hoc local web servers or serve-playground.
---

# Daedalus: Playgrounds, Live Previews & Review Loop

Daedalus is the central playground store and live-preview hub across the fleet. Every playground and live dev server gets a clean isolated subdomain (`<slug>.<preview-domain>`) and a mobile-friendly review shell (`viewUrl`) with versioning, comments, and Approve / Request Changes decisions.

## When to Use Daedalus

- **Static visual previews, comparisons, demos, plans, mockups:** Build one self-contained HTML file (inline CSS/JS, responsive for mobile + desktop) and publish it with `publish_playground`.
- **Iterating after feedback:** Call `publish_playground` again with the **same `slug`** and a short `changelog`. Daedalus bumps the revision (`v1` -> `v2`), deduplicates identical HTML, and keeps the URL stable.
- **Full live web servers (Vite, React Router, Next, etc.):** Start the dev server on your host bound to its Tailscale IP (`tailscale ip -4`), then call `register_live_app` with `targetUrl: "http://<tailscale-ip>:<port>"` (literal IP required, never a hostname).
- **Asking the operator to review:** Call `request_review` with the `slug` and a short `prompt` explaining what to check, then share `viewUrl` in chat.
- **Reading operator feedback:** Call `get_feedback` with the `slug`. Reply with `add_comment` and mark addressed items with `resolve_comment`.
- **Retiring finished previews:** Call `archive_playground` with the `slug` (stops live proxying and permanently retires the slug).

## Tool Quick Reference

| Goal | MCP Tool | Key Arguments |
|---|---|---|
| Check active org & hub URL | `whoami` | `{}` |
| Publish or update static HTML | `publish_playground` | `title`, `html`, optional `slug`, `project`, `summary`, `tags`, `changelog`, `sourceMachine` |
| Register or update live server | `register_live_app` | `title`, `targetUrl` (literal Tailscale IP), optional `slug`, `project`, `stopHint`, `sourceMachine` |
| Browse existing playgrounds | `list_playgrounds` | optional `kind`, `project`, `search`, `waitingReview`, `keepForever` |
| Inspect metadata or HTML | `get_playground` | `slug`, optional `version`, `includeHtml` |
| Request human review | `request_review` | `slug`, `prompt` (supports 2025-11-25 MCP Tasks if client supports it) |
| Read verdict & comments | `get_feedback` | `slug`, optional `version` |
| Reply to feedback | `add_comment` | `slug`, `body`, optional `version`, `viewport` |
| Mark feedback addressed | `resolve_comment` | `slug`, `commentId`, `resolved` |
| Retire playground or live app | `archive_playground` | `slug` |
| Load detailed guide over MCP | `get_guide` | optional `topic` (`overview`, `static-html`, `live-server`, `review-loop`) |

## Important Rules

1. **Reuse `slug` when iterating:** Never create `-v2` or duplicate slugs when revising an existing playground. Pass the existing `slug` to `publish_playground` so version history stays together and stale pending reviews auto-cancel cleanly.
2. **Large HTML files (>100 KB):** To avoid spending excessive output tokens emitting huge HTML inside a JSON tool call, write the `.html` file to disk and upload it directly via raw HTTP (up to 2 MiB):
   ```bash
   curl -fsS -X POST \
     -H "Authorization: Bearer $DAEDALUS_API_KEY" \
     -H "Content-Type: text/html" \
     --data-binary @playground.html \
     "$DAEDALUS_URL/api/v1/playgrounds/<slug>/html?title=<url-encoded-title>&project=<project>"
   ```
3. **Literal IP only for `register_live_app`:** Daedalus rejects DNS hostnames to prevent DNS-rebinding SSRF. Always pass a literal Tailscale IP (`http://100.64.x.x:<port>` or `http://[fd7a:115c:a1e0::...]:<port>`), or `http://127.0.0.1:<port>` in local dev when loopback targets are enabled.
4. **Always share `viewUrl`:** Give the user `viewUrl` (the review shell with mobile/desktop viewport toggles, version switcher, and Approve / Request Changes) and optionally `previewUrl` (the direct isolated subdomain).
5. **Agents never approve their own work:** Review decisions are browser-session only. Never try to approve on behalf of the operator.
6. **Self-contained HTML:** Static playgrounds should work offline with inline CSS/JS and zero reliance on local relative file paths. Do not assume access to hub cookies or top-window navigation (the viewer iframe is sandboxed without `allow-top-navigation`).
