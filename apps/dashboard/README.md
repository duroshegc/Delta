# Delta Admin Dashboard

Internal Next.js dashboard for moderation, analytics, user management, live session review, media review, trust and safety, wallet support, audit logs, admin management, and operational visibility.

## Local setup

```bash
cp .env.example .env.local
npm install
npm run dev
```

The app runs on `http://localhost:3001` by default and expects the backend API at `https://delta-api.crosswirex.app`.

## Backend integration

Every screen reads from `/admin/*`; see `src/lib/api.ts`. Actions go to `/admin/users`,
`/admin/reports`, `/admin/admins`, `/media/:id/status` and `/wallet/admin/adjust`, and each one is
written to the audit log. The API decides what a role may see and do.

New photos stay hidden from other members until someone approves them under **Media review**, so
check it often.

`NEXT_PUBLIC_USE_MOCKS=false` requires live backend responses and is the default for the admin dashboard. Set `NEXT_PUBLIC_USE_MOCKS=true` only for isolated local UI development.

**Users** searches every member by name, email, phone number or ID. Without a search it shows the newest 100.
The section you are in is part of the address, so it can be bookmarked.

A dash instead of a figure means there is not enough data yet. Request times are those of the API server
that answered, since it started. Settings shows the rules the API runs with; they are changed in its code.

People whose account was closed can ask for another look when they sign in. Answer them under
**Appeals**; the answer is sent by email. Notes on a member are only for staff, a warning is emailed.

**Blog** holds the articles of the website. The editor shows a post the way the website does, and saves it as
Markdown. Markdown can be pasted in too. The first picture is the one people see when a post is shared. Admins and super admins can write, publish,
hide and delete them. A post is on the website about a minute after you publish it. Its address cannot
change after that.

## Admin session

Visit `/login` and sign in with a backend admin account. The dashboard stores the returned access token in `localStorage` as `delta_admin_token`, sets an 8-hour dashboard session cookie, and sends the token as a bearer token for admin requests. Signing out also ends the session on the API. A manual access-token field is under "Use an access token".

## Master admin bootstrap

Create the first `super_admin` from the backend with:

```bash
MASTER_ADMIN_EMAIL=owner@example.com MASTER_ADMIN_PASSWORD='StrongPassw0rd!' bun run admin:create-master
```

After signing in as that master admin, use Admin management → Create admin to create additional admin accounts.
