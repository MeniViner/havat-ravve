# Google Play

The Android application uses Capacitor and loads its interface, icons and fonts from the installed package. Android 1.0.5 and later can also receive signed WebView assets over the air. Native changes, permissions and plugins still ship through Google Play. Firebase provides online sign-in and shared data. Firestore persists previously synced data and queues supported writes locally. A new install needs a connection to sign in and download shared records.

The owner farm map and native walking recorder ship in 1.0.6 (8). See the [field guide and device validation](./farm-survey.md).

## Build and sign

- Package `com.menis10tec.havatravve` must stay the same for Play updates. Increment `versionCode` and set `versionName` in `android/app/build.gradle` for each release.
- Use Node 22, JDK 21, and Android SDK API 36. Run `npm ci`, `npm run build:android`, then `cd android && ./gradlew assembleRelease bundleRelease`.
- Sign the APK for direct testing and the AAB for Play with the existing upload keystore outside git. Play signs the APK that it distributes to users. The direct APK and Play APK will update each other only if their signing certificates match.
- Firebase Google sign-in uses the Firebase Android app for this package and requires registration of the local test or Play signing certificate's SHA-1. The public client config is `android/app/google-services.json`. Keep private keys and passwords outside git.
- Android App Links for the HTTPS `/app` paths use `public/.well-known/assetlinks.json`, served by Firebase Hosting.
- Run `npm run play:check` after the build and verify offline startup, touch navigation and an actual account sign-in on Android before promoting to the closed track.

## Android web updates

Android 1.0.10 (12) checks the GitHub release tag `android-ota-stable` at startup and on resume, at most every five minutes. The Play binary verifies RSA/SHA-256 signatures, the app ID, revision, native range and native contract. The contract is derived from the Android project, trust anchors, Capacitor config and native dependencies. A version-only increase preserves it. A release may omit the upper native version if the contract still matches. On a shared-channel 404 the binary can read a legacy, exact-build manifest from its own channel. Builds through 11 continue to use their original per-build tags and verifier.

The client accepts an archive up to 16 MiB, 512 entries and 64 MiB unpacked. Downloads resume by checksum and HTTP Range. Verified assets are staged in app-private storage. The user can restart immediately or continue until the next launch. A native boot marker and a 20-second foreground watchdog restore the last confirmed bundle after a failed start. A new Play binary starts with its own embedded assets. Firebase Auth, Firestore and other site storage keep the same app ID and local origin.

### Prepare and publish

1. Start on the Android release branch that contains the current web changes. The AAB records the source SHA and native contract in `base/assets/farm-android-release.json`. Read it with `unzip -p <file.aab> base/assets/farm-android-release.json`. Keep the source commit available for future checks.
2. Run `npm run test:android-release`. Run `npm run build:android:ota -- 12 1 --prepare <full-native-source-sha>` with the next unused revision. This checks the working tree against the exact native baseline and writes a deterministic ZIP and unsigned payload under `.build/android-ota/android-ota-stable/1-unsigned/`. The revision and target build in these commands are examples. Use `--max-build=N` to cap the target range.
3. With the owner's approval for this OTA, replace `--prepare` with the private-key path. The packager checks the preview matches before writing the signed envelope. Use `--keychain-recovery` for the Mac Keychain recovery signer or supply a delegated signing key with `--delegation=certificate.json`. Build 9/10/11 use the packager on their corresponding native baseline and the original signer.
4. Upload the immutable `web-<revision>.zip` to the shared release, verify its downloaded SHA-256, and only then publish the matching `current.json`. Retain previous ZIPs for clients with interrupted downloads. Test a fresh install and a returning installation while offline.
5. Changes to the Android manifest, bridge, Play SDKs and trust anchors ship through Play. UI, forms, routing and bundled assets can ship by OTA. Deploy compatible backend API and Firestore rules independently before enabling features that use them. [Google Play device and network abuse policy](https://support.google.com/googleplay/android-developer/answer/16559646)

### Recovery and rollback

- The release accepts two independent public keys. The recovery private key lives in the Mac login Keychain with label `Havat Ravve Android OTA recovery v1`. A release signing slot can also be delegated for a bounded interval. Use `node --experimental-strip-types scripts/android-ota-delegate.mjs <issuer> <new-public.pem> <first-revision> <last-revision> <certificate.json>`. Use the primary issuer path or the literal flag `--keychain-recovery` for the issuer argument. Only the certificate is distributed.
- For a bad web release, sign a new higher revision containing the previous web assets or add `--reset` to sign a return to the embedded Play assets. A reset has no ZIP. Publish its signed envelope on the same channel. Clients keep their highest accepted revision and apply the reset on restart. Removing the manifest stops new checks, but an already staged revision needs the higher signed reset.
- For a native defect, halt the Alpha rollout in Play. Existing installations require a corrected AAB with a higher versionCode; stage it from the last known-good native source, sign with the same upload identity and upgrade in place. A change to the private verification roots or to the native bridge requires this path. Never clear app data during rollback.

## Account deletion

In the app: My account → "מחיקת החשבון" (`/app/delete-account`, also the public web link for Play). The request is `account_deletions/{uid}` with the server's time; the account is locked and shows a cancel button. After 30 days the Worker cron (`api/src/accounts.ts`) deletes the Firebase Auth user, the profile and the request, and replaces names, phones and notes on the person's tickets, visits, donations and stall accounts. Amounts and dates stay. The Worker's service account needs permission `firebaseauth.users.delete` (custom role `authUserDeleter`).

## Publishing

Use the internal test track first. For the initial public release, Google requires at least 12 testers opted into the closed test for 14 consecutive days before a production-access application. [Google Play requirements](https://support.google.com/googleplay/android-developer/answer/14151465)
