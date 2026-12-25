import { createHash } from 'node:crypto';

import type { LinkClickRow, LinkRow } from '../db/schema.js';
import type { DeviceCategory } from '../http/analytics.js';

/** `created_by` on every sample link. The public demo only ever reads links with this owner. */
export const SAMPLE_OWNER = 'seed';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

type Weighted<T> = readonly (readonly [T, number])[];

type SampleLink = {
  code: string;
  targetUrl: string;
  title: string;
  tags: string[];
  enabled?: boolean;
  ageDays: number;
  /** Days before now that the link stopped accepting clicks. */
  endedDaysAgo?: number;
  expired?: boolean;
  /** Average clicks per day, before trend and noise. */
  perDay: number;
  /** Clicks per day at the end of the link's life relative to the start. */
  growth: number;
  /** A day with a burst of traffic, such as a post reaching a front page. */
  spike?: { daysAgo: number; times: number };
  referers: Weighted<string | null>;
  devices: Weighted<DeviceCategory>;
};

const DEVELOPER: Weighted<DeviceCategory> = [['desktop', 68], ['mobile', 21], ['bot', 8], ['other', 3]];
const SOCIAL: Weighted<DeviceCategory> = [['mobile', 55], ['desktop', 35], ['bot', 7], ['other', 3]];

const SAMPLE_LINKS: SampleLink[] = [
  {
    code: 'agents',
    targetUrl: 'https://unkey.com/agents',
    title: 'Unkey for Coding Agents',
    tags: ['docs', 'agents'],
    ageDays: 16,
    perDay: 11,
    growth: 2.2,
    referers: [['github.com', 34], [null, 31], ['x.com', 18], ['www.unkey.com', 12], ['www.google.com', 5]],
    devices: [['desktop', 52], ['bot', 27], ['mobile', 14], ['other', 7]],
  },
  {
    code: 'hono-template',
    targetUrl: 'https://github.com/unkey-templates/hono',
    title: 'Hono Template Source',
    tags: ['github', 'template'],
    ageDays: 38,
    perDay: 14,
    growth: 1.6,
    spike: { daysAgo: 11, times: 2.2 },
    referers: [['www.unkey.com', 38], ['hono.dev', 22], [null, 19], ['www.google.com', 13], ['x.com', 8]],
    devices: DEVELOPER,
  },
  {
    code: 'unkey-docs',
    targetUrl: 'https://www.unkey.com/docs/compute',
    title: 'Unkey Compute Docs',
    tags: ['docs', 'compute'],
    ageDays: 54,
    perDay: 26,
    growth: 2.4,
    spike: { daysAgo: 8, times: 2.1 },
    referers: [
      ['github.com', 33],
      ['news.ycombinator.com', 21],
      [null, 17],
      ['www.google.com', 13],
      ['x.com', 10],
      ['www.reddit.com', 6],
    ],
    devices: DEVELOPER,
  },
  {
    code: 'hono-guide',
    targetUrl: 'https://hono.dev/docs/',
    title: 'Hono Framework Documentation',
    tags: ['docs', 'hono'],
    ageDays: 57,
    perDay: 12,
    growth: 1.2,
    referers: [['github.com', 41], ['www.google.com', 24], [null, 21], ['dev.to', 9], ['x.com', 5]],
    devices: DEVELOPER,
  },
  {
    code: 'drizzle-start',
    targetUrl: 'https://orm.drizzle.team/docs/get-started',
    title: 'Get Started with Drizzle',
    tags: ['docs', 'database'],
    ageDays: 61,
    perDay: 6,
    growth: 1.1,
    referers: [['github.com', 45], [null, 25], ['www.google.com', 20], ['www.reddit.com', 10]],
    devices: DEVELOPER,
  },
  {
    code: 'unkey-home',
    targetUrl: 'https://www.unkey.com',
    title: 'Unkey Homepage',
    tags: ['marketing'],
    ageDays: 66,
    perDay: 17,
    growth: 1.4,
    spike: { daysAgo: 19, times: 1.9 },
    referers: [['x.com', 36], ['www.linkedin.com', 24], [null, 22], ['www.google.com', 12], ['www.youtube.com', 6]],
    devices: SOCIAL,
  },
  {
    code: 'problem-json',
    targetUrl: 'https://www.rfc-editor.org/rfc/rfc9457.html',
    title: 'RFC 9457: Problem Details',
    tags: ['spec'],
    ageDays: 72,
    perDay: 3,
    growth: 1,
    referers: [['github.com', 48], [null, 34], ['www.google.com', 18]],
    devices: DEVELOPER,
  },
  {
    code: 'node-24',
    targetUrl: 'https://nodejs.org/en/blog/release/v24.0.0',
    title: 'Node.js 24 Release Notes',
    tags: ['release'],
    enabled: false,
    ageDays: 80,
    endedDaysAgo: 12,
    perDay: 4,
    growth: 0.5,
    referers: [['x.com', 40], ['news.ycombinator.com', 30], [null, 20], ['github.com', 10]],
    devices: DEVELOPER,
  },
  {
    code: 'community-call',
    targetUrl: 'https://www.unkey.com/blog',
    title: 'Community Call Notes',
    tags: ['event'],
    ageDays: 85,
    endedDaysAgo: 20,
    expired: true,
    perDay: 5,
    growth: 0.6,
    referers: [['www.linkedin.com', 38], ['x.com', 32], [null, 22], ['www.youtube.com', 8]],
    devices: SOCIAL,
  },
];

