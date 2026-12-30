/**
 * Unit tests for the base MCP server protocol engine and CLI config printer.
 *
 * Pure in-memory tests — no database, no network, no module mocking.
 */
import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import {
  MCP_LEGACY_DEFAULT,
  MCP_MODERN_VERSION,
  MCP_RPC_ERROR,
  META_CLIENT_CAPABILITIES,
  META_PROTOCOL_VERSION,
  META_SERVER_INFO,
  McpToolError,
  createMcpServer,
  defineMcpTool,
  handleMcpMessage,
  isAllowedMcpOrigin,
  mcpAuthErrorBody,
  normalizeToolOutput,
  oauthDiscoveryNotFoundBody,
  type McpTaskRecord,
  type McpTaskStore,
  type McpToolOutput,
} from '../../app/lib/mcp/protocol.server';
import { formatMcpClientConfig } from '../../cli/lib/mcp-config';
import type { JsonObject, JsonValue } from '../../app/lib/json';

interface TestCaller {
  readonly orgId: string;
  readonly isSuperadmin: boolean;
}

function buildTestServer() {
  const echoTool = defineMcpTool<
    { message: string; repeat: number },
    TestCaller
  >({
    name: 'echo_message',
    title: 'Echo message',
    description: 'Echo a message back with the caller organization ID.',
    inputSchema: z.object({
      message: z.string().min(1),
      repeat: z.number().int().min(1).max(5).default(1),
    }),
    annotations: { readOnlyHint: true, idempotentHint: true },
    async handler(input, { caller }) {
      return {
        orgId: caller.orgId,
        output: Array.from({ length: input.repeat }, () => input.message).join(' '),
      };
    },
  });

  const adminTool = defineMcpTool<Record<string, never>, TestCaller>({
    name: 'admin_secret',
    description: 'Superadmin-only tool.',
    inputSchema: z.strictObject({}),
    visible: (caller) => caller.isSuperadmin,
    async handler() {
      return { ok: true };
    },
  });

  const failingTool = defineMcpTool<Record<string, never>, TestCaller>({
    name: 'always_fails',
    description: 'Throws a domain error.',
    inputSchema: z.strictObject({}),
    async handler() {
      throw new McpToolError('upstream unavailable');
    },
  });

  const internalErrorTool = defineMcpTool<Record<string, never>, TestCaller>({
    name: 'internal_crash',
    description: 'Throws an unexpected internal error.',
    inputSchema: z.strictObject({}),
    async handler() {
      throw new Error('SELECT * FROM secret_table failed');
    },
  });

  return createMcpServer({
    name: 'test-app',
    version: '1.0.0',
    instructions: 'Test instructions.',
    tools: [echoTool, adminTool, failingTool, internalErrorTool],
  });
}

const orgCaller: TestCaller = { orgId: 'org-1', isSuperadmin: false };
const adminCaller: TestCaller = { orgId: 'org-1', isSuperadmin: true };

async function sendJson(
  payload: JsonObject,
  options?: { caller?: TestCaller; headers?: Record<string, string> },
) {
  const server = buildTestServer();
  const controller = new AbortController();
  return handleMcpMessage(
    {
      body: JSON.stringify(payload),
      headers: options?.headers ? new Headers(options.headers) : undefined,
      signal: controller.signal,
    },
    options?.caller ?? orgCaller,
    server,
  );
}

