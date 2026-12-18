# Install on an iPhone

The iOS app bundles the inventory interface locally and connects to the hosted API. Building and installing it requires a Mac with Xcode 27 or newer, an iPhone on iOS 16 or newer paired with the Mac, and Node.js 24 or newer.

Install dependencies once with `npm ci`. Configure your Apple development team and device ID in the Git-ignored `.env.ios.local` file:

```sh
IOS_DEVELOPMENT_TEAM=YOUR_TEAM_ID
IOS_DEVICE_ID=YOUR_DEVICE_ID
```

Find the device ID with `xcrun devicectl list devices`, then run `./ios-build-install.sh` to build, sign, and install the app. You can pass the device name or ID as an argument to override the local setting. To rebuild after web changes, run `npm run ios:sync`; open the native project with `npm run ios:open`.

Capacitor 9 builds from the local packages in `node_modules`, so run `npm ci` after updating the app. The build script clears old Swift package caches. If Xcode still reports a missing Capacitor API, delete `/tmp/food-inventory-ios-signed` and run the script again.

The app reads its API and Cognito settings from `public-ios/runtime-config.json`, which is built into the app. A new stack URL means a rebuild with `npm run ios:sync` and a new install.
