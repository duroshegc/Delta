# To do

## Before launch

- [ ] **Buying delts.** Built, but never tried against a real store. Create the products
      `com.delta.tokens.100|250|600` (App Store) and `delta_tokens_100|250|600` (Google Play), set the
      Google Play keys on the API, then test with sandbox accounts on real phones.
- [ ] **Someone to review photos, selfies and appeals.** New photos are hidden from others until a
      moderator approves them under "Media review" in the dashboard. Selfies for the verified badge
      wait there too, and people whose account was closed wait under "Appeals".
- [ ] **Push notifications.** Built, but never sent to a real phone. Create a Firebase project and
      follow "Push notifications" in `apps/flutter/README.md`. Until then a call only rings while the
      app is open.
- [ ] **Privacy policy and terms.** Drafts are in `apps/marketing/src/app/privacy` and `terms`, and
      need a lawyer. Once the site is live, build the app with `--dart-define=WEBSITE_URL=...` so that
      Settings opens them. Check that we own `delta.app`, which the support address uses.
- [ ] **Android release key.** See "Release builds" in `apps/flutter/README.md`. Keep a backup.
- [ ] **iPhone build.** Needs a Mac with Xcode and an Apple Developer account. Never run on iOS yet.
- [ ] **Photo upload** tested with real ImageKit keys, including that a selfie is deleted once it has
      been checked.
- [ ] **Store listings:** screenshots, descriptions, age rating. Do not use the demo photos, which are
      stock pictures.

## Ideas

Photos and voice notes in chat, typing indicators, undoing a swipe, daily picks, profile videos,
a blog and help centre on the website, waitlist emails.
