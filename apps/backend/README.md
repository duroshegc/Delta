# Delta API

Accounts, profiles, discovery, matches, chat, video calls, the delts wallet, safety and admin.
Bun, Elysia and MongoDB, with Upstash Redis for rate limits, S3-compatible storage (MEGA S4) for photos and LiveKit for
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

`/swagger` has the full, current list, except in production. Send `Authorization: Bearer <accessToken>`; tokens last 15
minutes and `/auth/refresh` renews them.

| Area | Paths |
| --- | --- |
| Accounts | `/auth/*`, `/users/me/*` |
| Profiles and photos | `/profiles/*`, `/media/*` |
| Discovery and matches | `/discovery/feed`, `/likes` (20 a day, 30 on Saturdays and Sundays), `/discovery/perks`, `/matches` |
| Chat | `/conversations`, `/conversations/:id/messages`, `/conversations/:id/messages/:messageId` (unsend), `.../reaction`, `/conversations/:id/read`, `/conversations/:id/typing`, `/conversations/:id/call` |
| Live calls | `/live-match/*`, `/livekit/token`, `/livekit/webhook` |
| Wallet | `/wallet/*` |
| Safety | `/reports`, `/blocks`, `/auth/appeal` (for a closed account) |
| Admin and website | `/admin/*`, `/waitlist` |

`WS /live-match/events?token=<accessToken>` sends live call updates, including
incoming calls, new chat messages, and changes to them, reading and typing. If you run more than one
API server, set `EVENT_RELAY=true` on all of them, so that these reach people connected to another one.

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
neighbors must support a suggestion. Live calls use this model only
within the oldest four-second group. New matches can change order before the first
message. Existing conversation order stays independent of ranking.

The first ranking request in each five-minute window rebuilds a shared topic
model per database process. It considers up to 1,500 active matches with conversation
activity in the last 90 days, and up to 1,500 calls between strangers that lasted three
minutes and were not skipped. Each visible member contributes once per rebuild.
Five independent pairs must support an association. Common topics are discounted
against their expected frequency. This estimates associations, not success rates.
No interaction text or payment data enters the model. Rebuilds use MongoDB, so
a restart does not discard the underlying history.

Run `bun run db:init` to install the likes, passes and match indexes before rollout.

### Related interests

`lib/related-interests.ts` learns which interests belong together, so someone who likes hiking gets some
credit with someone who likes camping. It needs profiles only, not likes, matches or calls: every hour it
looks at which interests are chosen together more often than chance explains, on up to 5,000 active profiles.
Until there are enough, it goes by the groups in the app's own list, as a weak guess that profiles confirm or
take back. A test checks that `INTEREST_GROUPS` matches `interest_picker.dart`. Interests that are not in the
list count once 10 people have them.

- It counts for up to 10 points in Discovery and 6 in live calls, next to the interests two people share.
- One member in ten (for calls, one search in ten) goes without it. This group is separate from the control
  group below. The dashboard compares the two, and it is switched off when members do worse with it.
- It never adds an interest to a profile, changes a filter, or changes the compatibility score members see.

### Taste groups

`lib/taste-groups.ts` finds members with the same taste from likes alone, and suggests whom they liked. It walks
from the people someone liked to others who liked them, and on, three times. That reaches further than the
collaborative ranking above, which needs members who liked two of the same people. Up to 50,000 likes of the last
60 days are used. It counts for up to 10 points in Discovery and is not used in live calls.

- **Gate.** Every six hours it is judged on later likes and passes that it did not learn from. It stays off until
  it picks the one who was liked more often than chance explains, over at least 30 members.
- Another one in ten goes without it, like for related interests, and it is switched off when members do worse.
- People with fewer than three likes get the same middle score, and being popular is no advantage.
- In simulations it picks right 52 to 59% of the time, where the collaborative ranking gets 50 to 58%.

### Best photo first

`lib/best-photo.ts` learns which photo of someone works best as the first one on their card. Each photo counts how
often it came first and was liked (`timesFirst`, `likesFirst`). Photos about which little is known still get turns.
In simulations members get 5 to 20% more likes after 100 decisions, and 13 to 33% more after 1,000.

- Only on the cards of the deck. The oldest photo stays the cover in chats, on profiles and in "likes you".
- Whoever sees a card again before deciding sees the same photo first. An undone pass does not count.
- One card in ten keeps the member's own order, and the dashboard compares likes and chats.
- Members can switch it off: `preferences.privacy.bestPhotoFirst`.

### Pick of the day

`lib/daily-picks.ts` pairs members once a day (UTC) with someone they are likely to like and who is likely to like them
back. Each comes first in the other's deck, with `pick: true`. Likes, passes and comments work as on any card.

- Both sides count: how much better someone scores than the other options of that member, with the learned weights.
  The best pair goes first, and everyone is the pick of one person at most.
- Only verified members who were here in the last seven days, suit each other's age, gender and distance, and have no
  open scam check. Anyone who liked, passed, matched or blocked the other is left out, so a pick gives no like away.
