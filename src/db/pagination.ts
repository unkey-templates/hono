import { and, eq, lt, or, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { z } from 'zod';

import { badRequest } from '../http/errors.js';

const cursorId = z.string().uuid();

export type PageCursor = {
  timestamp: Date;
  id: string;
};

export function encodeCursor(record: { timestamp: Date; id: string }): string {
  return Buffer.from(
    JSON.stringify({ t: record.timestamp.toISOString(), id: record.id }),
    'utf8',
  ).toString('base64url');
}

export function decodeCursor(raw: string): PageCursor {
  let parsed: unknown;
  try {
    const json = Buffer.from(raw, 'base64url').toString('utf8');
    parsed = JSON.parse(json);
  } catch {
    throw badRequest('Invalid cursor');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw badRequest('Invalid cursor');
  }

  const record = parsed as { t?: unknown; id?: unknown };
  if (typeof record.t !== 'string' || typeof record.id !== 'string') {
    throw badRequest('Invalid cursor');
  }

  const timestamp = new Date(record.t);
  if (Number.isNaN(timestamp.getTime()) || !cursorId.safeParse(record.id).success) {
    throw badRequest('Invalid cursor');
  }

  return { timestamp, id: record.id };
}

export function olderThan(tsColumn: PgColumn, idColumn: PgColumn, cursor: PageCursor): SQL {
  const clause = or(
    lt(tsColumn, cursor.timestamp),
    and(eq(tsColumn, cursor.timestamp), lt(idColumn, cursor.id)),
  );
  if (!clause) throw badRequest('Invalid cursor');
  return clause;
}

export function pageOf<T>(
  rows: T[],
  limit: number,
  cursorFields: (row: T) => { timestamp: Date; id: string },
) {
  const hasMore = rows.length > limit;
  const data = hasMore ? rows.slice(0, limit) : rows;
  const last = data.at(-1);
  return {
    data,
    hasMore,
    nextCursor: hasMore && last ? encodeCursor(cursorFields(last)) : null,
  };
}

export function containsPattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}
