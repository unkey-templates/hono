import { z } from '@hono/zod-openapi';

export const CODE_PATTERN = /^[a-zA-Z0-9_-]{3,32}$/;

export const httpUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine(
    (value) => {
      try {
        const parsed = new URL(value);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'Must be a valid http or https URL' },
  )
  .openapi({ example: 'https://www.unkey.com/docs/compute' });

export const tagSchema = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .transform((value) => value.toLowerCase());

export const tagsArraySchema = z
  .array(tagSchema)
  .max(10)
  .transform((items) => [...new Set(items)]);

export const fieldErrorSchema = z
  .object({
    path: z.string(),
    message: z.string(),
  })
  .openapi('FieldError');

export const problemSchema = z
  .object({
    type: z.string(),
    title: z.string(),
    status: z.number().int(),
    detail: z.string(),
    instance: z.string(),
    requestId: z.string(),
    errors: z.array(fieldErrorSchema),
  })
  .openapi('Problem');

export const apiInfoSchema = z
  .object({
    name: z.string(),
    version: z.string(),
    docs: z.string(),
    openapi: z.string(),
    health: z.string(),
    region: z.string(),
    deploymentId: z.string().nullable(),
  })
  .openapi('ApiInfo');

export const healthSchema = z
  .object({
    status: z.literal('ok'),
    database: z.enum(['up', 'down']),
    uptimeSeconds: z.number().int().nonnegative(),
  })
  .openapi('Health');

export const linkSchema = z
  .object({
    id: z.string().uuid(),
    code: z.string(),
    shortPath: z.string(),
    targetUrl: z.string(),
    title: z.string().nullable(),
    tags: z.array(z.string()),
    enabled: z.boolean(),
    expiresAt: z.string().datetime().nullable(),
    createdBy: z.string(),
    clickCount: z.number().int().nonnegative(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('Link');

export const createLinkBodySchema = z
  .object({
    targetUrl: httpUrlSchema,
    code: z
      .string()
      .trim()
      .regex(CODE_PATTERN, 'Code must be 3 to 32 characters of letters, numbers, hyphens, or underscores')
      .optional()
      .openapi({ example: 'launch-2026' }),
    title: z.string().trim().min(1).max(200).nullable().optional().openapi({ example: 'Launch Blog Post' }),
    tags: tagsArraySchema.optional().default([]).openapi({ example: ['docs', 'launch'] }),
    expiresAt: z.string().datetime().nullable().optional().openapi({ example: null }),
    enabled: z.boolean().optional().default(true),
  })
  .strict()
  .openapi('CreateLinkRequest');

export const updateLinkBodySchema = z
  .object({
    targetUrl: httpUrlSchema.optional(),
    title: z.string().trim().min(1).max(200).nullable().optional(),
    tags: tagsArraySchema.optional(),
    expiresAt: z.string().datetime().nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one field must be provided',
  })
  .openapi('UpdateLinkRequest');

export const listLinksQuerySchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  tag: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .transform((value) => value.toLowerCase())
    .optional(),
  enabled: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  q: z.string().trim().min(1).max(200).optional(),
});

export const linkListResponseSchema = z
  .object({
    data: z.array(linkSchema),
    nextCursor: z.string().nullable(),
    hasMore: z.boolean(),
  })
  .openapi('LinkListResponse');

export const linkIdParamSchema = z.object({
  id: z.string().uuid(),
});

export const redirectCodeParamSchema = z.object({
  code: z.string().min(1).max(32),
});

export const linkClickSchema = z
  .object({
    id: z.string().uuid(),
    linkId: z.string().uuid(),
    refererHost: z.string().nullable(),
    device: z.enum(['desktop', 'mobile', 'bot', 'other']),
    clickedAt: z.string().datetime(),
  })
  .openapi('LinkClick');

export const listClicksQuerySchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
});

export const clickListResponseSchema = z
  .object({
    data: z.array(linkClickSchema),
    nextCursor: z.string().nullable(),
    hasMore: z.boolean(),
  })
  .openapi('ClickListResponse');

export const linkStatsSchema = z
  .object({
    linkId: z.string().uuid(),
    code: z.string(),
    totalClicks: z.number().int().nonnegative(),
    clicks24h: z.number().int().nonnegative(),
    clicks7d: z.number().int().nonnegative(),
    clicks30d: z.number().int().nonnegative(),
    daily: z.array(
      z.object({
        date: z.string().openapi({ example: '2026-12-22' }),
        clicks: z.number().int().nonnegative(),
      }),
    ),
    topReferers: z.array(
      z.object({
        host: z.string().openapi({ example: 'github.com' }),
        clicks: z.number().int().nonnegative(),
      }),
    ),
    devices: z.object({
      desktop: z.number().int().nonnegative(),
      mobile: z.number().int().nonnegative(),
      bot: z.number().int().nonnegative(),
      other: z.number().int().nonnegative(),
    }),
  })
  .openapi('LinkStats');
