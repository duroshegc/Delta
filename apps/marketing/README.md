# Delta website

The public Next.js site: features, pricing, safety, legal pages, store links and the waitlist.

```bash
cp .env.example .env.local
npm install
npm run dev
```

The waitlist posts to `{NEXT_PUBLIC_API_URL}/waitlist`. Set `NEXT_PUBLIC_APP_STORE_URL` and
`NEXT_PUBLIC_PLAY_STORE_URL` once the listings are live. The privacy policy and terms are drafts.

## Articles

- **Blog** (`/blog`): written in the dashboard under **Blog**. The site asks the API for them, at most once a
  minute, so a post is public about a minute after you publish it. No deploy is needed. `API_URL` is where the
  server finds the API; without it, it uses `NEXT_PUBLIC_API_URL`.
- **Why Delta** (`/why-delta`) and **Research** (`/research`): Markdown files in `content/`. Changing them takes a deploy.

New pages go in `src/app/sitemap.ts`. Blog posts get there by themselves.
