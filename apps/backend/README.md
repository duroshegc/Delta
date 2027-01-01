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
fewer than three cards remain. The initial pool contains up to 120 eligible profiles.
Deck responses omit the cursor. Clients that paginate should omit the mode parameter.

If that pool overflows, a regular deck can consider up to 16 more profiles from each of
four sources. These are recent incoming likes, stated interests, topics from positive
history, and recently active members with fewer than 20 confirmed views. The extra
queries keep the same eligibility and travel rules. They run in parallel with time limits.
Duplicates compete only once. Explicit topic searches keep their own topic constraint.
For a new member, shared relationship intent adds up to four points and fades with history.

The app posts `{targetUserId}` to `POST /discovery/view` after a front card renders on the
active screen. The API accepts only an existing deck offer for that viewer. A decision
also confirms a view if that notification was missed. A viewer counts once toward the
profile's `timesViewed` while their offer record exists. Prefetches no longer count.
The dashboard reports the share of confirmed views in the first three server positions
that became two-way chats or long calls, after at least 24 hours.

Most signals are computed on request. They use normalized interest vectors,
up to 16 active matches, 32 likes and 24 passes. Positive evidence halves in weight
every 30 days. A topic needs three passes to count against it, and positive interests
take precedence. The final selection penalizes repeated combinations of topics.
Blocks and reports in either direction exclude a pair from discovery, likes, live search and post-call adds.
Nobody is told: a like gets "Profile not found", and an add after a call looks as if the other person has not answered.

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

Database initialization installs the profile activity, call history and confirmed view
indexes alongside the likes, passes and match indexes. Deploy the API before the new app.

### Personal conversation history

`lib/conversation-fit.ts` estimates which topics lead to successful conversations for each
member using outcomes from one to 60 days ago. Discovery uses two-way chats among the
member's recent likes and active matches. Live searches use up to 60 completed calls of
the same kind, one observation per partner, excluding people now being ranked. Skips and
short calls count against a pattern. Ambiguous calls are omitted.

Each topic needs three successes or three misses in the relevant direction. Evidence
halves every 14 days, and sparse estimates are pulled toward the member's overall rate.
For calls, the member's own private answer or a quick unmatch by them replaces the outcome of the call.
The other person's answer is never used here.
A stated topic is never penalized by this estimate. Only the strongest positive and
negative contributions count. The resulting private score has a separate control group
and can be disabled automatically. No message text or call audio is used.

### Weights of one's own

`lib/personal-weights.ts` lets two members with similar profiles get different suggestions, because one cares about
distance and the other about shared interests. It starts from the shared weights and moves each signal between half
and twice its weight, further as evidence adds up.

- It uses the member's latest 300 cards, or up to 60 calls of the same kind, and what came of them. It needs 24
  choices with at least six of each kind.
- **Gate.** Learned from the older three quarters, the weights have to predict the newest quarter better than the
  shared ones, by more than one standard error. Otherwise the shared weights apply.
- Nothing is stored: the weights are made for each request in a few milliseconds and go with the member's data.
- One in ten of the members who qualify keeps the shared weights, and it is switched off when the others do worse.
- In simulations with 300 members whose taste differs from the shared weights, it put two people in the right order
  83% of the time after 30 choices and 92% after 300, where the shared weights got 80%. For members with the
  ordinary taste it cost about one point.

`lib/preference-shift.ts` notices when someone starts choosing other people: the topics of the newest third of their
choices differ from the older ones by more than in 95 of 99 shuffles of the dates. Older evidence then counts less, down
to a quarter, in all personal signals. With a steady taste this happened in about 7% of simulations, and mildly.

### Dealbreakers

Members can mark age range, distance and relationship goal as dealbreakers (`dealbreakers` on the profile). Each holds
for both people: in Discovery, Likes You, new likes, both kinds of calls and surprise rings. Without them these stay
filters or preferences as before. Calls in an existing chat are not affected. Code: `lib/dealbreakers.ts`.

- Random calls do not ask for the location. A strict distance uses the last one each person shared, for a week, and
  nobody is paired when it is unknown. Shared-interest calls keep their five-minute limit.
- A like that a dealbreaker rules out is answered like one for a hidden profile.

### Reply rhythm and look-alikes

- `lib/reply-rhythm.ts` compares how soon two people write back and on how many days, and whether the other person
  answers at all. It uses when each first wrote per day in the first week of a match, over the last 60 days, and needs
  three chats each. Discovery only, up to a few points, centered on the people at hand.
- `lib/deck-fatigue.ts` moves someone down who shares most interests with several people the member saw in the last two
  weeks without liking them, or who was already seen and left undecided. One card says nothing, and likes of similar
  people take it back.

Both have a control group of one in ten and are switched off when members do worse.

### Reciprocal fit

Discovery and live pairing also check how closely the viewer's interests resemble those of people each
candidate liked. An interest search uses the topics requested for that call. This affects ordering only.
The app receives neither the signal nor the other person's likes.

