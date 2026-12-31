import type { Config } from 'drizzle-kit';

function resolveDatabaseUrl(): string {
  const explicit = process.env.DATABASE_URL?.trim();
  if (explicit) return explicit;

  const requiredEnvVars = {
    DB_HOST: process.env.DB_HOST,
    DB_USER: process.env.DB_USER,
    DB_PASSWORD: process.env.DB_PASSWORD,
    DB_NAME: process.env.DB_NAME,
  };

  const missingVars = Object.entries(requiredEnvVars)
    .filter(([, value]) => !value)
    .map(([key]) => key);

  if (missingVars.length > 0) {
    throw new Error(
      `Missing DATABASE_URL or database environment variables: ${missingVars.join(', ')}`,
    );
  }

  const port = process.env.DB_PORT || '5432';
  const ssl = process.env.DB_SSL === 'true' ? '?sslmode=require' : '';
  return `postgres://${encodeURIComponent(requiredEnvVars.DB_USER!)}:${encodeURIComponent(requiredEnvVars.DB_PASSWORD!)}@${requiredEnvVars.DB_HOST!}:${port}/${requiredEnvVars.DB_NAME!}${ssl}`;
}

export default {
  dialect: 'postgresql',
  schema: './drizzle/schema.ts',
  out: './drizzle/migrations',
  dbCredentials: {
    url: resolveDatabaseUrl(),
  },
} satisfies Config;