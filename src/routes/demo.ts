import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { and, eq, gte, sql } from 'drizzle-orm';
import type { Context } from 'hono';

import type { AppVariables } from '../auth/middleware.js';
import { db } from '../db/client.js';
import { linkClicks, links } from '../db/schema.js';
import { SAMPLE_OWNER } from '../demo/dataset.js';
import { sampleReader } from '../demo/sample-reader.js';
import { problemResponse, requestIdOf, unprocessable } from '../http/errors.js';
import {
  clickListResponseSchema,
  linkIdParamSchema,
  linkListResponseSchema,
  linkSchema,
  linkStatsSchema,
  listClicksQuerySchema,
  listLinksQuerySchema,
  problemSchema,
} from '../http/schemas.js';
import { postgresReader, type LinkReader } from '../links/reader.js';
import { logger } from '../logger.js';

const DAY = 24 * 60 * 60 * 1000;
const DATABASE_TIMEOUT_MS = 2_000;

/** With fewer recent sample clicks than this, the seed is missing or has gone stale. */
const MIN_RECENT_CLICKS = 100;

const seededReader = postgresReader({ createdBy: SAMPLE_OWNER });

async function countRecentSampleClicks(): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(linkClicks)
    .innerJoin(links, eq(links.id, linkClicks.linkId))
    .where(
      and(eq(links.createdBy, SAMPLE_OWNER), gte(linkClicks.clickedAt, new Date(Date.now() - 7 * DAY))),
    );
  return Number(row?.count ?? 0);
}

/** Use seeded Postgres rows when they are fresh, and the built-in dataset otherwise. */
async function readerFor(c: Context<{ Variables: AppVariables }>): Promise<LinkReader> {
  let timer: NodeJS.Timeout | undefined;
  let fromPostgres = false;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('database timed out')), DATABASE_TIMEOUT_MS);
    });
    fromPostgres = (await Promise.race([countRecentSampleClicks(), timeout])) >= MIN_RECENT_CLICKS;
  } catch (error) {
    logger.warn({ err: error, requestId: requestIdOf(c) }, 'demo is using built-in sample data');
  } finally {
    clearTimeout(timer);
  }

  c.header('Cache-Control', 'no-store');
  c.header('X-Demo-Source', fromPostgres ? 'postgres' : 'sample');
  return fromPostgres ? seededReader : sampleReader;
}

const demoHeaders = z.object({
  'X-Demo-Source': z.enum(['postgres', 'sample']).openapi({
    description: 'Whether the sample data came from seeded Postgres rows or the built-in dataset.',
  }),
});

const problem = (description: string) => ({
  description,
  content: { 'application/problem+json': { schema: problemSchema } },
});

const listRoute = createRoute({
  method: 'get',
  path: '/links',
  tags: ['Demo'],
  summary: 'List sample short links',
  description: 'Public and read-only. Same query parameters and response as GET /v1/links, limited to sample links.',
  request: { query: listLinksQuerySchema },
  responses: {
    200: {
      description: 'Cursor-paginated list of sample short links.',
      headers: demoHeaders,
      content: { 'application/json': { schema: linkListResponseSchema } },
    },
    400: problem('Invalid cursor.'),
    422: problem('Validation failed.'),
  },
});

const getRoute = createRoute({
  method: 'get',
  path: '/links/{id}',
  tags: ['Demo'],
  summary: 'Get a sample short link',
  description: 'Public and read-only. Same response as GET /v1/links/{id}.',
  request: { params: linkIdParamSchema },
  responses: {
    200: {
      description: 'Sample short link with total click count.',
      headers: demoHeaders,
      content: { 'application/json': { schema: linkSchema } },
    },
    404: problem('Not a sample short link.'),
    422: problem('Invalid link ID.'),
  },
});

const statsRoute = createRoute({
  method: 'get',
  path: '/links/{id}/stats',
  tags: ['Demo'],
  summary: 'Get click analytics for a sample short link',
  description: 'Public and read-only. Same response as GET /v1/links/{id}/stats.',
  request: { params: linkIdParamSchema },
  responses: {
    200: {
      description: 'Click totals, daily series, top referers, and device breakdown.',
      headers: demoHeaders,
      content: { 'application/json': { schema: linkStatsSchema } },
    },
    404: problem('Not a sample short link.'),
    422: problem('Invalid link ID.'),
  },
});

const clicksRoute = createRoute({
  method: 'get',
  path: '/links/{id}/clicks',
  tags: ['Demo'],
  summary: 'List clicks for a sample short link',
  description: 'Public and read-only. Same query parameters and response as GET /v1/links/{id}/clicks.',
  request: { params: linkIdParamSchema, query: listClicksQuerySchema },
  responses: {
    200: {
      description: 'Cursor-paginated click log ordered newest first.',
      headers: demoHeaders,
      content: { 'application/json': { schema: clickListResponseSchema } },
    },
    400: problem('Invalid cursor.'),
    404: problem('Not a sample short link.'),
    422: problem('Validation failed.'),
  },
});

/** Public GET routes behind the demo page. There is deliberately nothing to write to here. */
export function createDemoRouter(): OpenAPIHono<{ Variables: AppVariables }> {
  const router = new OpenAPIHono<{ Variables: AppVariables }>({
    defaultHook: (result, c) => {
      if (!result.success) {
        const errors = result.error.issues.map((issue) => ({
          path: issue.path.map(String).join('.') || 'request',
          message: issue.message,
        }));
        return problemResponse(c, unprocessable('Request validation failed', errors));
      }
      return undefined;
    },
  });

  router.openapi(listRoute, async (c) => {
    const reader = await readerFor(c);
    return c.json(await reader.listLinks(c.req.valid('query')), 200);
  });

  router.openapi(getRoute, async (c) => {
    const reader = await readerFor(c);
    return c.json(await reader.getLink(c.req.valid('param').id), 200);
  });

  router.openapi(statsRoute, async (c) => {
    const reader = await readerFor(c);
    return c.json(await reader.getStats(c.req.valid('param').id), 200);
  });

  router.openapi(clicksRoute, async (c) => {
    const reader = await readerFor(c);
    return c.json(await reader.listClicks(c.req.valid('param').id, c.req.valid('query')), 200);
  });

  return router;
}