- Compare at least two candidates with three or more distinct, visible examples each. Ignore likes of the
  viewer and profiles excluded for the viewer. Use at most 12 choices per candidate from a shared sample of
  1,200 active likes in the last 60 days. The weight of a like halves every 30 days.
- Center the similarity on the candidate pool and reduce the effect of limited history. Three recent
  examples give half strength. A candidate with too little history stays neutral.
- The default weights are 10 in discovery and 4 in calls. About one in ten members or search tickets
  leave this signal out. The dashboard compares sample sizes, successful conversations and safety
  outcomes. A single eligible caller needs no extra lookup.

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

### Connection quality and rollout

The discovery dashboard compares the share of distinct viewers with at least one
connection with mutual contact on two occasions within seven days of a confirmed
view. An occasion needs approved chat messages from both members within a day of
each other, or a completed three-minute call without a skip. Occasions are at
least 12 hours apart, so a chat across midnight counts once. An active match is required.
Blocks, reports and a negative answer from the viewer exclude the connection.
The sample covers up to 20,000 views between 7 and 30 days old, including cards
without a swipe. Members have the same weight in rollback checks regardless of
swipe volume. Each group needs at least 100 distinct members. Live checks group
by the member whose search selected the pair.

- **History.** After deploying the new chat writer, run
  `bun run db:backfill-connections` against the intended database to recover
  the previous 60 days of approved message evidence. The command reads sender,
  match and time metadata, skips deleted messages, photo comments and call logs,
  and can be repeated. Old writer lists may include missed calls and are ignored
  by ranking. Reopening a match clears evidence from its previous lifetime.
- **Feedback.** In chat, open More → Private match feedback. The authenticated
  endpoint `POST /conversations/:conversationId/feedback` accepts `enjoyed`
  as true, false or null to clear. Only an active, unblocked participant can set
  their own answer. No feedback is added to chat, profile or match responses.
  Clearing the answer affects future scoring and training runs. Fitted weights
  are refreshed on the training schedule.
- **Personalization.** A quick unmatch within a day, an unanswered outgoing
  introduction after a week or a negative answer can contribute to a pattern.
  Personal topic penalties require three distinct partners and protect stated
  interests and positively observed topics. Repeated contact and positive
  feedback increase the influence of a match. Activity overlap uses recurring
  UTC hours from the previous 14 complete days, with at least three active days
  each. Only a bounded score enters the deck.
- **Separate results.** The dashboard compares the current policy with the baseline
  for members in their first two weeks and later, and for small and large pools
  (40 people for a deck, four others searching for a call). Each member counts once.
  "Better" and "worse" need 100 members on both sides and a difference well beyond
  chance. This is for people to judge and switches nothing off.
- **Mutual fit.** Group historical decisions by forward interest similarity and
  the sign of reciprocal fit. Estimate the difference from average success,
  using at most one observation per selecting member per group. Wait at least
  a week and require 30 members in the group. Shrink toward the overall rate
  with 50 prior observations, and by how much of the difference chance explains. For calls, success means a good completed call.
- **Experiment.** About 10% of discovery members and 10% of half-hour search
  windows use a fixed baseline with standard weights, the original candidate
  pool and greedy pairing. This is separate from the learned-weight holdout.
  A search keeps its assignment across polls, so traffic near window boundaries
  can overlap. Set `MATCHING_BASELINE=off` to serve the current policy to everyone.
  On 20% of eligible current decks, the last slot may show a new topic within
  four points of the displaced profile. The top three and explicit filters stay
  intact. The selection probability is stored on the offered card.
- **Live quality.** Compare up to 20,000 searches from the past day, excluding
  the most recent 15 minutes and incoming answers. Track successful calls per
  search, failed pairings, calls that never start, unanswered surprise rings and
  90th percentile time to start or exit. With at least 100 current searches,
  bypass the optional four-second quality hold when failures exceed 25%, missed
  rings exceed one per two searches or the 90th percentile exceeds 45 seconds.
  These starting thresholds should be evaluated against real traffic.

### Learning the weights

`lib/ranking-model.ts` learns how much each signal counts. Cards served to the mobile deck are kept in
`shown_cards` for 60 days with their signals and the decision. Every six hours one server fits the
weights to pairs of outcomes for the same member. A pass, block or report scores zero, a like one,
a match two, a two-way chat four and a match with a subsequent three-minute call without a skip five.
Contact on two occasions within the first week scores seven. Positive private feedback can add one.
A quick unmatch or negative answer removes positive credit. A week-old one-sided chat
receives only like credit unless there is a qualifying call.
For each positive outcome, compare up to three nearby decisions, reserving one spot for a weaker positive
when possible. The difference in outcome values determines how much the pair counts. Each member's
total influence is capped. A signal can move between a quarter and three times its standard weight.

Fitting and validation wait 24 hours for replies and call decisions. A separate sample from that first day
keeps recent reports in the safety checks. Each sample is capped at 20,000 decisions or 10,000 calls.

