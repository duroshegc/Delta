# To do

## Before launch

- [ ] **Buying delts.** The five packs exist in both stores, and the API has its Google Play key. Never tried
      against a real store: test with sandbox accounts on real phones.
- [ ] **Delta Plus and Pro.** Plus $3.99, Pro $7.99 a month, with a cheaper first month, in both stores. The app
      says that the first month costs less, so keep the offers. Never tried against a real store: test buying,
      renewing, changing plan both ways, cancelling, restoring and a refund.
- [ ] **Google Play payouts.** The bank account is added. Google sends a $0.01 deposit with a code in a few days: enter it under payment methods in Play Console.
- [ ] **Someone to review photos, videos and appeals.** New photos are hidden from others until a
      moderator approves them under "Media review" in the dashboard. Verification videos
      wait there too, and until one is approved that person has 5 likes and 20 messages a day, and people whose account was closed wait under "Appeals".
- [ ] **Someone to look at possible scams**, under "Trust & safety" in the dashboard. After a few
      hundred decisions, use them (`scam_risks.decision`) to learn the points in
      `apps/backend/src/lib/scam-risk.ts`, which are a first guess.
- [ ] **Push notifications.** The Firebase project exists, Android works on an emulator, and the production API
      has its key. The APNs key for iPhones is in Firebase too. Now try calls, messages and reactions on real
      phones, with the app open, in the background and closed. The API logs why Firebase refuses a notification.
- [ ] **Calls while Delta is closed** tested on real phones: closed, locked and open; answer, decline, and the caller
      giving up. On an iPhone also check the sound after answering. The API needs the `APNS_` settings, see
      "Calls while Delta is closed" in `apps/flutter/README.md`.
- [ ] **Privacy policy and terms.** On the website, with child safety standards and account deletion, but not
      yet checked by a lawyer. The operator, contact address and date are in `apps/marketing/src/lib/site.ts`.
      Someone must read that mailbox and answer child safety reports, and we must register
      with NCMEC to report abuse material before real members join.
- [ ] **Android release key.** See "Release builds" in `apps/flutter/README.md`. Keep a backup.
- [ ] **App Store review.** Version 1.0.0 (5), the packs and the plans were sent on December 30, 2026. Release is
      manual: after approval someone must press release. Try it on a real iPhone first.
- [ ] **Google Play closed test.** Published on December 29, 2026. A public launch needs 12 testers who
      stay in the test for 14 days in a row. Then apply for production access.
- [ ] **Reviewer accounts.** "Store Review", "Alex (Delta team)" and "Sam (Delta team)" are on the live app for
      the store reviewers, and members can see them. Remove them when both stores have approved the app.
- [ ] **Calls in a small window** tested on a real iPhone: leave the app during a call, come back by tapping the
      window, and close it. Also shrink a call with a match, answer a message, and look at the opening
      animation. Works on an Android emulator.
- [ ] **Chat photos and voice messages** tested on real phones: camera, microphone, and playing between an
      iPhone and an Android phone.
- [ ] **Photo upload** tested on real phones, and the verification video: filmed on a real
      phone, played in the dashboard, and deleted once it has been checked.
- [ ] **Store listings.** Done in both stores, with new screenshots since December 30, 2026. The people in them are
      made with AI. Do not use the demo photos, which are stock pictures.
- [ ] **Power Hour.** 21:00 to 22:00 in New York for now. Look at the numbers after a few weeks, and
      change it with `POWER_HOUR` and `POWER_HOUR_TIMEZONE` on the API.

## Later

- [ ] **Mainland China.** Switched off in the App Store. Apple needs a completed Chinese security assessment with
      its report, and an AI-generated content declaration with its filing details, before we can switch it on.

## Ideas

Daily picks, profile videos,
a blog and help centre on the website, waitlist emails.