describe('MCP protocol engine — legacy era (2025-*)', () => {
  it('echoes supported legacy protocolVersion on initialize and defaults unknown versions', async () => {
    const res1 = await sendJson({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {} },
    });
    assert.strictEqual(res1.status, 200);
    const result1 = z
      .object({
        jsonrpc: z.literal('2.0'),
        id: z.literal(1),
        result: z.object({
          protocolVersion: z.string(),
          capabilities: z.object({ tools: z.object({}) }),
          serverInfo: z.object({ name: z.string(), version: z.string() }),
          instructions: z.string(),
        }),
      })
      .parse(res1.body);
    assert.strictEqual(result1.result.protocolVersion, '2025-06-18');
    assert.strictEqual(result1.result.serverInfo.name, 'test-app');

    const res2 = await sendJson({
      jsonrpc: '2.0',
      id: 'init-2',
      method: 'initialize',
      params: { protocolVersion: '2099-01-01', capabilities: {} },
    });
    const result2 = z
      .object({
        id: z.literal('init-2'),
        result: z.object({ protocolVersion: z.string() }),
      })
      .parse(res2.body);
    assert.strictEqual(result2.result.protocolVersion, MCP_LEGACY_DEFAULT);
  });

  it('answers notifications/initialized with 202 and null body, and ping with {}', async () => {
    const notif = await sendJson({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    assert.strictEqual(notif.status, 202);
    assert.strictEqual(notif.body, null);

    const ping = await sendJson({ jsonrpc: '2.0', id: 2, method: 'ping' });
    assert.strictEqual(ping.status, 200);
    assert.deepStrictEqual(ping.body, { jsonrpc: '2.0', id: 2, result: {} });
  });

  it('filters tools/list by caller visibility and derives input JSON Schema without requiring defaulted fields', async () => {
    const orgRes = await sendJson({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    const parsedOrg = z
      .object({
        result: z.object({
          tools: z.array(
            z.object({
              name: z.string(),
              inputSchema: z.object({
                type: z.literal('object'),
                required: z.array(z.string()).optional(),
              }),
            }),
          ),
        }),
      })
      .parse(orgRes.body);

    const orgToolNames = parsedOrg.result.tools.map((t) => t.name);
    assert.deepStrictEqual(orgToolNames, ['echo_message', 'always_fails', 'internal_crash']);

    const echoSchema = parsedOrg.result.tools[0]!.inputSchema;
    assert.deepStrictEqual(echoSchema.required, ['message']);

    const adminRes = await sendJson(
      { jsonrpc: '2.0', id: 4, method: 'tools/list' },
      { caller: adminCaller },
    );
    const parsedAdmin = z
      .object({
        result: z.object({ tools: z.array(z.object({ name: z.string() })) }),
      })
      .parse(adminRes.body);
    assert.deepStrictEqual(
      parsedAdmin.result.tools.map((t) => t.name),
      ['echo_message', 'admin_secret', 'always_fails', 'internal_crash'],
    );
  });

  it('executes tools/call with Zod defaults, hides privileged tools from org keys, and surfaces tool errors as isError', async () => {
    const okRes = await sendJson({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'echo_message', arguments: { message: 'hello' } },
    });
    const okParsed = z
      .object({
        result: z.object({
          content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
        }),
      })
      .parse(okRes.body);
    assert.deepStrictEqual(JSON.parse(okParsed.result.content[0]!.text), {
      orgId: 'org-1',
      output: 'hello',
    });

    // Non-superadmin attempting to call superadmin tool gets Unknown tool (-32602).
    const deniedRes = await sendJson({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'admin_secret', arguments: {} },
    });
    const deniedParsed = z
      .object({ error: z.object({ code: z.number(), message: z.string() }) })
      .parse(deniedRes.body);
    assert.strictEqual(deniedParsed.error.code, MCP_RPC_ERROR.invalidParams);
    assert.strictEqual(deniedParsed.error.message, 'Unknown tool');

    // Invalid tool arguments return -32602.
    const badArgsRes = await sendJson({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'echo_message', arguments: { message: '', repeat: 99 } },
    });
    const badArgsParsed = z
      .object({ error: z.object({ code: z.number(), message: z.string() }) })
      .parse(badArgsRes.body);
    assert.strictEqual(badArgsParsed.error.code, MCP_RPC_ERROR.invalidParams);

    // Runtime McpToolError becomes a tool result with isError: true and safe message.
    const failRes = await sendJson({
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: { name: 'always_fails', arguments: {} },
    });
    const failParsed = z
      .object({
        result: z.object({
          isError: z.literal(true),
          content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
        }),
      })
      .parse(failRes.body);
    assert.strictEqual(failParsed.result.content[0]!.text, 'upstream unavailable');

    // Unexpected internal Error is redacted so SQL/stack internals never leak.
    const crashRes = await sendJson({
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: { name: 'internal_crash', arguments: {} },
    });
    const crashParsed = z
      .object({
        result: z.object({
          isError: z.literal(true),
          content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
        }),
      })
      .parse(crashRes.body);
    assert.strictEqual(crashParsed.result.content[0]!.text, 'Internal tool error');
  });
});

