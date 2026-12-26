# Pangmote for Android

A phone controls a PC (started 2026-11-26). The app is a thin shell around the same loader and client page that
browsers and the desktop client app run, in the system's WebView. A PC never controls the phone (the user's decision:
Android asks the person at the phone to allow every screen capture, ends it when the phone locks, and lets other apps
inject input only through an accessibility service).

## What is in it

- `MainActivity`: two WebViews, both served from an https origin of the app's own
  (`https://appassets.androidplatform.net/web/...`, answered from the assets, never fetched): a secure context for WebRTC
  and WebCrypto, with storage that stays.
  - The list of PCs (`assets/web/home.html`, bridge `window.mrApp`): names and what the PCs said they are; a tap opens
    one. "QR로 PC 추가" opens the scanner, "접속 키로 접속" the loader with an empty field (the key is typed each time,
    never kept).
  - A session: the loader (`pangmote-client.html`, copied into the assets at build time) with `window.mrShell` put in
    first (`SHIM`, made on that session's `window.mrAndroid`): the calls of the desktop client app's bridge that make
    sense here, for that one PC only. The page comes from the host, so what a phone can do is updated with the host.
- Adding a PC: the host window's card "휴대폰 추가" shows `https://giukim.github.io/p#1.<one-time code>`. `ScanActivity`
  (Camera2 and ZXing's QR reader; the camera is asked for when it first opens) reads it, or the phone's camera opens the
  link in the app (App Links, `giukim.github.io/.well-known/assetlinks.json`). The loader gets the code
  (`#k=<code>&auto`), the page asks the host for a device token on it (`mrShell.qrPairing`, `deviceHello`), and the token
  the host gives over the session's own connection is kept (`devicePaired`, `deviceVerified`). From then on the PC opens
  with the token alone (`bootDevice`). Only a session a QR code started can store a token.
- `HostStore`: the list (`hosts.json` in the app's storage); a token's secret only encrypted with a key of the Android
  Keystore (AES-256-GCM). No backup, no transfer to another phone (`res/xml/data_extraction_rules.xml`): there it would not
  decrypt anyway, and the PC is added again with its QR code.
- The whole screen is the picture (the system bars hidden), the screen stays on while a PC is open, turning or folding the phone keeps the
  session, the keyboard's height shrinks the page (which keeps the picture's size and moves the text caret above it), back
  asks before it ends a session. Texts in 12 languages (`res/values-*`).
- From 0.3.1 (versionCode 6, 2026-12-22): a QR code's link opened from outside the app asks before it adds the PC (and says
  so when it would end the open session; the app's own scanner does not ask); the page hears when the phone's network
  changed (`watchNetwork`) and connects anew at once; when Android ends the process the pages run in, the app comes back
  with the list instead of ending (`onRenderProcessGone`; twice within 10 s: it closes); the scanner asks for the camera
  once per opening; a page opens the browser only for a link the person tapped. Built and linted, not tried on a phone yet.

- From 0.4.0 (versionCode 7, 2026-12-26): administrator windows and UAC prompts of a Windows PC that allows this phone
  (CLAUDE.md, "Administrator windows and UAC prompts from the client"). `AdminChan` is the app's half of that channel, `HostStore`
  keeps the phone's key per PC (sealed like the token) and the PC's key as first seen, and `SessionBridge` gives the page
  `adminKey/adminOpen/adminAnswer` - only for a PC of the list with its token, and only when the page is one a release signed:
  `pageCheck`, asked by the loader once per load (`Ed25519`: Android's own has it from version 13 only), with the keys of
  `app/update-config.json`, copied into the assets at build time. `test-java.js` tries both classes against the JavaScript.
  Tried on 2026-12-26 in Google's emulator (Android 16) against a Windows 10 test PC: UAC prompts, an installer, the registry
  editor and Task Manager used with the finger and the trackpad; not on a real phone yet.
- `HomeAds` (0.3.0, versionCode 5; the user's request, 2026-12-18): one Google AdMob anchored adaptive banner (the large
  kind) under the list of PCs, never in a session: it is destroyed when a PC opens (no ad requests while the picture runs)
  and made anew back on the list. Its box stays `GONE` until an ad loaded and goes again on a failure or offline (retried
  after 1 minute, doubling to 30), so the list never keeps an empty strip; it steps aside while a sheet of the list's page
  (`mrApp.sheet`) or the keyboard is up. Debug builds use Google's test unit (`ca-app-pub-3940256099942544/9214589741`),
  release builds the real one (`BuildConfig.DEBUG`); the app id is in the manifest. Consent goes through Google's User
  Messaging Platform: asked over the list only (never over a session a QR code opened), ads requested only once
  `canRequestAds()`; the list shows "Privacy choices for ads" where UMP says the person must be able to change their
  answer. The form itself is the GDPR message made in the AdMob console (`play/README.md` section 8). `docs/app-ads.txt`
  (`https://pangmote.com/app-ads.txt`) names the publisher id. Not tried on a phone yet (no emulator here: the test APK).

Libraries: ZXing's core (Apache-2.0), and since 0.3.0 Google Mobile Ads and the User Messaging Platform (Google's own
terms, not open source) with what they bring: AndroidX, Kotlin's standard library, Guava, all listed in
`assets/web/licenses.html`. The app's own code still uses the platform's classes only, and AGP 9's built-in Kotlin is
off (`gradle.properties`; `android.useAndroidX` is on for the ad libraries).

## Building

Java 21, the Android SDK (`ANDROID_HOME`; platform 36 and its build tools are fetched by the build when missing and
their licences accepted) and Gradle 9.9 (not the wrapper: nothing binary is committed).

```
cd android
gradle assembleDebug lintDebug   # app/build/outputs/apk/debug/app-debug.apk, signed with the machine's debug key
gradle bundleRelease             # the .aab Google Play takes (unsigned: the upload key is the user's)
```

CI (`.github/workflows/ci.yml`, job `android`) builds both and lints on every push, and keeps the test APK for two weeks.
App Links verify only for an APK signed with a certificate `assetlinks.json` names (the Linux build PC's debug key for
now, Google Play's app signing key later); Android checks at install time.

## Trying it on a phone

Install the test APK: allow installing apps from the file manager or messenger it comes through; Samsung phones block
that while "Auto Blocker" is on. Play Protect may warn about an unknown developer. The host must be 0.12.0 or later for
the QR code and the phone features of the page.

## Google Play

Live on Google Play since 2026-12-18 (https://play.google.com/store/apps/details?id=kr.pangmote.app): 0.2.2 (versionCode 4) is the first production version.
`applicationId` `kr.pangmote.app` (permanent), target API 36 (Play's rule from 2026-08-31). The user's personal
developer account needs a closed test with 12 testers for 14 days before production. Registering, the upload key and the
Play Console forms are the user's steps; `play/` has what they need (2026-11-27): `play/README.md` (the steps, in Korean,
with the answers for Play Console's forms: data safety, content rating, app access for the reviewers), `play/listing.md`
(the store texts, ko and en), `play/art/` (icon, feature graphics, a screenshot of the list of PCs; `play/art.js` draws
them from the app's own page and frames screenshots taken on a phone to Play's sizes), `play/upload-key.ps1` and
`play/sign-bundle.ps1` (run by the user: the upload key stays at `%USERPROFILE%\.pangmote-release\play-upload.jks`, and
nobody else reads it). CI keeps the unsigned bundle 30 days (artifact `pangmote-android-release-unsigned`).

The manifest opts the app out of the system WebView's usage figures (`MetricsOptOut`). The app's own WebViews turn
Safe Browsing off (`setSafeBrowsingEnabled(false)`: they load only the app's own pages); the ad's WebView keeps it on.
`PRIVACY.md` names every connection the app makes, the ads' included.
