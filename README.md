# Short Links & Click Analytics REST API

A fork-ready Hono and TypeScript REST API for short links and click analytics. It stores links and clicks in Postgres with Drizzle, validates every path, query, and body with Zod via `@hono/zod-openapi`, and publishes an OpenAPI 3.1 document generated from those same schemas. Interactive docs are at `/docs`. Errors use `application/problem+json` (RFC 9457). On Unkey, the gateway verifies API keys for `/v1` and forwards the caller in `X-Unkey-Principal`. This app does not store API keys.

Use it as a production short-link service, a lightweight analytics backend, or a clean starting point for a Hono API on Node.js: cursor pagination, filtering, structured pino JSON logs, a health check that reports Postgres without restarting the app when the database is down, and graceful shutdown that closes the HTTP server and the database pool.

- `GET /` is an interactive demo: sample links, their click analytics, and a live response for every read endpoint, with no API key needed
- `GET /demo/links` and the routes under it serve that sample data publicly and read-only
- `GET /healthz` returns 200 JSON with `status`, `database` (`up` or `down`), and `uptimeSeconds`
- `GET /openapi.json` is the OpenAPI 3.1 spec, and `GET /docs` renders it with Scalar
- `GET /r/:code` resolves a short link, records a click (referer host and device category), and redirects with 302
- `/v1` expects the Unkey gateway principal. Reads need `links.read`. Writes need `links.write`.
- CRUD for short links, click analytics (`/stats`), and a cursor-paginated click log (`/clicks`)