describe('MCP protocol engine — modern era (2026-07-28)', () => {
  const modernMeta = {
    [META_PROTOCOL_VERSION]: MCP_MODERN_VERSION,
    [META_CLIENT_CAPABILITIES]: {},
  };

  it('serves server/discover and tools/list with resultType: complete, ttlMs, and cacheScope', async () => {
    const discover = await sendJson(
      { jsonrpc: '2.0', id: 20, method: 'server/discover', params: { _meta: modernMeta } },
      {
        headers: {
          'MCP-Protocol-Version': MCP_MODERN_VERSION,
          'Mcp-Method': 'server/discover',
        },
      },
    );
    assert.strictEqual(discover.status, 200);
    const parsedDiscover = z
      .object({
        result: z.object({
          resultType: z.literal('complete'),
          supportedVersions: z.array(z.string()),
          ttlMs: z.number(),
          cacheScope: z.literal('private'),
          _meta: z.object({
            [META_SERVER_INFO]: z.object({ name: z.string(), version: z.string() }),
          }),
        }),
      })
      .parse(discover.body);
    assert.ok(parsedDiscover.result.supportedVersions.includes(MCP_MODERN_VERSION));

    const list = await sendJson(
      { jsonrpc: '2.0', id: 21, method: 'tools/list', params: { _meta: modernMeta } },
      {
        headers: {
          'MCP-Protocol-Version': MCP_MODERN_VERSION,
          'Mcp-Method': 'tools/list',
        },
      },
    );
    assert.strictEqual(list.status, 200);
    const parsedList = z
      .object({
        result: z.object({
          resultType: z.literal('complete'),
          ttlMs: z.number(),
          cacheScope: z.literal('private'),
          tools: z.array(z.object({ name: z.string() })),
        }),
      })
      .parse(list.body);
    assert.ok(parsedList.result.tools.length > 0);
  });

  it('rejects mismatched HTTP headers (-32020), missing clientCapabilities (-32602), unsupported versions (-32022), and returns 404 for unknown methods', async () => {
    const badHeader = await sendJson(
      {
        jsonrpc: '2.0',
        id: 22,
        method: 'tools/call',
        params: { name: 'echo_message', arguments: { message: 'hi' }, _meta: modernMeta },
      },
      {
        headers: {
          'MCP-Protocol-Version': MCP_MODERN_VERSION,
          'Mcp-Method': 'tools/call',
          'Mcp-Name': 'wrong_tool',
        },
      },
    );
    assert.strictEqual(badHeader.status, 400);
    assert.strictEqual(
      z.object({ error: z.object({ code: z.number() }) }).parse(badHeader.body).error.code,
      MCP_RPC_ERROR.headerMismatch,
    );

    const missingCaps = await sendJson({
      jsonrpc: '2.0',
      id: 23,
      method: 'tools/list',
      params: { _meta: { [META_PROTOCOL_VERSION]: MCP_MODERN_VERSION } },
    });
    assert.strictEqual(missingCaps.status, 400);
    assert.strictEqual(
      z.object({ error: z.object({ code: z.number() }) }).parse(missingCaps.body).error.code,
      MCP_RPC_ERROR.invalidParams,
    );

    const badVersion = await sendJson({
      jsonrpc: '2.0',
      id: 24,
      method: 'tools/list',
      params: {
        _meta: {
          [META_PROTOCOL_VERSION]: '2030-01-01',
          [META_CLIENT_CAPABILITIES]: {},
        },
      },
    });
    assert.strictEqual(badVersion.status, 400);
    assert.strictEqual(
      z.object({ error: z.object({ code: z.number() }) }).parse(badVersion.body).error.code,
      MCP_RPC_ERROR.unsupportedVersion,
    );

    const unknownMethod = await sendJson(
      { jsonrpc: '2.0', id: 25, method: 'resources/list', params: { _meta: modernMeta } },
      {
        headers: {
          'MCP-Protocol-Version': MCP_MODERN_VERSION,
          'Mcp-Method': 'resources/list',
        },
      },
    );
    assert.strictEqual(unknownMethod.status, 404);
    assert.strictEqual(
      z.object({ error: z.object({ code: z.number() }) }).parse(unknownMethod.body).error.code,
      MCP_RPC_ERROR.methodNotFound,
    );
  });
});

