# Handoff: finish iPhone notifications and build 5

Paste everything below the line to the next agent. Delete this file when the work is done.

---

You are taking over Delta, a dating and live video app. Work from the latest `main`. Finish iPhone
notifications, then help make and test iPhone build 5.

## Where things stand

- The app, API and dashboard are on `main`. The iPhone app compiles in CI, but the newest features have never
  run on a real iPhone.
- Firebase project: `delta-video-dating`. The production API already has its key for sending notifications, and
  Android notifications worked on an emulator.
- Push Notifications is already on for `app.crosswirex.delta` in the Apple Developer account.
- An APNs key named "Delta push" exists there too (sandbox and production, all topics), made on
  December 29, 2026. It has **not** been uploaded to Firebase. That is why iPhones get no notifications.

## 1. Upload the APNs key

1. Find the key file, `AuthKey_<key ID>.p8`, in the environment that holds the owner's keys. The key ID is
   next to "Delta push" under Keys in the Apple Developer account. The owner also has the key ID and team ID.
2. In Firebase, open Project settings, Cloud Messaging. Select **`app.crosswirex.delta`**. The page opens on the
   old `com.delta.mobile`, which is the wrong app.
3. Upload the same file twice: as the development key and as the production key.
4. Reload the page and check that both rows show the key.

Apple lets the file be downloaded only once. If it cannot be found, ask the owner before you make another key.
Do not revoke or edit any existing key without asking: "Sign in with Apple key" belongs to something else.

## 2. Build 5

- The owner makes store builds by hand, on a Mac. There is no Codemagic. The next iPhone build number is 5.
- Follow "Release builds" in `apps/flutter/README.md`. Ask before you upload anything to a store.

## 3. Test on a real iPhone

- Notifications for a message, a reaction and a call, with Delta open, in the background and closed. If one does not
  arrive, the API logs why Firebase refused it.
- Leave Delta during a call: only the other person shows in the small window. Tap it to come back, and close it.
- Shrink a call with a match, drag it, send a message, then tap it to grow. Random and surprise calls
  stay full screen inside the app on purpose.
- The opening animation, from a cold start.

The iPhone small window is in `ios/Runner/CallPip.swift`, and the rest in `lib/features/live_match/`
(`call_pip.dart`, `call_layer.dart`, `ongoing_call.dart`). See "Call screen" in `apps/flutter/README.md`.

## Rules

- This repository is public. Never commit keys, `.p8` files, passwords, or the key ID and team ID.
- The owner types passwords and codes on the sign-in pages, never in chat.
- Commit and push only when the owner asks. Check CI after every push.
- Before you finish: `flutter analyze` and `flutter test` in `apps/flutter`. If you touch `apps/backend`, use
  Bun: `bun run typecheck` and `bun run test`.
- Say plainly what you tested on a real phone and what you did not.
- When it works, update "Push notifications" in `apps/flutter/README.md` and the matching lines in `TODO.md`.