- It is over after a day, and not shown with a paid filter on. There is no notification.
- In simulations of a week it changed nothing with 100 members of each side nearby. With 500 there were 6 to 13%
  more matches, and with 1,000 15 to 41%, as it makes sure that both see each other on the same day.
- One pair in ten is made but not shown. The dashboard compares the two. No picks are made while members come back the
  next day less often with them, or likes of picks end in a block or report more often than other likes.
- The ranking does not learn from these cards, as they come first whatever their score.

### Chat starters

`GET /conversations/:id/starters` offers three first messages for an empty chat, and `lib/chat-starters.ts` learns which
ones get an answer. They are general questions, and ones about an interest both have or a prompt of the other person.

- A suggestion counts as answered when it was sent first and the other person wrote back within three days. The app
  sends its id along (`starterId`). What people write is never read for this.
- Suggestions about which little is known still get turns, and the order on screen is random, as the top one is
  picked more often. The offers are kept for 60 days (`chat_starters`), by id and without their text.
- One chat in ten gets the usual three. The dashboard compares in how many chats both wrote, and the learning is
  switched off when members do worse with it.

### Your turn

`lib/your-turn.ts` brings back up to three chats in which the other person wrote last and got no answer for 1 to 14
days. They get `yourTurn` in `GET /conversations` (1 comes first), and the app puts them above the other chats.

- Each waiting message is brought back once, for three days or until an answer. There is no notification, and the
  other person is not told. Calls, deleted messages and people with an open scam check are left out.
- The order goes by how recent the message is, whether both wrote, how long the chat is, a long call between them and
  how recently the other person was here. What they wrote is not read.
- Every six hours the weights are learned from which ones were answered, and went on. They are used only if they
  predict later answers better than the standard ones.
- One in ten is noted in `chat_turns` but not brought back. The dashboard compares the two, and it is switched off when
  fewer are answered with it, or more end in a block or report.

### Comebacks

`lib/comebacks.ts` sends one notification to a member who stays away longer than they usually do (3 to 21 days), and only
if something new waits for them: an unread message, else a match, else a like.

- What is usual is learned from the gaps between their own visits. With few of those it leans on everyone's. Someone
  who comes once a week is not missed after four days.
- It is sent at the hour they usually come, between 9:00 and 21:00 on their phone, and never in an hour in which Power
  Hour sends something. There is no second one until they have been back (`comebacks`, kept for 60 days).
- Nothing is counted from people who are blocked, gone or have an open scam check. Likes do not say who it was.
- It follows the Messages and Matches switches in the app.
- One member in ten gets none. The dashboard compares who came back within three days, and it is switched off when
  fewer do with it, or more switch their notifications off.

### Best time for Power Hour

`lib/best-hour.ts` shows at which hours members are in Delta, on the clock of `POWER_HOUR_TIMEZONE`, from the last 28
days. The dashboard suggests another time once it is at least 15% busier by far more than chance, with 100 members and
14 days to go by. It never changes the time by itself.

- Every member counts the same. Power Hour draws people, so its own hour is judged by the ones around it.
- The number of paid calls in each hour is shown too, as those would become free.

### Comments on photos

`POST /likes/` takes an optional `comment: { photoId, text }` of up to 150 characters about an approved photo of the
person. Comments are private and never shown on a profile.

- It waits on the like. Once both like each other, or add each other after a call, it becomes the first message in
  their chat (`aboutPhotoId`). Older apps show it as an ordinary message.
- Before that only members who may see who liked them get it, as `comment` on the card, so it gives no like away.
- Contact details, requests for money and flagged words are refused, as the other person has not agreed to talk yet.
- It counts for the same-text scam sign, and moderators see it with a report. It does not count as a chat in what the
  ranking learns.

### Learning the weights

`lib/ranking-model.ts` learns how much each signal counts. Cards served to the mobile deck are kept in
`shown_cards` for 60 days with their signals and the decision. Every six hours one server fits the
weights to pairs of a liked and a passed card of the same member. A match counts double, a chat where
both wrote four times, and a call of three minutes or more between them five times. A like that ended in
a block or a report counts as a pass. A signal moves to between a quarter and three times its standard
weight.

- **Gate.** It trains on the older 80% of decisions. The result is used only if it predicts the newest
  20% better than the standard weights by more than chance, over at least 30 members. Otherwise the
  standard weights apply, also when earlier learned ones were in use.
- **Control group.** One member in ten keeps the standard weights. Analytics in the dashboard compares
  the two.
- **Brake.** Learned weights are dropped when members who had them come back within a week less often
  than the control group, or block and report more, by far more than chance. It may try again once those
  results are over 30 to 60 days old. Revenue is not looked at.
- **Not learned:** people whose usual likes resemble the viewer rank higher, people whose age range
  leaves the viewer out rank lower, and profiles few have seen get up to 6 points.
- Age, gender, country and spending are not signals. The compatibility score members see does not
  change with what is learned.

### Live calls

Calls learn the same way, from sessions stored with their `signals`. A good call lasts three minutes
without a skip, or both add each other. A bad one ends within a minute, or in a skip, block or report.
Calls are compared with others of the same member and kind. One search in ten is the control group.

