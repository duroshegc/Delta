# Delta API

Accounts, profiles, discovery, matches, chat, video calls, the delts wallet, safety and admin.
Bun, Elysia and MongoDB, with Upstash Redis for rate limits, ImageKit for photos and LiveKit for
video.

## Run

Needs Bun 1.x, MongoDB and Upstash Redis.

```bash
bun install
cp .env.example .env   # then fill it in
bun run db:init        # collections and indexes
bun run dev            # http://localhost:3000
```

`.env.example` lists every setting. Fill a **development** database with realistic members, matches
and chats for your account:

```bash
bun run db:seed --for you@example.com
```

Create or reset the first `super_admin`, who can then add other admins:

```bash
MASTER_ADMIN_EMAIL=owner@example.com MASTER_ADMIN_PASSWORD='StrongPassw0rd!' bun run admin:create-master
```

## Check

```bash
bun run typecheck
bun run test
```

`GET /health` reports the database and Redis. Hosting is covered in [DEPLOYMENT.md](DEPLOYMENT.md).

## Endpoints

`/swagger` has the full, current list. Send `Authorization: Bearer <accessToken>`; tokens last 15
minutes and `/auth/refresh` renews them.

| Area | Paths |
| --- | --- |
| Accounts | `/auth/*`, `/users/me/*` |
| Profiles and photos | `/profiles/*`, `/media/*` |
| Discovery and matches | `/discovery/feed`, `/likes` (20 a day, 200 on Saturdays and Sundays), `/matches` |
| Chat | `/conversations`, `/conversations/:id/messages`, `/conversations/:id/call` |
| Live calls | `/live-match/*`, `/livekit/token`, `/livekit/webhook` |
| Wallet | `/wallet/*` |
| Safety | `/reports`, `/blocks`, `/auth/appeal` (for a closed account) |
| Admin and website | `/admin/*`, `/waitlist` |

`WS /live-match/events?token=<accessToken>` sends live call updates, including
incoming calls, and new chat messages. If you run more than one API server, set `EVENT_RELAY=true` on
all of them, so that these reach people connected to another one.

Push notifications for matches, messages and calls go out once `FCM_SERVICE_ACCOUNT_JSON` is set. They
never contain the text of a message.

## Layout

| Folder in `src` | What is in it |
| --- | --- |
| `modules` | Routes and request schemas, one folder per area |
| `lib` | The services that do the work |
| `middleware`, `utils/errors.ts` | Sign-in, rate limits and errors |
| `config` | Settings, connections and `rate-limits.ts` |
| `scripts` | Database setup, demo data and the first admin |

Throw the classes in `utils/errors.ts`; the error handler turns them into responses. Each limit in
`rate-limits.ts` has its own counter per user.

## Video calls

- **Random** calls are free. **Interest** calls reserve 10 delts from each person and charge them once
  both have joined. Two people who add each other become a match.
- **Direct** calls go from one match to another, from their chat, for free. They ring for 45 seconds
  and leave an entry in the chat.
- LiveKit's webhook tells the API who joined and left. The Rust worker in `apps/workers` ends calls
  nobody joined and gives the delts back.

## When something is wrong

- **Every call ends after 45 seconds:** the LiveKit webhook does not reach `/livekit/webhook`.
- **Searches or calls never expire:** the worker is not running.
- **Nobody is found on Live:** both people need a finished, visible profile and must be searching at
  the same time. They are not paired again within five minutes, or if one blocked the other.
- **Nobody gets push notifications:** set `FCM_SERVICE_ACCOUNT_JSON`, and build the app with the
  Firebase settings in its README.
- **Photos do not upload:** check the three `IMAGEKIT_*` settings.
