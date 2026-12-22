import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { and, desc, eq, gte, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';

import {
  LINKS_READ,
  LINKS_WRITE,
  requirePermission,
  type AppVariables,
} from '../auth/middleware.js';
import { db } from '../db/client.js';
import { containsPattern, decodeCursor, olderThan, pageOf } from '../db/pagination.js';
import { linkClicks, links, type LinkClickRow, type LinkRow } from '../db/schema.js';
import { generateShortCode, type DeviceCategory } from '../http/analytics.js';
import {
  conflict,
  isUniqueViolation,
  notFound,
  problemResponse,
  unprocessable,
} from '../http/errors.js';
import {
  clickListResponseSchema,
  createLinkBodySchema,
  linkIdParamSchema,
  linkListResponseSchema,
  linkSchema,
  linkStatsSchema,
  listClicksQuerySchema,
  listLinksQuerySchema,
  problemSchema,
  updateLinkBodySchema,
} from '../http/schemas.js';

function presentLink(row: LinkRow, clickCount: number) {
  return {
    id: row.id,
    code: row.code,
    shortPath: `/r/${row.code}`,
    targetUrl: row.targetUrl,
    title: row.title,
    tags: row.tags,
    enabled: row.enabled,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    createdBy: row.createdBy,
    clickCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function presentClick(row: LinkClickRow) {
  const device: DeviceCategory =
    row.device === 'desktop' || row.device === 'mobile' || row.device === 'bot' ? row.device : 'other';
  return {
    id: row.id,
    linkId: row.linkId,
    refererHost: row.refererHost,
    device,
    clickedAt: row.clickedAt.toISOString(),
  };
}

async function clickCountsFor(linkIds: string[]): Promise<Map<string, number>> {
  if (linkIds.length === 0) return new Map();
  const rows = await db
    .select({
      linkId: linkClicks.linkId,
      count: sql<number>`count(*)::int`,
    })
    .from(linkClicks)
    .where(inArray(linkClicks.linkId, linkIds))
    .groupBy(linkClicks.linkId);

  return new Map(rows.map((row) => [row.linkId, Number(row.count)]));
}

const security = [{ BearerAuth: [] }];

const errorResponses = {
  401: {
    description: 'Missing or malformed X-Unkey-Principal header.',
    content: { 'application/problem+json': { schema: problemSchema } },
  },
  403: {
    description: 'Caller lacks the required permission.',
    content: { 'application/problem+json': { schema: problemSchema } },
  },
};

const createLinkRoute = createRoute({
  method: 'post',
  path: '/links',
  tags: ['Links'],
  summary: 'Create a short link',
  security,
  middleware: [requirePermission(LINKS_WRITE)] as const,
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: createLinkBodySchema,
        },
      },
    },
  },
  responses: {
    201: {
      description: 'Short link created.',
      content: { 'application/json': { schema: linkSchema } },
    },
    400: {
      description: 'Malformed JSON body.',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
    ...errorResponses,
    409: {
      description: 'Short code already exists.',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
    422: {
      description: 'Validation failed.',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
  },
});

const listLinksRoute = createRoute({
  method: 'get',
  path: '/links',
  tags: ['Links'],
  summary: 'List short links',
  security,
  middleware: [requirePermission(LINKS_READ)] as const,
  request: {
    query: listLinksQuerySchema,
  },
  responses: {
    200: {
      description: 'Cursor-paginated list of short links.',
      content: { 'application/json': { schema: linkListResponseSchema } },
    },
    400: {
      description: 'Invalid cursor.',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
    ...errorResponses,
    422: {
      description: 'Validation failed.',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
  },
});

const getLinkRoute = createRoute({
  method: 'get',
  path: '/links/{id}',
  tags: ['Links'],
  summary: 'Get a short link by ID',
  security,
  middleware: [requirePermission(LINKS_READ)] as const,
  request: {
    params: linkIdParamSchema,
  },
  responses: {
    200: {
      description: 'Short link details with total click count.',
      content: { 'application/json': { schema: linkSchema } },
    },
    ...errorResponses,
    404: {
      description: 'Short link not found.',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
    422: {
      description: 'Invalid link ID.',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
  },
});

const updateLinkRoute = createRoute({
  method: 'patch',
  path: '/links/{id}',
  tags: ['Links'],
  summary: 'Update a short link',
  security,
  middleware: [requirePermission(LINKS_WRITE)] as const,
  request: {
    params: linkIdParamSchema,
    body: {
      required: true,
      content: {
        'application/json': {
          schema: updateLinkBodySchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Updated short link.',
      content: { 'application/json': { schema: linkSchema } },
    },
    400: {
      description: 'Malformed JSON body.',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
    ...errorResponses,
    404: {
      description: 'Short link not found.',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
    422: {
      description: 'Validation failed.',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
  },
});

const deleteLinkRoute = createRoute({
  method: 'delete',
  path: '/links/{id}',
  tags: ['Links'],
  summary: 'Delete a short link',
  security,
  middleware: [requirePermission(LINKS_WRITE)] as const,
  request: {
    params: linkIdParamSchema,
  },
  responses: {
    204: {
      description: 'Short link deleted along with its click log.',
    },
    ...errorResponses,
    404: {
      description: 'Short link not found.',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
    422: {
      description: 'Invalid link ID.',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
  },
});

const linkStatsRoute = createRoute({
  method: 'get',
  path: '/links/{id}/stats',
  tags: ['Analytics'],
  summary: 'Get click analytics for a short link',
  security,
  middleware: [requirePermission(LINKS_READ)] as const,
  request: {
    params: linkIdParamSchema,
  },
  responses: {
    200: {
      description: 'Click totals, daily series, top referers, and device breakdown.',
      content: { 'application/json': { schema: linkStatsSchema } },
    },
    ...errorResponses,
    404: {
      description: 'Short link not found.',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
    422: {
      description: 'Invalid link ID.',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
  },
});

const listClicksRoute = createRoute({
  method: 'get',
  path: '/links/{id}/clicks',
  tags: ['Analytics'],
  summary: 'List recorded clicks for a short link',
  security,
  middleware: [requirePermission(LINKS_READ)] as const,
  request: {
    params: linkIdParamSchema,
    query: listClicksQuerySchema,
  },
  responses: {
    200: {
      description: 'Cursor-paginated click log ordered newest first.',
      content: { 'application/json': { schema: clickListResponseSchema } },
    },
    400: {
      description: 'Invalid cursor.',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
    ...errorResponses,
    404: {
      description: 'Short link not found.',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
    422: {
      description: 'Validation failed.',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
  },
});

export function createLinksRouter(): OpenAPIHono<{ Variables: AppVariables }> {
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

  router.openapi(createLinkRoute, async (c) => {
    const body = c.req.valid('json');
    const principal = c.get('principal');
    const createdBy = (principal?.subject || principal?.keyName || principal?.keyId || 'system').slice(0, 128);

    const maxAttempts = body.code ? 1 : 5;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const code = body.code ?? generateShortCode(7);
      try {
        const [created] = await db
          .insert(links)
          .values({
            code,
            targetUrl: body.targetUrl,
            title: body.title ?? null,
            tags: body.tags,
            enabled: body.enabled,
            expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
            createdBy,
          })
          .returning();

        if (!created) {
          throw new Error('Insert did not return a row');
        }

        return c.json(presentLink(created, 0), 201);
      } catch (error) {
        if (isUniqueViolation(error)) {
          if (body.code || attempt === maxAttempts - 1) {
            throw conflict(`Short link code '${code}' is already in use`);
          }
          continue;
        }
        throw error;
      }
    }

    throw conflict('Could not allocate a unique short code');
  });

  router.openapi(listLinksRoute, async (c) => {
    const query = c.req.valid('query');
    const conditions: SQL[] = [];

    if (query.cursor) {
      const cursor = decodeCursor(query.cursor);
      conditions.push(olderThan(links.createdAt, links.id, cursor));
    }

    if (query.enabled !== undefined) {
      conditions.push(eq(links.enabled, query.enabled));
    }

    if (query.tag) {
      conditions.push(sql`${query.tag} = ANY(${links.tags})`);
    }

    if (query.q) {
      const pattern = containsPattern(query.q);
      const searchClause = or(
        ilike(links.code, pattern),
        ilike(links.title, pattern),
        ilike(links.targetUrl, pattern),
      );
      if (searchClause) conditions.push(searchClause);
    }

    const rows = await db
      .select()
      .from(links)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(links.createdAt), desc(links.id))
      .limit(query.limit + 1);

    const page = pageOf(rows, query.limit, (row) => ({ timestamp: row.createdAt, id: row.id }));
    const counts = await clickCountsFor(page.data.map((row) => row.id));

    return c.json(
      {
        data: page.data.map((row) => presentLink(row, counts.get(row.id) ?? 0)),
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
      },
      200,
    );
  });

  router.openapi(getLinkRoute, async (c) => {
    const { id } = c.req.valid('param');
    const [link] = await db.select().from(links).where(eq(links.id, id)).limit(1);
    if (!link) {
      throw notFound(`Short link '${id}' was not found`);
    }
    const counts = await clickCountsFor([link.id]);
    return c.json(presentLink(link, counts.get(link.id) ?? 0), 200);
  });

  router.openapi(updateLinkRoute, async (c) => {
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');

    const updates: Partial<typeof links.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (body.targetUrl !== undefined) updates.targetUrl = body.targetUrl;
    if (body.title !== undefined) updates.title = body.title;
    if (body.tags !== undefined) updates.tags = body.tags;
    if (body.enabled !== undefined) updates.enabled = body.enabled;
    if (body.expiresAt !== undefined) {
      updates.expiresAt = body.expiresAt ? new Date(body.expiresAt) : null;
    }

    const [updated] = await db.update(links).set(updates).where(eq(links.id, id)).returning();
    if (!updated) {
      throw notFound(`Short link '${id}' was not found`);
    }

    const counts = await clickCountsFor([updated.id]);
    return c.json(presentLink(updated, counts.get(updated.id) ?? 0), 200);
  });

  router.openapi(deleteLinkRoute, async (c) => {
    const { id } = c.req.valid('param');
    const [deleted] = await db
      .delete(links)
      .where(eq(links.id, id))
      .returning({ id: links.id });

    if (!deleted) {
      throw notFound(`Short link '${id}' was not found`);
    }

    return c.body(null, 204);
  });

  router.openapi(linkStatsRoute, async (c) => {
    const { id } = c.req.valid('param');
    const [link] = await db
      .select({ id: links.id, code: links.code })
      .from(links)
      .where(eq(links.id, id))
      .limit(1);

    if (!link) {
      throw notFound(`Short link '${id}' was not found`);
    }

    const now = Date.now();
    const cutoff24hIso = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const cutoff7dIso = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();
    const cutoff30d = new Date(now - 30 * 24 * 60 * 60 * 1000);
    const cutoff30dIso = cutoff30d.toISOString();

    const dayExpr = sql<string>`to_char(${linkClicks.clickedAt} at time zone 'UTC', 'YYYY-MM-DD')`;
    const refererExpr = sql<string>`coalesce(${linkClicks.refererHost}, 'direct')`;

    const [[totals], dailyRows, refererRows, deviceRows] = await Promise.all([
      db
        .select({
          totalClicks: sql<number>`count(*)::int`,
          clicks24h: sql<number>`count(*) filter (where ${linkClicks.clickedAt} >= ${cutoff24hIso}::timestamptz)::int`,
          clicks7d: sql<number>`count(*) filter (where ${linkClicks.clickedAt} >= ${cutoff7dIso}::timestamptz)::int`,
          clicks30d: sql<number>`count(*) filter (where ${linkClicks.clickedAt} >= ${cutoff30dIso}::timestamptz)::int`,
        })
        .from(linkClicks)
        .where(eq(linkClicks.linkId, id)),
      db
        .select({
          date: dayExpr,
          clicks: sql<number>`count(*)::int`,
        })
        .from(linkClicks)
        .where(and(eq(linkClicks.linkId, id), gte(linkClicks.clickedAt, cutoff30d)))
        .groupBy(dayExpr)
        .orderBy(dayExpr),
      db
        .select({
          host: refererExpr,
          clicks: sql<number>`count(*)::int`,
        })
        .from(linkClicks)
        .where(eq(linkClicks.linkId, id))
        .groupBy(refererExpr)
        .orderBy(sql`count(*) desc`, refererExpr)
        .limit(10),
      db
        .select({
          device: linkClicks.device,
          clicks: sql<number>`count(*)::int`,
        })
        .from(linkClicks)
        .where(eq(linkClicks.linkId, id))
        .groupBy(linkClicks.device),
    ]);

    const devices = { desktop: 0, mobile: 0, bot: 0, other: 0 };
    for (const row of deviceRows) {
      const count = Number(row.clicks);
      if (row.device === 'desktop') devices.desktop = count;
      else if (row.device === 'mobile') devices.mobile = count;
      else if (row.device === 'bot') devices.bot = count;
      else devices.other += count;
    }

    return c.json(
      {
        linkId: link.id,
        code: link.code,
        totalClicks: Number(totals?.totalClicks ?? 0),
        clicks24h: Number(totals?.clicks24h ?? 0),
        clicks7d: Number(totals?.clicks7d ?? 0),
        clicks30d: Number(totals?.clicks30d ?? 0),
        daily: dailyRows.map((row) => ({ date: row.date, clicks: Number(row.clicks) })),
        topReferers: refererRows.map((row) => ({ host: row.host, clicks: Number(row.clicks) })),
        devices,
      },
      200,
    );
  });

  router.openapi(listClicksRoute, async (c) => {
    const { id } = c.req.valid('param');
    const query = c.req.valid('query');

    const [link] = await db
      .select({ id: links.id })
      .from(links)
      .where(eq(links.id, id))
      .limit(1);

    if (!link) {
      throw notFound(`Short link '${id}' was not found`);
    }

    const conditions: SQL[] = [eq(linkClicks.linkId, id)];
    if (query.cursor) {
      const cursor = decodeCursor(query.cursor);
      conditions.push(olderThan(linkClicks.clickedAt, linkClicks.id, cursor));
    }

    const rows = await db
      .select()
      .from(linkClicks)
      .where(and(...conditions))
      .orderBy(desc(linkClicks.clickedAt), desc(linkClicks.id))
      .limit(query.limit + 1);

    const page = pageOf(rows, query.limit, (row) => ({ timestamp: row.clickedAt, id: row.id }));

    return c.json(
      {
        data: page.data.map(presentClick),
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
      },
      200,
    );
  });

  return router;
}
