#!/usr/bin/env bun
/**
 * Daedalus CLI
 *
 * Manage playgrounds, live web servers, users, organizations, workflows, and database.
 *
 * Usage:
 *   bun run cli --help
 *   bun run cli playground list
 *   bun run cli user list
 *   bun run cli workflow list --status=failed
 *   DAEDALUS_API_KEY=<key> bun run cli --remote=http://localhost:3000 playground list
 */

// Suppress verbose logging BEFORE any imports
process.env.CLI_MODE = 'true';
process.env.LOG_LEVEL = 'error';

import { Command } from 'commander';
import { getDaedalusApiKey, getDaedalusProdUrl } from './lib/env';
import { setColorsEnabled, printError } from './lib/output';
import {
  CliApiError,
  CliAuthError,
  DirectTransport,
  createTransport,
  setTransport,
} from './lib/transport';

// Import DB-free command registrations
import { registerUserCommands } from './commands/user';
import { registerOrganizationCommands } from './commands/organization';
import { registerWorkflowCommands } from './commands/workflow';
import { registerOperationCommands } from './commands/operation';
import { registerDbCommands } from './commands/db';
import { registerPlaygroundCommands } from './commands/playground';
import { registerMcpCommands } from './commands/mcp';

interface GlobalCliOptions {
  color?: boolean;
  remote?: string;
  prod?: boolean;
  token?: string;
}

let dbInitialized = false;

function extractRequestedCommand(argv: readonly string[]): string | undefined {
  let index = 0;
  while (index < argv.length) {
    const arg = argv[index];
    if (arg === undefined) break;
    if (arg === '--remote' || arg === '--token') {
      index += 2;
      continue;
    }
    if (arg === '--') {
      return argv[index + 1];
    }
    if (arg.startsWith('-')) {
      index += 1;
      continue;
    }
    if (arg === 'help') {
      return argv[index + 1];
    }
    return arg;
  }
  return undefined;
}

function resolveTransportOptions(opts: GlobalCliOptions) {
  let remote = opts.remote;
  if (opts.prod) {
    const prodUrl = getDaedalusProdUrl();
    if (!prodUrl) {
      throw new CliApiError('--prod requires DAEDALUS_PROD_URL env var to be set', 0);
    }
    remote = prodUrl;
  }
  const token = opts.token ?? getDaedalusApiKey();
  return { remote, token };
}

async function main(): Promise<void> {
  const program = new Command();
  const requestedCommand = extractRequestedCommand(process.argv.slice(2));

  program
    .name('daedalus-cli')
    .description('Daedalus CLI: manage playgrounds, live apps, users, organizations, and database')
    .version('0.1.0')
    .enablePositionalOptions()
    .option('--no-color', 'Disable colored output')
    .option(
      '--remote <url>',
      'Base URL of the target server (routes commands through the HTTP API instead of direct DB)',
    )
    .option('--prod', 'Shorthand for --remote=$DAEDALUS_PROD_URL')
    .option('--token <key>', 'API key (overrides DAEDALUS_API_KEY env var)')
    .hook('preAction', async (thisCommand, actionCommand) => {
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
      // Lazy-load in-process DirectTransport handlers (and `#drizzle/db`)
      // ONLY when local DB mode is actually used.
      if (t instanceof DirectTransport) {
        dbInitialized = true;
        const { registerDirectTransportHandlers } = await import(
          './lib/direct-transport-handlers'
        );
        registerDirectTransportHandlers(t);
      }
    });

  // Register DB-free command groups
  registerUserCommands(program);
  registerOrganizationCommands(program);
  registerWorkflowCommands(program);
  registerOperationCommands(program);
  registerDbCommands(program);
  registerPlaygroundCommands(program);
  registerMcpCommands(program, {
    onLocalDbUsed: () => {
      dbInitialized = true;
    },
  });

  // Lazy-register command modules that statically import `#drizzle/tenant-db`
  // so `--remote`, `--prod`, `--help`, and `cli mcp --print-config` never touch Postgres.
  if (requestedCommand === 'api-key') {
    dbInitialized = true;
    const { registerApiKeyCommands } = await import('./commands/api-key');
    registerApiKeyCommands(program);
  } else {
    program.command('api-key').description('Manage API keys');
  }

  if (requestedCommand === 'data-migration') {
    dbInitialized = true;
    const { registerDataMigrationCommands } = await import('./commands/data-migration/run');
    registerDataMigrationCommands(program);
  } else {
    program.command('data-migration').description('Manage data migrations');
  }

  await program.parseAsync(process.argv);
}

function handleCliError(cause: unknown): number {
  if (cause instanceof CliAuthError) {
    printError(`invalid or missing API key: ${cause.message}`);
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
    if (dbInitialized) {
      const { closePool } = await import('#drizzle/db');
      await closePool();
    }
  });
