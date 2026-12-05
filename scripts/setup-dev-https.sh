#!/usr/bin/env bash
set -euo pipefail

if ! command -v mkcert >/dev/null 2>&1; then
  echo "Install mkcert before setting up local HTTPS." >&2
  exit 1
fi

lan_ip="$(ipconfig getifaddr en0 2>/dev/null || true)"
if [[ -z "$lan_ip" ]]; then
  lan_ip="$(ifconfig en0 2>/dev/null | awk '$1 == "inet" { print $2; exit }')"
fi
if [[ -z "$lan_ip" ]]; then
  echo "Could not find the Mac's Wi-Fi IPv4 address on en0." >&2
  exit 1
fi

mkdir -p .local-certs
mkcert \
  -cert-file .local-certs/dev-cert.pem \
  -key-file .local-certs/dev-key.pem \
  "$lan_ip" localhost 127.0.0.1 ::1

echo "HTTPS certificate created for $lan_ip. Keep .local-certs/dev-key.pem private."
echo "If needed, install and fully trust $(mkcert -CAROOT)/rootCA.pem on the iPhone."
