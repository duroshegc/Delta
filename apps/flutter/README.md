# Delta mobile app

The Delta app for iOS and Android.

## Features

- **Auth:** Welcome, Sign in / Create account, Forgot password, secure token storage with automatic 401 refresh.
- **Onboarding:** Name, Birth date (18+ validation), Gender / Interested in / Dating intent.
- **Discovery:** Animated swipe card deck (like, pass, super-like) with distance and shared interests, match screen, feed pagination, nobody shown once the likes of the day are used up.
- **Matches & Chat:** New matches rail, conversation list, messages with photos, voice notes, reactions, replies, unsending, typing and read status, free video calls to a match, unmatch, report handoff. Calls ring while the app is open, and as a notification otherwise once push is set up.
- **Live Match:** One-to-one video calls with LiveKit. Members who are ready to talk see who else is, and choose who they say hello to. The call starts once the other person says hello back, never before. Five a day are free, then whoever asks pays 10 delts. With someone who is not there they can agree on a time (`call_plans.dart`); both are reminded, and at that time, too, both have to say hello. During or after a call you can add, skip, report or block the other person. Two people who add each other become a match and can chat.
- **Profile:** Your profile as others see it, a short video check for the verified badge, and an editor with a 6-slot photo grid (upload/delete through the API, picked with `image_picker`), bio & identity editor.
- **Wallet:** Balance, weekly free delts, token packages and the monthly plans Delta Plus and Pro, bought through the App Store or Google Play, transaction history.
- **Appearance:** System, light or dark, each in a solid, frosted glass or liquid glass look (clear, floating controls with lit rims). Kept on the device. Colours live in `lib/core/theme/app_colors.dart`; `test/theme_test.dart` checks that text stays readable in all of them.
- **Safety & Settings:** Report user, block/unblock list, community guidelines, show/hide distance, confirming your email, delete account confirmation. Someone whose account was closed can appeal when they sign in.

## Run

```bash
cd apps/flutter
flutter pub get
flutter run --dart-define=API_BASE_URL=https://api.example.com
```

For local backend dev:
- Android emulator defaults to `http://10.0.2.2:3000`
- iOS simulator / Web defaults to `http://127.0.0.1:3000`

If the API runs on another port, pass it: `--dart-define=API_BASE_URL=http://10.0.2.2:3100`.

## Verify

```bash
flutter analyze
flutter test
```

`test/live_api_test.dart` walks through the real API (sign-up to account deletion) and is skipped
unless you point it at a **development** backend, because it creates accounts:

```bash
flutter test test/live_api_test.dart --dart-define=DELTA_E2E_URL=http://127.0.0.1:3000
```

## Release builds

Release builds use the live API, `https://delta-api.crosswirex.app`, unless `API_BASE_URL` says otherwise. They need
Flutter 3.50.4 or later on the computer that builds them. The app ID is `app.crosswirex.delta` on both platforms.

### Android

Create an upload key once and keep it safe, since Google Play ties updates to it:

```bash
keytool -genkey -v -keystore upload.jks -keyalg RSA -keysize 2048 -validity 10000 -alias upload
```

Then add `android/key.properties` (ignored by git):

```properties
storeFile=C:/path/to/upload.jks
storePassword=...
keyAlias=upload
keyPassword=...
```

```bash
flutter build appbundle --release --dart-define-from-file=firebase/android.json
```

On Codemagic, upload `upload.jks` under Android code signing instead. The build reads it from there.

Without either the build is signed with the debug key and Google Play will reject it.

### iOS

Needs a Mac with Xcode and an Apple Developer team selected in `ios/Runner.xcworkspace`:

```bash
flutter build ipa --release --dart-define-from-file=firebase/ios.json
```

## Website links

The policy links open https://delta.crosswirex.app. For another site, pass `--dart-define=WEBSITE_URL=...`.
The support address is in `lib/core/config/env.dart`.

## Push notifications

The Firebase project is `delta-video-dating`. Build with its settings, which are not secret:

```bash
flutter build appbundle --release --dart-define-from-file=firebase/android.json   # firebase/ios.json for iOS
```

Without them the build has no push notifications. The API sends with the key of the service account
`delta-push`, as one line of JSON in `FCM_SERVICE_ACCOUNT_JSON`. That key is secret: keep it out of the
repository. It can send notifications and nothing else.

