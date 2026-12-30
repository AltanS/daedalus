/**
 * Framework-agnostic Model Context Protocol (MCP) JSON-RPC 2.0 server engine.
 *
 * Serves both active MCP protocol eras over a single stateless handler:
 * - Legacy (2025-11-25, 2025-06-18, 2025-03-26): `initialize` handshake,
 *   `notifications/initialized`, `ping`, `tools/list`, `tools/call`, plus
 *   2025-11-25 Tasks (`tasks/get`, `tasks/result`, `tasks/cancel`).
 * - Modern (2026-07-28): stateless requests carrying
 *   `params._meta["io.modelcontextprotocol/protocolVersion"]` and
 *   `clientCapabilities`, validated against HTTP headers when present,
 *   `server/discover`, `resultType: "complete"`, `ttlMs`, `cacheScope`.
 *
 * JSON-only (no SSE stream, no session IDs, no batch requests). Zero external
 * MCP SDK dependencies — schemas are declared with Zod v4 and converted to
 * JSON Schema 2020-12 via `z.toJSONSchema(..., { io: 'input' })`.
 */

import { z } from 'zod';
import type { JsonObject, JsonValue } from '#app/lib/json';

export const MCP_PATH = '/api/mcp';
export const OAUTH_DISCOVERY_PREFIX = '/.well-known/oauth-';
/** Raised to 4 MiB so agents can publish self-contained HTML playgrounds via MCP. */
export const MCP_BODY_MAX_BYTES = 4 * 1024 * 1024;
export const MCP_LIST_TTL_MS = 300_000;

export const MCP_MODERN_VERSION = '2026-07-28';
export const MCP_LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const;
export const MCP_SUPPORTED_VERSIONS: readonly string[] = [
  MCP_MODERN_VERSION,
  ...MCP_LEGACY_VERSIONS,
];
export const MCP_LEGACY_DEFAULT = '2025-11-25';

export const META_PROTOCOL_VERSION = 'io.modelcontextprotocol/protocolVersion';
export const META_CLIENT_CAPABILITIES = 'io.modelcontextprotocol/clientCapabilities';
export const META_CLIENT_INFO = 'io.modelcontextprotocol/clientInfo';
export const META_SERVER_INFO = 'io.modelcontextprotocol/serverInfo';

export const MCP_RPC_ERROR = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  server: -32000,
  auth: -32001,
  headerMismatch: -32020,
  unsupportedVersion: -32022,
} as const;

const TOOL_NAME_REGEX = /^[A-Za-z0-9_.-]{1,128}$/;

const jsonObjectSchema: z.ZodType<JsonObject> = z.record(z.string(), z.json());
const rpcIdSchema = z.union([z.string(), z.number().int()]);

export type RpcId = z.infer<typeof rpcIdSchema>;

