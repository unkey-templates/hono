import { eq, sql } from 'drizzle-orm';

import { buildSampleDataset, SAMPLE_OWNER } from '../demo/dataset.js';
import { closeDb, db } from './client.js';
import { linkClicks, links } from './schema.js';

const BATCH_SIZE = 1_000;

/**
 * Inserts the sample links and clicks. Running it again adds no duplicates: it moves the
 * sample timestamps up to now. A code already taken by someone else's link is left alone.
 */
export async function seed(): Promise<void> {
  const dataset = buildSampleDataset(new Date());

  await db.transaction(async (tx) => {
    const idBySampleId = new Map<string, string>();
    for (const sample of dataset.links) {
      const [link] = await tx
        .insert(links)
        .values(sample)
        .onConflictDoUpdate({
          target: links.code,
          set: { createdAt: sample.createdAt },
          setWhere: eq(links.createdBy, SAMPLE_OWNER),
        })
        .returning({ id: links.id });
      if (link) idBySampleId.set(sample.id, link.id);
    }

    const clicks = dataset.clicks.flatMap((click) => {
      const linkId = idBySampleId.get(click.linkId);
      return linkId ? [{ ...click, linkId }] : [];
    });
    for (let i = 0; i < clicks.length; i += BATCH_SIZE) {
      await tx
        .insert(linkClicks)
        .values(clicks.slice(i, i + BATCH_SIZE))
        .onConflictDoUpdate({
          target: linkClicks.id,
          set: { clickedAt: sql`excluded.clicked_at` },
        });
    }
  });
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
