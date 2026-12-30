/**
 * CLI environment variable helpers.
 *
 * Prefers `DAEDALUS_*` variables and falls back to legacy `FACTORY_*` names
 * for backwards compatibility.
 */

function readEnv(primary: string, fallback: string): string | undefined {
  const primaryVal = process.env[primary]?.trim();
  if (primaryVal && primaryVal.length > 0) return primaryVal;
  const fallbackVal = process.env[fallback]?.trim();
  if (fallbackVal && fallbackVal.length > 0) return fallbackVal;
  return undefined;
}

export function getDaedalusApiKey(): string | undefined {
  return readEnv('DAEDALUS_API_KEY', 'FACTORY_API_KEY');
}

export function getDaedalusProdUrl(): string | undefined {
  return readEnv('DAEDALUS_PROD_URL', 'FACTORY_PROD_URL');
}

export function getDaedalusMcpUrl(): string | undefined {
  return readEnv('DAEDALUS_MCP_URL', 'FACTORY_MCP_URL');
}