describe('MCP protocol engine — parse errors, security, and client configs', () => {
  it('rejects malformed JSON and JSON-RPC batch arrays', async () => {
    const server = buildTestServer();
    const signal = new AbortController().signal;

    const badJson = await handleMcpMessage({ body: '{not-json', signal }, orgCaller, server);
    assert.strictEqual(badJson.status, 400);
    assert.strictEqual(
      z.object({ error: z.object({ code: z.number() }) }).parse(badJson.body).error.code,
      MCP_RPC_ERROR.parse,
    );

    const batch = await handleMcpMessage(
      { body: JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'ping' }]), signal },
      orgCaller,
      server,
    );
    assert.strictEqual(batch.status, 400);
    assert.strictEqual(
      z.object({ error: z.object({ code: z.number() }) }).parse(batch.body).error.code,
      MCP_RPC_ERROR.invalidRequest,
    );
  });

  it('rejects duplicate tool names at server creation time', () => {
    const tool = defineMcpTool({
      name: 'dup_tool',
      description: 'dup',
      inputSchema: z.strictObject({}),
      async handler() {
        return { ok: true };
      },
    });
    assert.throws(() =>
      createMcpServer({
        name: 'dup',
        version: '0.1.0',
        instructions: '',
        tools: [tool, tool],
      }),
    );
  });

  it('validates Origin headers and returns clean auth/OAuth JSON envelopes', () => {
    assert.strictEqual(
      isAllowedMcpOrigin({
        origin: undefined,
        requestOrigin: 'https://app.example.com',
        appUrl: 'https://app.example.com',
        allowLoopback: false,
      }),
      true,
    );
    assert.strictEqual(
      isAllowedMcpOrigin({
        origin: 'https://app.example.com',
        requestOrigin: 'https://app.example.com',
        appUrl: 'https://app.example.com',
        allowLoopback: false,
      }),
      true,
    );
    assert.strictEqual(
      isAllowedMcpOrigin({
        origin: 'https://evil.example.net',
        requestOrigin: 'https://app.example.com',
        appUrl: 'https://app.example.com',
        allowLoopback: false,
      }),
      false,
    );
    assert.strictEqual(
      isAllowedMcpOrigin({
        origin: 'http://127.0.0.1:3000',
        requestOrigin: 'http://localhost:3000',
        appUrl: 'http://localhost:3000',
        allowLoopback: true,
      }),
      true,
    );

    assert.deepStrictEqual(mcpAuthErrorBody('unauthorized'), {
      jsonrpc: '2.0',
      id: null,
      error: { code: MCP_RPC_ERROR.auth, message: 'unauthorized' },
    });
    assert.strictEqual(oauthDiscoveryNotFoundBody('test-app').error, 'not_found');
  });

  it('formats --print-config for all supported MCP clients without embedding secrets', () => {
    for (const client of ['claude', 'codex', 'opencode', 'gemini'] as const) {
      const stdioLines = formatMcpClientConfig({
        client,
        serverName: 'my-app',
        httpUrl: null,
      }).join('\n');
      assert.ok(stdioLines.includes('bun'));
      assert.ok(stdioLines.includes('DAEDALUS_API_KEY'));
      assert.ok(stdioLines.includes('my-app'));

      const httpLines = formatMcpClientConfig({
        client,
        serverName: 'my-app',
        httpUrl: 'https://app.example.com/api/mcp',
      }).join('\n');
      assert.ok(httpLines.includes('https://app.example.com/api/mcp'));
      assert.ok(httpLines.includes('DAEDALUS_API_KEY'));
    }
  });
});

