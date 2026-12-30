# CLI Reference

The CLI (`bun run cli`) provides Laravel-style commands for managing the application.

## Commands


### Data Migrations

```bash
bun run cli data-migration run   # Apply all pending data migrations (deploy step)
bun run cli data-migration list  # List applied and pending migrations
```

Migration files live at `drizzle/data-migrations/migrations/<YYYY-MM-DD>-<slug>.ts`.
Each file exports `default async function (db): Promise<void> { ... }`.
See ADR-0002 and [AGENTS.md > Data Migrations] for rationale and conventions.

### Database

```bash
bun run cli db check          # Verify connection
bun run cli db pool           # Pool statistics
bun run cli db tables         # List tables
bun run cli db describe <tbl> # Describe schema
bun run cli db query <sql>    # Execute SQL
```

### Users

```bash
bun run cli user list
bun run cli user get <id>
bun run cli user find <email>
bun run cli user activate <id>
bun run cli user deactivate <id>
bun run cli user grant-superadmin <id>
bun run cli user revoke-superadmin <id>
```

### Organizations

```bash
bun run cli org list
bun run cli org get <id>
bun run cli org members <id>
bun run cli org delete <id>
```

### Workflows

```bash
bun run cli workflow list
bun run cli workflow get <id>
bun run cli workflow operations <id>
bun run cli workflow context <id>
bun run cli workflow cancel <id>
bun run cli workflow stats
```

### Operations

```bash
bun run cli operation list
bun run cli operation get <id>
bun run cli operation data <id>
bun run cli operation logs <id>
bun run cli operation find <workflowId>
bun run cli operation stats
```

## CLI Maintenance

When modifying `drizzle/schema.ts`:

1. **New table** → Create `cli/commands/{table}.ts` and `cli/lib/formatters/{table}.ts`
2. **Columns changed** → Update formatters
3. **New relationships** → Add `--with-*` options

Run `/sync-cli` to check for gaps.

## Structure

```
cli/
├── index.ts           # Entry point, command registration
├── commands/          # Command implementations
│   ├── db.ts
│   ├── user.ts
│   ├── organization.ts
│   ├── workflow.ts
│   └── operation.ts
└── lib/
    ├── output.ts      # Formatting utilities
    ├── types.ts       # Shared types
    └── formatters/    # Entity-specific formatters
```

## Adding Commands

See [.claude/rules/schema-changes.md](rules/schema-changes.md) for templates and checklist.
