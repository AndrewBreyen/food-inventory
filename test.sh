#!/usr/bin/env sh
set -eu

cd "$(dirname "$0")"
node --experimental-test-coverage --test \
  --test-coverage-include='src/**/*.js' \
  --test-coverage-lines=100 \
  --test-coverage-functions=100
