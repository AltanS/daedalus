#!/usr/bin/env bun
/**
 * Factory Stack CLI
 *
 * A Laravel-style CLI for managing users, organizations, workflows, and database.
 *
 * Usage:
 *   bun run cli --help
 *   bun run cli user list
 *   bun run cli workflow list --status=failed
 *   FACTORY_API_KEY=<key> bun run cli --remote=http://localhost:3000 api-key list --org=default
 */

// Suppress verbose logging BEFORE any imports
process.env.CLI_MODE = 'true';
process.env.LOG_LEVEL = 'error';

import { Command } from 'commander';
import { pool } from '#drizzle/db';
import { setColorsEnabled, printError } from './lib/output';
import { CliApiError, CliAuthError, DirectTransport, createTransport, setTransport } from './lib/transport';
import { registerDirectTransportHandlers } from './lib/direct-transport-handlers';

// Import command registrations
import { registerUserCommands } from './commands/user';
import { registerOrganizationCommands } from './commands/organization';
import { registerWorkflowCommands } from './commands/workflow';
import { registerOperationCommands } from './commands/operation';
import { registerDbCommands } from './commands/db';
import { registerApiKeyCommands } from './commands/api-key';
import { registerPlaygroundCommands } from './commands/playground';
import { registerDataMigrationCommands } from './commands/data-migration/run';
import { registerMcpCommands } from './commands/mcp';

interface GlobalCliOptions {
  color?: boolean;
  remote?: string;
  prod?: boolean;
  token?: string;
}

function resolveTransportOptions(opts: GlobalCliOptions) {
  let remote = opts.remote;
  if (opts.prod) {
    const prodUrl = process.env.DAEDALUS_PROD_URL ?? process.env.FACTORY_PROD_URL;
    if (!prodUrl) {
      throw new CliApiError('--prod requires DAEDALUS_PROD_URL env var to be set', 0);
    }
    remote = prodUrl;
  }
  const token = opts.token ?? process.env.DAEDALUS_API_KEY ?? process.env.FACTORY_API_KEY;
  return { remote, token };
}

async function main(): Promise<void> {
  const program = new Command();

  program
    .name('daedalus-cli')
    .description('Daedalus CLI — manage playgrounds, live apps, users, organizations, and database')
    .version('0.1.0')
    .enablePositionalOptions()
    .option('--no-color', 'Disable colored output')
    .option(
      '--remote <url>',
      'Base URL of the target server (routes commands through the HTTP API instead of direct DB)',
    )
    .option('--prod', 'Shorthand for --remote=$FACTORY_PROD_URL')
    .option('--token <key>', 'API key (overrides FACTORY_API_KEY env var)')
    .hook('preAction', (thisCommand, actionCommand) => {
      const opts = thisCommand.opts<GlobalCliOptions>();
      if (opts.color === false) {
        setColorsEnabled(false);
      }
      // `mcp` handles its own remote/stdio/token-file/print-config lifecycle
      // without needing the REST CLI transport singleton.
      if (actionCommand.name() === 'mcp') {
        return;
      }
      // Resolve transport from global flags + env. preAction runs after
      // commander has parsed argv but before the subcommand's action,
      // so subcommands see the configured transport when they read the
      // live-binding singleton.
      const { remote, token } = resolveTransportOptions(opts);
      const t = createTransport({ remote, token });
      setTransport(t);
      // Register in-process DirectTransport handlers when not using HTTP.
      // This runs once per CLI invocation (preAction fires once before parseAsync).
      if (t instanceof DirectTransport) {
        registerDirectTransportHandlers(t);
      }
    });

  // Register all command groups
  registerUserCommands(program);
  registerOrganizationCommands(program);
  registerWorkflowCommands(program);
  registerOperationCommands(program);
  registerDbCommands(program);
  registerApiKeyCommands(program);
  registerPlaygroundCommands(program);
  registerDataMigrationCommands(program);
  registerMcpCommands(program);

  await program.parseAsync(process.argv);
}

function handleCliError(cause: unknown): number {
  if (cause instanceof CliAuthError) {
    printError(`invalid or missing API key — ${cause.message}`);
    return 2;
  }
  if (cause instanceof CliApiError) {
    printError(cause.message);
    return 1;
  }
  if (cause instanceof Error) {
    printError(cause.message);
    return 1;
  }
  printError(String(cause));
  return 1;
}

main()
  .catch((cause: unknown) => {
    process.exitCode = handleCliError(cause);
  })
  .finally(async () => {
    // Clean up database pool
    await pool.end();
  });
