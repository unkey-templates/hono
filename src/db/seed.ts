import { eq } from 'drizzle-orm';

import { closeDb, db } from './client.js';
import { linkClicks, links } from './schema.js';

const SAMPLE_LINKS = [
  {
    code: 'unkey-docs',
    targetUrl: 'https://www.unkey.com/docs/compute',
    title: 'Unkey Compute Docs',
    tags: ['docs', 'compute'],
    enabled: true,
    createdBy: 'seed',
  },
  {
    code: 'hono-guide',
    targetUrl: 'https://hono.dev/docs/',
    title: 'Hono Framework Documentation',
    tags: ['docs', 'hono'],
    enabled: true,
    createdBy: 'seed',
  },
  {
    code: 'unkey-home',
    targetUrl: 'https://www.unkey.com',
    title: 'Unkey Homepage',
    tags: ['marketing'],
    enabled: true,
    createdBy: 'seed',
  },
];

export async function seed(): Promise<void> {
  const now = Date.now();
  const hour = 60 * 60 * 1000;
  const day = 24 * hour;

  for (const sample of SAMPLE_LINKS) {
    await db
      .insert(links)
      .values(sample)
      .onConflictDoNothing({ target: links.code });

    const [link] = await db.select().from(links).where(eq(links.code, sample.code)).limit(1);
    if (!link) continue;

    const existingClicks = await db
      .select({ id: linkClicks.id })
      .from(linkClicks)
      .where(eq(linkClicks.linkId, link.id))
      .limit(1);

    if (existingClicks.length === 0) {
      await db.insert(linkClicks).values([
        {
          linkId: link.id,
          refererHost: 'github.com',
          device: 'desktop',
          clickedAt: new Date(now - 2 * hour),
        },
        {
          linkId: link.id,
          refererHost: 'x.com',
          device: 'mobile',
          clickedAt: new Date(now - 10 * hour),
        },
        {
          linkId: link.id,
          refererHost: null,
          device: 'desktop',
          clickedAt: new Date(now - 3 * day),
        },
        {
          linkId: link.id,
          refererHost: 'news.ycombinator.com',
          device: 'bot',
          clickedAt: new Date(now - 12 * day),
        },
      ]);
    }
  }
}

const entry = process.argv[1] ?? '';
if (entry.endsWith('seed.ts') || entry.endsWith('seed.js')) {
  seed()
    .then(() => closeDb())
    .catch(async (error: unknown) => {
      console.error(error);
      await closeDb().catch(() => undefined);
      process.exit(1);
    });
}
