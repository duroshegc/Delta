# To do

## Before launch

- [ ] **Buying delts.** Built, but never tried against a real store. Create the products
      `com.delta.tokens.40|100|250|600|2000` (App Store) and `delta_tokens_40|100|250|600|2000`
      (Google Play), set the
      Google Play keys on the API, then test with sandbox accounts on real phones.
- [ ] **Someone to review photos, videos and appeals.** New photos are hidden from others until a
      moderator approves them under "Media review" in the dashboard. Verification videos
      wait there too, and until one is approved that person has 5 likes and 20 messages a day, and people whose account was closed wait under "Appeals".
- [ ] **Someone to look at possible scams**, under "Trust & safety" in the dashboard. After a few
      hundred decisions, use them (`scam_risks.decision`) to learn the points in
      `apps/backend/src/lib/scam-risk.ts`, which are a first guess.
- [ ] **Push notifications.** The Firebase project exists and Android works on an emulator. Set
      `FCM_SERVICE_ACCOUNT_JSON` on the production API, build with `firebase/android.json`, and see "Push
      notifications" in `apps/flutter/README.md` for what iPhones need. Until then a call only rings while the
      app is open, and Power Hour is only announced inside the app.
- [ ] **Privacy policy and terms.** Drafts are in `apps/marketing/src/app/privacy` and `terms`, and
      need a lawyer. Once the site is live, build the app with `--dart-define=WEBSITE_URL=...` so that
      Settings opens them. Check that we own `delta.app`, which the support address uses.
- [ ] **Android release key.** See "Release builds" in `apps/flutter/README.md`. Keep a backup.
- [ ] **iPhone build.** Needs a Mac with Xcode and an Apple Developer account. Never run on iOS yet.
- [ ] **Photo upload** tested with real ImageKit keys, and the verification video: filmed on a real
      phone, played in the dashboard, and deleted once it has been checked.
- [ ] **Store listings:** screenshots, descriptions, age rating. Do not use the demo photos, which are
      stock pictures.

- [ ] **Power Hour.** 21:00 to 22:00 in New York for now. Look at the numbers after a few weeks, and
      change it with `POWER_HOUR` and `POWER_HOUR_TIMEZONE` on the API.

## Ideas

Photos and voice notes in chat, typing indicators, daily picks, profile videos,
a blog and help centre on the website, waitlist emails.
