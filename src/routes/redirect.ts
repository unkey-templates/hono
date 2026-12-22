import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';

import type { AppVariables } from '../auth/middleware.js';
import { db } from '../db/client.js';
import { linkClicks, links } from '../db/schema.js';
import { classifyDevice, parseRefererHost } from '../http/analytics.js';
import { gone, notFound, problemResponse, unprocessable } from '../http/errors.js';
import { problemSchema, redirectCodeParamSchema } from '../http/schemas.js';

const redirectRoute = createRoute({
  method: 'get',
  path: '/r/{code}',
  tags: ['Redirect'],
  summary: 'Resolve a short link and record a click',
  description:
    'Public redirect endpoint. Returns 302 to the target URL with Cache-Control: no-store, 404 when the link is missing or disabled, and 410 when it has expired.',
  request: {
    params: redirectCodeParamSchema,
  },
  responses: {
    302: {
      description: 'Redirect to the target URL.',
    },
    404: {
      description: 'Short link not found or disabled.',
      content: {
        'application/problem+json': {
          schema: problemSchema,
        },
      },
    },
    410: {
      description: 'Short link has expired.',
      content: {
        'application/problem+json': {
          schema: problemSchema,
        },
      },
    },
  },
});

export function createRedirectRouter(): OpenAPIHono<{ Variables: AppVariables }> {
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

  router.openapi(redirectRoute, async (c) => {
    const { code } = c.req.valid('param');

    const [link] = await db.select().from(links).where(eq(links.code, code)).limit(1);
    if (!link || !link.enabled) {
      throw notFound(`Short link '${code}' was not found`);
    }

    if (link.expiresAt && link.expiresAt.getTime() <= Date.now()) {
      throw gone(`Short link '${code}' has expired`);
    }

    const refererHost = parseRefererHost(c.req.header('referer'));
    const device = classifyDevice(c.req.header('user-agent'));

    await db.insert(linkClicks).values({
      linkId: link.id,
      refererHost,
      device,
    });

    c.header('Cache-Control', 'no-store');
    c.header('Location', link.targetUrl);
    return c.body(null, 302);
  });

  return router;
}
