import { decodeCursor, pageOf, type PageCursor } from '../db/pagination.js';
import type { LinkRow } from '../db/schema.js';
import { countDevices } from '../http/analytics.js';
import { linkNotFound, presentClick, presentLink, type LinkReader } from '../links/reader.js';
import { buildSampleDataset, type SampleDataset } from './dataset.js';

const HOUR = 60 * 60 * 1000;

let cached: { hour: number; dataset: SampleDataset } | undefined;

/** Rebuilt once an hour, so timestamps stay recent and cursors stay valid in between. */
function currentDataset(): SampleDataset {
  const hour = Math.floor(Date.now() / HOUR);
  if (cached?.hour !== hour) {
    cached = { hour, dataset: buildSampleDataset(new Date(hour * HOUR)) };
  }
  return cached.dataset;
}

function isOlder(timestamp: Date, id: string, cursor: PageCursor): boolean {
  const delta = timestamp.getTime() - cursor.timestamp.getTime();
  return delta < 0 || (delta === 0 && id < cursor.id);
}

function countBy<T>(items: T[], key: (item: T) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  return counts;
}

function requireLink(dataset: SampleDataset, id: string): LinkRow {
  const link = dataset.links.find((row) => row.id === id);
  if (!link) throw linkNotFound(id);
  return link;
}

/** Answers from the built-in sample dataset, for when Postgres has no sample rows to show. */
export const sampleReader: LinkReader = {
  async listLinks(query) {
    const { links, clicks } = currentDataset();
    const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
    const needle = query.q?.toLowerCase();

    const rows = links.filter(
      (row) =>
        (!cursor || isOlder(row.createdAt, row.id, cursor)) &&
        (query.enabled === undefined || row.enabled === query.enabled) &&
        (!query.tag || row.tags.includes(query.tag)) &&
        (!needle ||
          [row.code, row.title ?? '', row.targetUrl].some((text) => text.toLowerCase().includes(needle))),
    );

    const page = pageOf(rows, query.limit, (row) => ({ timestamp: row.createdAt, id: row.id }));
    const counts = countBy(clicks, (click) => click.linkId);
    return { ...page, data: page.data.map((row) => presentLink(row, counts.get(row.id) ?? 0)) };
  },

  async getLink(id) {
    const dataset = currentDataset();
    const link = requireLink(dataset, id);
    return presentLink(link, dataset.clicks.filter((click) => click.linkId === id).length);
  },

  async getStats(id) {
    const dataset = currentDataset();
    const link = requireLink(dataset, id);
    const clicks = dataset.clicks.filter((click) => click.linkId === id);
    const now = Date.now();
    const within = (hours: number) =>
      clicks.filter((click) => click.clickedAt.getTime() >= now - hours * HOUR);
    const last30d = within(30 * 24);

    return {
      linkId: link.id,
      code: link.code,
      totalClicks: clicks.length,
      clicks24h: within(24).length,
      clicks7d: within(7 * 24).length,
      clicks30d: last30d.length,
      daily: [...countBy(last30d, (click) => click.clickedAt.toISOString().slice(0, 10))]
        .map(([date, count]) => ({ date, clicks: count }))
        .sort((a, b) => a.date.localeCompare(b.date)),
      topReferers: [...countBy(clicks, (click) => click.refererHost ?? 'direct')]
        .map(([host, count]) => ({ host, clicks: count }))
        .sort((a, b) => b.clicks - a.clicks || a.host.localeCompare(b.host))
        .slice(0, 10),
      devices: countDevices(clicks.map((click) => ({ device: click.device, clicks: 1 }))),
    };
  },

  async listClicks(id, query) {
    const dataset = currentDataset();
    requireLink(dataset, id);
    const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
    const rows = dataset.clicks.filter(
      (click) => click.linkId === id && (!cursor || isOlder(click.clickedAt, click.id, cursor)),
    );
    const page = pageOf(rows, query.limit, (row) => ({ timestamp: row.clickedAt, id: row.id }));
    return { ...page, data: page.data.map(presentClick) };
  },
};
