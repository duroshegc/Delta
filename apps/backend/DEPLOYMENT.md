# Delta Backend Deployment Guide

## Required services

- MongoDB Atlas or compatible MongoDB
- Upstash Redis
- A private bucket for photos and videos, in MEGA S4 or other S3-compatible storage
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
- `S4_*`
- `CLIENT_IP_HEADER`, the header the proxy puts the visitor's address in. Without it, rate limits can be avoided with a made-up header
- `LIVEKIT_*`. Also add `https://<api host>/livekit/webhook` as a webhook in the LiveKit project, signed with the same API key. Without it every live call ends after `JOIN_TIMEOUT_SECONDS`.
- `APPLE_BUNDLE_ID` (default `app.crosswirex.delta`; must match the iPhone app)
- `APPLE_IAP_SHARED_SECRET` (only for receipts from old iOS versions)
- `GOOGLE_PLAY_PACKAGE_NAME`
- `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`
- `FCM_SERVICE_ACCOUNT_JSON` for push notifications
- `EVENT_RELAY=true` if more than one API server runs

### Stores

- **App Store Connect:** under App Information, set the App Store Server Notifications URL, version 2, for
  production and sandbox to `https://<api host>/store/apple`. Without it refunds go unnoticed, and renewals
  only count when the member opens the app.
- **Google Play Console:** give the service account "View financial data" and "Manage orders and
  subscriptions". Refunds and renewals need nothing else.
- Products are listed in `TODO.md`.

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

Worker (search expiry, join timeouts, refunds, weekly free delts): the Rust service in `apps/workers`. It needs `APP_ENV`, `MONGODB_URI`, `MONGODB_DB_NAME` and `LIVEKIT_*` from the list above; see `apps/workers/README.md`. One instance is enough, and more than one is safe.

Health: `GET /health` on the API and `GET /health` on `WORKER_PORT` (default 3003).

Waitlist: `POST /waitlist` with `{ "email": "...", "name": "...", "region": "..." }`.

Reservation and live-match ticket TTL indexes expire one day after `expiresAt`, so the worker can refund before Mongo deletes the row. If an older `expireAfterSeconds: 0` index exists, drop it and rerun `bun run db:init`.

## Hosting

- HTTP API can run on Render, Railway, Fly, Koyeb, or Vercel.
- WebSockets (`/live-match/events`) and the worker need a long-lived process. Do not run them as Vercel serverless functions.
- Docker: `apps/backend/Dockerfile` (API, port 3000) and `apps/workers/Dockerfile` (worker, port 3003). Each app's folder is its build context. Both images build from their lockfile and default to `APP_ENV=production`; set `APP_ENV=staging` to override. `.dockerignore` keeps local `node_modules` and `.env` files out of the image, so pass secrets through the host's environment settings.
- Render blueprint: repo-root `render.yaml` (API web service + background worker). Set the secrets above on both services in the Render dashboard.
- Fly: `apps/backend/fly.toml` (API only). Run `fly deploy` from `apps/backend` and set secrets with `fly secrets set`. Host the worker separately (for example the Render worker).

## Master admin

```bash
MASTER_ADMIN_EMAIL=owner@example.com MASTER_ADMIN_PASSWORD='StrongPassw0rd!' bun run admin:create-master
```