/** Older clicks are left out so the seed stays small. */
const HISTORY_DAYS = 60;

export type SampleDataset = { links: LinkRow[]; clicks: LinkClickRow[] };

/** Stable UUIDs let the seed refresh its own rows instead of adding duplicates. */
function stableUuid(name: string): string {
  const hex = createHash('sha256').update(`short-links-sample:${name}`).digest('hex');
  const variant = ((parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `8${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}

/** Small seeded generator (mulberry32), so the dataset is the same on every run. */
function randomFrom(name: string): () => number {
  let state = createHash('sha256').update(name).digest().readUInt32LE(0);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(choices: Weighted<T>, roll: number): T {
  const total = choices.reduce((sum, [, weight]) => sum + weight, 0);
  let remaining = roll * total;
  for (const [value, weight] of choices) {
    remaining -= weight;
    if (remaining < 0) return value;
  }
  return choices[0]![0];
}

/** Nine links and roughly 60 days of clicks ending at `now`, newest first. */
export function buildSampleDataset(now: Date): SampleDataset {
  const end = now.getTime();
  const rows: LinkRow[] = [];
  const clicks: LinkClickRow[] = [];

  for (const sample of SAMPLE_LINKS) {
    const id = stableUuid(`link:${sample.code}`);
    const createdAt = new Date(end - sample.ageDays * DAY - 5 * HOUR);
    const endedDaysAgo = sample.endedDaysAgo ?? 0;
    const endedAt = new Date(end - endedDaysAgo * DAY);

    rows.push({
      id,
      code: sample.code,
      targetUrl: sample.targetUrl,
      title: sample.title,
      tags: sample.tags,
      enabled: sample.enabled ?? true,
      expiresAt: sample.expired ? endedAt : null,
      createdBy: SAMPLE_OWNER,
      createdAt,
      updatedAt: endedDaysAgo > 0 ? endedAt : createdAt,
    });

    const random = randomFrom(sample.code);
    const oldest = Math.min(sample.ageDays, HISTORY_DAYS);
    let index = 0;
    for (let daysAgo = oldest - 1; daysAgo >= endedDaysAgo; daysAgo--) {
      const progress = 1 - daysAgo / oldest;
      const trend = (1 + (sample.growth - 1) * progress) / ((1 + sample.growth) / 2);
      const quiet = daysAgo % 7 === 2 || daysAgo % 7 === 3 ? 0.55 : 1;
      const spike = sample.spike?.daysAgo === daysAgo ? sample.spike.times : 1;
      const count = Math.round(sample.perDay * trend * quiet * spike * (0.75 + random() * 0.5));

      for (let i = 0; i < count; i++) {
        clicks.push({
          id: stableUuid(`click:${sample.code}:${index++}`),
          linkId: id,
          refererHost: pick(sample.referers, random()),
          device: pick(sample.devices, random()),
          clickedAt: new Date(end - Math.floor((daysAgo + random()) * DAY)),
        });
      }
    }
  }

  rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  clicks.sort((a, b) => b.clickedAt.getTime() - a.clickedAt.getTime() || (a.id < b.id ? 1 : -1));
  return { links: rows, clicks };
}
