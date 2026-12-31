import { createRequestHandler } from '@react-router/express';
import express from 'express';
import compression from 'compression';
import { createServerLogger } from '@sprqvntrs/logger/server';
import { createHttpLogger } from '@sprqvntrs/logger/http';
import {
  getOrchestrator,
  initializeWorkflows,
  startWorkflowWorker,
  stopOrchestrator,
  stopWorkflowWorker,
} from '#app/services/workflows.server';
import { registerScheduledTasks } from '#app/scheduled-tasks';
import { closePool, poolInitialized } from '#drizzle/db';
import { reportError } from '#app/lib/report-error';
import { apiJsonMiddleware } from '#app/lib/api-middleware.server';
import { mountMcpServer } from '#app/lib/mcp/express.server';
import { createDaedalusMcpServer } from '#app/mcp/tools.server';
import {
  closeActiveProxySockets,
  createHostAndPreviewMiddleware,
  createPreviewUpgradeHandler,
} from '#app/lib/preview-server.server';
import { checkHubCsrf } from '#app/lib/playground-security.server';
import { CONFIG } from '#app/config';

const { logger, logServerStart, logShutdown, logServerClosed } = createServerLogger({
  serviceName: 'daedalus',
  registerGlobalHandlers: true,
  pretty: process.env.NODE_ENV !== 'production',
});

if (process.env.NODE_ENV === 'production' && !process.env.APP_URL) {
  throw new Error('APP_URL is not set');
}

const viteDevServer =
  process.env.NODE_ENV === 'production'
    ? undefined
    : await import('vite').then((vite) =>
        vite.createServer({
          server: { middlewareMode: true },
        }),
      );

const remixHandler = createRequestHandler({
  build: viteDevServer
    ? () => viteDevServer.ssrLoadModule('virtual:react-router/server-build')
    : // @ts-expect-error this file is generated at build time and relative to build directory
      // eslint-disable-next-line import/no-unresolved
      await import('#build/server/index.js'),
});

const app = express();
app.set('trust proxy', CONFIG.server.trustProxy);
app.disable('x-powered-by');

// 1. Strict Host allowlist + subdomain preview dispatcher MUST run FIRST,
//    before compression(), Vite dev middleware, static assets, or hub routes.
// Allow loopback container HEALTHCHECK probes before strict Host allowlist routing.
app.get('/healthcheck', (req, res, next) => {
  const rawHost = (req.headers.host ?? '').trim().toLowerCase();
  const host = rawHost.startsWith('[') ? rawHost.replace(/\]:\d+$/, ']') : rawHost.replace(/:\d+$/, '');
  if (host === '127.0.0.1' || host === 'localhost' || host === '[::1]') {
    res.status(200).type('text/plain').send('OK');
    return;
  }
  next();
});

app.use(createHostAndPreviewMiddleware());

// 2. Hub-only middleware
app.use(compression());

if (viteDevServer) {
  app.use(viteDevServer.middlewares);
} else {
  app.use(
    '/assets',
    express.static('build/client/assets', {
      immutable: true,
      maxAge: '1y',
    }),
  );
}

const httpLogger = createHttpLogger({
  logger,
  excludePaths: ['/healthcheck', '/__manifest', '/bullboard'],
  excludeExtensions: ['.ts', '.tsx', '.css', '.js', '.json', '.data', '.ico', '.png', '.svg'],
});

app.use(httpLogger);
app.use(apiJsonMiddleware);

// Enforce same-origin checks on state-changing hub requests so preview
// subdomains (`same-site`, cross-origin) cannot submit forms with hub cookies.
app.use((req, res, next) => {
  const csrf = checkHubCsrf({
    method: req.method,
    path: req.path,
    secFetchSite: req.get('sec-fetch-site'),
    origin: req.get('origin'),
    referer: req.get('referer'),
    appUrl: CONFIG.app.url,
    allowLoopbackAliases: CONFIG.app.isDevelopment,
  });
  if (!csrf.ok) {
    if (req.headers.accept?.includes('application/json')) {
      res.status(403).json({ error: csrf.reason, code: '403' });
      return;
    }
    res.status(403).type('text/plain').send(`Forbidden: ${csrf.reason}\n`);
    return;
  }
  next();
});

mountMcpServer(app, { server: createDaedalusMcpServer() });

app.use(express.static('build/client', { maxAge: '1h' }));

await poolInitialized;
await initializeWorkflows();

const runInProcessWorker = process.env.RUN_WORKER === 'true';
if (runInProcessWorker) {
  await registerScheduledTasks(getOrchestrator().getBoss());
  await startWorkflowWorker();
  logger.info('In-process scheduled task worker started (RUN_WORKER=true)');
}

app.all('{*splat}', remixHandler);

function resolveListenHost(env: NodeJS.ProcessEnv): string | undefined {
  if (env.HOST) return env.HOST;
  if (env.NODE_ENV === 'production') return undefined;
  return '127.0.0.1';
}

const port = CONFIG.server.port;
const host = resolveListenHost(process.env);
const onListening = (): void => {
  logServerStart(port, { url: `http://${host ?? 'localhost'}:${port}` });
};
const server = host ? app.listen(port, host, onListening) : app.listen(port, onListening);

// WebSocket upgrade handler for proxied live apps on preview subdomains.
server.on('upgrade', createPreviewUpgradeHandler(CONFIG.app.isDevelopment));

const FORCE_EXIT_TIMEOUT_MS = 8_000;
const CONNECTION_DRAIN_TIMEOUT_MS = 5_000;
let isShuttingDown = false;

async function gracefulShutdown(signal: string) {
  if (isShuttingDown) {
    logger.warn('Shutdown already in progress, ignoring duplicate signal', { signal });
    return;
  }
  isShuttingDown = true;
  logShutdown(signal);

  const forceExitTimer = setTimeout(() => {
    logger.error('Shutdown timed out, forcing exit');
    process.exit(1);
  }, FORCE_EXIT_TIMEOUT_MS);
  forceExitTimer.unref();

  let drainTimer: NodeJS.Timeout | undefined;
  try {
    // Close active proxied WebSocket/HTTP sockets first so server.close drains promptly.
    closeActiveProxySockets();

    const closePromise = new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    server.closeIdleConnections();

    drainTimer = setTimeout(() => {
      logger.warn('Forcing remaining connections closed');
      server.closeAllConnections();
    }, CONNECTION_DRAIN_TIMEOUT_MS);
    drainTimer.unref();

    await closePromise;
    clearTimeout(drainTimer);
    drainTimer = undefined;

    if (runInProcessWorker) {
      await stopWorkflowWorker();
    } else {
      await stopOrchestrator();
    }

    if (viteDevServer) {
      await viteDevServer.close();
    }

    await closePool();

    logServerClosed();
    process.exit(0);
  } catch (err) {
    if (drainTimer) clearTimeout(drainTimer);
    logger.error('Error during shutdown', { error: err instanceof Error ? err : String(err) });
    reportError(err, { source: 'server-shutdown' });
    process.exit(1);
  }
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

process.on('uncaughtException', (error) => {
  reportError(error, { source: 'server-uncaught' });
});
process.on('unhandledRejection', (reason) => {
  reportError(reason, { source: 'server-unhandled-rejection' });
});
