# Delta workers

Long-lived process for live-match ticket expiry, join timeouts, and reservation release.

Uses the same environment as `apps/backend`. Run from this folder or from `apps/backend`:

```bash
cd apps/backend
bun src/workers/index.ts
```

Health: `GET http://localhost:3003/health` (`WORKER_PORT`).

On Render or Fly, start the worker image with `bun src/workers/index.ts`. Vercel cannot run this process.
