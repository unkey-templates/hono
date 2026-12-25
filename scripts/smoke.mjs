import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const port = Number(process.env.SMOKE_PORT ?? process.env.PORT ?? 3099);
const baseUrl = `http://127.0.0.1:${port}`;
const serverEntry = resolve(process.cwd(), 'dist/server.js');

if (!existsSync(serverEntry)) {
  console.error('dist/server.js not found. Run npm run build first.');
  process.exit(1);
}

const child = spawn(process.execPath, [serverEntry], {
  env: { ...process.env, PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let logs = '';
child.stdout.on('data', (chunk) => {
  logs += chunk.toString();
});
child.stderr.on('data', (chunk) => {
  logs += chunk.toString();
});

async function waitForReady() {
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const res = await fetch(`${baseUrl}/healthz`);
      if (res.status === 200) return;
    } catch {
      // Server still starting
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Server did not become ready on ${baseUrl}\n${logs}`);
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(`Smoke check failed: ${message}`);
  }
}

async function run() {
  await waitForReady();

  const rootRes = await fetch(`${baseUrl}/`);
  assert(rootRes.status === 200, `GET / expected 200, got ${rootRes.status}`);
  const rootHtml = await rootRes.text();
  assert(rootHtml.includes('href="/docs"'), 'GET / missing docs link');
  for (const asset of ['/demo/app.css', '/demo/app.js']) {
    assert(rootHtml.includes(asset), `GET / missing ${asset}`);
    const assetRes = await fetch(`${baseUrl}${asset}`);
    assert(assetRes.status === 200, `GET ${asset} expected 200, got ${assetRes.status}`);
  }
  console.log('OK   / 200 (demo page and assets)');

  const infoRes = await fetch(`${baseUrl}/`, { headers: { Accept: 'application/json' } });
  const infoBody = await infoRes.json();
  assert(infoBody.docs === '/docs', 'GET / as JSON missing docs link');
  console.log('OK   / 200 (JSON)');

  const demoRes = await fetch(`${baseUrl}/demo/links`);
  assert(demoRes.status === 200, `GET /demo/links expected 200, got ${demoRes.status}`);
  assert(demoRes.headers.get('x-demo-source') === 'postgres', 'GET /demo/links expected seeded Postgres rows');
  const demoBody = await demoRes.json();
  assert(demoBody.data.length > 0, 'GET /demo/links expected sample links');
  console.log(`OK   /demo/links 200 without a key (${demoBody.data.length} links)`);

  const healthRes = await fetch(`${baseUrl}/healthz`);
  assert(healthRes.status === 200, `GET /healthz expected 200, got ${healthRes.status}`);
  const healthBody = await healthRes.json();
  assert(healthBody.database === 'up', `GET /healthz expected database=up, got ${healthBody.database}`);
  console.log('OK   /healthz 200 (database: up)');

  const openapiRes = await fetch(`${baseUrl}/openapi.json`);
  assert(openapiRes.status === 200, `GET /openapi.json expected 200, got ${openapiRes.status}`);
  const openapiBody = await openapiRes.json();
  assert(openapiBody.openapi === '3.1.0', `Expected OpenAPI 3.1.0, got ${openapiBody.openapi}`);
  console.log('OK   /openapi.json 200 (OpenAPI 3.1.0)');

  const docsRes = await fetch(`${baseUrl}/docs`);
  assert(docsRes.status === 200, `GET /docs expected 200, got ${docsRes.status}`);
  const docsHtml = await docsRes.text();
  assert(docsHtml.includes('/openapi.json'), 'GET /docs missing /openapi.json reference');
  console.log('OK   /docs 200');

  const unauthRes = await fetch(`${baseUrl}/v1/links`);
  assert(unauthRes.status === 401, `GET /v1/links without principal expected 401, got ${unauthRes.status}`);
  console.log('OK   /v1/links 401 (unauthenticated)');

  const principal = JSON.stringify({
    version: 'v1',
    subject: 'smoke_user',
    source: {
      key: {
        keyId: 'key_smoke',
        keySpaceId: 'ks_smoke',
        name: 'Smoke',
        roles: [],
        permissions: ['links.read', 'links.write'],
      },
    },
  });

  const listRes = await fetch(`${baseUrl}/v1/links`, {
    headers: { 'X-Unkey-Principal': principal },
  });
  assert(listRes.status === 200, `GET /v1/links expected 200, got ${listRes.status}`);
  const listBody = await listRes.json();
  assert(Array.isArray(listBody.data) && listBody.data.length > 0, 'GET /v1/links expected seeded links');
  console.log(`OK   /v1/links 200 (${listBody.data.length} links)`);

  const redirectRes = await fetch(`${baseUrl}/r/${listBody.data[0].code}`, { redirect: 'manual' });
  assert(redirectRes.status === 302, `GET /r/:code expected 302, got ${redirectRes.status}`);
  assert(Boolean(redirectRes.headers.get('location')), 'GET /r/:code missing Location header');
  console.log(`OK   /r/${listBody.data[0].code} 302 -> ${redirectRes.headers.get('location')}`);

  console.log('OK   smoke');
}

async function stopChild() {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolveExit) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolveExit();
    }, 5000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolveExit();
    });
  });
}

try {
  await run();
  await stopChild();
  process.exit(0);
} catch (error) {
  console.error(error);
  await stopChild();
  process.exit(1);
}
