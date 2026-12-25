import { randomUUID } from 'node:crypto';

import { OpenAPIHono } from '@hono/zod-openapi';
import { Scalar } from '@scalar/hono-api-reference';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { secureHeaders } from 'hono/secure-headers';

import { requirePrincipal, type AppVariables } from './auth/middleware.js';
import { loadConfig } from './config.js';
import {
  badRequest,
  notFound,
  payloadTooLarge,
  ProblemError,
  problemResponse,
  requestIdOf,
  serverError,
  unprocessable,
  unsupportedMediaType,
} from './http/errors.js';
import { logger } from './logger.js';
import { createDemoRouter } from './routes/demo.js';
import { createLinksRouter } from './routes/links.js';
import { createMetaRouter } from './routes/meta.js';
import { createRedirectRouter } from './routes/redirect.js';
import { version } from './version.js';

const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH']);
const MAX_BODY_BYTES = 100 * 1024;

export function createApp(): OpenAPIHono<{ Variables: AppVariables }> {
  const config = loadConfig();

  const app = new OpenAPIHono<{ Variables: AppVariables }>({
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

  // Request ID + structured JSON request logging via pino
  app.use('*', async (c, next) => {
    const incoming = c.req.header('x-request-id');
    const requestId = incoming && REQUEST_ID.test(incoming) ? incoming : randomUUID();
    c.set('requestId', requestId);
    c.header('X-Request-Id', requestId);

    const start = performance.now();
    await next();
    const durationMs = Math.round((performance.now() - start) * 100) / 100;

    if (c.req.path !== '/healthz') {
      const status = c.res.status;
      const fields = {
        requestId,
        method: c.req.method,
        path: c.req.path,
        status,
        durationMs,
      };
      if (status >= 500) logger.error(fields, 'request completed');
      else if (status >= 400) logger.warn(fields, 'request completed');
      else logger.info(fields, 'request completed');
    }
  });

  // Security headers with CSP allowing Scalar assets on /docs
  app.use(
    '*',
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net'],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net'],
        imgSrc: ["'self'", 'data:', 'https:'],
        fontSrc: ["'self'", 'data:', 'https://cdn.jsdelivr.net'],
        connectSrc: ["'self'", 'https://cdn.jsdelivr.net'],
        workerSrc: ["'self'", 'blob:'],
      },
      crossOriginEmbedderPolicy: false,
    }),
  );

  // CORS
  const allowedOrigins =
    config.CORS_ORIGIN === '*'
      ? '*'
      : config.CORS_ORIGIN.split(',')
          .map((value) => value.trim())
          .filter((value) => value.length > 0);

  app.use(
    '*',
    cors({
      origin: allowedOrigins === '*' ? '*' : allowedOrigins,
      exposeHeaders: ['X-Request-Id', 'X-Demo-Source'],
    }),
  );

  // Enforce JSON media type and body size limit on write requests
  app.use('*', async (c, next) => {
    if (BODY_METHODS.has(c.req.method)) {
      const contentLengthHeader = c.req.header('content-length');
      const contentLength = contentLengthHeader ? Number(contentLengthHeader) : 0;
      if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
        throw payloadTooLarge('Request body exceeds 100 KB limit');
      }

      const hasBody = c.req.header('transfer-encoding') !== undefined || contentLength > 0;
      const contentType = c.req.header('content-type') ?? '';
      if (hasBody && !contentType.toLowerCase().includes('application/json')) {
        throw unsupportedMediaType(
          `Content-Type must be application/json, received ${contentType || 'none'}`,
        );
      }

      // Guard chunked bodies without Content-Length as well
      if (c.req.header('transfer-encoding') !== undefined) {
        const cloned = c.req.raw.clone();
        const bytes = await cloned.arrayBuffer();
        if (bytes.byteLength > MAX_BODY_BYTES) {
          throw payloadTooLarge('Request body exceeds 100 KB limit');
        }
      }
    }
    await next();
  });

  // Public routes: /, /healthz, /demo/*, /r/:code, /openapi.json, /docs
  app.route('/', createMetaRouter());
  app.route('/', createRedirectRouter());
  app.route('/demo', createDemoRouter());

  app.openAPIRegistry.registerComponent('securitySchemes', 'BearerAuth', {
    type: 'http',
    scheme: 'bearer',
    description:
      'Unkey API key verified by the Unkey gateway. The gateway strips client X-Unkey-* headers and forwards X-Unkey-Principal to this app.',
  });

  app.doc31('/openapi.json', {
    openapi: '3.1.0',
    info: {
      title: 'Short Links & Click Analytics API',
      version,
      description:
        'A Hono and TypeScript REST API for short links and click analytics backed by Postgres and Drizzle ORM. Protected /v1 routes expect Unkey gateway authentication.',
    },
    servers: [{ url: '/' }],
  });

  app.get(
    '/docs',
    Scalar({
      pageTitle: 'Short Links & Click Analytics API',
      url: '/openapi.json',
      theme: 'kepler',
    }),
  );

  // Protected /v1 routes behind Unkey gateway principal middleware
  app.use('/v1/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  app.use('/v1/*', requirePrincipal);
  app.route('/v1', createLinksRouter());

  // RFC 9457 404 handler
  app.notFound((c) => {
    return problemResponse(c, notFound(`No route for ${c.req.method} ${c.req.path}`));
  });

  // RFC 9457 global error handler
  app.onError((error, c) => {
    if (error instanceof ProblemError) {
      return problemResponse(c, error);
    }

    if (error instanceof SyntaxError) {
      return problemResponse(c, badRequest('Malformed JSON body'));
    }

    if (error instanceof HTTPException) {
      if (error.status === 400) {
        return problemResponse(c, badRequest(error.message || 'Malformed JSON body'));
      }
      if (error.status === 413) {
        return problemResponse(c, payloadTooLarge());
      }
      if (error.status === 415) {
        return problemResponse(c, unsupportedMediaType(error.message || 'Unsupported Media Type'));
      }
      return problemResponse(c, new ProblemError(error.status, error.message || 'Request failed'));
    }

    logger.error({ err: error, requestId: requestIdOf(c) }, 'unhandled error');
    return problemResponse(c, serverError());
  });

  return app;
}
