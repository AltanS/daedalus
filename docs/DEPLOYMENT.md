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
```

## 4. Tailnet Reachability for Live Servers

For `register_live_app` proxying to work, the container running Daedalus must be able to reach fleet machines on `100.64.0.0/10` (for example, via host networking or a Docker network with a route to the host's Tailscale interface). Verify reachability before registering live dev servers from remote machines.
