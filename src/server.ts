import { serve } from '@hono/node-server';

import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { closeDb } from './db/client.js';
import { logger } from './logger.js';

const config = loadConfig();
const app = createApp();

const server = serve(
  {
    fetch: app.fetch,
    hostname: '0.0.0.0',
    port: config.PORT,
  },
  (info) => {
    logger.info({ port: info.port, hostname: info.address }, 'server listening');
  },
);

let shuttingDown = false;

server.on('error', (error: unknown) => {
  logger.error({ err: error, port: config.PORT }, 'server error');
  if (!shuttingDown) process.exit(1);
});

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutdown started');

  const force = setTimeout(() => {
    logger.error('shutdown timed out');
    process.exit(1);
  }, 10_000);
  force.unref();

  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    if ('closeIdleConnections' in server && typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
  });
  await closeDb();
  logger.info('shutdown complete');
  process.exit(0);
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    void shutdown(signal).catch((error: unknown) => {
      logger.error({ err: error, signal }, 'shutdown failed');
      process.exit(1);
    });
  });
}
