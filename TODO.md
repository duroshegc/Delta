# To do

## Before launch

- [ ] **Buying delts.** The app lists the packages but has no App Store or Google Play purchase flow.
      The API can already check receipts (`/wallet/purchase/ios/verify`, `/wallet/purchase/android/verify`).
- [ ] **Push notifications** for matches, messages and calls. Until then a call only rings while the
      app is open. Nothing registers devices or sends anything yet.
- [ ] **Privacy policy and terms.** Drafts are in `apps/marketing/src/app/privacy` and `terms`, and
      need a lawyer. The app only names `delta.app/privacy`; it should open the page. Check that we
      own `delta.app`, which the support address uses too.
- [ ] **Android release key.** See "Release builds" in `apps/flutter/README.md`. Keep a backup.
- [ ] **Erase data when an account is deleted.** The account is closed and signed out, but its
      profile, photos and messages stay in the database (`apps/backend/src/modules/users/routes.ts`).
- [ ] **Confirm a new email address** before switching to it. Today it changes at once (same file).
- [ ] **iPhone build.** Needs a Mac with Xcode and an Apple Developer account. Never run on iOS yet.
- [ ] **Photo upload** tested with real ImageKit keys.
- [ ] **Store listings:** screenshots, descriptions, age rating. Do not use the demo photos, which are
      stock pictures.

## Next

- [ ] Ringtone for incoming calls. They only vibrate now.
- [ ] Instant chat messages. An open chat refreshes every 20 seconds.
- [ ] More than one API server: call and live events reach only people connected to the same one.
      Calls are still found within 15 seconds.
- [ ] Dashboard: media review, moderation cases, trust scores, wallet support, audit log and settings
      have screens but no API behind them, so they are empty.
- [ ] `/users/me/stats` returns made-up zeros.
- [ ] Selfie verification.

## Ideas

Photos and voice notes in chat, typing indicators, undoing a swipe, daily picks, profile videos,
a blog and help centre on the website, waitlist emails.
