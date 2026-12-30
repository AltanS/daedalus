#!/usr/bin/env bun
/**
 * Standalone MCP stdio & config entrypoint (`bun run mcp`).
 *
 * Intentionally avoids importing `#drizzle/db` at module load so
 * `--print-config` and `--remote` / `DAEDALUS_MCP_URL` proxy mode work on any
 * workstation without a local PostgreSQL instance.
 */

process.env.CLI_MODE = 'true';
process.env.LOG_LEVEL = 'error';

import { Command } from 'commander';
import { runMcpCommand, type McpCommandOptions } from './commands/mcp';
import { MCP_CONFIG_CLIENTS } from './lib/mcp-config';

async function main(): Promise<void> {
  const program = new Command();

  program
    .name('daedalus-mcp')
    .description(
      'Run the Daedalus MCP server over stdio (local DB or --remote HTTP proxy) or print client config',
    )
    .version('0.1.0')
    .option(
      '--print-config <client>',
      `Print client configuration block (${MCP_CONFIG_CLIENTS.join('|')})`,
    )
    .option('--http', 'Use direct Streamable HTTP config with --print-config')
    .option('--remote <url>', 'Target server base URL (proxies stdio JSON-RPC to /api/mcp)')
    .option('--prod', 'Shorthand for --remote=$DAEDALUS_PROD_URL')
    .option('--url <url>', 'Alias for --remote (also used by --print-config --http)')
    .option('--org <slug>', 'Organization slug for local in-process stdio mode')
    .option('--token <key>', 'API key (overrides DAEDALUS_API_KEY env var)')
    .option('--token-file <path>', 'Read API key from the first line of a file (remote mode)')
    .option('--no-superadmin', 'Disable superadmin tools in local in-process stdio mode')
    .option('--server-name <name>', 'MCP server key name in --print-config', 'daedalus')
    .action(async (opts: McpCommandOptions & { remote?: string; prod?: boolean; token?: string }) => {
      let usedLocalDb = false;
      try {
        await runMcpCommand(
          opts,
          {
            remote: opts.remote,
            prod: opts.prod,
            token: opts.token,
          },
          {
            onLocalDbUsed: () => {
              usedLocalDb = true;
            },
          },
        );
      } finally {
        if (usedLocalDb) {
          const { closePool } = await import('#drizzle/db');
          await closePool();
        }
      }
    });

  await program.parseAsync(process.argv);
}

main().catch((cause: unknown) => {
  const message = cause instanceof Error ? cause.message : String(cause);
  process.stderr.write(`mcp: ${message}\n`);
  process.exitCode = 1;
});
