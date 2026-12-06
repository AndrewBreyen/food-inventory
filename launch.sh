#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

usage() {
  printf 'Usage: %s [local|aws]\n' "$0"
  printf '  local  Start the app with data/inventory.json (default)\n'
  printf '  aws    Start the app against the shared AWS inventory\n'
}

if [[ $# -gt 1 ]]; then
  usage >&2
  exit 2
fi

case "${1:-local}" in
  local|--local)
    exec npm run dev
    ;;
  aws|--aws)
    exec npm run dev:aws
    ;;
  -h|--help)
    usage
    ;;
  *)
    usage >&2
    exit 2
    ;;
esac
