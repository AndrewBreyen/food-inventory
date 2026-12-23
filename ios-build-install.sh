#!/usr/bin/env bash

set -euo pipefail

usage() {
  printf 'Usage: %s [DEVICE_NAME_OR_ID]\n' "$0"
  printf 'Set IOS_DEVELOPMENT_TEAM and IOS_DEVICE_ID in .env.ios.local or in your environment.\n'
  printf 'Find your device with: xcrun devicectl list devices\n'
}

if [[ "${1:-}" == "--help" && $# -eq 1 ]]; then
  usage
  exit 0
fi

if [[ $# -gt 1 ]]; then
  usage >&2
  exit 2
fi

cd "$(dirname "$0")"

device="${1:-${IOS_DEVICE_ID:-}}"
team="${IOS_DEVELOPMENT_TEAM:-}"
if [[ -f .env.ios.local ]]; then
  source ./.env.ios.local
  device="${device:-${IOS_DEVICE_ID:-}}"
  team="${team:-${IOS_DEVELOPMENT_TEAM:-}}"
fi

if [[ -z "$device" || -z "$team" ]]; then
  usage >&2
  exit 2
fi

# Install dependencies when missing, or when package-lock.json changed since the last install.
if [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  printf 'Dependencies changed. Running npm ci...\n'
  npm ci
fi

if ! grep -q 'func handle(openURL:' node_modules/@capacitor/ios/Sources/Capacitor/CAPSceneDelegateProxy.swift 2>/dev/null; then
  printf 'The installed @capacitor/ios package is not Capacitor 9.2. Run npm ci, then try again.\n' >&2
  exit 1
fi

device="$(xcrun devicectl list devices --json-output - | python3 -c '
import json
import sys

requested = sys.argv[1]
devices = json.load(sys.stdin).get("result", {}).get("devices", [])
for entry in devices:
    hardware = entry.get("hardwareProperties", {})
    name = entry.get("deviceProperties", {}).get("name")
    if requested in (entry.get("identifier"), hardware.get("udid"), name) and hardware.get("reality") == "physical":
        print(hardware.get("udid") or requested)
        break
else:
    print(requested)
' "$device")"

derived_data="${IOS_DERIVED_DATA_PATH:-/tmp/food-inventory-ios-signed}"
source_packages="/tmp/food-inventory-ios-spm"

# Capacitor 9 builds from local node_modules. Drop stale package caches from older remote packages.
rm -rf "$source_packages" "$derived_data/SourcePackages"

npm run ios:sync

xcodebuild \
  -project ios/App/App.xcodeproj \
  -scheme App \
  -destination 'generic/platform=iOS' \
  -derivedDataPath "$derived_data" \
  -clonedSourcePackagesDirPath "$source_packages" \
  "DEVELOPMENT_TEAM=$team" \
  -allowProvisioningUpdates \
  -quiet build

app="$derived_data/Build/Products/Debug-iphoneos/App.app"
install_app() {
  xcrun devicectl device install app --device "$device" --timeout 30 "$app"
}

if ! install_app; then
  printf 'Install failed. Retrying once...\n' >&2
  install_app
fi
