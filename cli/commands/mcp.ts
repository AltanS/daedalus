/**
 * `bun run cli mcp` - Model Context Protocol (MCP) stdio server and client config printer.
 *
 * Two modes:
 * - Remote HTTP proxy (`--remote <url>`, `--prod`, or `DAEDALUS_MCP_URL`):
 *   Reads newline-delimited JSON-RPC on stdin, forwards each message via HTTP
 *   POST to `<url>/api/mcp` with `Authorization: Bearer <token>` (from
 *   `DAEDALUS_API_KEY` or `--token-file <path>`), and writes responses to stdout.
 * - Local in-process mode (no remote URL):
 *   Dispatches directly against `createDaedalusMcpServer()` using the local
 *   database and `--org <slug>` (default: `default` or first org in DB).
 *
 * STDOUT carries MCP JSON-RPC frames and nothing else. Diagnostics go to stderr.
 */

import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import type { Command } from 'commander';
import { z } from 'zod';
import type { ApiKeyAuth } from '#app/lib/api-auth.server';
import type { JsonValue } from '#app/lib/json';
import {
  MCP_PATH,
  MCP_RPC_ERROR,
  META_PROTOCOL_VERSION,
  handleMcpMessage,
  rpcError,
} from '#app/lib/mcp/protocol.server';
import { getDaedalusApiKey, getDaedalusMcpUrl, getDaedalusProdUrl } from '../lib/env';
import {
  DEFAULT_MCP_TOKEN_ENV_VAR,
  MCP_CONFIG_CLIENTS,
  formatMcpClientConfig,
} from '../lib/mcp-config';

const TOKEN_ENV_VAR = DEFAULT_MCP_TOKEN_ENV_VAR;
const REQUEST_TIMEOUT_MS = 60_000;
const EOF_GRACE_MS = 30_000;

const rpcIdSchema = z.union([z.string(), z.number().int()]);

// Shallow envelope schemas avoid recursively traversing multi-MiB HTML arguments/responses.
const shallowIdSchema = z.looseObject({ id: rpcIdSchema });
const shallowMethodSchema = z.looseObject({ method: z.string() });
const shallowToolNameSchema = z.looseObject({
  params: z.looseObject({ name: z.string() }),
});
const shallowModernVersionSchema = z.looseObject({
  params: z.looseObject({
    _meta: z.looseObject({
      [META_PROTOCOL_VERSION]: z.string(),
    }),
  }),
});
const shallowResponseSchema = z.looseObject({
  jsonrpc: z.literal('2.0'),
});
const shallowInitializeResultSchema = z.looseObject({
  result: z.looseObject({
    protocolVersion: z.string(),
  }),
});

export interface McpCommandOptions {
  printConfig?: string;
  http?: boolean;
  url?: string;
  org?: string;
  tokenFile?: string;
  superadmin?: boolean;
  serverName?: string;
}

export interface McpGlobalOptions {
  remote?: string;
  prod?: boolean;
  token?: string;
}

export interface McpCommandHooks {
  readonly onLocalDbUsed?: () => void;
}

function resolveRemoteEndpoint(rawUrl: string): string {
  const trimmed = rawUrl.replace(/\/+$/, '');
  return trimmed.endsWith(MCP_PATH) ? trimmed : `${trimmed}${MCP_PATH}`;
}

function readToken(opts: { tokenFlag?: string; tokenFile?: string }): string | null {
  if (opts.tokenFile) {
    try {
      const firstLine = readFileSync(opts.tokenFile, 'utf8').split(/\r?\n/u)[0]?.trim() ?? '';
      return firstLine.length > 0 ? firstLine : null;
    } catch {
      return null;
    }
  }
  const fromFlagOrEnv = (opts.tokenFlag ?? getDaedalusApiKey() ?? '').trim();
  return fromFlagOrEnv.length > 0 ? fromFlagOrEnv : null;
}

interface ExtractedRequestMeta {
  readonly id: string | number | undefined;
  readonly method: string | undefined;
  readonly toolName: string | undefined;
  readonly modernVersion: string | undefined;
  readonly parseError: boolean;
}

function writeOut(line: string): void {
  process.stdout.write(`${line}\n`);
}

