# To do

## Before launch

- [ ] **Buying delts.** Built, but never tried against a real store. Create the products
      `com.delta.tokens.100|250|600` (App Store) and `delta_tokens_100|250|600` (Google Play), set the
      Google Play keys on the API, then test with sandbox accounts on real phones.
- [ ] **Someone to review photos.** New photos are hidden from others until a moderator approves them
      under "Media review" in the dashboard.
- [ ] **Push notifications** for matches, messages and calls. Until then a call only rings while the
      app is open. Nothing registers devices or sends anything yet.
- [ ] **Privacy policy and terms.** Drafts are in `apps/marketing/src/app/privacy` and `terms`, and
      need a lawyer. Once the site is live, build the app with `--dart-define=WEBSITE_URL=...` so that
      Settings opens them. Check that we own `delta.app`, which the support address uses.
- [ ] **Android release key.** See "Release builds" in `apps/flutter/README.md`. Keep a backup.
- [ ] **iPhone build.** Needs a Mac with Xcode and an Apple Developer account. Never run on iOS yet.
- [ ] **Photo upload** tested with real ImageKit keys.
- [ ] **Store listings:** screenshots, descriptions, age rating. Do not use the demo photos, which are
      stock pictures.

## Next

- [ ] More than one API server: calls and messages are pushed only to people connected to the same
      one. Otherwise calls are found within 15 seconds and messages in an open chat within 30.
- [ ] Dashboard: many figures on Overview, Wallet and Analytics (revenue, retention, latency) are not
      measured by the API and show 0. Settings, appeals, internal notes and warnings have no API.
- [ ] Send the "confirm your email" message again. It is sent once, at sign-up.
- [ ] Selfie verification.

## Ideas

Photos and voice notes in chat, typing indicators, undoing a swipe, daily picks, profile videos,
a blog and help centre on the website, waitlist emails.