- **Gate.** Train on the older 80% and evaluate on the newest 20%, keeping equal timestamps together.
  Weighted accuracy gives half credit for ties, weights comparisons by outcome difference within each
  member and averages across members. The rounded weights need a gain above 2.33 standard errors,
  at least 300 training pairs and at least 30 evaluation members. Otherwise the standard weights apply.
- **First three.** When a card led to a conversation, prioritize training comparisons with
  weaker outcomes from the front of that deck. Replay the two sets of weights on held-out
  decided cards, splitting ties evenly. With 30 or more members having informative decks
  (over three decisions and a mix of good and other outcomes), a lower mean share of good
  outcomes in the first three vetoes promotion. This tests the ranking signals on known
  decisions. It cannot predict what would have happened on cards that were never seen.
- **Control group.** One member in ten keeps the standard weights. Analytics in the dashboard compares
  the two.
- **Brake.** Learned weights and individual trials are held back if their groups have substantially
  fewer successful outcomes, more blocks or reports, or lower seven-day return rates where measured.
  The system may try again as older results leave the sample. Revenue plays no part.
- Fixed adjustments lower the rank of people whose age range leaves the viewer out and give profiles
  few have seen up to 6 points.
- Age, gender, country and spending are not signals. The compatibility score members see does not
  change with what is learned.

### Live calls

Calls learn the same way, from sessions stored with their `signals`. A good call lasts three minutes
without a skip, or both add each other. A bad one ends within a minute, or in a skip, block or report.
Calls are compared with others of the same member and kind. One search in ten is the control group.
Among successful calls, mutual adds count more than duration alone, and a subsequent two-way chat
counts most. Both call modes together count as one member in validation. Answered surprise rings keep
the original ranking signals and trial group but do not set the waiting threshold for the queue.

With two or more eligible choices in the oldest four-second group, the caller considers
up to 11 leading partners together. For each possible choice, a bounded search finds the
largest set of disjoint compatible pairs left over, then maximizes combined fit. It uses
topics and language for potential pairs, checks their exclusions and paid constraints,
and claims only the caller's pair. The rest of the plan is advisory. If history is too
large or unavailable, the caller's original ranking applies. Someone who can talk to few
of the up to 32 people waiting gets up to six points, so that they go first when two fit
about equally.

One call at a time: a search or call is refused while another one is active, and people
on any call are left out of pairing. Every new call writes `lastRoom` to both profiles
in its transaction, so two that start at once cannot both succeed.

- The signals are a common language, shared topics, earlier matches, similar members, reciprocal fit and related topics. Age,
  gender, distance, country and intent stay paid filters and are not used in free calls.
- Someone arriving is normally paired at once, which leaves nothing to choose. With learned weights and
  at least 20 surprise searches in the last minute, a pair below the usual score waits for one more
  check of the app, about four seconds. After that anyone will do. In a simulation with 60 searches a
  minute, pairs without a shared topic went from 37% to 8% for 0.4 seconds more waiting on average.
  The control group picks from the same people, so the dashboard shows less than the full effect.
- People who both said what they speak and have no language in common come last. Surprise calls look up to
  eight seconds for someone else. A call that either person pays for never pairs them, random or not. Not having said counts as neutral.
- **Open to surprise calls** (`POST /live-match/availability`, 30, 60 or 120 minutes): members can let
  a waiting surprise search ring them. People who are searching themselves are paired first. The API
  rings one person at a time for 20 seconds, only while their app is open and they are free (it
  checks in every 5 seconds through `GET /live-match/incoming?ready=true`; 12 seconds of silence counts as closed),
  and never sends a push. "Not now" gives two minutes of rest; a missed call ends the period.
  Answering is free and not one of the free calls of the day. The caller pays or uses theirs as usual.
- Someone skipped in the last seven days comes up in a surprise call only if nobody else is there, and
  never in one that either person pays for. People who reported one another are never paired.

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

### Evidence

Members cannot delete what a report is about. `src/lib/evidence.ts` keeps it when they delete a photo or
their account: it is gone for everyone in the app at once, but the record moves to `kept_media`, who they
were to `kept_accounts`, and the file to a private place. Moderators see it on the report, under "Kept
after it was deleted". An hourly job deletes it 30 days after the report was settled, or at once when the
report is dismissed.

Child sexual abuse material has to be reported to NCMEC at https://report.cybertip.org. After that, choose
"Reported to NCMEC" on the report and enter the number NCMEC gave. Everything about it then stays for a
year, as US law asks (18 U.S.C. 2258A(h)), even when the member deletes their account.

`src/lib/sign-ins.ts` stores the internet address of every sign-up and sign-in for 90 days, or as long as a
report about the member needs it. Moderators see them on critical reports only, to pass on to NCMEC or the
police. This needs `CLIENT_IP_HEADER`, or anyone could make up an address.