- The signals are a common language, shared topics, earlier matches, similar members and topics that go together. Age,
  gender, distance, country and intent stay paid filters and are not used in free calls.
- Someone arriving is normally paired at once, which leaves nothing to choose. With learned weights and
  at least 20 surprise searches in the last minute, a pair below the usual score waits for one more
  check of the app, about four seconds. After that anyone will do. In a simulation with 60 searches a
  minute, pairs without a shared topic went from 37% to 8% for 0.4 seconds more waiting on average.
  The control group picks from the same people, so the dashboard shows less than the full effect.
- People who both said what they speak and have no language in common come last. Surprise calls look up to
  eight seconds for someone else; paid calls never pair them. Not having said counts as neutral.
- **Open to surprise calls** (`POST /live-match/availability`, 30, 60 or 120 minutes): members can let
  a waiting surprise search ring them. People who are searching themselves are paired first. The API
  rings one person at a time for 20 seconds, only while their app is open and they are free (it
  checks in every 5 seconds through `GET /live-match/incoming?ready=true`; 12 seconds of silence counts as closed),
  and never sends a push. "Not now" gives two minutes of rest; a missed call ends the period.
  Answering is free and not one of the free calls of the day. The caller pays or uses theirs as usual.
- Someone skipped in the last seven days comes up in a surprise call only if nobody else is there, and
  never in a paid one. People who reported one another are never paired.

## Travel Mode

Use `PUT /profiles/me/travel` with a destination (city, ISO country code, latitude and
longitude), requestId and agreedCost. Twenty delts activate a seven-day pass. Switching
destinations or sending a null destination to pause costs zero during that time.
Expiry is checked on the server. Travel affects Discovery only. Run `bun run db:init`
before deployment to add the destination geospatial index. Confirm transaction
support in the target database before enabling purchases.

## Delta Plus and Pro

Monthly subscriptions, sold by the stores. `src/types/subscription.ts` says what is in them; the running
plan is on the profile as `plan`, and `src/lib/plans.ts` answers what it includes.

| | Plus | Pro |
| --- | --- | --- |
| List price, first month | $3.99, $1.99 | $7.99, $3.99 |
| Likes of the day | twice | four times |
| Undo, who liked you, advanced filters | yes | yes |
| With each payment | | 100 delts |
| Boost | | one free a week |
| Travel Mode | | yes |

The app confirms a purchase with `POST /wallet/plans/verify`. After that Apple reports renewals, refunds
and cancellations to `POST /store/apple`, and the API asks Google Play every ten minutes about the
subscriptions that are due. A subscription belongs to one Delta account.

## Refunds

Google Play is asked every ten minutes what it refunded in the last 30 days; Apple tells us. The delts are
taken back once, with a `store_refund` entry in the ledger. If they were spent, the balance goes below zero
and whatever costs delts is refused until weekly delts or a top-up make up for it. A refunded plan ends, with
the delts of that month. Sales in the dashboard leave out refunds and test purchases.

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
  Members who usually open Delta at another hour of the day get the first one then, up to 12 hours ahead
  (`lib/reminder-timing.ts`). That takes five days of activity and a clear habit. It never adds a reminder. One in
  ten keeps the usual time, the dashboard compares how many came to Power Hour, and it stops when fewer do.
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
- **Photos do not upload:** check the four `S4_*` settings with `bun run test:media`.

## Scams and copied photos

Every two minutes `src/lib/scam-risk.ts` scores whoever wrote, was reported or blocked, or has a photo
that is also on another account. From 50 points someone is listed for moderators, with the reasons.
The score never limits or closes an account.

- `scam-signs.ts` recognises asking for money and moving to another app. Mostly English for now.
- `unusual-behaviour.ts` finds members who behave very differently from everyone else. Every hour it learns what
  is normal from what members did in the last day: people liked, swipes in ten minutes, people written to, people
  who never answered, and hours of the day they were busy in. It does not read messages. Being far above normal
  in one way (swiping, writing or always being there) gives 25 points, in two or more 50, which is enough to be
  listed. It stays for a week. Under 100 active members it goes by a cautious guess, and there is a number for each
  below which nobody is unusual. In simulations it finds obvious robots until they are about 15% of active
  members, after which they start to look normal.
- `photo-match.ts` compares pictures, not faces. It finds copies that were resized, recoloured,
  mirrored or trimmed by up to 30%, and needs the photo storage to be set up. Run `bun run db:init` once for its
  index. Photos from before are compared by themselves, 100 at a time.

## Reports and automatic limits

`src/lib/safety-service.ts` limits or hides someone after serious reports from two people. A report only
counts towards that if the reporter was verified or had been a member for a week. Others still reach the
moderators, and count once the reporter is verified or a moderator agrees. A report about someone
underage counts at once, whoever sends it.

Accounts that signed in on the same phone count as one person. The app makes a random id for the phone
and sends it as `phoneId` when someone signs up, signs in or renews a session. It is kept in
`member_phones` and on the reports themselves, so deleting an account does not undo it. Couples who
share a phone count once too. Reinstalling the app on Android makes a new id.
