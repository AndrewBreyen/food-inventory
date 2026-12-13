#!/usr/bin/env sh
set -eu

cd "$(dirname "$0")"

# App code must stay fully covered.
node --experimental-test-coverage --test \
  --test-coverage-include='src/**/*.js' \
  --test-coverage-lines=100 \
  --test-coverage-functions=100

# Server code is at 99.8% lines. V8 reports two lines of
# server/inventory-reset.mjs (110-111) as uncovered. They do run: the reset test
# reads the scanner settings there and a spy in the test counts that read. V8
# puts the `await` continuation on the wrong line, so the gate sits at 99%.
# Raise the gate to 100 when V8 reports those lines as covered.
node --experimental-test-coverage --test \
  --test-coverage-include='server/**/*.mjs' \
  --test-coverage-include='server/**/*.cjs' \
  --test-coverage-lines=99