## API

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/` | Demo page. Returns service metadata as JSON when you send `Accept: application/json`. |
| GET | `/healthz` | Process health and Postgres status (`up` or `down`) plus `uptimeSeconds`. |
| GET | `/openapi.json` | OpenAPI 3.1 specification generated from Zod schemas. |
| GET | `/docs` | Interactive Scalar API reference. |
| GET | `/r/:code` | Public redirect. Records a click and returns 302, 404 if missing or disabled, 410 if expired. |
| GET | `/demo/links` | Public sample links. Same parameters and response as `/v1/links`. |
| GET | `/demo/links/:id` | One sample link. `/stats` and `/clicks` work here too. |
| POST | `/v1/links` | Create a short link with a custom or auto-generated 7-character code. |
| GET | `/v1/links` | List short links with cursor pagination and `tag`, `enabled`, and `q` filters. |
| GET | `/v1/links/:id` | Read a short link with its total `clickCount`. |
| PATCH | `/v1/links/:id` | Update `title`, `targetUrl`, `tags`, `enabled`, or `expiresAt`. |
| DELETE | `/v1/links/:id` | Delete a short link and cascade its recorded clicks. |
| GET | `/v1/links/:id/stats` | Click totals (all-time, 24h, 7d, 30d), daily time series, top referers, and device breakdown. |
| GET | `/v1/links/:id/clicks` | Cursor-paginated click log ordered newest first. |

List responses look like `{ "data": [], "nextCursor": null, "hasMore": false }`. Pass `nextCursor` back as `cursor` to read the next page. `limit` defaults to 20 and maxes out at 100.

GET routes under `/v1` require `links.read`. POST, PATCH, and DELETE require `links.write`. A missing or malformed `X-Unkey-Principal` receives 401. A key without the required permission receives 403. Validation failures receive 422. Unknown records receive 404. Duplicate short codes receive 409. Expired redirects receive 410. A write body that is not `application/json` receives 415, and one over 100 KB receives 413. Every error response uses `application/problem+json` with `type`, `title`, `status`, `detail`, `instance`, `requestId`, and `errors`. Responses under `/v1` and `/r/:code` carry `Cache-Control: no-store`.

`npm run db:seed` inserts nine sample links and about 60 days of sample clicks. Running it again adds no duplicates and moves the sample clicks up to the current time. It leaves your own links alone and does not create API keys.

## Demo page

The page at `/` lives in `public/` as plain HTML, CSS, and JavaScript. It calls the `/demo` routes, which run the same queries as `/v1` but only return links the seed created (`created_by` is `seed`). Links you create through `/v1` never appear there.

When Postgres has fewer than 100 sample clicks from the last seven days, `/demo` answers from the same dataset built into the app, so the page works before you seed and after the seed gets old. The `X-Demo-Source` response header says `postgres` or `sample`. Run `npm run db:seed` again to refresh the Postgres copy.

To remove the demo, delete `public/`, `src/http/static.ts`, `src/routes/demo.ts`, and `src/demo/sample-reader.ts`, then drop their uses in `src/app.ts` and `src/routes/meta.ts`.

## Deploy to Unkey

Unkey is a compute platform for web apps, APIs, servers, and more. You need an Unkey workspace with a Compute plan. Unkey detects Node from `package.json` and `.nvmrc` and builds automatically with Railpack. There is no Dockerfile. The build runs `npm run build`. The start command is `npm start`, which runs `node dist/server.js` and listens on `0.0.0.0` and `PORT` (default `3000` locally; Unkey sets `PORT` in production).

The server needs `DATABASE_URL` and exits on boot without it, so follow these steps in order:

1. [Fork this repository](https://github.com/unkey-templates/hono/fork). In the [Unkey dashboard](https://app.unkey.com), open **Projects** > **Create project**, pick **GitHub repository**, pick your fork, keep the build on Automatic, and choose **Deploy**.
2. In **App settings** > **Environments**, set **Health check path** to `/healthz` on production and preview. In **App settings** > **Advanced**, set the OpenAPI spec path to `/openapi.json`.
3. Connect PlanetScale Postgres (below), choosing **Connect**.
4. Run the migrations (below).
5. Add Key Auth on the `/v1` routes (below).
6. On the app's **Deployments** page, choose **Create deployment** for production.

When the deployment reaches `ready`, the deployment page shows your `unkey.app` domain. Every push to `main` ships to production, and every other branch gets a preview deployment.

### Connect PlanetScale Postgres

On the project's **Databases** page, create or connect a PlanetScale Postgres database, then connect it to the app with a branch for production and one for preview. Under **Advanced options**, set **Read-write URL** to `DATABASE_URL` and **Unpooled URL** to `DATABASE_UNPOOLED_URL`.

`DATABASE_URL` is the runtime URL. On PlanetScale Postgres it goes through PgBouncer on port 6432. The app opens that pool with `prepare: false` so transaction pooling works cleanly. Migrations use `DATABASE_UNPOOLED_URL` when it is set, and `DATABASE_URL` otherwise, because schema changes need the direct connection on port 5432.

### Run the migrations

The credential Unkey injects into a deployment cannot run DDL. Apply migrations yourself with a PlanetScale credential that can change schema:

```bash
export DATABASE_URL='postgres://...:6432/...'
export DATABASE_UNPOOLED_URL='postgres://...:5432/...'
npm run db:migrate
npm run db:seed
```

The server does not migrate when it starts, and `npm run build` does not migrate. Run the migrations against the preview branch too.

### Deploy from the terminal

Prefer the terminal? Steps 1 and 2 with [Unkey CLI](https://www.unkey.com/docs/platform/cli/install) 2.1.1:

```bash
npm install -g unkey@2.1.1
unkey login

# Once per workspace: prints a URL to install the Unkey GitHub App on your account or org.
unkey github install

unkey projects create --name="Short Links" --slug=short-links

unkey apps create --project=short-links --name=web --slug=web \
  --git='{"repository":"<owner>/<repo>","defaultBranch":"main"}'

for env in production preview; do
  unkey environments settings update --project=short-links --app=web --environment=$env \
    --healthcheck='{"method":"GET","path":"/healthz"}' \
    --openapi-spec-path=/openapi.json