describe('MCP protocol engine — 2025-11-25 Tasks', () => {
  it('advertises tasks capability, creates working task, polls tasks/get, returns tasks/result, and cancels', async () => {
    const tasks = new Map<string, { record: McpTaskRecord; verdict: string | null }>();
    let nextId = 0;

    const taskStore: McpTaskStore<TestCaller> = {
      async getTask(taskId) {
        return tasks.get(taskId)?.record ?? null;
      },
      async getTaskResult(taskId) {
        const entry = tasks.get(taskId);
        if (!entry) return { state: 'not_found' };
        if (entry.verdict === null) return { state: 'pending', task: entry.record };
        return {
          state: 'ready',
          result: normalizeToolOutput({ verdict: entry.verdict }),
        };
      },
      async cancelTask(taskId) {
        const entry = tasks.get(taskId);
        if (!entry) return { state: 'not_found' };
        if (entry.record.status !== 'working' && entry.record.status !== 'input_required') {
          return { state: 'terminal', task: entry.record };
        }
        const updated: McpTaskRecord = { ...entry.record, status: 'cancelled' };
        entry.record = updated;
        return { state: 'cancelled', task: updated };
      },
    };

    const reviewTool = defineMcpTool<{ slug: string }, TestCaller>({
      name: 'request_review',
      description: 'Request review with optional task execution.',
      inputSchema: z.object({ slug: z.string() }),
      execution: { taskSupport: 'optional' },
      async handler(input, { taskRequest }): Promise<McpToolOutput> {
        if (taskRequest !== undefined) {
          nextId += 1;
          const taskId = `rev-${nextId}`;
          const now = new Date().toISOString();
          const record: McpTaskRecord = {
            taskId,
            status: 'working',
            statusMessage: `Waiting for review of ${input.slug}`,
            createdAt: now,
            lastUpdatedAt: now,
            ttl: taskRequest.ttl ?? 60_000,
            pollInterval: 5_000,
          };
          tasks.set(taskId, { record, verdict: null });
          return { kind: 'mcp_task', task: record };
        }
        return { slug: input.slug, status: 'pending' };
      },
    });

    const server = createMcpServer({
      name: 'daedalus-test',
      version: '0.1.0',
      instructions: '',
      tools: [reviewTool],
      taskStore,
    });
    const signal = new AbortController().signal;

    // 1. initialize advertises capabilities.tasks
    const init = await handleMcpMessage(
      {
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-11-25', capabilities: {} },
        }),
        signal,
      },
      orgCaller,
      server,
    );
    const initParsed = z
      .object({
        result: z.object({
          capabilities: z.object({
            tasks: z.object({ cancel: z.object({}) }),
          }),
        }),
      })
      .parse(init.body);
    assert.ok(initParsed.result.capabilities.tasks);

    // 2. tools/list exposes execution.taskSupport = 'optional'
    const list = await handleMcpMessage(
      { body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }), signal },
      orgCaller,
      server,
    );
    const listParsed = z
      .object({
        result: z.object({
          tools: z.array(
            z.object({
              name: z.string(),
              execution: z.object({ taskSupport: z.literal('optional') }),
            }),
          ),
        }),
      })
      .parse(list.body);
    assert.strictEqual(listParsed.result.tools[0]?.execution.taskSupport, 'optional');

    // 3. tools/call with params.task creates a working task
    const created = await handleMcpMessage(
      {
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'request_review', arguments: { slug: 'demo' }, task: { ttl: 30_000 } },
        }),
        signal,
      },
      orgCaller,
      server,
    );
    const createdParsed = z
      .object({
        result: z.object({
          task: z.object({
            taskId: z.literal('rev-1'),
            status: z.literal('working'),
            statusMessage: z.string(),
          }),
        }),
      })
      .parse(created.body);
    assert.ok(createdParsed.result.task.statusMessage.includes('demo'));

    // 4. tasks/result while working returns error instead of blocking forever
    const early = await handleMcpMessage(
      {
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tasks/result',
          params: { taskId: 'rev-1' },
        }),
        signal,
      },
      orgCaller,
      server,
    );
    assert.strictEqual(
      z.object({ error: z.object({ code: z.number() }) }).parse(early.body).error.code,
      MCP_RPC_ERROR.invalidParams,
    );

    // 5. Simulate human approval -> tasks/get reports completed and tasks/result returns payload
    const entry = tasks.get('rev-1')!;
    entry.record = { ...entry.record, status: 'completed' };
    entry.verdict = 'approved';

    const polled = await handleMcpMessage(
      {
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 5,
          method: 'tasks/get',
          params: { taskId: 'rev-1' },
        }),
        signal,
      },
      orgCaller,
      server,
    );
    assert.strictEqual(
      z.object({ result: z.object({ status: z.string() }) }).parse(polled.body).result.status,
      'completed',
    );

    const finalRes = await handleMcpMessage(
      {
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 6,
          method: 'tasks/result',
          params: { taskId: 'rev-1' },
        }),
        signal,
      },
      orgCaller,
      server,
    );
    const finalParsed = z
      .object({
        result: z.object({
          content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
        }),
      })
      .parse(finalRes.body);
    assert.deepStrictEqual(JSON.parse(finalParsed.result.content[0]!.text), {
      verdict: 'approved',
    });

    // 6. tasks/cancel on already-completed task returns -32602
    const cancelTerminal = await handleMcpMessage(
      {
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 7,
          method: 'tasks/cancel',
          params: { taskId: 'rev-1' },
        }),
        signal,
      },
      orgCaller,
      server,
    );
    assert.strictEqual(
      z.object({ error: z.object({ code: z.number() }) }).parse(cancelTerminal.body).error.code,
      MCP_RPC_ERROR.invalidParams,
    );

    // 7. tasks/cancel on a working task succeeds
    await handleMcpMessage(
      {
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 8,
          method: 'tools/call',
          params: { name: 'request_review', arguments: { slug: 'demo-2' }, task: {} },
        }),
        signal,
      },
      orgCaller,
      server,
    );
    const cancelled = await handleMcpMessage(
      {
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 9,
          method: 'tasks/cancel',
          params: { taskId: 'rev-2' },
        }),
        signal,
      },
      orgCaller,
      server,
    );
    assert.strictEqual(
      z.object({ result: z.object({ status: z.string() }) }).parse(cancelled.body).result.status,
      'cancelled',
    );
  });

  it('enforces taskSupport required, rejects malformed params.task, and rejects params.task on non-task tools or servers without taskStore', async () => {
    const now = new Date().toISOString();
    const requiredTool = defineMcpTool<{ slug: string }, TestCaller>({
      name: 'required_task_tool',
      description: 'Requires task execution.',
      inputSchema: z.object({ slug: z.string() }),
      execution: { taskSupport: 'required' },
      async handler(input): Promise<McpToolOutput> {
        return {
          kind: 'mcp_task',
          task: {
            taskId: `req-${input.slug}`,
            status: 'working',
            createdAt: now,
            lastUpdatedAt: now,
            ttl: 60_000,
          },
        };
      },
    });

    const plainTool = defineMcpTool<Record<string, never>, TestCaller>({
      name: 'plain_tool',
      description: 'Does not support tasks.',
      inputSchema: z.strictObject({}),
      async handler() {
        return { ok: true };
      },
    });

    const optionalTool = defineMcpTool<Record<string, never>, TestCaller>({
      name: 'optional_tool',
      description: 'Optional task support.',
      inputSchema: z.strictObject({}),
      execution: { taskSupport: 'optional' },
      async handler() {
        return { ok: true };
      },
    });

    const noopStore: McpTaskStore<TestCaller> = {
      async getTask() {
        return null;
      },
      async getTaskResult() {
        return { state: 'not_found' };
      },
      async cancelTask() {
        return { state: 'not_found' };
      },
    };

    const serverWithTasks = createMcpServer({
      name: 'tasks-test',
      version: '0.1.0',
      instructions: '',
      tools: [requiredTool, plainTool],
      taskStore: noopStore,
    });
    const serverWithoutTasks = createMcpServer({
      name: 'no-tasks-test',
      version: '0.1.0',
      instructions: '',
      tools: [optionalTool],
    });
    const signal = new AbortController().signal;

    // Missing params.task on taskSupport: 'required' -> -32602
    const missingTask = await handleMcpMessage(
      {
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'required_task_tool', arguments: { slug: 'a' } },
        }),
        signal,
      },
      orgCaller,
      serverWithTasks,
    );
    assert.strictEqual(
      z.object({ error: z.object({ code: z.number() }) }).parse(missingTask.body).error.code,
      MCP_RPC_ERROR.invalidParams,
    );

    // Valid params.task on taskSupport: 'required' succeeds
    const validRequired = await handleMcpMessage(
      {
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'required_task_tool', arguments: { slug: 'a' }, task: {} },
        }),
        signal,
      },
      orgCaller,
      serverWithTasks,
    );
    assert.strictEqual(
      z.object({ result: z.object({ task: z.object({ taskId: z.string() }) }) }).parse(
        validRequired.body,
      ).result.task.taskId,
      'req-a',
    );

    // Malformed params.task values -> -32602
    const invalidTaskValues: JsonValue[] = [
      null,
      'invalid',
      123,
      { ttl: 0 },
      { ttl: -10 },
      { ttl: 1.5 },
      { extraField: true },
    ];
    for (const [index, badTask] of invalidTaskValues.entries()) {
      const res = await handleMcpMessage(
        {
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 10 + index,
            method: 'tools/call',
            params: { name: 'required_task_tool', arguments: { slug: 'a' }, task: badTask },
          }),
          signal,
        },
        orgCaller,
        serverWithTasks,
      );
      assert.strictEqual(
        z.object({ error: z.object({ code: z.number() }) }).parse(res.body).error.code,
        MCP_RPC_ERROR.invalidParams,
      );
    }

    // params.task on non-task tool -> -32602
    const onPlainTool = await handleMcpMessage(
      {
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 30,
          method: 'tools/call',
          params: { name: 'plain_tool', arguments: {}, task: {} },
        }),
        signal,
      },
      orgCaller,
      serverWithTasks,
    );
    assert.strictEqual(
      z.object({ error: z.object({ code: z.number() }) }).parse(onPlainTool.body).error.code,
      MCP_RPC_ERROR.invalidParams,
    );

    // params.task when server has no taskStore -> -32602
    const onNoTaskStore = await handleMcpMessage(
      {
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 31,
          method: 'tools/call',
          params: { name: 'optional_tool', arguments: {}, task: {} },
        }),
        signal,
      },
      orgCaller,
      serverWithoutTasks,
    );
    assert.strictEqual(
      z.object({ error: z.object({ code: z.number() }) }).parse(onNoTaskStore.body).error.code,
      MCP_RPC_ERROR.invalidParams,
    );
  });

  it('handles unknown taskId (-32602), throwing taskStore (-32000), and modern-era resultType complete on tasks/*', async () => {
    const emptyStore: McpTaskStore<TestCaller> = {
      async getTask() {
        return null;
      },
      async getTaskResult() {
        return { state: 'not_found' };
      },
      async cancelTask() {
        return { state: 'not_found' };
      },
    };
    const emptyServer = createMcpServer({
      name: 'empty-tasks',
      version: '0.1.0',
      instructions: '',
      tools: [],
      taskStore: emptyStore,
    });
    const signal = new AbortController().signal;

    for (const method of ['tasks/get', 'tasks/result', 'tasks/cancel'] as const) {
      const res = await handleMcpMessage(
        {
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: method,
            method,
            params: { taskId: 'missing-task-id' },
          }),
          signal,
        },
        orgCaller,
        emptyServer,
      );
      assert.strictEqual(
        z.object({ error: z.object({ code: z.number() }) }).parse(res.body).error.code,
        MCP_RPC_ERROR.invalidParams,
      );
    }

    // Throwing taskStore returns -32000 without leaking internal error details
    const throwingStore: McpTaskStore<TestCaller> = {
      async getTask() {
        throw new Error('pg secret failure');
      },
      async getTaskResult() {
        throw new Error('pg secret failure');
      },
      async cancelTask() {
        throw new Error('pg secret failure');
      },
    };
    const throwingServer = createMcpServer({
      name: 'throwing-tasks',
      version: '0.1.0',
      instructions: '',
      tools: [],
      taskStore: throwingStore,
    });

    for (const method of ['tasks/get', 'tasks/result', 'tasks/cancel'] as const) {
      const res = await handleMcpMessage(
        {
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: `err-${method}`,
            method,
            params: { taskId: 'rev-1' },
          }),
          signal,
        },
        orgCaller,
        throwingServer,
      );
      const parsed = z
        .object({ error: z.object({ code: z.number(), message: z.string() }) })
        .parse(res.body);
      assert.strictEqual(parsed.error.code, MCP_RPC_ERROR.server);
      assert.ok(!parsed.error.message.includes('secret'));
    }

    // Modern era (2026-07-28) includes resultType: 'complete' on tasks/get, tasks/result, tasks/cancel
    const now = new Date().toISOString();
    const record: McpTaskRecord = {
      taskId: 'rev-modern',
      status: 'completed',
      createdAt: now,
      lastUpdatedAt: now,
      ttl: 60_000,
    };
    const modernStore: McpTaskStore<TestCaller> = {
      async getTask() {
        return record;
      },
      async getTaskResult() {
        return { state: 'ready', result: normalizeToolOutput({ ok: true }) };
      },
      async cancelTask() {
        return { state: 'cancelled', task: { ...record, status: 'cancelled' } };
      },
    };
    const modernServer = createMcpServer({
      name: 'modern-tasks',
      version: '0.1.0',
      instructions: '',
      tools: [],
      taskStore: modernStore,
    });
    const modernMeta = {
      [META_PROTOCOL_VERSION]: MCP_MODERN_VERSION,
      [META_CLIENT_CAPABILITIES]: {},
    };

    for (const method of ['tasks/get', 'tasks/result', 'tasks/cancel'] as const) {
      const res = await handleMcpMessage(
        {
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: `modern-${method}`,
            method,
            params: { taskId: 'rev-modern', _meta: modernMeta },
          }),
          headers: new Headers({
            'MCP-Protocol-Version': MCP_MODERN_VERSION,
            'Mcp-Method': method,
          }),
          signal,
        },
        orgCaller,
        modernServer,
      );
      assert.strictEqual(
        z.object({ result: z.object({ resultType: z.literal('complete') }) }).parse(res.body)
          .result.resultType,
        'complete',
      );
    }
  });
});
