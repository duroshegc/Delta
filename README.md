# Delta

Dating and live video matching. This repo holds the API, admin dashboard, Expo app, background workers, and marketing site.

## Apps

| App | Path | Host |
| --- | --- | --- |
| API | `apps/backend` | Persistent Bun process (Render, Railway, Fly) or Vercel for HTTP only. WebSockets and workers need a long-lived process. |
| Workers | `apps/workers` | Same image as the API, different start command. Required for live-match timeouts and ticket expiry. |
| Admin dashboard | `apps/dashboard` | Vercel. Set `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_USE_MOCKS=false`. |
| Marketing | `apps/marketing` | Vercel. Set `NEXT_PUBLIC_API_URL` for waitlist. |
| Mobile | `apps/mobile` | Expo / EAS. Points at the hosted API via `EXPO_PUBLIC_API_BASE_URL`. |

Design tokens and HTML prototypes live in `delta-design-system/`. Specs live in `docs/`.

## Host the API

1. Provision MongoDB, Upstash Redis, ImageKit, LiveKit, and SMTP.
2. Copy `apps/backend/.env.example` and set production values. `APP_ENV=production`.
3. Run `bun install`, `bun run typecheck`, `bun run db:init`.
4. Start the API with `bun src/index.ts` (or the platform's Bun start).
5. Start workers with the worker entry (see `apps/backend/DEPLOYMENT.md`).
6. Create the first admin: `MASTER_ADMIN_EMAIL=... MASTER_ADMIN_PASSWORD=... bun run admin:create-master`.
7. Point `CORS_ALLOWED_ORIGINS` at the dashboard and marketing URLs.

Vercel can serve HTTP routes. Live-match WebSockets (`/live-match/events`) and the worker loops do not run as Vercel serverless functions. Use Render, Railway, Fly, or Koyeb for those.

Health check: `GET /health`. Docs: `/swagger`.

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
cd apps/mobile
cp .env.example .env
# EXPO_PUBLIC_API_BASE_URL=https://api.example.com
npx tsc --noEmit
npx expo start
```

Store binaries go through EAS (`eas.json` profiles). That is not web hosting.

## Local development

- Backend: Bun 1.x, MongoDB, Upstash Redis. `cd apps/backend && bun install && bun run dev`
- Dashboard: Node 20+, `cd apps/dashboard && npm install && npm run dev` (port 3001)
- Mobile: Node 20+, Expo Go or a native dev client for LiveKit

Do not commit `.env` files. Commit `.env.example` files.
