const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('en-US');
const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const DAY = 24 * 60 * 60 * 1000;

/** Every endpoint a visitor can call from the explorer. All of them are GET requests. */
const ENDPOINTS = [
  { id: 'list', path: () => '/demo/links', label: '/demo/links' },
  { id: 'link', path: (id) => `/demo/links/${id}`, label: '/demo/links/:id' },
  { id: 'stats', path: (id) => `/demo/links/${id}/stats`, label: '/demo/links/:id/stats' },
  { id: 'clicks', path: (id) => `/demo/links/${id}/clicks?limit=10`, label: '/demo/links/:id/clicks' },
  { id: 'v1', path: () => '/v1/links', label: '/v1/links', hint: 'without a key' },
  { id: 'health', path: () => '/healthz', label: '/healthz' },
];

const state = { links: [], selected: null, source: null, endpoint: 'stats', path: '/demo/links' };
let detailRequest = 0;
let explorerRequest = 0;
let searchRequest = 0;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Calls the API and keeps what the response inspector needs. */
async function call(path) {
  const started = performance.now();
  const response = await fetch(path, { headers: { Accept: 'application/json' } });
  const text = await response.text();
  let body = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Shown as plain text.
  }
  return {
    path,
    ok: response.ok,
    status: response.status,
    source: response.headers.get('x-demo-source'),
    ms: Math.max(1, Math.round(performance.now() - started)),
    bytes: new TextEncoder().encode(text).length,
    body,
  };
}

function stateOf(link) {
  if (!link.enabled) return 'Disabled';
  if (link.expiresAt && Date.parse(link.expiresAt) <= Date.now()) return 'Expired';
  return null;
}

/* Links */

function renderLinks() {
  const list = $('link-list');
  list.replaceChildren(
    ...state.links.map((link) => {
      const item = el('li');
      const button = el('button', 'link');
      button.type = 'button';
      button.setAttribute('aria-current', String(link.id === state.selected?.id));
      button.append(
        el('span', 'code', link.shortPath),
        el('span', 'clicks', number.format(link.clickCount)),
        el('span', 'title', link.title ?? link.targetUrl),
        el('span', 'state', stateOf(link) ?? 'clicks'),
      );
      button.addEventListener('click', () => select(link));
      item.append(button);
      return item;
    }),
  );
  if (state.links.length === 0) list.append(el('li', 'empty', 'No links match that search.'));
  $('link-count').textContent = String(state.links.length);
}

/* Analytics */

function fillDays(daily) {
  const clicks = new Map(daily.map((day) => [day.date, day.clicks]));
  const today = Date.now();
  return Array.from({ length: 30 }, (_, index) => {
    const date = new Date(today - (29 - index) * DAY);
    return { date, clicks: clicks.get(date.toISOString().slice(0, 10)) ?? 0 };
  });
}

/** Smallest round number at or above the peak, so gridlines land on readable values. */
function niceMax(peak) {
  const steps = [4, 10, 20, 30, 40, 50, 60, 80, 100];
  let scale = 1;
  for (;;) {
    const step = steps.find((value) => value * scale >= peak);
    if (step) return step * scale;
    scale *= 10;
  }
}

function renderPlot(daily) {
  const days = fillDays(daily);
  const max = niceMax(Math.max(...days.map((day) => day.clicks)));

  const grid = [max, max / 2].map((value) => {
    const line = el('div', 'grid');
    line.style.bottom = `${(value / max) * 100}%`;
    line.append(el('span', '', number.format(value)));
    return line;
  });

  const bars = el('div', 'days');
  bars.setAttribute('role', 'list');
  bars.append(
    ...days.map((day) => {
      const label = `${number.format(day.clicks)} ${day.clicks === 1 ? 'click' : 'clicks'}, ${shortDate.format(day.date)}`;
      const column = el('div', 'day');
      column.setAttribute('role', 'listitem');
      column.setAttribute('aria-label', label);
      const bar = el('i');
      bar.style.height = `${(day.clicks / max) * 100}%`;
      column.append(bar);
      column.addEventListener('pointerenter', () => {
        const box = column.getBoundingClientRect();
        const tooltip = $('tooltip');
        tooltip.textContent = label;
        tooltip.style.left = `${box.left + box.width / 2}px`;
        tooltip.style.top = `${box.bottom - bar.offsetHeight}px`;
        tooltip.hidden = false;
      });
      column.addEventListener('pointerleave', () => {
        $('tooltip').hidden = true;
      });
      return column;
    }),
  );

  $('plot').replaceChildren(...grid, bars);
  $('axis').replaceChildren(
    ...[0, 10, 20].map((index) => el('span', '', shortDate.format(days[index].date))),
    el('span', '', 'Today'),
  );
}

