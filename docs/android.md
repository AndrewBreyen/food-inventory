# Build the Android app

The Android app bundles the inventory interface locally and connects to the hosted API. Building it requires Node.js 22 or newer, Java 21 (JDK 21), and the Android SDK with platform 36 and build tools 36.0.0. Android Studio installs the SDK and a suitable Java version.

Install dependencies once with `npm ci`. Then run these commands from the project root:

- `npm run android:build` builds the web assets, syncs the Android project, and makes a debug APK at `android/app/build/outputs/apk/debug/app-debug.apk`.
- `npm run android:install` builds the debug APK and installs it on a phone that is connected over USB with USB debugging turned on. It uses `adb install -r` from the Android SDK platform tools.
- `npm run android:sync` updates the Android project after web changes, without making an APK.
- `npm run android:open` opens the Android project in Android Studio.

Set `JAVA_HOME` and `ANDROID_HOME` (or `ANDROID_SDK_ROOT`) in your shell if Gradle cannot find Java or the Android SDK. The build makes a debug APK only; release signing is not configured.

The app asks for camera access the first time you open the barcode scanner. The camera permission is declared in `android/app/src/main/AndroidManifest.xml`.

The app reads its API and Cognito settings from `public-android/runtime-config.json`, which is built into the app. A new stack URL means a rebuild with `npm run android:sync` and a new install.
