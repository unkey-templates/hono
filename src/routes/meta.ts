import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { sql } from 'drizzle-orm';
import { etag } from 'hono/etag';

import type { AppVariables } from '../auth/middleware.js';
import { db } from '../db/client.js';
import { requestIdOf } from '../http/errors.js';
import { apiInfoSchema, healthSchema } from '../http/schemas.js';
import { demoAssets, demoPage } from '../http/static.js';
import { logger } from '../logger.js';
import { version } from '../version.js';

const infoRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['Meta'],
  summary: 'Demo page or API info',
  description:
    'Serves the interactive demo page. Send Accept: application/json for the service name and links instead.',
  responses: {
    200: {
      description: 'The demo page, or the service name with links to docs, the OpenAPI document, and the health check.',
      content: {
        'application/json': {
          schema: apiInfoSchema,
        },
        'text/html': {
          schema: z.string(),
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
    c.header('Vary', 'Accept', { append: true });
    const accept = c.req.header('accept') ?? '';
    if (!accept.includes('application/json') || accept.includes('text/html')) {
      c.header('Cache-Control', 'no-cache');
      return c.html(demoPage, 200);
    }

    return c.json(
      {
        name: 'Short Links & Click Analytics API',
        version,
        docs: '/docs',
        openapi: '/openapi.json',
        health: '/healthz',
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

  for (const [path, asset] of Object.entries(demoAssets)) {
    router.get(path, etag(), (c) =>
      c.body(asset.body, 200, { 'Content-Type': asset.type, 'Cache-Control': 'no-cache' }),
    );
  }

  return router;
}
