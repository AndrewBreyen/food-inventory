# Build the Android app

The Android app bundles the inventory interface locally and connects to the hosted API. Building it requires Node.js 24 or newer, Java 21 (JDK 21), Android Studio 2026.1.4 or newer, and the Android SDK with platform 37 and build tools 37.0.0. Android Studio installs the SDK and a suitable Java version. The app supports Android 8.0 (API 26) or newer.

Install dependencies once with `npm ci`. Then run these commands from the project root:

- `npm run android:build` builds the web assets, syncs the Android project, and makes a debug APK at `android/app/build/outputs/apk/debug/app-debug.apk`.
- `npm run android:install` builds the debug APK and installs it on a phone. It uses USB when a phone is connected with USB debugging on, or finds a phone with Wireless debugging on the same Wi-Fi network and connects to its current port automatically.
- `npm run android:sync` updates the Android project after web changes, without making an APK.
- `npm run android:open` opens the Android project in Android Studio.

Set `JAVA_HOME` and `ANDROID_HOME` (or `ANDROID_SDK_ROOT`) in your shell if Gradle cannot find Java or the Android SDK. If `adb` is not in your shell path, the install script checks `ANDROID_HOME`, `ANDROID_SDK_ROOT`, and the default Android Studio SDK locations. The build makes a debug APK only; release signing is not configured.

## Install over Wi-Fi

Pair the phone with this computer once. Use **Pair device with pairing code** in Android Studio, or run `adb pair` with the pairing IP, port, and code shown on the phone. Pairing stays saved on the phone until you remove this computer under Paired devices or revoke adb authorizations.

After pairing, turn on **Wireless debugging** on the phone and keep the phone on the same Wi-Fi network as the computer. Run `npm run android:install`. The script asks `adb mdns services` for the phone’s current connection port, connects with `adb connect`, and runs `adb install -r`. You do not need to copy the connection port or pair again. On many phones, Wireless debugging turns off after a restart, so turn it on again before you install.

The script remembers the phone serial in the ignored `.env.android.local` file after the first successful install with one phone. You can set `ANDROID_DEVICE_ID` there or pass a serial to the script to choose a phone when more than one is available. If your network blocks mDNS discovery, set `ANDROID_DEVICE_ADDRESS=IP:PORT` in `.env.android.local` or pass the current `IP:PORT` as the argument. The connection port changes each time Wireless debugging starts, so update a saved address after a restart.

The app asks for camera access the first time you open the barcode scanner. The camera permission is declared in `android/app/src/main/AndroidManifest.xml`. Android backups are off, so backup copies do not include sign-in tokens or inventory data.

## Built-in hardware scanner

On a handheld with its own scan engine, set the scan service to send scans as a broadcast. The app listens for these broadcasts and sends each barcode through the same path as the camera scanner. The scan works from any page, stays on that page, and uses the current mode and destination. The mode pill in the top bar shows the active mode on every page. Tap it to change the scanner mode or the Add destination. You can also scan the mode QR labels from [docs/scanner.md](scanner.md) (such as `PANTRY-MODE-FRIDGE` or `PANTRY-MODE-REMOVE`) with the camera or the built-in scanner to change the mode.

The YK927 / Athesi E55 runs `com.atao.hcscan`, which sends `com.hc.scan`. The app also listens for common broadcast actions from other handhelds.

The app reads its API and Cognito settings from `public-android/runtime-config.json`, which is built into the app. A new stack URL means a rebuild with `npm run android:sync` and a new install.
