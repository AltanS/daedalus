/**
 * `bun run cli mcp` — Model Context Protocol (MCP) stdio server & client config printer.
 *
 * Two modes:
 * - Remote HTTP proxy (`--remote <url>`, `--prod`, or `FACTORY_MCP_URL`):
 *   Reads newline-delimited JSON-RPC on stdin, forwards each message via HTTP
 *   POST to `<url>/api/mcp` with `Authorization: Bearer <token>` (from
 *   `FACTORY_API_KEY` or `--token-file <path>`), and writes responses to stdout.
 * - Local in-process mode (no remote URL):
 *   Dispatches directly against `createFactoryMcpServer()` using the local
 *   database and `--org <slug>` (default: `default` or first org in DB).
 *
 * STDOUT carries MCP JSON-RPC frames and nothing else. Diagnostics go to stderr.
 */

import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import type { Command } from 'commander';
import { z } from 'zod';
import type { ApiKeyAuth } from '#app/lib/api-auth.server';
import type { JsonObject, JsonValue } from '#app/lib/json';
import {
  MCP_PATH,
  MCP_RPC_ERROR,
  META_PROTOCOL_VERSION,
  handleMcpMessage,
  rpcError,
} from '#app/lib/mcp/protocol.server';
import {
  DEFAULT_MCP_TOKEN_ENV_VAR,
  MCP_CONFIG_CLIENTS,
  formatMcpClientConfig,
} from '../lib/mcp-config';

const TOKEN_ENV_VAR = DEFAULT_MCP_TOKEN_ENV_VAR;
const REQUEST_TIMEOUT_MS = 60_000;
const EOF_GRACE_MS = 2_000;

const jsonObjectSchema: z.ZodType<JsonObject> = z.record(z.string(), z.json());
const rpcIdSchema = z.union([z.string(), z.number().int()]);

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
  const fromFlagOrEnv = (opts.tokenFlag ?? process.env[TOKEN_ENV_VAR] ?? '').trim();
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
    // SAFETY: `JSON.parse` output is a JsonValue by construction; fields are checked via Zod below.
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
  const obj = jsonObjectSchema.safeParse(raw);
  if (!obj.success) {
    return {
      id: undefined,
      method: undefined,
      toolName: undefined,
      modernVersion: undefined,
      parseError: false,
    };
  }
  const idParsed = rpcIdSchema.safeParse(obj.data.id);
  const methodParsed = z.string().safeParse(obj.data.method);
  const paramsParsed = jsonObjectSchema.safeParse(obj.data.params);
  const metaParsed = paramsParsed.success
    ? jsonObjectSchema.safeParse(paramsParsed.data._meta)
    : { success: false as const };
  const modernParsed = metaParsed.success
    ? z.string().safeParse(metaParsed.data[META_PROTOCOL_VERSION])
    : { success: false as const };
  const nameParsed = paramsParsed.success
    ? z.string().safeParse(paramsParsed.data.name)
    : { success: false as const };

  return {
    id: idParsed.success && methodParsed.success ? idParsed.data : undefined,
    method: methodParsed.success ? methodParsed.data : undefined,
    toolName: nameParsed.success ? nameParsed.data : undefined,
    modernVersion: modernParsed.success ? modernParsed.data : undefined,
    parseError: false,
  };
}

async function runStdioHttpProxy(endpoint: string, tokenOpts: { tokenFlag?: string; tokenFile?: string }): Promise<void> {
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
    if (info.id === undefined) return;

    try {
      // SAFETY: `JSON.parse` output is validated by `jsonObjectSchema` below.
      const parsed = jsonObjectSchema.safeParse(JSON.parse(text) as JsonValue);
      if (
        parsed.success &&
        parsed.data.jsonrpc === '2.0' &&
        ('result' in parsed.data || 'error' in parsed.data)
      ) {
        if (info.method === 'initialize') {
          const resultObj = jsonObjectSchema.safeParse(parsed.data.result);
          const agreed = resultObj.success
            ? z.string().safeParse(resultObj.data.protocolVersion)
            : { success: false as const };
          if (agreed.success) {
            legacyVersion = agreed.data;
          }
        }
        writeOut(JSON.stringify(parsed.data));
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
  const { createFactoryMcpServer } = await import('#app/mcp/tools.server');
  const caller = await resolveLocalCaller(opts);
  const server = createFactoryMcpServer();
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
): Promise<boolean> {
  if (opts.printConfig !== undefined) {
    const client = MCP_CONFIG_CLIENTS.find((c) => c === opts.printConfig);
    if (!client) {
      throw new Error(
        `Unknown client "${opts.printConfig}". Expected one of: ${MCP_CONFIG_CLIENTS.join(', ')}`,
      );
    }
    const rawUrl =
      opts.url ??
      globalOpts.remote ??
      (globalOpts.prod ? process.env.FACTORY_PROD_URL : undefined) ??
      process.env.APP_URL ??
      'http://localhost:3000';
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

  const remoteUrl =
    opts.url ??
    globalOpts.remote ??
    (globalOpts.prod ? process.env.FACTORY_PROD_URL : undefined) ??
    process.env.FACTORY_MCP_URL;

  if (remoteUrl) {
    await runStdioHttpProxy(resolveRemoteEndpoint(remoteUrl), {
      tokenFlag: globalOpts.token,
      tokenFile: opts.tokenFile,
    });
    return false;
  }

  await runStdioLocal({
    orgSlug: opts.org,
    superadmin: opts.superadmin !== false,
  });
  return true;
}

export function registerMcpCommands(program: Command): void {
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
      await runMcpCommand(opts, globalOpts);
    });
}