export interface McpToolAnnotations {
  readonly title?: string;
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

export type McpTaskSupport = 'forbidden' | 'optional' | 'required';

export interface McpToolExecution {
  readonly taskSupport: McpTaskSupport;
}

export type McpTaskStatus = 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled';

export interface McpTaskRecord {
  readonly taskId: string;
  readonly status: McpTaskStatus;
  readonly statusMessage?: string;
  readonly createdAt: string;
  readonly lastUpdatedAt: string;
  readonly ttl: number | null;
  readonly pollInterval?: number;
}

export interface McpTaskRequest {
  readonly ttl?: number;
}

export interface McpTextContent {
  readonly type: 'text';
  readonly text: string;
}

export interface McpToolResult {
  readonly content: readonly McpTextContent[];
  readonly isError?: boolean;
}

/** Returned by a task-capable tool handler when `ctx.taskRequest` is present. */
export interface McpCreateTaskOutput {
  readonly kind: 'mcp_task';
  readonly task: McpTaskRecord;
}

export type McpToolOutput = McpToolResult | McpCreateTaskOutput | JsonValue;

export interface McpToolContext<TCaller> {
  readonly caller: TCaller;
  readonly signal: AbortSignal;
  /** Present when the client invoked `tools/call` with `params.task` (2025-11-25 Tasks). */
  readonly taskRequest?: McpTaskRequest;
}

export type McpTaskResultOutcome =
  | { readonly state: 'ready'; readonly result: McpToolResult }
  | { readonly state: 'pending'; readonly task: McpTaskRecord }
  | { readonly state: 'not_found' };

export type McpCancelTaskOutcome =
  | { readonly state: 'cancelled'; readonly task: McpTaskRecord }
  | { readonly state: 'terminal'; readonly task: McpTaskRecord }
  | { readonly state: 'not_found' };

export interface McpTaskStore<TCaller> {
  readonly getTask: (taskId: string, caller: TCaller) => Promise<McpTaskRecord | null>;
  readonly getTaskResult: (taskId: string, caller: TCaller) => Promise<McpTaskResultOutcome>;
  readonly cancelTask: (taskId: string, caller: TCaller) => Promise<McpCancelTaskOutcome>;
}

export interface McpToolSpec<TInput, TCaller> {
  readonly name: string;
  readonly title?: string;
  readonly description: string;
  readonly inputSchema: z.ZodType<TInput>;
  readonly annotations?: McpToolAnnotations;
  readonly execution?: McpToolExecution;
  readonly visible?: (caller: TCaller) => boolean;
  readonly handler: (input: TInput, ctx: McpToolContext<TCaller>) => Promise<McpToolOutput>;
}

export type ToolExecuteOutcome =
  | { readonly ok: true; readonly kind: 'result'; readonly result: McpToolResult }
  | { readonly ok: true; readonly kind: 'task'; readonly task: McpTaskRecord }
  | { readonly ok: false; readonly badArgsMessage: string };

export interface RegisteredMcpTool<TCaller> {
  readonly name: string;
  readonly title?: string;
  readonly description: string;
  readonly jsonSchema: JsonObject;
  readonly annotations?: McpToolAnnotations;
  readonly execution?: McpToolExecution;
  readonly visible: (caller: TCaller) => boolean;
  readonly execute: (rawArgs: JsonObject, ctx: McpToolContext<TCaller>) => Promise<ToolExecuteOutcome>;
}

export class McpToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpToolError';
  }
}

export interface McpServerConfig<TCaller> {
  readonly name: string;
  readonly version: string;
  readonly instructions: string;
  readonly tools: readonly RegisteredMcpTool<TCaller>[];
  readonly taskStore?: McpTaskStore<TCaller>;
}

export interface McpServer<TCaller> {
  readonly name: string;
  readonly version: string;
  readonly instructions: string;
  readonly tools: readonly RegisteredMcpTool<TCaller>[];
  readonly taskStore?: McpTaskStore<TCaller>;
}

export interface McpIncomingMessage {
  readonly body: string;
  readonly headers?: Headers;
  readonly signal: AbortSignal;
}

export interface McpResponse {
  readonly status: number;
  readonly body: JsonObject | null;
}

type ProtocolEra =
  | { readonly kind: 'legacy' }
  | { readonly kind: 'modern'; readonly meta: JsonObject };

const mcpToolResultSchema = z.object({
  content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
  isError: z.boolean().optional(),
});

const mcpCreateTaskSchema = z.object({
  kind: z.literal('mcp_task'),
  task: z.object({
    taskId: z.string(),
    status: z.enum(['working', 'input_required', 'completed', 'failed', 'cancelled']),
    statusMessage: z.string().optional(),
    createdAt: z.string(),
    lastUpdatedAt: z.string(),
    ttl: z.number().nullable(),
    pollInterval: z.number().optional(),
  }),
});