function renderBars(target, rows) {
  const total = rows.reduce((sum, row) => sum + row.clicks, 0);
  const top = Math.max(1, ...rows.map((row) => row.clicks));
  target.replaceChildren(
    ...rows.map((row) => {
      const item = el('li');
      const fill = el('i');
      fill.style.width = `${(row.clicks / top) * 100}%`;
      const share = total ? Math.round((row.clicks / total) * 100) : 0;
      item.title = `${share}% of clicks shown`;
      item.append(fill, el('span', '', row.name), el('span', '', number.format(row.clicks)));
      return item;
    }),
  );
  if (rows.length === 0) target.append(el('li', '', 'No clicks yet'));
}

function renderStats(stats) {
  $('total-30d').textContent = number.format(stats.clicks30d);
  $('total-7d').textContent = number.format(stats.clicks7d);
  $('total-24h').textContent = number.format(stats.clicks24h);
  $('total-all').textContent = number.format(stats.totalClicks);
  renderPlot(stats.daily);
  renderBars(
    $('referers'),
    stats.topReferers.slice(0, 5).map((row) => ({
      name: row.host === 'direct' ? 'Direct' : row.host.replace(/^www\./, ''),
      clicks: row.clicks,
    })),
  );
  const names = { desktop: 'Desktop', mobile: 'Mobile', bot: 'Bots', other: 'Other' };
  renderBars(
    $('devices'),
    Object.entries(names).map(([key, name]) => ({ name, clicks: stats.devices[key] })),
  );
}

