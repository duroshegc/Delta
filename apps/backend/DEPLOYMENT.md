# Delta Backend Deployment Guide

## Required services

- MongoDB Atlas or compatible MongoDB
- Upstash Redis
- ImageKit for media
- LiveKit for live calls
- SMTP credentials for email
- Apple shared secret and Google Play service account JSON before production purchases

## Required environment

Use `.env.example` as the source of truth. Production must provide:

- `APP_ENV=production`
- `API_PUBLIC_URL`
- `CORS_ALLOWED_ORIGINS` (dashboard and marketing URLs)
- `MONGODB_URI`
- `UPSTASH_REDIS_REST_URL`
- `UPSTASH_REDIS_REST_TOKEN`
- `BETTER_AUTH_SECRET`
- `JWT_ACCESS_SECRET`
- `JWT_REFRESH_SECRET`
- `SMTP_*`
- `IMAGEKIT_*`
- `LIVEKIT_*`
- `APPLE_IAP_SHARED_SECRET`
- `GOOGLE_PLAY_PACKAGE_NAME`
- `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`

`IAP_SKIP_PROVIDER_VERIFY` is ignored when `APP_ENV=production`. Each store purchase (iOS transaction ID, Android purchase token) can be credited once; a replay from another account returns `409`.

## Preflight

```bash
bun run typecheck
bun test
bun run db:init
```

## Runtime

API:

```bash
bun src/index.ts
```

Worker (ticket expiry, join timeouts, reservation release):

```bash
bun src/workers/index.ts
```

Run one worker instance. Overlapping ticks in a process are skipped, and reservation release claims the row atomically. Extra worker processes are still wasted work.

Health: `GET /health` on the API and `GET /health` on `WORKER_PORT` (default 3003).

Waitlist: `POST /waitlist` with `{ "email": "...", "name": "...", "region": "..." }`.

Reservation and live-match ticket TTL indexes expire one day after `expiresAt`, so the worker can refund before Mongo deletes the row. If an older `expireAfterSeconds: 0` index exists, drop it and rerun `bun run db:init`.

## Hosting

- HTTP API can run on Render, Railway, Fly, Koyeb, or Vercel.
- WebSockets (`/live-match/events`) and the worker need a long-lived process. Do not run them as Vercel serverless functions.
- Docker: `apps/backend/Dockerfile` (API, port 3000) and `apps/backend/Dockerfile.worker` (worker, port 3003). Build context is `apps/backend`. Both images install from `bun.lock` with `--frozen-lockfile --production` and default to `APP_ENV=production`; set `APP_ENV=staging` to override. `.dockerignore` keeps local `node_modules` and `.env` files out of the image, so pass secrets through the host's environment settings.
- Render blueprint: repo-root `render.yaml` (API web service + background worker). Set the secrets above on both services in the Render dashboard.
- Fly: `apps/backend/fly.toml` (API only). Run `fly deploy` from `apps/backend` and set secrets with `fly secrets set`. Host the worker separately (for example the Render worker).

## Master admin

```bash
MASTER_ADMIN_EMAIL=owner@example.com MASTER_ADMIN_PASSWORD='StrongPassw0rd!' bun run admin:create-master
```