function toJsonSchemaObject(schema: z.ZodType): JsonObject {
  const raw = z.toJSONSchema(schema, { io: 'input' });
  const parsed = jsonObjectSchema.safeParse(raw);
  if (!parsed.success) {
    return { type: 'object', additionalProperties: false };
  }
  const out: JsonObject = { ...parsed.data };
  delete out.$schema;
  if (out.type !== 'object') {
    out.type = 'object';
  }
  if (out.additionalProperties === undefined) {
    out.additionalProperties = false;
  }
  return out;
}

export function normalizeToolOutput(output: McpToolResult | JsonValue): McpToolResult {
  const explicit = mcpToolResultSchema.safeParse(output);
  if (explicit.success) {
    return explicit.data;
  }
  const text = z.string().safeParse(output).success
    ? String(output)
    : JSON.stringify(output, null, 2);
  return { content: [{ type: 'text', text }] };
}

export function defineMcpTool<TInput, TCaller>(
  spec: McpToolSpec<TInput, TCaller>,
): RegisteredMcpTool<TCaller> {
  if (!TOOL_NAME_REGEX.test(spec.name)) {
    throw new Error(
      `Invalid MCP tool name "${spec.name}": must match ${TOOL_NAME_REGEX.source}`,
    );
  }

  const jsonSchema = toJsonSchemaObject(spec.inputSchema);
  const visible = spec.visible ?? (() => true);

  return {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    jsonSchema,
    annotations: spec.annotations,
    execution: spec.execution,
    visible,
    async execute(rawArgs, ctx) {
      const parsed = spec.inputSchema.safeParse(rawArgs);
      if (!parsed.success) {
        return { ok: false, badArgsMessage: z.prettifyError(parsed.error) };
      }
      const output = await spec.handler(parsed.data, ctx);
      const taskParsed = mcpCreateTaskSchema.safeParse(output);
      if (taskParsed.success) {
        return { ok: true, kind: 'task', task: taskParsed.data.task };
      }
      // SAFETY: `output` is `McpToolOutput` and not `McpCreateTaskOutput`, so it is `McpToolResult | JsonValue`.
      return { ok: true, kind: 'result', result: normalizeToolOutput(output as McpToolResult | JsonValue) };
    },
  };
}

export function createMcpToolDefiner<TCaller>() {
  return function defineTool<TInput>(
    spec: McpToolSpec<TInput, TCaller>,
  ): RegisteredMcpTool<TCaller> {
    return defineMcpTool(spec);
  };
}

export function createMcpServer<TCaller>(config: McpServerConfig<TCaller>): McpServer<TCaller> {
  const seen = new Set<string>();
  for (const tool of config.tools) {
    if (seen.has(tool.name)) {
      throw new Error(`Duplicate MCP tool name: "${tool.name}"`);
    }
    seen.add(tool.name);
  }
  return {
    name: config.name,
    version: config.version,
    instructions: config.instructions,
    tools: [...config.tools],
    taskStore: config.taskStore,
  };
}

export function rpcError(
  id: RpcId | null,
  code: number,
  message: string,
  data?: JsonObject,
): JsonObject {
  const error: JsonObject = { code, message };
  if (data !== undefined) {
    error.data = data;
  }
  return { jsonrpc: '2.0', id, error };
}

function rpcResult(id: RpcId, result: JsonObject): JsonObject {
  return { jsonrpc: '2.0', id, result };
}

export function mcpAuthErrorBody(message: string): JsonObject {
  return rpcError(null, MCP_RPC_ERROR.auth, message);
}

export function oauthDiscoveryNotFoundBody(appName: string): JsonObject {
  return {
    error: 'not_found',
    error_description: `${appName} does not use OAuth for MCP. Authenticate with an API key via Authorization: Bearer <api-key>.`,
  };
}

function isLegacyVersion(version: string | undefined): boolean {
  return version !== undefined && MCP_LEGACY_VERSIONS.some((v) => v === version);
}

