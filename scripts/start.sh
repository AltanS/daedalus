#!/bin/sh
set -e

echo "[start] Running schema migrations..."
bun run drizzle:migrate

echo "[start] Seeding default organization and superadmin (idempotent)..."
CLI_MODE=true bun run drizzle:seed

echo "[start] Running data migrations..."
bun run cli data-migration run

echo "[start] Starting server..."
exec bun run start
