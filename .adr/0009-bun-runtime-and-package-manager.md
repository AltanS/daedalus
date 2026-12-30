# 0009 — Bun is the runtime, package manager, and test runner

- **Status:** Accepted
- **Date:** 2026-12-29
- **Deciders:** SPRQVNTRS

## Context

The stack previously combined four separate tools to cover runtime, package management, TypeScript execution, env loading, and testing: Node.js 22+, `pnpm`, `tsx`, `dotenv`, `cross-env`, and `node --test`. Running Drizzle Kit against internal TS-only packages (such as `@sprqvntrs/workflows/schema`) required invoking `tsx node_modules/drizzle-kit/bin.cjs` because Node's type stripping rejects TypeScript inside `node_modules`. The repo also carried three separate Dockerfiles (`Dockerfile`, `Dockerfile.pnpm`, `Dockerfile.bun`), only one of which wired `scripts/start.sh`.

## Decision

Standardize the entire stack on **Bun** (`>= 1.3.0`) as runtime, package manager, script runner, and test runner:

- **Runtime & scripts:** Run `server.ts`, `worker.ts`, `cli/index.ts`, `cli/mcp.ts`, `drizzle/seed.ts`, and `app/cms/validate.ts` directly with `bun`. Remove `tsx`, `dotenv`, `cross-env`, and `@react-router/serve`. Bun loads `.env` files automatically and handles `NODE_ENV=production` in `package.json` scripts across platforms.
- **Consistent execution (`bunfig.toml`):** Set `[run] bun = true` so package scripts and bin shebangs (`react-router`, `vite`, `drizzle-kit`, `oxlint`, `tsc`) execute under Bun locally rather than silently falling back to a host Node.js binary, keeping local behavior identical to the `oven/bun:1` production container.
- **Supply-chain hardening:** Preserve the 7-day release-age cooldown in `bunfig.toml` (`minimumReleaseAge = 604800`, `minimumReleaseAgeExcludes = ["@sprqvntrs/*"]`) and the build-script allowlist in `package.json` (`trustedDependencies: ["@openrouter/sdk", "esbuild"]`). Replace `pnpm-lock.yaml` / `pnpm-workspace.yaml` with `bun.lock` / `bunfig.toml`.
- **Testing:** Migrate unit and integration tests from `node:test` to `bun:test` (`bun test tests/unit` and `bun test tests/integration`). Integration tests guard every case with `it.skipIf(!TEST_API_KEY)`, enforced by `tests/unit/integration-tests-self-skip.test.ts`.
- **Container & Nix shell:** Consolidate the three Dockerfiles into a single multi-stage `Dockerfile` based on `oven/bun:1` using `bun.lock`, `bunfig.toml`, and `scripts/start.sh`. Update `flake.nix` to provide `bun` and drop `.nvmrc`.

## Alternatives Considered

- **Keep pnpm + Node + tsx:** Proven, but keeps extra indirection (`tsx` for every entrypoint and Drizzle Kit, `dotenv` imports in every script, `--experimental-test-module-mocks` for unit tests) and slower install/test/startup cycles.
- **Bun as package manager only (keep Node runtime):** Leaves `tsx`, `dotenv`, and `node:test` in place and splits local/container toolchains into two runtimes.

## Consequences

- Fewer moving parts: one binary (`bun`) installs packages, runs TypeScript directly (including TS-only packages inside `node_modules`), runs unit and integration tests, and serves production traffic.
- Express (`@react-router/express`), Vite 8, React Router v8 SSR, Drizzle ORM (`pg`), `pg-boss`, and Pino all run via Bun's Node-API compatibility layer. Any new Node-specific package added to a downstream app should be smoke-tested under Bun (and inside `oven/bun:1`) before shipping.
- Private `@sprqvntrs/*` packages continue to resolve from `~/.npmrc` (`@sprqvntrs:registry=https://npm.pkg.github.com`).

## References

- `bunfig.toml`, `package.json`, `Dockerfile`, `flake.nix`, `scripts/start.sh`
- `.githooks/pre-commit`, `.githooks/pre-push`
- `.adr/0004-custom-server-is-the-production-entry.md`