For iOS, Push Notifications is on for the app ID, and the Apple Developer account has an APNs key named
"Delta push" (sandbox and production, all topics). Its `.p8` file is in Firebase, under Project settings, Cloud
Messaging, for `app.crosswirex.delta` (not the old `com.delta.mobile`), as both the development and the
production key. Not yet tried on a real iPhone. Apple lets the file be downloaded only once, so if it is lost,
make a new key. Never commit it. Xcode swaps `aps-environment` for the production value in store builds.

On Android the channels are made in `MainActivity.kt`. Calls and messages pop up, reminders are silent.

### Calls while Delta is closed

A call from a match rings like a phone call, also when Delta is closed or the phone is locked. Older versions of the
app, and hellos from someone new, do not do this.

- **iPhone:** `CallRing.swift` shows the iPhone's own call screen. Firebase cannot send the push for it, so the API
  sends it to Apple itself (`apns.ts`), with the same "Delta push" key in `APNS_KEY`, `APNS_KEY_ID` and
  `APNS_TEAM_ID`. Without them iPhones get an ordinary notification. It only reaches builds from TestFlight and the
  App Store, not ones run from Xcode, and never a simulator. Apple allows no other ringing for such a push, so the
  iPhone's screen also appears while Delta is open, instead of our own.
- **Android:** `CallRing.kt` shows a notification that keeps ringing, and `RingActivity` over the lock screen. Google
  Play lets only calling apps open that by themselves: say so under "Full-screen intent" in App content. Without it
  the call still rings and pops up.

Both only ring. Answering opens Delta, which connects the call (`call_ring.dart`). Declining works without opening
it, through a link that is good for that one call.

## Analytics and crash reports

`lib/core/telemetry.dart` sends them to Google Analytics and Crashlytics, in builds with the Firebase
settings above. Usage data is only collected after a yes, which the app asks for once. Crash reports are on
until someone switches them off, and never sent from debug builds. Both switches are under Settings, Privacy.
Never send ids of people, names, texts, interests or places. If you send something new, update the privacy
policy on the website and the data forms in both stores.

`google-services.json` and `GoogleService-Info.plist` are not secret. The Xcode step "Upload Crash Symbols"
makes iPhone crashes readable.

## Not built yet

See [TODO.md](../../TODO.md).

## Demo members

`bun run db:seed --for you@example.com` in `apps/backend` fills a **development** database with
realistic members, matches and chats for that account. The photos are stock pictures, so do not use
them on a live service or in store screenshots.

## Opening animation

The phone shows a still launch picture until Flutter draws, made by `dart run flutter_native_splash:create`
from the settings in `pubspec.yaml`. `opening_layer.dart` starts as that same picture and animates on
from there, until the app knows who is signed in. If you change the picture, change the sizes in
`OpeningPainter` too, or the mark jumps. Android 12 and later show their picture larger, which is why
they have their own, `splash-icon-android12.png`.

## Call screen

`call_stage.dart` lays out a call. The person, the Add button and the controls fade out after five
seconds of video, and a tap on the video brings them back. They stay while there is no video and
while a screen reader is on. Flutter reports one as soon as anything reads the accessibility tree, UI
automation included, so expect them to stay in such tests. A hello shows the name,
photos, age, place, interests and languages before it is answered. Tapping the small picture swaps it with the
full-screen one.

A call with a match can shrink into a corner of the app, with the arrow at the top or the Back button, so
that people can answer messages meanwhile. `call_layer.dart` shows it above all screens, and
`ongoing_call.dart` holds it: it is not a route. Voice messages, the camera and other calls have to wait
until it is over (`busyWithCall`). Calls with someone new stay on the whole screen.

During any call, leaving the app keeps the other person in a small window over other apps. On Android the Back
button does the same in calls with someone new. Closing that window ends the call. See `call_pip.dart`, `CallPip.kt` and
`CallPip.swift`. On iPhones before iOS 18 your own camera pauses meanwhile, and the other person sees that it
is off. The `voip` background mode is there for the camera: tell App Review that it is for video calls.

## Power Hour alerts

Members hear about Power Hour three hours before, ten minutes before and when it starts. With the app
closed that is a push notification from the API; with it open it is a banner at the top of the screen
(`lib/features/live_match/power_hour_alert.dart`), never both. The banner waits until a call is over and
stays away from the Live screen, which says it already. "Power Hour" under Settings switches off the
push notifications.