function renderHeading(link) {
  $('detail-code').textContent = link.shortPath;
  const target = $('detail-target');
  target.textContent = link.targetUrl.replace(/^https?:\/\//, '');
  target.href = link.targetUrl;
  // Built-in sample links are not in Postgres, so their redirects would return 404.
  const open = $('open-link');
  open.hidden = state.source !== 'postgres' || stateOf(link) !== null;
  open.href = link.shortPath;
}

/** Loads analytics for a link and shows the same response in the explorer. */
async function select(link, { inspect = true } = {}) {
  state.selected = link;
  renderLinks();
  renderHeading(link);
  const request = ++detailRequest;
  $('detail').setAttribute('aria-busy', 'true');
  if (inspect) startInspecting('stats');
  const inspecting = explorerRequest;
  try {
    const result = await call(`/demo/links/${link.id}/stats`);
    if (request !== detailRequest) return;
    if (result.ok) renderStats(result.body);
    if (inspect && inspecting === explorerRequest) renderResponse(result);
  } catch {
    if (inspect && inspecting === explorerRequest) renderFailure();
  } finally {
    if (request === detailRequest) $('detail').setAttribute('aria-busy', 'false');
  }
}

/* Explorer */

/** JSON with short objects and arrays kept on one line. */
function format(value, indent = '') {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  const isArray = Array.isArray(value);
  const entries = isArray
    ? value.map((item) => format(item, `${indent}  `))
    : Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${format(item, `${indent}  `)}`);
  const [open, close] = isArray ? '[]' : '{}';
  if (entries.length === 0) return open + close;
  const inline = isArray ? `[${entries.join(', ')}]` : `{ ${entries.join(', ')} }`;
  if (indent && inline.length <= 44 && !inline.includes('\n')) return inline;
  return `${open}\n${entries.map((entry) => `${indent}  ${entry}`).join(',\n')}\n${indent}${close}`;
}

function highlight(json) {
  const pieces = document.createDocumentFragment();
  const token = /("(?:\\.|[^"\\])*")(\s*:)?|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\b(?:true|false|null)\b/g;
  let last = 0;
  for (const match of json.matchAll(token)) {
    pieces.append(json.slice(last, match.index));
    if (match[1]) {
      pieces.append(el('span', match[2] ? 'key' : 'string', match[1]), match[2] ?? '');
    } else {
      pieces.append(el('span', /^[tfn]/.test(match[0]) ? 'literal' : 'number', match[0]));
    }
    last = match.index + match[0].length;
  }
  pieces.append(json.slice(last));
  return pieces;
}

function renderEndpoints() {
  $('endpoints').replaceChildren(
    ...ENDPOINTS.map((endpoint) => {
      const item = el('li');
      const button = el('button', 'endpoint');
      button.type = 'button';
      button.setAttribute('aria-current', String(endpoint.id === state.endpoint));
      button.append(el('b', '', 'GET'), el('span', '', endpoint.label));
      if (endpoint.hint) button.append(el('small', '', endpoint.hint));
      button.addEventListener('click', () => inspectEndpoint(endpoint));
      item.append(button);
      return item;
    }),
  );
}

function renderNote() {
  const note = $('note');
  if (state.endpoint === 'v1') {
    note.replaceChildren('Your own links live under ', el('code', '', '/v1'), '. Unkey verifies the API key on every request.');
  } else if (state.endpoint === 'health') {
    note.textContent = 'Returns 200 while the process can serve, even if Postgres is down.';
  } else {
    note.replaceChildren('Same response as ', el('code', '', '/v1/links'), ', limited to sample links.');
  }
}

function startInspecting(endpointId) {
  explorerRequest++;
  if (state.endpoint !== endpointId || !$('endpoints').hasChildNodes()) {
    state.endpoint = endpointId;
    const focused = $('endpoints').contains(document.activeElement);
    renderEndpoints();
    if (focused) $('endpoints').querySelector('[aria-current="true"]')?.focus();
    renderNote();
  }
}

function renderResponse(result) {
  state.path = result.path;
  const size = result.bytes < 1024 ? `${result.bytes} B` : `${(result.bytes / 1024).toFixed(1)} KB`;
  const status = $('response-status');
  status.textContent = String(result.status);
  status.classList.toggle('bad', !result.ok);
  $('response-meta').textContent = `${result.ms} ms, ${size}`;
  const response = $('response');
  if (typeof result.body === 'string') response.textContent = result.body;
  else response.replaceChildren(highlight(format(result.body)));
  response.scrollTop = 0;
}

function renderFailure() {
  const status = $('response-status');
  status.textContent = 'Failed';
  status.classList.add('bad');
  $('response-meta').textContent = '';
  $('response').textContent = 'The request did not reach the API. Check your connection and try again.';
}

async function inspectEndpoint(endpoint) {
  if (!state.selected && endpoint.path.length > 0) return;
  startInspecting(endpoint.id);
  const request = explorerRequest;
  try {
    const result = await call(endpoint.path(state.selected?.id));
    if (request === explorerRequest) renderResponse(result);
  } catch {
    if (request === explorerRequest) renderFailure();
  }
}

$('copy').addEventListener('click', async () => {
  const button = $('copy');
  try {
    await navigator.clipboard.writeText(`curl '${location.origin}${state.path}'`);
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Copy failed';
  }
  setTimeout(() => {
    button.textContent = 'Copy curl';
  }, 1500);
});

/* Loading */

async function loadLinks(query = '') {
  const request = ++searchRequest;
  const path = query ? `/demo/links?q=${encodeURIComponent(query)}` : '/demo/links';
  const result = await call(path);
  if (request !== searchRequest) return null;
  if (!result.ok) throw new Error(`GET ${path} returned ${result.status}`);
  state.links = result.body.data;
  state.source = result.source;
  $('source').textContent =
    state.source === 'postgres' ? 'Sample data, read from Postgres' : 'Sample data, built in';
  renderLinks();
  return result;
}

let searchTimer;
$('search').addEventListener('input', (event) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    startInspecting('list');
    const inspecting = explorerRequest;
    try {
      const result = await loadLinks(event.target.value.trim());
      if (result && inspecting === explorerRequest) renderResponse(result);
    } catch {
      if (inspecting === explorerRequest) renderFailure();
    }
  }, 180);
});

// Opening a short link records a click, so refresh the numbers when the visitor comes back.
let opened = false;
$('open-link').addEventListener('click', () => {
  opened = true;
});
window.addEventListener('focus', async () => {
  if (!opened) return;
  opened = false;
  try {
    await loadLinks($('search').value.trim());
    if (state.selected) await select(state.selected);
  } catch {
    // The numbers already on screen are still valid.
  }
});

renderEndpoints();
renderNote();
try {
  await loadLinks();
  const busiest = state.links.reduce((best, link) => (link.clickCount > (best?.clickCount ?? -1) ? link : best), null);
  if (busiest) await select(busiest);
} catch {
  $('source').textContent = 'Sample data could not be loaded';
  $('detail').setAttribute('aria-busy', 'false');
  renderFailure();
}
