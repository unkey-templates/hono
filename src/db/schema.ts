import { sql } from 'drizzle-orm';
import { boolean, index, pgTable, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';

export const links = pgTable(
  'links',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: varchar('code', { length: 32 }).notNull().unique(),
    targetUrl: text('target_url').notNull(),
    title: varchar('title', { length: 200 }),
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    enabled: boolean('enabled').notNull().default(true),
    expiresAt: timestamp('expires_at', { withTimezone: true, precision: 3 }),
    createdBy: varchar('created_by', { length: 128 }).notNull().default('system'),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (table) => [
    index('links_created_id_idx').on(table.createdAt, table.id),
    index('links_enabled_idx').on(table.enabled),
  ],
);

export const linkClicks = pgTable(
  'link_clicks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    linkId: uuid('link_id')
      .notNull()
      .references(() => links.id, { onDelete: 'cascade' }),
    refererHost: varchar('referer_host', { length: 255 }),
    device: varchar('device', { length: 16 }).notNull().default('other'),
    clickedAt: timestamp('clicked_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (table) => [index('link_clicks_link_clicked_id_idx').on(table.linkId, table.clickedAt, table.id)],
);

export type LinkRow = typeof links.$inferSelect;
export type NewLinkRow = typeof links.$inferInsert;
export type LinkClickRow = typeof linkClicks.$inferSelect;
export type NewLinkClickRow = typeof linkClicks.$inferInsert;
