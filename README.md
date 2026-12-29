# Delta

Dating and live video matching. This repo holds the API, admin dashboard, Flutter mobile app, background workers, and marketing site.

## Apps

| App | Path | Host |
| --- | --- | --- |
| API | `apps/backend` | Persistent Bun process (Render, Railway, Fly) or Vercel for HTTP only. WebSockets and workers need a long-lived process. |
| Worker | `apps/workers` | A Rust service with its own Docker image. Required for call timeouts, refunds and the weekly free delts. |
| Admin dashboard | `apps/dashboard` | Vercel. Set `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_USE_MOCKS=false`. |
| Marketing | `apps/marketing` | Vercel. Set `NEXT_PUBLIC_API_URL` for waitlist. |
| Mobile | `apps/flutter` | Flutter, for the App Store and Google Play. Points at the hosted API via `--dart-define=API_BASE_URL`. |

What is left to do is in [TODO.md](TODO.md). The first design prototypes are in `delta-design-system/`
and the original specs in `docs/`; the code has moved on from both.

## Host the API

1. Provision MongoDB, Upstash Redis, S3-compatible storage (MEGA S4), LiveKit, and SMTP.
2. Copy `apps/backend/.env.example` and set production values. `APP_ENV=production`.
3. Run `bun install`, `bun run typecheck`, `bun run db:init`.
4. Start the API with `bun src/index.ts` (or the platform's Bun start).
5. Start the worker: build `apps/workers/Dockerfile` and give it the API's variables (see `apps/workers/README.md`).
6. Create the first admin: `MASTER_ADMIN_EMAIL=... MASTER_ADMIN_PASSWORD=... bun run admin:create-master`.
7. Point `CORS_ALLOWED_ORIGINS` at the dashboard and marketing URLs.

Vercel can serve HTTP routes. Live-match WebSockets (`/live-match/events`) and the worker do not run as Vercel serverless functions. Use Render, Railway, Fly, or Koyeb for those.

Health check: `GET /health`. Docs: `/swagger`, except in production.

## Host the dashboard

```bash
cd apps/dashboard
cp .env.example .env.local
# NEXT_PUBLIC_API_URL=https://api.example.com
# NEXT_PUBLIC_USE_MOCKS=false
npm install
npm run build
```

Add the dashboard origin to the API `CORS_ALLOWED_ORIGINS`. Sign in with a backend admin account.

## Host marketing

```bash
cd apps/marketing
cp .env.example .env.local
npm install
npm run build
```

Waitlist posts to `{NEXT_PUBLIC_API_URL}/waitlist`.

## Mobile against the hosted API

```bash
cd apps/flutter
flutter pub get
flutter run --dart-define=API_BASE_URL=https://api.example.com
```

Release builds and signing are covered in `apps/flutter/README.md`.

For live calls, set `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` on the API, and add
`https://<api host>/livekit/webhook` as a webhook in the LiveKit project, using the same API key.
Without it nobody is seen joining, and the worker ends every call after `JOIN_TIMEOUT_SECONDS`.

## Local development

- Backend: Bun 1.x, MongoDB, Upstash Redis. `cd apps/backend && bun install && bun run dev`
- Worker: Rust 1.85+ and MongoDB. `cd apps/workers && cargo run`
- Dashboard: Node 20+, `cd apps/dashboard && npm install && npm run dev` (port 3001)
- Mobile: Flutter 3.47+, `cd apps/flutter && flutter run` (iOS builds need a Mac with Xcode)

Do not commit `.env` files. Commit `.env.example` files.