function extractRequestMeta(line: string): ExtractedRequestMeta {
  let raw: JsonValue;
  try {
    // SAFETY: `JSON.parse` output is a JsonValue by construction; fields are checked via shallow Zod schemas below.
    raw = JSON.parse(line) as JsonValue;
  } catch {
    return {
      id: undefined,
      method: undefined,
      toolName: undefined,
      modernVersion: undefined,
      parseError: true,
    };
  }

  const idParsed = shallowIdSchema.safeParse(raw);
  const methodParsed = shallowMethodSchema.safeParse(raw);
  const toolNameParsed = shallowToolNameSchema.safeParse(raw);
  const modernVersionParsed = shallowModernVersionSchema.safeParse(raw);

  return {
    id: idParsed.success ? idParsed.data.id : undefined,
    method: methodParsed.success ? methodParsed.data.method : undefined,
    toolName: toolNameParsed.success ? toolNameParsed.data.params.name : undefined,
    modernVersion: modernVersionParsed.success
      ? modernVersionParsed.data.params._meta[META_PROTOCOL_VERSION]
      : undefined,
    parseError: false,
  };
}

async function runStdioHttpProxy(
  endpoint: string,
  tokenOpts: { tokenFlag?: string; tokenFile?: string },
): Promise<void> {
  let legacyVersion: string | null = null;
  const inFlight = new Set<Promise<void>>();
  const stop = new AbortController();

  const forward = async (line: string): Promise<void> => {
    const info = extractRequestMeta(line);
    if (info.parseError) {
      writeOut(JSON.stringify(rpcError(null, MCP_RPC_ERROR.parse, 'Parse error')));
      return;
    }

    const token = readToken(tokenOpts);
    if (token === null) {
      process.stderr.write(
        `mcp: missing API key; set ${TOKEN_ENV_VAR} or pass --token-file <path>\n`,
      );
      if (info.id !== undefined) {
        writeOut(
          JSON.stringify(
            rpcError(
              info.id,
              MCP_RPC_ERROR.server,
              `Missing API key: set ${TOKEN_ENV_VAR} or pass --token-file <path>`,
            ),
          ),
        );
      }
      return;
    }

    const headers = new Headers({
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    });

    if (info.modernVersion !== undefined && info.method !== undefined) {
      headers.set('mcp-protocol-version', info.modernVersion);
      headers.set('mcp-method', info.method);
      if (
        info.toolName !== undefined &&
        (info.method === 'tools/call' ||
          info.method === 'resources/read' ||
          info.method === 'prompts/get')
      ) {
        headers.set('mcp-name', info.toolName);
      }
    } else if (legacyVersion !== null) {
      headers.set('mcp-protocol-version', legacyVersion);
    }

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: line,
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      });
    } catch (cause) {
      if (stop.signal.aborted) return;
      const reason = cause instanceof Error ? cause.message : String(cause);
      process.stderr.write(`mcp: could not reach ${endpoint}: ${reason}\n`);
      if (info.id !== undefined) {
        writeOut(
          JSON.stringify(
            rpcError(info.id, MCP_RPC_ERROR.server, `Could not reach MCP server at ${endpoint}`),
          ),
        );
      }
      return;
    }

    const text = await response.text().catch(() => '');
    if (info.id === undefined || response.status === 202) return;

    try {
      // SAFETY: `JSON.parse` output is validated by shallow Zod schemas below.
      const parsedJson = JSON.parse(text) as JsonValue;
      const envelope = shallowResponseSchema.safeParse(parsedJson);
      if (envelope.success && ('result' in envelope.data || 'error' in envelope.data)) {
        if (info.method === 'initialize') {
          const initResult = shallowInitializeResultSchema.safeParse(parsedJson);
          if (initResult.success) {
            legacyVersion = initResult.data.result.protocolVersion;
          }
        }
        // Auth/transport errors from HTTP return `id: null`; stamp the caller's
        // request ID so stdio MCP clients never hang waiting on an unmatched frame.
        const responseId = shallowIdSchema.safeParse(parsedJson);
        if ('error' in envelope.data && !responseId.success) {
          writeOut(JSON.stringify({ ...envelope.data, id: info.id }));
          return;
        }
        writeOut(JSON.stringify(envelope.data));
        return;
      }
    } catch {
      // Non-JSON error body; fall through to status error below.
    }

    process.stderr.write(`mcp: server returned HTTP ${response.status}\n`);
    writeOut(
      JSON.stringify(
        rpcError(
          info.id,
          MCP_RPC_ERROR.server,
          response.status === 401 || response.status === 403
            ? 'API key rejected by server'
            : `MCP server returned HTTP ${response.status}`,
        ),
      ),
    );
  };

  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const rawLine of rl) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) continue;
    const job = forward(trimmed).catch((cause: unknown) => {
      const msg = cause instanceof Error ? cause.message : String(cause);
      process.stderr.write(`mcp: ${msg}\n`);
    });
    inFlight.add(job);
    void job.finally(() => inFlight.delete(job));
  }

  if (inFlight.size > 0) {
    const grace = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, EOF_GRACE_MS);
      timer.unref();
    });
    await Promise.race([Promise.all(inFlight), grace]);
  }
  stop.abort();
}

