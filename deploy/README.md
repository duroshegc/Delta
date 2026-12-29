# Deploy on one server

Docker Compose runs the API, worker, dashboard, website and a Cloudflare Tunnel.
MongoDB Atlas, Upstash Redis, LiveKit Cloud and MEGA S4 are hosted elsewhere.
No ports are published on the server.

## Set up

1. Copy `.env.example` to `.env` and `api.env.example` to `api.env`, fill them in, and run `chmod 600 .env api.env`.
2. In MongoDB Atlas, add the server's public IP to the network access list.
3. Create a tunnel in the Cloudflare dashboard, put its token in `.env`, and give it these public hostnames:

   | Hostname | Service |
   | --- | --- |
   | `API_HOST` | `http://api:3000` |
   | `ADMIN_HOST` | `http://dashboard:3001` |
   | `SITE_HOST` | `http://marketing:3002` |

4. In LiveKit Cloud, add the webhook `https://<API_HOST>/livekit/webhook`, signed with the same API key. Without it every call ends after 45 seconds.
5. When the app is in the stores, set `https://<API_HOST>/store/apple` in App Store Connect; see "Stores" in `apps/backend/DEPLOYMENT.md`.
6. From this folder:

   ```bash
   docker compose build
   docker compose run --rm api bun run db:init
   docker compose up -d
   docker compose ps
   ```

   Every service except `tunnel` should become `healthy`.
7. Create the first dashboard account with `admin:create-master`; see `apps/backend/DEPLOYMENT.md`.

## Update

```bash
git pull && docker compose up -d --build
```

Changing a host name needs `--build` too: the web apps have the API address built in.
