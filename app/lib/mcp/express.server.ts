/**
 * Express transport adapter for the base MCP server.
 *
 * Mounts:
 * - `POST /api/mcp`: authenticated JSON-RPC 2.0 MCP endpoint (dual-era 2025 + 2026)
 * - `GET|DELETE|... /api/mcp`: 405 Method Not Allowed (stateless JSON-only mode)
 * - `/.well-known/oauth-*`: 404 JSON (prevents HTML fallback on OAuth probes)
 *
 * Reuses `#app/lib/api-auth.server` so API keys, revocation, tenancy, and
 * superadmin privileges share one enforcement path with `/api/v1/*`.
 */

import express, { type Express, type Request, type Response } from 'express';
import { z } from 'zod';
import { CONFIG } from '#app/config';
import {
  authenticateBearerToken,
  parseBearerHeader,
  type ApiKeyAuth,
} from '#app/lib/api-auth.server';
import {
  MCP_BODY_MAX_BYTES,
  MCP_PATH,
  MCP_RPC_ERROR,
  OAUTH_DISCOVERY_PREFIX,
  handleMcpMessage,
  isAllowedMcpOrigin,
  mcpAuthErrorBody,
  oauthDiscoveryNotFoundBody,
  rpcError,
  type McpServer,
} from './protocol.server';

export interface MountMcpOptions {
  readonly server: McpServer<ApiKeyAuth>;
  readonly path?: string;
}

const bodyParserErrorSchema = z.object({
  status: z.number().int().optional(),
  statusCode: z.number().int().optional(),
  type: z.string().optional(),
  name: z.string().optional(),
  message: z.string().optional(),
});

function toFetchHeaders(req: Request): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      headers.set(key, value.join(', '));
    } else {
      headers.set(key, value);
    }
  }
  return headers;
}

function resolveRequestOrigin(req: Request): string | null {
  const host = req.get('host');
  if (!host) return null;
  return `${req.protocol}://${host}`;
}

export function mountMcpServer(app: Express, options: MountMcpOptions): void {
  const mcpPath = options.path ?? MCP_PATH;

  // Answer OAuth discovery probes with JSON 404 instead of React Router HTML.
  app.use((req, res, next) => {
    if (!req.path.startsWith(OAUTH_DISCOVERY_PREFIX)) {
      next();
      return;
    }
    res.status(404).json(oauthDiscoveryNotFoundBody(options.server.name));
  });

  const textBodyParser = express.text({
    type: '*/*',
    limit: MCP_BODY_MAX_BYTES,
  });

  app.all(mcpPath, (req: Request, res: Response) => {
    const origin = req.get('origin');
    if (
      !isAllowedMcpOrigin({
        origin,
        requestOrigin: resolveRequestOrigin(req),
        appUrl: CONFIG.app.url,
        allowLoopback: !CONFIG.app.isProduction,
      })
    ) {
      res
        .status(403)
        .json(rpcError(null, MCP_RPC_ERROR.invalidRequest, 'Forbidden Origin header'));
      return;
    }

    if (req.method !== 'POST') {
      res
        .status(405)
        .set('Allow', 'POST')
        .json(
          rpcError(
            null,
            MCP_RPC_ERROR.invalidRequest,
            'Method not allowed; send JSON-RPC 2.0 requests via POST',
          ),
        );
      return;
    }

    textBodyParser(req, res, (parseErr) => {
      if (parseErr) {
        const parsedErr = bodyParserErrorSchema.safeParse(parseErr);
        const errInfo = parsedErr.success ? parsedErr.data : undefined;
        const isTooLarge =
          errInfo?.status === 413 ||
          errInfo?.statusCode === 413 ||
          errInfo?.type === 'entity.too.large' ||
          errInfo?.name === 'PayloadTooLargeError';
        const status = isTooLarge ? 413 : 400;
        const message =
          parseErr instanceof Error
            ? parseErr.message
            : (errInfo?.message ?? 'Invalid request body');
        res.status(status).json(rpcError(null, MCP_RPC_ERROR.invalidRequest, message));
        return;
      }

      void handleAuthenticatedPost(req, res, options.server);
    });
  });
}

async function handleAuthenticatedPost(
  req: Request,
  res: Response,
  server: McpServer<ApiKeyAuth>,
): Promise<void> {
  const controller = new AbortController();
  const onClose = (): void => {
    if (!res.writableEnded) {
      controller.abort();
    }
  };
  res.on('close', onClose);

  try {
    const token = parseBearerHeader(req.headers.authorization);
    const authResult = await authenticateBearerToken(token);
    if (!authResult.ok) {
      if (!res.headersSent && !res.writableEnded) {
        res.status(authResult.status).json(
          mcpAuthErrorBody(
            authResult.status === 401
              ? 'Unauthorized: provide an API key as Authorization: Bearer <api-key>'
              : authResult.message,
          ),
        );
      }
      return;
    }

    const parsedBody = z.string().safeParse(req.body);
    const rawBody = parsedBody.success ? parsedBody.data : '';
    const answer = await handleMcpMessage(
      {
        body: rawBody,
        headers: toFetchHeaders(req),
        signal: controller.signal,
      },
      authResult.auth,
      server,
    );

    if (controller.signal.aborted || res.writableEnded) {
      return;
    }

    if (answer.body === null) {
      res.status(answer.status).end();
      return;
    }

    res.status(answer.status).json(answer.body);
  } catch {
    if (!res.headersSent && !res.writableEnded) {
      res.status(500).json(rpcError(null, MCP_RPC_ERROR.server, 'Internal server error'));
    }
  } finally {
    res.off('close', onClose);
  }
}