function asString(value: JsonValue | undefined): string | undefined {
  const parsed = z.string().safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function asJsonObject(value: JsonValue | undefined): JsonObject | undefined {
  const parsed = jsonObjectSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function asRpcId(value: JsonValue | undefined): RpcId | undefined {
  const parsed = rpcIdSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function serializeAnnotations(annotations: McpToolAnnotations): JsonObject {
  const out: JsonObject = {};
  if (annotations.title !== undefined) out.title = annotations.title;
  if (annotations.readOnlyHint !== undefined) out.readOnlyHint = annotations.readOnlyHint;
  if (annotations.destructiveHint !== undefined) out.destructiveHint = annotations.destructiveHint;
  if (annotations.idempotentHint !== undefined) out.idempotentHint = annotations.idempotentHint;
  if (annotations.openWorldHint !== undefined) out.openWorldHint = annotations.openWorldHint;
  return out;
}

function serializeTool<TCaller>(tool: RegisteredMcpTool<TCaller>): JsonObject {
  const out: JsonObject = {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.jsonSchema,
  };
  if (tool.title !== undefined) out.title = tool.title;
  if (tool.annotations !== undefined) out.annotations = serializeAnnotations(tool.annotations);
  if (tool.execution !== undefined) {
    out.execution = { taskSupport: tool.execution.taskSupport };
  }
  return out;
}

function serializeTask(task: McpTaskRecord): JsonObject {
  const out: JsonObject = {
    taskId: task.taskId,
    status: task.status,
    createdAt: task.createdAt,
    lastUpdatedAt: task.lastUpdatedAt,
    ttl: task.ttl,
  };
  if (task.statusMessage !== undefined) out.statusMessage = task.statusMessage;
  if (task.pollInterval !== undefined) out.pollInterval = task.pollInterval;
  return out;
}

function serializeToolResult(result: McpToolResult): JsonObject {
  const content: JsonValue[] = result.content.map((block) => ({
    type: block.type,
    text: block.text,
  }));
  const out: JsonObject = { content };
  if (result.isError === true) {
    out.isError = true;
  }
  return out;
}

const mcpTaskRequestSchema = z.strictObject({
  ttl: z.number().int().positive().optional(),
});

type ParsedTaskParam =
  | { readonly kind: 'absent' }
  | { readonly kind: 'valid'; readonly request: McpTaskRequest }
  | { readonly kind: 'invalid'; readonly message: string };

function parseTaskParam(value: JsonValue | undefined): ParsedTaskParam {
  if (value === undefined) {
    return { kind: 'absent' };
  }
  const parsed = mcpTaskRequestSchema.safeParse(value);
  if (!parsed.success) {
    return {
      kind: 'invalid',
      message: `Invalid task parameters: ${z.prettifyError(parsed.error)}`,
    };
  }
  return {
    kind: 'valid',
    request: parsed.data.ttl !== undefined ? { ttl: parsed.data.ttl } : {},
  };
}

function validateModernRequest(
  id: RpcId,
  method: string,
  params: JsonObject,
  meta: JsonObject,
  headers: Headers | undefined,
): McpResponse | null {
  const version = asString(meta[META_PROTOCOL_VERSION]);
  if (version !== MCP_MODERN_VERSION) {
    return {
      status: 400,
      body: rpcError(id, MCP_RPC_ERROR.unsupportedVersion, 'Unsupported protocol version', {
        supported: [...MCP_SUPPORTED_VERSIONS],
        requested: version ?? null,
      }),
    };
  }

  if (asJsonObject(meta[META_CLIENT_CAPABILITIES]) === undefined) {
    return {
      status: 400,
      body: rpcError(
        id,
        MCP_RPC_ERROR.invalidParams,
        `params._meta must include ${META_CLIENT_CAPABILITIES}`,
      ),
    };
  }

  if (headers === undefined) {
    return null;
  }

  const mismatch = (headerName: string): McpResponse => ({
    status: 400,
    body: rpcError(
      id,
      MCP_RPC_ERROR.headerMismatch,
      `The ${headerName} header is missing or does not match the JSON-RPC body`,
    ),
  });

  if (headers.get('mcp-protocol-version') !== version) {
    return mismatch('MCP-Protocol-Version');
  }
  if (headers.get('mcp-method') !== method) {
    return mismatch('Mcp-Method');
  }
  if (method === 'tools/call' || method === 'resources/read' || method === 'prompts/get') {
    const name = asString(params.name);
    if (name === undefined || headers.get('mcp-name') !== name) {
      return mismatch('Mcp-Name');
    }
  }

  return null;
}

function completeResponse(id: RpcId, era: ProtocolEra, result: JsonObject): McpResponse {
  const body =
    era.kind === 'modern'
      ? rpcResult(id, { ...result, resultType: 'complete' })
      : rpcResult(id, result);
  return { status: 200, body };
}

export async function handleMcpMessage<TCaller>(
  incoming: McpIncomingMessage,
  caller: TCaller,
  server: McpServer<TCaller>,
): Promise<McpResponse> {
  let raw: JsonValue;
  try {
    // SAFETY: `JSON.parse` output is a JsonValue by construction; every field is validated below.
    raw = JSON.parse(incoming.body) as JsonValue;
  } catch {
    return { status: 400, body: rpcError(null, MCP_RPC_ERROR.parse, 'Parse error') };
  }

  if (Array.isArray(raw)) {
    return {
      status: 400,
      body: rpcError(
        null,
        MCP_RPC_ERROR.invalidRequest,
        'One JSON-RPC message per request; batching is not supported',
      ),
    };
  }

  const message = asJsonObject(raw);
  if (message === undefined || message.jsonrpc !== '2.0') {
    return {
      status: 400,
      body: rpcError(null, MCP_RPC_ERROR.invalidRequest, 'Invalid JSON-RPC 2.0 request'),
    };
  }

  const method = asString(message.method);
  if (method === undefined) {
    if ('result' in message || 'error' in message) {
      return { status: 202, body: null };
    }
    return {
      status: 400,
      body: rpcError(asRpcId(message.id) ?? null, MCP_RPC_ERROR.invalidRequest, 'Invalid request'),
    };
  }

  if (!('id' in message)) {
    return { status: 202, body: null };
  }

  const id = asRpcId(message.id);
  if (id === undefined) {
    return {
      status: 400,
      body: rpcError(null, MCP_RPC_ERROR.invalidRequest, 'id must be a string or integer'),
    };
  }

  const params = message.params === undefined ? {} : asJsonObject(message.params);
  if (params === undefined) {
    return {
      status: 400,
      body: rpcError(id, MCP_RPC_ERROR.invalidParams, 'params must be an object'),
    };
  }

  const meta = asJsonObject(params._meta);
  const metaVersion = meta === undefined ? undefined : asString(meta[META_PROTOCOL_VERSION]);
  const era: ProtocolEra =
    method === 'initialize' ||
    meta === undefined ||
    metaVersion === undefined ||
    isLegacyVersion(metaVersion)
      ? { kind: 'legacy' }
      : { kind: 'modern', meta };

  if (era.kind === 'modern') {
    const refusal = validateModernRequest(id, method, params, era.meta, incoming.headers);
    if (refusal !== null) return refusal;
  }

  const serverInfo: JsonObject = { name: server.name, version: server.version };
  const capabilities: JsonObject = server.taskStore
    ? {
        tools: {},
        tasks: {
          cancel: {},
          requests: { tools: { call: {} } },
        },
      }
    : { tools: {} };

  switch (method) {
    case 'initialize': {
      const requested = asString(params.protocolVersion);
      const protocolVersion =
        isLegacyVersion(requested) && requested !== undefined ? requested : MCP_LEGACY_DEFAULT;
      return completeResponse(id, era, {
        protocolVersion,
        capabilities,
        serverInfo,
        instructions: server.instructions,
      });
    }

    case 'ping': {
      return completeResponse(id, era, {});
    }

    case 'server/discover': {
      return completeResponse(id, era, {
        supportedVersions: [...MCP_SUPPORTED_VERSIONS],
        capabilities,
        instructions: server.instructions,
        ttlMs: MCP_LIST_TTL_MS,
        cacheScope: 'private',
        _meta: { [META_SERVER_INFO]: serverInfo },
      });
    }

    case 'tools/list': {
      const tools = server.tools.filter((tool) => tool.visible(caller)).map(serializeTool);
      const payload: JsonObject = { tools };
      if (era.kind === 'modern') {
        payload.ttlMs = MCP_LIST_TTL_MS;
        payload.cacheScope = 'private';
      }
      return completeResponse(id, era, payload);
    }

    case 'tools/call': {
      const name = asString(params.name);
      const tool = server.tools.find(
        (candidate) => candidate.name === name && candidate.visible(caller),
      );
      if (tool === undefined) {
        return { status: 200, body: rpcError(id, MCP_RPC_ERROR.invalidParams, 'Unknown tool') };
      }

      const args = params.arguments === undefined ? {} : asJsonObject(params.arguments);
      if (args === undefined) {
        return {
          status: 200,
          body: rpcError(id, MCP_RPC_ERROR.invalidParams, 'arguments must be an object'),
        };
      }

      const parsedTask = parseTaskParam(params.task);
      if (parsedTask.kind === 'invalid') {
        return {
          status: 200,
          body: rpcError(id, MCP_RPC_ERROR.invalidParams, parsedTask.message),
        };
      }

      const taskSupport = tool.execution?.taskSupport ?? 'forbidden';
      if (parsedTask.kind === 'valid') {
        if (!server.taskStore) {
          return {
            status: 200,
            body: rpcError(id, MCP_RPC_ERROR.invalidParams, 'Tasks are not enabled on this server'),
          };
        }
        if (taskSupport !== 'optional' && taskSupport !== 'required') {
          return {
            status: 200,
            body: rpcError(
              id,
              MCP_RPC_ERROR.invalidParams,
              `Tool "${tool.name}" does not support task execution`,
            ),
          };
        }
      } else if (taskSupport === 'required') {
        return {
          status: 200,
          body: rpcError(
            id,
            MCP_RPC_ERROR.invalidParams,
            `Tool "${tool.name}" requires task execution (pass params.task)`,
          ),
        };
      }

      const taskRequest = parsedTask.kind === 'valid' ? parsedTask.request : undefined;

      try {
        const outcome = await tool.execute(args, {
          caller,
          signal: incoming.signal,
          taskRequest,
        });
        if (!outcome.ok) {
          return {
            status: 200,
            body: rpcError(
              id,
              MCP_RPC_ERROR.invalidParams,
              `Invalid arguments: ${outcome.badArgsMessage}`,
            ),
          };
        }
        if (outcome.kind === 'task') {
          return { status: 200, body: rpcResult(id, { task: serializeTask(outcome.task) }) };
        }
        return completeResponse(id, era, serializeToolResult(outcome.result));
      } catch (cause) {
        const messageText = cause instanceof McpToolError ? cause.message : 'Internal tool error';
        return completeResponse(
          id,
          era,
          serializeToolResult({
            isError: true,
            content: [{ type: 'text', text: messageText }],
          }),
        );
      }
    }

    case 'tasks/get': {
      if (!server.taskStore) {
        return { status: 200, body: rpcError(id, MCP_RPC_ERROR.methodNotFound, 'Tasks not enabled') };
      }
      const taskId = asString(params.taskId);
      if (!taskId) {
        return { status: 200, body: rpcError(id, MCP_RPC_ERROR.invalidParams, 'taskId is required') };
      }
      let task: McpTaskRecord | null;
      try {
        task = await server.taskStore.getTask(taskId, caller);
      } catch {
        return {
          status: 200,
          body: rpcError(id, MCP_RPC_ERROR.server, 'Failed to fetch task status'),
        };
      }
      if (!task) {
        return { status: 200, body: rpcError(id, MCP_RPC_ERROR.invalidParams, `Unknown task: ${taskId}`) };
      }
      return completeResponse(id, era, serializeTask(task));
    }

    case 'tasks/result': {
      if (!server.taskStore) {
        return { status: 200, body: rpcError(id, MCP_RPC_ERROR.methodNotFound, 'Tasks not enabled') };
      }
      const taskId = asString(params.taskId);
      if (!taskId) {
        return { status: 200, body: rpcError(id, MCP_RPC_ERROR.invalidParams, 'taskId is required') };
      }
      let outcome: McpTaskResultOutcome;
      try {
        outcome = await server.taskStore.getTaskResult(taskId, caller);
      } catch {
        return {
          status: 200,
          body: rpcError(id, MCP_RPC_ERROR.server, 'Failed to fetch task result'),
        };
      }
      if (outcome.state === 'not_found') {
        return { status: 200, body: rpcError(id, MCP_RPC_ERROR.invalidParams, `Unknown task: ${taskId}`) };
      }
      if (outcome.state === 'pending') {
        return {
          status: 200,
          body: rpcError(
            id,
            MCP_RPC_ERROR.invalidParams,
            `Task ${taskId} is still ${outcome.task.status}; poll tasks/get until completed.`,
          ),
        };
      }
      return completeResponse(id, era, serializeToolResult(outcome.result));
    }

    case 'tasks/cancel': {
      if (!server.taskStore) {
        return { status: 200, body: rpcError(id, MCP_RPC_ERROR.methodNotFound, 'Tasks not enabled') };
      }
      const taskId = asString(params.taskId);
      if (!taskId) {
        return { status: 200, body: rpcError(id, MCP_RPC_ERROR.invalidParams, 'taskId is required') };
      }
      let outcome: McpCancelTaskOutcome;
      try {
        outcome = await server.taskStore.cancelTask(taskId, caller);
      } catch {
        return {
          status: 200,
          body: rpcError(id, MCP_RPC_ERROR.server, 'Failed to cancel task'),
        };
      }
      if (outcome.state === 'not_found') {
        return { status: 200, body: rpcError(id, MCP_RPC_ERROR.invalidParams, `Unknown task: ${taskId}`) };
      }
      if (outcome.state === 'terminal') {
        return {
          status: 200,
          body: rpcError(
            id,
            MCP_RPC_ERROR.invalidParams,
            `Cannot cancel terminal task ${taskId} (${outcome.task.status})`,
          ),
        };
      }
      return completeResponse(id, era, serializeTask(outcome.task));
    }

    default: {
      return {
        status: era.kind === 'modern' ? 404 : 200,
        body: rpcError(id, MCP_RPC_ERROR.methodNotFound, `Method not found: ${method}`),
      };
    }
  }
}

export function isAllowedMcpOrigin(options: {
  readonly origin: string | undefined;
  readonly requestOrigin: string | null;
  readonly appUrl: string;
  readonly allowLoopback: boolean;
}): boolean {
  if (!options.origin) return true;

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(options.origin);
  } catch {
    return false;
  }

  if (options.requestOrigin && parsedOrigin.origin === options.requestOrigin) {
    return true;
  }

  try {
    if (parsedOrigin.origin === new URL(options.appUrl).origin) {
      return true;
    }
  } catch {
    // Ignore malformed APP_URL; fall through to loopback check.
  }

  if (
    options.allowLoopback &&
    (parsedOrigin.hostname === 'localhost' ||
      parsedOrigin.hostname === '127.0.0.1' ||
      parsedOrigin.hostname === '[::1]')
  ) {
    return true;
  }

  return false;
}
