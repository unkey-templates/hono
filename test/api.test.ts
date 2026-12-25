import SwaggerParser from '@apidevtools/swagger-parser';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import { closeDb, db } from '../src/db/client.js';
import { linkClicks, links } from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import type { ClickList, Link, LinkList, LinkStats } from '../src/links/reader.js';

const app = createApp();

function principalHeader(permissions: string[], subject = 'user_test'): string {
  return JSON.stringify({
    version: 'v1',
    subject,
    source: {
      key: {
        keyId: 'key_test_123',
        keySpaceId: 'ks_test_123',
        name: 'Test Key',
        roles: [],
        permissions,
      },
    },
  });
}

const READ_WRITE = { 'X-Unkey-Principal': principalHeader(['links.read', 'links.write']) };
const READ_ONLY = { 'X-Unkey-Principal': principalHeader(['links.read']) };
const WRITE_ONLY = { 'X-Unkey-Principal': principalHeader(['links.write']) };

async function jsonRequest(
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
) {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  let rawBody: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] ??= 'application/json';
    rawBody = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
  }
  return app.request(path, {
    method: options.method ?? 'GET',
    headers,
    body: rawBody,
  });
}

afterAll(async () => {
  await closeDb();
});

describe('Meta, OpenAPI, and Docs', () => {
  it('serves the demo page and its assets at GET /', async () => {
    const res = await app.request('/', { headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('vary')).toContain('Accept');
    const html = await res.text();
    expect(html).toContain('href="/docs"');
    expect(html).toContain('href="/openapi.json"');

    const assets = [...html.matchAll(/(?:src|href)="(\/demo\/[^"]+)"/g)].map((match) => match[1] ?? '');
    expect(assets.sort()).toEqual(['/demo/app.css', '/demo/app.js']);
    for (const asset of assets) {
      const assetRes = await app.request(asset);
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers.get('content-type')).toMatch(/text\/(css|javascript)/);
    }
  });

  it('serves API info at GET / for JSON clients, without runtime metadata', async () => {
    const res = await app.request('/', { headers: { Accept: 'application/json' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-request-id')).toBeTruthy();
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.name).toBe('Short Links & Click Analytics API');
    expect(body.docs).toBe('/docs');
    expect(body.openapi).toBe('/openapi.json');
    expect(body.health).toBe('/healthz');
    expect(body).not.toHaveProperty('region');
    expect(body).not.toHaveProperty('deploymentId');
  });

  it('serves health check with database up and uptimeSeconds', async () => {
    const res = await app.request('/healthz');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; database: string; uptimeSeconds: number };
    expect(body.status).toBe('ok');
    expect(body.database).toBe('up');
    expect(typeof body.uptimeSeconds).toBe('number');
    expect(body.uptimeSeconds).toBeGreaterThanOrEqual(0);
  });

  it('publishes a valid OpenAPI 3.1 document at /openapi.json', async () => {
    const res = await app.request('/openapi.json');
    expect(res.status).toBe(200);
    const spec = (await res.json()) as Record<string, unknown>;
    expect(spec.openapi).toBe('3.1.0');
    const validated = await SwaggerParser.validate(structuredClone(spec) as never);
    expect(validated.info.title).toBe('Short Links & Click Analytics API');
  });

  it('renders Scalar API reference at /docs', async () => {
    const res = await app.request('/docs');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('/openapi.json');
  });

  it('returns RFC 9457 problem+json for unknown routes', async () => {
    const res = await app.request('/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe(404);
    expect(body.title).toBe('Not Found');
    expect(body.instance).toBe('/does-not-exist');
  });
});

describe('Gateway principal and permission middleware', () => {
  it('returns 401 when X-Unkey-Principal is missing', async () => {
    const res = await app.request('/v1/links');
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    expect(res.headers.get('www-authenticate')).toBe('Bearer');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('returns 401 when X-Unkey-Principal is malformed', async () => {
    const res = await app.request('/v1/links', {
      headers: { 'X-Unkey-Principal': '{not-json' },
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
  });

  it('returns 403 when caller lacks links.write on POST', async () => {
    const res = await jsonRequest('/v1/links', {
      method: 'POST',
      headers: READ_ONLY,
      body: { targetUrl: 'https://www.unkey.com' },
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { detail: string };
    expect(body.detail).toContain('links.write');
  });

  it('returns 403 when caller lacks links.read on GET', async () => {
    const res = await app.request('/v1/links', { headers: WRITE_ONLY });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { detail: string };
    expect(body.detail).toContain('links.read');
  });
});

describe('Links CRUD, validation, pagination, and filters', () => {
  it('creates a link with a custom code, auto-generated code, and rejects duplicates with 409', async () => {
    const custom = await jsonRequest('/v1/links', {
      method: 'POST',
      headers: READ_WRITE,
      body: {
        targetUrl: 'https://www.unkey.com/docs/compute',
        code: 'compute-docs',
        title: 'Compute Docs',
        tags: ['Docs', 'COMPUTE', 'docs'],
      },
    });
    expect(custom.status).toBe(201);
    const created = (await custom.json()) as {
      id: string;
      code: string;
      shortPath: string;
      tags: string[];
      enabled: boolean;
      clickCount: number;
      createdBy: string;
    };
    expect(created.code).toBe('compute-docs');
    expect(created.shortPath).toBe('/r/compute-docs');
    expect(created.tags).toEqual(['docs', 'compute']);
    expect(created.enabled).toBe(true);
    expect(created.clickCount).toBe(0);
    expect(created.createdBy).toBe('user_test');

    const dup = await jsonRequest('/v1/links', {
      method: 'POST',
      headers: READ_WRITE,
      body: {
        targetUrl: 'https://hono.dev',
        code: 'compute-docs',
      },
    });
    expect(dup.status).toBe(409);
    expect(dup.headers.get('content-type')).toContain('application/problem+json');

    const auto = await jsonRequest('/v1/links', {
      method: 'POST',
      headers: READ_WRITE,
      body: { targetUrl: 'https://hono.dev/docs/' },
    });
    expect(auto.status).toBe(201);
    const autoBody = (await auto.json()) as { code: string };
    expect(autoBody.code).toMatch(/^[a-zA-Z0-9_-]{7}$/);
  });

  it('rejects non-http URLs, bad codes, malformed JSON, and non-JSON Content-Type', async () => {
    const badUrl = await jsonRequest('/v1/links', {
      method: 'POST',
      headers: READ_WRITE,
      body: { targetUrl: 'javascript:alert(1)' },
    });
    expect(badUrl.status).toBe(422);
    expect(badUrl.headers.get('content-type')).toContain('application/problem+json');

    const badCode = await jsonRequest('/v1/links', {
      method: 'POST',
      headers: READ_WRITE,
      body: { targetUrl: 'https://example.com', code: 'ab' },
    });
    expect(badCode.status).toBe(422);

    const malformed = await app.request('/v1/links', {
      method: 'POST',
      headers: { ...READ_WRITE, 'Content-Type': 'application/json' },
      body: '{invalid',
    });
    expect(malformed.status).toBe(400);
    expect(malformed.headers.get('content-type')).toContain('application/problem+json');

    const wrongType = await app.request('/v1/links', {
      method: 'POST',
      headers: { ...READ_WRITE, 'Content-Type': 'text/plain' },
      body: 'hello',
    });
    expect(wrongType.status).toBe(415);
    expect(wrongType.headers.get('content-type')).toContain('application/problem+json');
  });

  it('paginates with cursors and filters by tag, enabled, and q', async () => {
    const items = [
      { code: 'alpha-1', targetUrl: 'https://example.com/a', title: 'Alpha Guide', tags: ['docs'], enabled: true },
      { code: 'beta-2', targetUrl: 'https://example.com/b', title: 'Beta Notes', tags: ['blog'], enabled: false },
      { code: 'gamma-3', targetUrl: 'https://example.com/c', title: 'Gamma Docs', tags: ['docs', 'launch'], enabled: true },
    ];
    for (const item of items) {
      const res = await jsonRequest('/v1/links', { method: 'POST', headers: READ_WRITE, body: item });
      expect(res.status).toBe(201);
    }

    const page1Res = await app.request('/v1/links?limit=2', { headers: READ_ONLY });
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as { data: { code: string }[]; nextCursor: string | null; hasMore: boolean };
    expect(page1.data).toHaveLength(2);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    const page2Res = await app.request(`/v1/links?limit=2&cursor=${page1.nextCursor}`, { headers: READ_ONLY });
    expect(page2Res.status).toBe(200);
    const page2 = (await page2Res.json()) as { data: { code: string }[]; nextCursor: string | null; hasMore: boolean };
    expect(page2.data).toHaveLength(1);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextCursor).toBeNull();

    const badCursor = await app.request('/v1/links?cursor=not-valid', { headers: READ_ONLY });
    expect(badCursor.status).toBe(400);

    const byTag = await app.request('/v1/links?tag=docs', { headers: READ_ONLY });
    const byTagBody = (await byTag.json()) as { data: { code: string }[] };
    expect(byTagBody.data.map((d) => d.code).sort()).toEqual(['alpha-1', 'gamma-3']);

    const byEnabled = await app.request('/v1/links?enabled=false', { headers: READ_ONLY });
    const byEnabledBody = (await byEnabled.json()) as { data: { code: string }[] };
    expect(byEnabledBody.data.map((d) => d.code)).toEqual(['beta-2']);

    const byQuery = await app.request('/v1/links?q=Gamma', { headers: READ_ONLY });
    const byQueryBody = (await byQuery.json()) as { data: { code: string }[] };
    expect(byQueryBody.data.map((d) => d.code)).toEqual(['gamma-3']);
  });

  it('gets, updates, and deletes a link (cascading clicks)', async () => {
    const createRes = await jsonRequest('/v1/links', {
      method: 'POST',
      headers: READ_WRITE,
      body: { code: 'upd-1', targetUrl: 'https://example.com/old', title: 'Old Title', tags: ['v1'] },
    });
    const created = (await createRes.json()) as { id: string };

    // Record a click via redirect
    const redir = await app.request('/r/upd-1');
    expect(redir.status).toBe(302);

    const getRes = await app.request(`/v1/links/${created.id}`, { headers: READ_ONLY });
    expect(getRes.status).toBe(200);
    const fetched = (await getRes.json()) as { clickCount: number; title: string };
    expect(fetched.clickCount).toBe(1);
    expect(fetched.title).toBe('Old Title');

    const emptyPatch = await jsonRequest(`/v1/links/${created.id}`, {
      method: 'PATCH',
      headers: READ_WRITE,
      body: {},
    });
    expect(emptyPatch.status).toBe(422);

    const patchRes = await jsonRequest(`/v1/links/${created.id}`, {
      method: 'PATCH',
      headers: READ_WRITE,
      body: { title: 'New Title', targetUrl: 'https://example.com/new', tags: ['v2'], enabled: false },
    });
    expect(patchRes.status).toBe(200);
    const updated = (await patchRes.json()) as { title: string; targetUrl: string; tags: string[]; enabled: boolean };
    expect(updated.title).toBe('New Title');
    expect(updated.targetUrl).toBe('https://example.com/new');
    expect(updated.tags).toEqual(['v2']);
    expect(updated.enabled).toBe(false);

    const delRes = await app.request(`/v1/links/${created.id}`, { method: 'DELETE', headers: READ_WRITE });
    expect(delRes.status).toBe(204);

    const remainingClicks = await db
      .select()
      .from(linkClicks)
      .where(eq(linkClicks.linkId, created.id));
    expect(remainingClicks).toHaveLength(0);

    const afterDel = await app.request(`/v1/links/${created.id}`, { headers: READ_ONLY });
    expect(afterDel.status).toBe(404);
  });
});

describe('Public redirect and click analytics', () => {
  it('redirects active links with 302, returns 404 for missing/disabled, and 410 for expired', async () => {
    const activeRes = await jsonRequest('/v1/links', {
      method: 'POST',
      headers: READ_WRITE,
      body: { code: 'active-1', targetUrl: 'https://www.unkey.com/docs/compute' },
    });
    const active = (await activeRes.json()) as { id: string };

    await jsonRequest('/v1/links', {
      method: 'POST',
      headers: READ_WRITE,
      body: { code: 'disabled-1', targetUrl: 'https://example.com', enabled: false },
    });

    await jsonRequest('/v1/links', {
      method: 'POST',
      headers: READ_WRITE,
      body: {
        code: 'expired-1',
        targetUrl: 'https://example.com',
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      },
    });

    const missing = await app.request('/r/nope');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('content-type')).toContain('application/problem+json');

    const disabled = await app.request('/r/disabled-1');
    expect(disabled.status).toBe(404);

    const expired = await app.request('/r/expired-1');
    expect(expired.status).toBe(410);
    expect(expired.headers.get('content-type')).toContain('application/problem+json');

    // Record 4 clicks with different referers and devices
    const r1 = await app.request('/r/active-1', {
      headers: {
        Referer: 'https://github.com/unkey-templates/hono',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130.0.0.0',
      },
    });
    expect(r1.status).toBe(302);
    expect(r1.headers.get('location')).toBe('https://www.unkey.com/docs/compute');
    expect(r1.headers.get('cache-control')).toBe('no-store');

    await app.request('/r/active-1', {
      headers: {
        Referer: 'https://github.com/other',
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148',
      },
    });

    await app.request('/r/active-1', {
      headers: {
        'User-Agent': 'curl/8.7.1',
      },
    });

    await app.request('/r/active-1', {
      headers: {
        Referer: 'https://x.com/unkeydev',
        'User-Agent': 'CustomClient/1.0',
      },
    });

    const statsRes = await app.request(`/v1/links/${active.id}/stats`, { headers: READ_ONLY });
    expect(statsRes.status).toBe(200);
    const stats = (await statsRes.json()) as {
      totalClicks: number;
      clicks24h: number;
      clicks7d: number;
      clicks30d: number;
      daily: { date: string; clicks: number }[];
      topReferers: { host: string; clicks: number }[];
      devices: { desktop: number; mobile: number; bot: number; other: number };
    };
    expect(stats.totalClicks).toBe(4);
    expect(stats.clicks24h).toBe(4);
    expect(stats.clicks7d).toBe(4);
    expect(stats.clicks30d).toBe(4);
    expect(stats.daily.length).toBeGreaterThanOrEqual(1);
    expect(stats.topReferers[0]).toEqual({ host: 'github.com', clicks: 2 });
    expect(stats.topReferers.some((r) => r.host === 'direct' && r.clicks === 1)).toBe(true);
    expect(stats.devices).toEqual({ desktop: 1, mobile: 1, bot: 1, other: 1 });

    // Cursor-paginated click log
    const clicksP1Res = await app.request(`/v1/links/${active.id}/clicks?limit=2`, { headers: READ_ONLY });
    expect(clicksP1Res.status).toBe(200);
    const clicksP1 = (await clicksP1Res.json()) as {
      data: { id: string }[];
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(clicksP1.data).toHaveLength(2);
    expect(clicksP1.hasMore).toBe(true);
    expect(clicksP1.nextCursor).toBeTruthy();

    const clicksP2Res = await app.request(
      `/v1/links/${active.id}/clicks?limit=2&cursor=${clicksP1.nextCursor}`,
      { headers: READ_ONLY },
    );
    const clicksP2 = (await clicksP2Res.json()) as {
      data: { id: string }[];
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(clicksP2.data).toHaveLength(2);
    expect(clicksP2.hasMore).toBe(false);
    expect(clicksP2.nextCursor).toBeNull();
  });
});

describe('Public demo', () => {
  async function demo<T>(path: string) {
    const res = await app.request(`/demo${path}`);
    expect(res.status).toBe(200);
    return { source: res.headers.get('x-demo-source'), body: (await res.json()) as T };
  }

  async function readAll() {
    const list = await demo<LinkList>('/links');
    const busiest = list.body.data.find((link) => link.code === 'unkey-docs');
    if (!busiest) throw new Error('unkey-docs is missing from the demo');
    const link = await demo<Link>(`/links/${busiest.id}`);
    const stats = await demo<LinkStats>(`/links/${busiest.id}/stats`);
    const clicks = await demo<ClickList>(`/links/${busiest.id}/clicks?limit=5`);
    return { list, link, stats, clicks };
  }

  it('serves built-in sample data without a key when the database is empty', async () => {
    const { list, link, stats, clicks } = await readAll();
    expect(list.source).toBe('sample');
    expect(list.body.data).toHaveLength(9);
    expect(link.body.clickCount).toBe(stats.body.totalClicks);
    expect(stats.body.clicks30d).toBeGreaterThan(stats.body.clicks7d);
    expect(stats.body.daily.length).toBeGreaterThanOrEqual(30);
    expect(stats.body.daily.reduce((sum, day) => sum + day.clicks, 0)).toBe(stats.body.clicks30d);
    expect(clicks.body.data).toHaveLength(5);

    const next = await demo<ClickList>(
      `/links/${link.body.id}/clicks?limit=5&cursor=${clicks.body.nextCursor}`,
    );
    const ids = [...clicks.body.data, ...next.body.data].map((click) => click.id);
    expect(new Set(ids).size).toBe(10);
  });

  it('gives the same answers from seeded Postgres rows', async () => {
    const builtIn = await readAll();
    await seed();
    const seeded = await readAll();

    expect(seeded.list.source).toBe('postgres');
    expect(seeded.list.body.data.map((link) => [link.code, link.clickCount])).toEqual(
      builtIn.list.body.data.map((link) => [link.code, link.clickCount]),
    );
    expect(seeded.stats.body.topReferers).toEqual(builtIn.stats.body.topReferers);
    expect(seeded.stats.body.devices).toEqual(builtIn.stats.body.devices);
    expect(seeded.stats.body.totalClicks).toBe(builtIn.stats.body.totalClicks);
  });

  it('filters like /v1/links from both sources', async () => {
    for (const source of ['sample', 'postgres']) {
      if (source === 'postgres') await seed();
      const byQuery = await demo<LinkList>('/links?q=DRIZZLE');
      expect(byQuery.source).toBe(source);
      expect(byQuery.body.data.map((link) => link.code)).toEqual(['drizzle-start']);
      const disabled = await demo<LinkList>('/links?enabled=false');
      expect(disabled.body.data.map((link) => link.code)).toEqual(['node-24']);
      const page1 = await demo<LinkList>('/links?limit=4');
      const page2 = await demo<LinkList>(`/links?limit=20&cursor=${page1.body.nextCursor}`);
      expect(page1.body.data).toHaveLength(4);
      expect(page2.body.data).toHaveLength(5);
    }
  });

  it('never exposes links created through the API', async () => {
    await seed();
    const createRes = await jsonRequest('/v1/links', {
      method: 'POST',
      headers: READ_WRITE,
      body: { code: 'private-1', targetUrl: 'https://example.com/private' },
    });
    const created = (await createRes.json()) as Link;

    const list = await demo<LinkList>('/links?limit=100');
    expect(list.source).toBe('postgres');
    expect(list.body.data.map((link) => link.code)).not.toContain('private-1');
    for (const suffix of ['', '/stats', '/clicks']) {
      const res = await app.request(`/demo/links/${created.id}${suffix}`);
      expect(res.status).toBe(404);
    }
  });

  it('has no write routes, and /v1 writes still need a principal', async () => {
    const id = '00000000-0000-4000-8000-000000000000';
    for (const [method, path] of [
      ['POST', '/links'],
      ['PATCH', `/links/${id}`],
      ['DELETE', `/links/${id}`],
    ] as const) {
      const body = method === 'DELETE' ? undefined : { targetUrl: 'https://example.com' };
      expect((await jsonRequest(`/demo${path}`, { method, body })).status).toBe(404);
      expect((await jsonRequest(`/v1${path}`, { method, body })).status).toBe(401);
    }
  });
});

describe('Idempotent seed', () => {
  it('is safe to re-run and leaves links it does not own alone', async () => {
    await jsonRequest('/v1/links', {
      method: 'POST',
      headers: READ_WRITE,
      body: { code: 'unkey-home', targetUrl: 'https://example.com/mine' },
    });

    await seed();
    const firstLinks = await db.select().from(links);
    const firstClicks = await db.select().from(linkClicks);
    expect(firstLinks).toHaveLength(9);
    expect(firstClicks.length).toBeGreaterThan(1000);

    await seed();
    expect(await db.select().from(links)).toHaveLength(9);
    expect(await db.select().from(linkClicks)).toHaveLength(firstClicks.length);

    const [mine] = await db.select().from(links).where(eq(links.code, 'unkey-home'));
    expect(mine?.targetUrl).toBe('https://example.com/mine');
    expect(firstClicks.some((click) => click.linkId === mine?.id)).toBe(false);
  });
});
