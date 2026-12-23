# Delta website

The public Next.js site: features, pricing, safety, legal pages, store links and the waitlist.

```bash
cp .env.example .env.local
npm install
npm run dev
```

The waitlist posts to `{NEXT_PUBLIC_API_URL}/waitlist`. Set `NEXT_PUBLIC_APP_STORE_URL` and
`NEXT_PUBLIC_PLAY_STORE_URL` once the listings are live. The privacy policy and terms are drafts.