async function resolveLocalCaller(opts: {
  orgSlug?: string;
  superadmin: boolean;
}): Promise<ApiKeyAuth> {
  const { getOrganizationBySlug, getOrganizations } = await import(
    '#app/models/organizations.server'
  );
  let org = opts.orgSlug ? await getOrganizationBySlug(opts.orgSlug) : undefined;
  if (!org && opts.orgSlug) {
    throw new Error(`Organization not found: ${opts.orgSlug}`);
  }
  if (!org) {
    org = await getOrganizationBySlug('default');
  }
  if (!org) {
    const allOrgs = await getOrganizations();
    org = allOrgs[0];
  }
  if (!org) {
    throw new Error(
      'No organizations found in local database. Run `bun run drizzle:seed` or pass `--remote <url>`.',
    );
  }

  return {
    apiKey: {
      id: 'local-stdio',
      organizationId: org.id,
      name: 'local-stdio',
      prefix: 'sk_local',
      lastUsedAt: new Date(),
      expiresAt: null,
      revoked: false,
      createdAt: new Date(),
      createdBy: null,
    },
    ctx: { orgId: org.id },
    isSuperadmin: opts.superadmin,
  };
}

async function runStdioLocal(opts: { orgSlug?: string; superadmin: boolean }): Promise<void> {
  const { createDaedalusMcpServer } = await import('#app/mcp/tools.server');
  const caller = await resolveLocalCaller(opts);
  const server = createDaedalusMcpServer();
  const stop = new AbortController();

  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const rawLine of rl) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) continue;
    const answer = await handleMcpMessage(
      { body: trimmed, signal: stop.signal },
      caller,
      server,
    );
    if (answer.body !== null) {
      process.stdout.write(`${JSON.stringify(answer.body)}\n`);
    }
  }
  stop.abort();
}

/**
 * Execute the `mcp` command. Returns `true` when local in-process DB mode ran
 * (so standalone callers know whether to close the DB pool on exit).
 */
export async function runMcpCommand(
  opts: McpCommandOptions,
  globalOpts: McpGlobalOptions,
  hooks?: McpCommandHooks,
): Promise<boolean> {
  let prodUrl: string | undefined;
  if (globalOpts.prod) {
    prodUrl = getDaedalusProdUrl();
    if (!prodUrl) {
      throw new Error('--prod requires DAEDALUS_PROD_URL env var to be set');
    }
  }

  if (opts.printConfig !== undefined) {
    const client = MCP_CONFIG_CLIENTS.find((c) => c === opts.printConfig);
    if (!client) {
      throw new Error(
        `Unknown client "${opts.printConfig}". Expected one of: ${MCP_CONFIG_CLIENTS.join(', ')}`,
      );
    }
    const rawUrl = opts.url ?? globalOpts.remote ?? prodUrl ?? process.env.APP_URL ?? 'http://localhost:3000';
    const httpUrl = opts.http ? resolveRemoteEndpoint(rawUrl) : null;
    for (const line of formatMcpClientConfig({
      client,
      serverName: opts.serverName ?? 'daedalus',
      httpUrl,
    })) {
      process.stdout.write(`${line}\n`);
    }
    return false;
  }

  const remoteUrl = opts.url ?? globalOpts.remote ?? prodUrl ?? getDaedalusMcpUrl();

  if (remoteUrl) {
    await runStdioHttpProxy(resolveRemoteEndpoint(remoteUrl), {
      tokenFlag: globalOpts.token,
      tokenFile: opts.tokenFile,
    });
    return false;
  }

  hooks?.onLocalDbUsed?.();
  await runStdioLocal({
    orgSlug: opts.org,
    superadmin: opts.superadmin !== false,
  });
  return true;
}

export function registerMcpCommands(program: Command, hooks?: McpCommandHooks): void {
  program
    .command('mcp')
    .description(
      'Run the MCP server over stdio (local DB or --remote HTTP proxy) or print client config',
    )
    .option(
      '--print-config <client>',
      `Print client configuration block (${MCP_CONFIG_CLIENTS.join('|')})`,
    )
    .option('--http', 'Use direct Streamable HTTP config with --print-config')
    .option('--url <url>', 'Server base URL for remote proxy or --print-config --http')
    .option('--org <slug>', 'Organization slug for local in-process stdio mode')
    .option('--token-file <path>', 'Read API key from the first line of a file (remote mode)')
    .option('--no-superadmin', 'Disable superadmin tools in local in-process stdio mode')
    .option('--server-name <name>', 'MCP server key name in --print-config', 'daedalus')
    .action(async (opts: McpCommandOptions, command: Command) => {
      const globalOpts = command.optsWithGlobals<McpGlobalOptions>();
      await runMcpCommand(opts, globalOpts, hooks);
    });
}
