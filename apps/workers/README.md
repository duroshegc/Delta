# Delta worker

A small Rust service that keeps Delta tidy in the background. It talks to MongoDB and LiveKit
directly and shares no code with the API.

| Job | How often | What it does |
| --- | --- | --- |
| `expireTickets` | 5 s | Ends live-call searches after two minutes and gives the delts back |
| `timeOutCalls` | 5 s | Ends calls someone never joined, refunds both people, closes the room |
| `releaseReservations` | 5 s | Safety net: returns delts whose search or call vanished halfway |
| `weeklyAllowance` | 1 min | Adds 10 free delts a week to each wallet, never past 30 free ones. Bought delts do not count |

New members get their first 30 delts from the API when they sign up. Wallets from before the
allowance are topped up to 30 once.

Every change claims its row first, so running several copies is safe. With a replica set (Atlas
always is one) each change is a transaction: all of it is saved, or none.

## Run

It reads the same variables as `apps/backend`: `APP_ENV`, `MONGODB_URI`, `MONGODB_DB_NAME`,
`LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `JOIN_TIMEOUT_SECONDS` (45),
`WORKER_PORT` (3003) and `LOG_LEVEL`. In production it refuses to start without LiveKit.

```bash
cargo run
```

Health: `GET /health`. It answers 503 when a job has not succeeded for three minutes.

## Test

```bash
docker run -d --name worker-test -p 27117:27017 mongo mongod --replSet rs0 --bind_ip_all
docker exec worker-test mongosh --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"localhost:27017"}]})'
TEST_MONGODB_URI='mongodb://127.0.0.1:27117/?directConnection=true' cargo test
```

Each test uses its own database and drops it. Without `TEST_MONGODB_URI` they are skipped.