done
```

Connect PlanetScale Postgres in the dashboard, run the migrations, and add Key Auth. Then deploy:

```bash
unkey deployments create --project=short-links --app=web --environment=production
```

### Key Auth on the v1 routes

Create a keyspace and API keys with `links.read` and `links.write` permissions in Unkey, then attach a Key Auth gateway policy to `/v1/`. Public routes (`/`, `/demo/*`, `/healthz`, `/openapi.json`, `/docs`, and `/r/:code`) stay open so visitors can follow short links without an API key:

```bash
POLICY='[{"name":"Key auth for /v1","enabled":true,"match":[{"path":{"path":{"prefix":"/v1/"}}}],"keyauth":{"keyspaces":["<keyspace id>"],"locations":[{"bearer":{}}],"credits":0}}]'

unkey gateway policies set --project=short-links --app=web --environment=production --policies "$POLICY"
```

The gateway verifies the key, strips client-supplied `X-Unkey-*` headers, and forwards the verified caller in `X-Unkey-Principal`.

## Run locally

You need Node.js 26.15.1 (see `.nvmrc`) and a running Postgres 17 database.

```bash
cp .env.example .env
npm ci
npm run db:migrate
npm run db:seed
npm run dev
```

When running locally without the Unkey gateway in front, pass `X-Unkey-Principal` directly to test `/v1` routes:

```bash
curl -sS "http://127.0.0.1:3000/v1/links" \
  -H 'X-Unkey-Principal: {"version":"v1","subject":"user_local","source":{"key":{"keyId":"key_local","keySpaceId":"ks_local","name":"Local","roles":[],"permissions":["links.read","links.write"]}}}'
```

Test the public redirect:

```bash
curl -i "http://127.0.0.1:3000/r/unkey-docs"
```

Run the full check suite (lint, typecheck, integration tests, and build):

```bash
npm run check
```

## Coding agents

If you are a coding agent modifying or deploying this repository, start at [https://unkey.com/agents](https://unkey.com/agents) for current Unkey CLI and gateway instructions.

**Check locally.**

```bash
npm run lint
npm run typecheck
npm run db:generate
git diff --exit-code --stat drizzle
npm run db:migrate
npm run db:seed
npm test
npm run build
node scripts/smoke.mjs
```

**Deploy and poll.**

```bash
unkey deployments create --project=short-links --app=web --environment=production
```

`deployments create` returns a deployment ID right away. Poll it until `status` is `ready` (or `failed`, `cancelled`, `stopped`, `superseded`, `skipped`):

```bash
unkey deployments get --deployment-id=<deployment-id> --json
```

After deploying schema changes, remind the operator to run `npm run db:migrate` with their own PlanetScale credential before new code expects new tables or columns.

**Verify.** Success means these exit 0:

```bash
unkey healthcheck https://<your-domain>.unkey.app/
unkey healthcheck https://<your-domain>.unkey.app/healthz
unkey healthcheck https://<your-domain>.unkey.app/openapi.json
unkey healthcheck https://<your-domain>.unkey.app/docs
```

**Rules for changes.** Keep `GET /healthz` returning 200 while the process can serve, with `database` reporting `up` or `down`. Never fail it on a database outage: Unkey restarts instances that fail the check, and a restart does not fix the database. Keep `npm start` listening on `0.0.0.0` and `PORT`. Keep `/openapi.json` generated from the Zod schemas that validate requests. Keep error bodies as `application/problem+json`. Do not add an API key table or custom rate limiter. The Unkey gateway verifies Unkey API keys and this app reads `X-Unkey-Principal`.

## Learn more

- [Unkey compute docs](https://www.unkey.com/docs/compute)
- [Health checks](https://www.unkey.com/docs/compute/configure/health-checks)
- [Build settings](https://www.unkey.com/docs/compute/configure/build-settings)
- [PlanetScale on Unkey](https://www.unkey.com/docs/compute/integrations/planetscale/overview)
- [Unkey for agents](https://unkey.com/agents)

## License

MIT
