# Delta API

Accounts, profiles, discovery, matches, chat, video calls, the delts wallet, safety and admin.
Bun, Elysia and MongoDB, with Upstash Redis for rate limits, ImageKit for photos and LiveKit for
video.

## Run

Needs Bun 1.x, a MongoDB replica set or sharded cluster for wallet transactions, and Upstash Redis.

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
| Discovery and matches | `/discovery/feed`, `/likes` (20 a day, 30 on Saturdays and Sundays), `/discovery/perks`, `/matches` |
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

## Recommendations

Mobile requests `GET /discovery/feed?mode=deck&limit=10` after four decisions or when
fewer than three cards remain. Each request ranks up to 120 eligible profiles again.
Deck responses omit the cursor. Clients that paginate should omit the mode parameter.

Most signals are computed on request. They use normalized interest vectors,
up to 16 active matches, 32 likes and 24 passes. Positive evidence halves in weight
every 30 days. A topic needs three passes to count against it, and positive interests
take precedence. The final selection penalizes repeated combinations of topics.

Collaborative ranking samples up to 600 recent likes on known profiles, then checks
up to 32 active neighbors with at least two overlapping choices. Three distinct
neighbors must support a suggestion. Shared-interest calls use this model only
within the oldest four-second group. New matches can change order before the first
message. Random calls and existing conversation order stay independent of ranking.

The first ranking request in each five-minute window rebuilds a shared topic
model per database process. It considers up to 1,500 active matches with conversation
activity in the last 90 days, and up to 1,500 calls between strangers that lasted three
minutes and were not skipped. Each visible member contributes once per rebuild.
Five independent pairs must support an association. Common topics are discounted
against their expected frequency. This estimates associations, not success rates.
No interaction text or payment data enters the model. Rebuilds use MongoDB, so
a restart does not discard the underlying history.

Run `bun run db:init` to install the likes, passes and match indexes before rollout.

### Learning the weights

`lib/ranking-model.ts` learns how much each signal counts. Cards served to the mobile deck are kept in
`shown_cards` for 60 days with their signals and the decision. Every six hours one server fits the
weights to pairs of a liked and a passed card of the same member. A match counts double and a chat
three times. A signal moves to between a quarter and three times its standard weight.

- **Gate.** It trains on the older 80% of decisions. The result is used only if it predicts the newest
  20% better than the standard weights by more than chance, over at least 30 members. Otherwise the
  standard weights apply, also when earlier learned ones were in use.
- **Control group.** One member in ten keeps the standard weights. Analytics in the dashboard compares
  matches per swipe. Also watch retention, revenue and reports, which the model does not optimize.
- **Not learned:** people whose usual likes resemble the viewer rank higher, people whose age range
  leaves the viewer out rank lower, and profiles few have seen get up to 6 points.
- Age, gender, country and spending are not signals. The compatibility score members see does not
  change with what is learned.

## Travel Mode

Use `PUT /profiles/me/travel` with a destination (city, ISO country code, latitude and
longitude), requestId and agreedCost. Twenty delts activate a seven-day pass. Switching
destinations or sending a null destination to pause costs zero during that time.
Expiry is checked on the server. Travel affects Discovery only. Run `bun run db:init`
before deployment to add the destination geospatial index. Confirm transaction
support in the target database before enabling purchases.

## Discovery extras

`POST /discovery/perks` takes `perk`, `agreedCost` and `requestId`. A repeated requestId, or one that
is still running, is not charged again.

| Perk | Delts | What it does |
| --- | --- | --- |
| `likes` | 5 | 10 more likes today |
| `undo` | 2 | Brings back the last person passed on |
| `reveal` | 10 | Who liked you, for 24 hours (`/discovery/feed?likedYou=true`) |
| `filters` | 10 | Advanced feed filters for 7 days |
| `boost` | 15 | Ranks higher for 30 minutes |

A super like costs 3 delts (`agreedCost` on `POST /likes`) and one of the likes of the day.

## Video calls

- **Random** calls are open to eligible adults worldwide. Five a day are free, ten on the day
  someone joins, counted from midnight UTC once both people are there. After that each costs 3 delts.
  Country, intent, topic,
  distance, age range and gender filters do not apply. Blocks and cooldowns still apply.
- **Shared interests** reserves 10 delts per person and charges once both join.
  Reciprocal age, gender and distance filters apply alongside intent and shared topics.
  Cross-border searches use `scope: "worldwide"` and still respect both distance limits.
  The app refreshes the approximate profile location before each refined search.
  Coordinates older than five minutes cannot be used for these calls.
- **Power Hour** makes every random and shared-interest call free for both people, and does not use
  up the free calls of the day. Set `POWER_HOUR` (default `21:00-22:00`, or `off`) and
  `POWER_HOUR_TIMEZONE` (default `America/New_York`). It is the same moment for everybody; the app
  shows it in local time. A search or a call that touches the window is free, so delts held by
  someone who was already waiting are given back.
- **Power Hour reminders** go out three hours before, ten minutes before and at the start, once
  `FCM_SERVICE_ACCOUNT_JSON` is set. Each replaces the last one and only the start makes a sound. They
  skip phones where it is between 22:00 and 9:00, now or when it starts, phones where the app was not
  opened for 14 days, and members who switched them off. While the app is open it shows its own alert.
- `agreedCost` on a search is what the app showed. A search that would cost more is refused.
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
