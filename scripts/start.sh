#!/bin/sh
set -e

echo "[start] Running schema migrations..."
bun run drizzle:migrate

echo "[start] Running data migrations..."
bun run cli data-migration run

echo "[start] Starting server..."
exec bun run start
