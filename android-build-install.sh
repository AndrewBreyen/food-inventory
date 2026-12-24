#!/usr/bin/env bash
set -euo pipefail

usage() {
  printf 'Usage: %s [DEVICE_SERIAL_OR_IP:PORT]\n' "$0"
  printf 'Set ANDROID_DEVICE_ID or ANDROID_DEVICE_ADDRESS in .env.android.local or in your environment.\n'
  printf 'Turn on Wireless debugging on the phone. Pair once with Android Studio or adb pair.\n'
}

if [[ "${1:-}" == "--help" && $# -eq 1 ]]; then
  usage
  exit 0
fi
if [[ $# -gt 1 ]]; then
  usage >&2
  exit 2
fi
case "${1:-}" in
  -*) usage >&2; exit 2 ;;
esac

cd "$(dirname "$0")"

device="${1:-${ANDROID_DEVICE_ID:-}}"
address="${ANDROID_DEVICE_ADDRESS:-}"
if [[ -f .env.android.local ]]; then
  source ./.env.android.local
  device="${device:-${ANDROID_DEVICE_ID:-}}"
  address="${address:-${ANDROID_DEVICE_ADDRESS:-}}"
fi
remember=""
if [[ "$device" =~ ^[^:[:space:]]+:[0-9]+$ ]]; then
  address="$device"
  device=""
fi
if [[ -z "$device" && -z "$address" ]]; then
  remember=yes
fi

find_adb() {
  if command -v adb >/dev/null 2>&1; then
    command -v adb
    return 0
  fi
  local dir
  for dir in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" "$HOME/Library/Android/sdk" "$HOME/Android/Sdk"; do
    if [[ -n "$dir" && -x "$dir/platform-tools/adb" ]]; then
      printf '%s\n' "$dir/platform-tools/adb"
      return 0
    fi
  done
  return 1
}

ADB="$(find_adb || true)"
if [[ -z "$ADB" ]]; then
  printf 'adb not found. Install Android SDK platform tools or set ANDROID_HOME.\n' >&2
  exit 1
fi

# Install dependencies when missing, or when package-lock.json changed since the last install.
if [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  printf 'Dependencies changed. Running npm ci...\n'
  npm ci
fi

npm run android:build
apk="android/app/build/outputs/apk/debug/app-debug.apk"
if [[ ! -f "$apk" ]]; then
  printf 'The Android build did not make %s.\n' "$apk" >&2
  exit 1
fi

line_count() {
  if [[ -z "$1" ]]; then
    printf '0\n'
  else
    printf '%s\n' "$1" | wc -l | tr -d ' '
  fi
}

online_devices() {
  "$ADB" devices | tr -d '\r' | awk 'NR > 1 && NF >= 2 && $2 == "device" { print $1 }'
}

device_state() {
  "$ADB" devices | tr -d '\r' | awk -v serial="$1" 'NR > 1 && $1 == serial { print $2; exit }'
}

hardware_serial() {
  local value
  value="$("$ADB" -s "$1" shell getprop ro.serialno 2>/dev/null | tr -d '\r\n' || true)"
  printf '%s\n' "$value"
}

refresh_mdns() {
  local raw
  raw="$("$ADB" mdns services 2>/dev/null | tr -d '\r' || true)"
  connect_services="$(printf '%s\n' "$raw" | awk '$2 ~ /^_adb-tls-connect\._tcp/ { print $1 "\t" $3 }')"
  pairing_services="$(printf '%s\n' "$raw" | awk '$2 ~ /^_adb-tls-pairing\._tcp/ { print $1 }')"
}

instance_serial() {
  local instance="$1" rest
  if [[ "$instance" != adb-* ]]; then
    printf '%s\n' "$instance"
    return 0
  fi
  rest="${instance#adb-}"
  if [[ "$rest" == *-* ]]; then
    rest="${rest%-*}"
  fi
  printf '%s\n' "$rest"
}

stable_serial() {
  local serial="$1" hw instance endpoint
  hw="$(hardware_serial "$serial")"
  if [[ -n "$hw" ]]; then
    printf '%s\n' "$hw"
    return 0
  fi
  if [[ "$serial" == *:* ]]; then
    refresh_mdns
    while IFS=$'\t' read -r instance endpoint; do
      if [[ -n "$instance" && "$endpoint" == "$serial" ]]; then
        instance_serial "$instance"
        return 0
      fi
    done <<< "$connect_services"
    printf '\n'
    return 0
  fi
  printf '%s\n' "$serial"
}

available_phone_states() {
  "$ADB" devices | tr -d '\r' | awk 'NR > 1 && NF >= 2 && $2 != "device" { print "  " $1 " (" $2 ")" }'
}

print_connect_help() {
  local states
  printf 'Check that:\n' >&2
  printf '  - Wireless debugging is on for the phone.\n' >&2
  printf '  - The phone and this computer use the same Wi-Fi network.\n' >&2
  printf '  - This computer is paired with the phone. Pair once from Android Studio or with adb pair.\n' >&2
  printf '  - The phone is unlocked and you approved the debugging request.\n' >&2
  printf 'If mDNS discovery is blocked, pass the phone IP:PORT or set ANDROID_DEVICE_ADDRESS.\n' >&2
  states="$(available_phone_states || true)"
  if [[ -n "$states" ]]; then
    printf 'Phones that are not ready:\n%s\n' "$states" >&2
  fi
}

remember_device() {
  local serial="$1"
  if [[ "$remember" != "yes" || -z "$serial" || "$serial" == "unknown" ]]; then
    return 0
  fi
  if [[ ! "$serial" =~ ^[A-Za-z0-9._:-]+$ ]]; then
    return 0
  fi
  if [[ -f .env.android.local ]] && grep -qE '^[[:space:]]*(export[[:space:]]+)?(ANDROID_DEVICE_ID|ANDROID_DEVICE_ADDRESS)=' .env.android.local; then
    return 0
  fi
  if [[ -s .env.android.local ]] && [[ -n "$(tail -c 1 .env.android.local 2>/dev/null || true)" ]]; then
    printf '\n' >> .env.android.local
  fi
  printf 'ANDROID_DEVICE_ID=%s\n' "$serial" >> .env.android.local
  printf 'Remembered %s in .env.android.local.\n' "$serial"
}

LAST_CONNECT_ERROR=""
connect_endpoint() {
  local endpoint="$1" state="" output="" waited=0
  local limit="${ANDROID_CONNECT_WAIT_SECONDS:-10}"
  state="$(device_state "$endpoint")"
  if [[ "$state" == "device" ]]; then
    return 0
  fi
  output="$("$ADB" connect "$endpoint" 2>&1 || true)"
  state="$(device_state "$endpoint")"
  if [[ "$state" == "device" ]]; then
    return 0
  fi
  while [[ "$waited" -lt "$limit" ]]; do
    sleep 1
    waited=$((waited + 1))
    state="$(device_state "$endpoint")"
    if [[ "$state" == "device" ]]; then
      return 0
    fi
  done
  LAST_CONNECT_ERROR="$output"
  return 1
}

SELECTED=""
connect_services=""
pairing_services=""
select_device() {
  local online count serial hw matched first_line instance endpoint selected_serial
  SELECTED=""
  if [[ -n "$address" ]]; then
    if connect_endpoint "$address"; then
      SELECTED="$address"
      return 0
    fi
    printf 'Could not connect to %s.\n' "$address" >&2
    if [[ -n "$LAST_CONNECT_ERROR" ]]; then
      printf '%s\n' "$LAST_CONNECT_ERROR" >&2
    fi
    print_connect_help
    return 1
  fi

  online="$(online_devices)"
  count="$(line_count "$online")"

  if [[ -n "$device" ]]; then
    if printf '%s\n' "$online" | grep -Fxq "$device"; then
      SELECTED="$device"
      return 0
    fi
    while IFS= read -r serial; do
      [[ -z "$serial" ]] && continue
      hw="$(hardware_serial "$serial")"
      if [[ -n "$hw" && "$hw" == "$device" ]]; then
        SELECTED="$serial"
        return 0
      fi
    done <<< "$online"

    refresh_mdns
    matched="$(printf '%s\n' "$connect_services" | awk -F '\t' -v target="$device" '$1 == target || index($1, "adb-" target "-") == 1 { print $1 "\t" $2 }')"
    if [[ -n "$matched" ]]; then
      first_line="$(printf '%s\n' "$matched" | awk 'NR == 1')"
      IFS=$'\t' read -r instance endpoint <<< "$first_line"
      if connect_endpoint "$endpoint"; then
        SELECTED="$endpoint"
        return 0
      fi
      printf 'Could not connect to %s for %s.\n' "$endpoint" "$device" >&2
      if [[ -n "$LAST_CONNECT_ERROR" ]]; then
        printf '%s\n' "$LAST_CONNECT_ERROR" >&2
      fi
      print_connect_help
      return 1
    fi
    printf 'Phone %s was not found.\n' "$device" >&2
    print_connect_help
    return 1
  fi

  if [[ "$count" -eq 1 ]]; then
    SELECTED="$online"
    selected_serial="$(stable_serial "$SELECTED")"
    remember_device "$selected_serial"
    return 0
  fi
  if [[ "$count" -gt 1 ]]; then
    printf 'More than one Android phone is connected. Set ANDROID_DEVICE_ID in .env.android.local to one of these serials:\n' >&2
    while IFS= read -r serial; do
      [[ -z "$serial" ]] && continue
      hw="$(hardware_serial "$serial")"
      if [[ -n "$hw" && "$hw" != "$serial" ]]; then
        printf '  %s (%s)\n' "$hw" "$serial" >&2
      else
        printf '  %s\n' "$serial" >&2
      fi
    done <<< "$online"
    return 1
  fi

  refresh_mdns
  count="$(line_count "$connect_services")"
  if [[ "$count" -eq 1 ]]; then
    first_line="$connect_services"
    IFS=$'\t' read -r instance endpoint <<< "$first_line"
    if connect_endpoint "$endpoint"; then
      SELECTED="$endpoint"
      hw="$(hardware_serial "$endpoint")"
      if [[ -z "$hw" ]]; then
        hw="$(instance_serial "$instance")"
      fi
      remember_device "$hw"
      return 0
    fi
    printf 'Could not connect to %s.\n' "$endpoint" >&2
    if [[ -n "$LAST_CONNECT_ERROR" ]]; then
      printf '%s\n' "$LAST_CONNECT_ERROR" >&2
    fi
    print_connect_help
    return 1
  fi
  if [[ "$count" -gt 1 ]]; then
    printf 'More than one phone has Wireless debugging on. Set ANDROID_DEVICE_ID in .env.android.local to one of these serials:\n' >&2
    while IFS=$'\t' read -r instance endpoint; do
      [[ -z "$instance" ]] && continue
      hw="$(instance_serial "$instance")"
      printf '  %s (%s)\n' "$hw" "$endpoint" >&2
    done <<< "$connect_services"
    return 1
  fi

  printf 'No Android phone was found.\n' >&2
  if [[ -n "$pairing_services" ]]; then
    printf 'A phone is showing a pairing code. Pair once from Android Studio or run adb pair with the IP:PORT and code shown on the phone, then run this script again.\n' >&2
  fi
  print_connect_help
  return 1
}

if ! select_device; then
  exit 1
fi

install_apk() {
  "$ADB" -s "$SELECTED" install -r "$apk"
}

if ! install_apk; then
  printf 'Install failed. Reconnecting and retrying once...\n' >&2
  if ! select_device; then
    exit 1
  fi
  install_apk
fi
printf 'Installed on %s.\n' "$SELECTED"
