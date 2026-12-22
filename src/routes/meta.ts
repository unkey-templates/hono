import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { sql } from 'drizzle-orm';

import type { AppVariables } from '../auth/middleware.js';
import { loadConfig } from '../config.js';
import { db } from '../db/client.js';
import { requestIdOf } from '../http/errors.js';
import { apiInfoSchema, healthSchema } from '../http/schemas.js';
import { logger } from '../logger.js';
import { version } from '../version.js';

const infoRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['Meta'],
  summary: 'API info',
  responses: {
    200: {
      description: 'Service name and links to docs, the OpenAPI document, and the health check.',
      content: {
        'application/json': {
          schema: apiInfoSchema,
        },
      },
    },
  },
});

const healthRoute = createRoute({
  method: 'get',
  path: '/healthz',
  tags: ['Meta'],
  summary: 'Health check',
  description:
    'Returns 200 while the process can serve and reports whether Postgres answers. It stays 200 when Postgres is down, because a failing check makes Unkey restart the instance, and a restart does not fix the database.',
  responses: {
    200: {
      description: 'The process is up. database is up or down.',
      content: {
        'application/json': {
          schema: healthSchema,
        },
      },
    },
  },
});

export function createMetaRouter(): OpenAPIHono<{ Variables: AppVariables }> {
  const router = new OpenAPIHono<{ Variables: AppVariables }>();

  router.openapi(infoRoute, (c) => {
    const config = loadConfig();
    return c.json(
      {
        name: 'Short Links & Click Analytics API',
        version,
        docs: '/docs',
        openapi: '/openapi.json',
        health: '/healthz',
        region: config.UNKEY_REGION,
        deploymentId: config.UNKEY_DEPLOYMENT_ID ?? null,
      },
      200,
    );
  });

  router.openapi(healthRoute, async (c) => {
    const uptimeSeconds = Math.floor(process.uptime());
    try {
      await db.execute(sql`select 1`);
      return c.json({ status: 'ok' as const, database: 'up' as const, uptimeSeconds }, 200);
    } catch (error) {
      logger.warn({ err: error, requestId: requestIdOf(c) }, 'database health check failed');
      return c.json({ status: 'ok' as const, database: 'down' as const, uptimeSeconds }, 200);
    }
  });

  return router;
}
