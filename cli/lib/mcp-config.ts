/**
 * Pure MCP client configuration generator (`--print-config`).
 *
 * Kept free of database/server imports so printing configs or unit-testing
 * formatting never initializes the Postgres pool.
 */

import type { JsonObject } from '#app/lib/json';

export const MCP_CONFIG_CLIENTS = ['claude', 'codex', 'opencode', 'gemini'] as const;
export type McpConfigClient = (typeof MCP_CONFIG_CLIENTS)[number];

export const DEFAULT_MCP_TOKEN_ENV_VAR = 'DAEDALUS_API_KEY';

export interface PrintMcpConfigOptions {
  readonly client: McpConfigClient;
  readonly serverName: string;
  readonly httpUrl: string | null;
  readonly tokenEnvVar?: string;
}

/**
 * Format a ready-to-paste MCP client configuration snippet. Never embeds a
 * secret value — always references the environment variable name.
 */
export function formatMcpClientConfig(opts: PrintMcpConfigOptions): string[] {
  const envVar = opts.tokenEnvVar ?? DEFAULT_MCP_TOKEN_ENV_VAR;
  const dollarRef = `\${${envVar}}`;
  const stdioCommand = 'bun';
  const stdioArgs = ['run', '--silent', 'mcp'];

  switch (opts.client) {
    case 'claude': {
      const serverEntry: JsonObject =
        opts.httpUrl === null
          ? {
              command: stdioCommand,
              args: stdioArgs,
              env: { [envVar]: dollarRef },
            }
          : {
              type: 'http',
              url: opts.httpUrl,
              headers: { Authorization: `Bearer ${dollarRef}` },
            };
      return [
        ...JSON.stringify({ mcpServers: { [opts.serverName]: serverEntry } }, null, 2).split('\n'),
        `Put this in .mcp.json. Export ${envVar} in the environment Claude Code starts in.`,
      ];
    }

    case 'codex': {
      const lines =
        opts.httpUrl === null
          ? [
              `[mcp_servers.${opts.serverName}]`,
              `command = ${JSON.stringify(stdioCommand)}`,
              `args = ${JSON.stringify(stdioArgs)}`,
              `env_vars = [${JSON.stringify(envVar)}]`,
            ]
          : [
              `[mcp_servers.${opts.serverName}]`,
              `url = ${JSON.stringify(opts.httpUrl)}`,
              `bearer_token_env_var = ${JSON.stringify(envVar)}`,
            ];
      return [
        ...lines,
        `Put this in ~/.codex/config.toml. Export ${envVar} in the environment Codex starts in.`,
      ];
    }

    case 'opencode': {
      const serverEntry: JsonObject =
        opts.httpUrl === null
          ? {
              type: 'local',
              command: [stdioCommand, ...stdioArgs],
              environment: { [envVar]: `{env:${envVar}}` },
            }
          : {
              type: 'remote',
              url: opts.httpUrl,
              headers: { Authorization: `Bearer {env:${envVar}}` },
              oauth: false,
            };
      return [
        ...JSON.stringify({ mcp: { servers: { [opts.serverName]: serverEntry } } }, null, 2).split(
          '\n',
        ),
        `Put this in opencode config. Export ${envVar} in the environment opencode starts in.`,
      ];
    }

    case 'gemini': {
      const serverEntry: JsonObject =
        opts.httpUrl === null
          ? {
              command: stdioCommand,
              args: stdioArgs,
              env: { [envVar]: dollarRef },
            }
          : {
              httpUrl: opts.httpUrl,
              headers: { Authorization: `Bearer ${dollarRef}` },
            };
      return [
        ...JSON.stringify({ mcpServers: { [opts.serverName]: serverEntry } }, null, 2).split('\n'),
        `Put this in Gemini CLI settings.json. Export ${envVar} in the environment Gemini CLI starts in.`,
      ];
    }
  }
}
