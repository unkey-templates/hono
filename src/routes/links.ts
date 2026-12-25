import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';

import {
  LINKS_READ,
  LINKS_WRITE,
  requirePermission,
  type AppVariables,
} from '../auth/middleware.js';
import { db } from '../db/client.js';
import { links } from '../db/schema.js';
import { generateShortCode } from '../http/analytics.js';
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
import { clickCountsFor, postgresReader, presentLink } from '../links/reader.js';

const reader = postgresReader();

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
    return c.json(await reader.listLinks(c.req.valid('query')), 200);
  });

  router.openapi(getLinkRoute, async (c) => {
    return c.json(await reader.getLink(c.req.valid('param').id), 200);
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
    return c.json(await reader.getStats(c.req.valid('param').id), 200);
  });

  router.openapi(listClicksRoute, async (c) => {
    return c.json(await reader.listClicks(c.req.valid('param').id, c.req.valid('query')), 200);
  });

  return router;
}
