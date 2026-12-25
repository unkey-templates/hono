import type { z } from '@hono/zod-openapi';
import { and, desc, eq, gte, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';

import { db } from '../db/client.js';
import { containsPattern, decodeCursor, olderThan, pageOf } from '../db/pagination.js';
import { linkClicks, links, type LinkClickRow, type LinkRow } from '../db/schema.js';
import { countDevices, toDevice } from '../http/analytics.js';
import { notFound } from '../http/errors.js';
import type {
  clickListResponseSchema,
  linkListResponseSchema,
  linkSchema,
  linkStatsSchema,
  listClicksQuerySchema,
  listLinksQuerySchema,
} from '../http/schemas.js';

export type Link = z.output<typeof linkSchema>;
export type LinkList = z.output<typeof linkListResponseSchema>;
export type LinkStats = z.output<typeof linkStatsSchema>;
export type ClickList = z.output<typeof clickListResponseSchema>;
export type ListLinksQuery = z.output<typeof listLinksQuerySchema>;
export type ListClicksQuery = z.output<typeof listClicksQuerySchema>;

/** Read side of the API. `/v1` and the public demo both answer from one of these. */
export interface LinkReader {
  listLinks(query: ListLinksQuery): Promise<LinkList>;
  getLink(id: string): Promise<Link>;
  getStats(id: string): Promise<LinkStats>;
  listClicks(id: string, query: ListClicksQuery): Promise<ClickList>;
}

export function linkNotFound(id: string) {
  return notFound(`Short link '${id}' was not found`);
}

export function presentLink(row: LinkRow, clickCount: number): Link {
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

export function presentClick(row: LinkClickRow) {
  return {
    id: row.id,
    linkId: row.linkId,
    refererHost: row.refererHost,
    device: toDevice(row.device),
    clickedAt: row.clickedAt.toISOString(),
  };
}

export async function clickCountsFor(linkIds: string[]): Promise<Map<string, number>> {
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

/** Reads links from Postgres. Pass `createdBy` to hide every link owned by anyone else. */
export function postgresReader(scope: { createdBy?: string } = {}): LinkReader {
  const inScope = scope.createdBy === undefined ? undefined : eq(links.createdBy, scope.createdBy);

  async function requireLink(id: string): Promise<LinkRow> {
    const [link] = await db
      .select()
      .from(links)
      .where(and(eq(links.id, id), inScope))
      .limit(1);
    if (!link) throw linkNotFound(id);
    return link;
  }

  return {
    async listLinks(query) {
      const conditions: (SQL | undefined)[] = [inScope];

      if (query.cursor) {
        conditions.push(olderThan(links.createdAt, links.id, decodeCursor(query.cursor)));
      }
      if (query.enabled !== undefined) {
        conditions.push(eq(links.enabled, query.enabled));
      }
      if (query.tag) {
        conditions.push(sql`${query.tag} = ANY(${links.tags})`);
      }
      if (query.q) {
        const pattern = containsPattern(query.q);
        conditions.push(
          or(
            ilike(links.code, pattern),
            ilike(links.title, pattern),
            ilike(links.targetUrl, pattern),
          ),
        );
      }

      const rows = await db
        .select()
        .from(links)
        .where(and(...conditions))
        .orderBy(desc(links.createdAt), desc(links.id))
        .limit(query.limit + 1);

      const page = pageOf(rows, query.limit, (row) => ({ timestamp: row.createdAt, id: row.id }));
      const counts = await clickCountsFor(page.data.map((row) => row.id));

      return {
        data: page.data.map((row) => presentLink(row, counts.get(row.id) ?? 0)),
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
      };
    },

    async getLink(id) {
      const link = await requireLink(id);
      const counts = await clickCountsFor([link.id]);
      return presentLink(link, counts.get(link.id) ?? 0);
    },

    async getStats(id) {
      const link = await requireLink(id);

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
          .select({ date: dayExpr, clicks: sql<number>`count(*)::int` })
          .from(linkClicks)
          .where(and(eq(linkClicks.linkId, id), gte(linkClicks.clickedAt, cutoff30d)))
          .groupBy(dayExpr)
          .orderBy(dayExpr),
        db
          .select({ host: refererExpr, clicks: sql<number>`count(*)::int` })
          .from(linkClicks)
          .where(eq(linkClicks.linkId, id))
          .groupBy(refererExpr)
          .orderBy(sql`count(*) desc`, refererExpr)
          .limit(10),
        db
          .select({ device: linkClicks.device, clicks: sql<number>`count(*)::int` })
          .from(linkClicks)
          .where(eq(linkClicks.linkId, id))
          .groupBy(linkClicks.device),
      ]);

      return {
        linkId: link.id,
        code: link.code,
        totalClicks: Number(totals?.totalClicks ?? 0),
        clicks24h: Number(totals?.clicks24h ?? 0),
        clicks7d: Number(totals?.clicks7d ?? 0),
        clicks30d: Number(totals?.clicks30d ?? 0),
        daily: dailyRows.map((row) => ({ date: row.date, clicks: Number(row.clicks) })),
        topReferers: refererRows.map((row) => ({ host: row.host, clicks: Number(row.clicks) })),
        devices: countDevices(deviceRows),
      };
    },

    async listClicks(id, query) {
      await requireLink(id);

      const conditions: SQL[] = [eq(linkClicks.linkId, id)];
      if (query.cursor) {
        conditions.push(olderThan(linkClicks.clickedAt, linkClicks.id, decodeCursor(query.cursor)));
      }

      const rows = await db
        .select()
        .from(linkClicks)
        .where(and(...conditions))
        .orderBy(desc(linkClicks.clickedAt), desc(linkClicks.id))
        .limit(query.limit + 1);

      const page = pageOf(rows, query.limit, (row) => ({ timestamp: row.clickedAt, id: row.id }));
      return {
        data: page.data.map(presentClick),
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
      };
    },
  };
}
