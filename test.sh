#!/usr/bin/env sh
set -eu

cd "$(dirname "$0")"

# The 100% gate covers the logic that runs without a browser: the pure rules in
# src/app, the API client, and the helpers at the top of src. The React hooks in
# src/hooks and the .jsx screens need a browser. The render test
# test/app.test.js covers the screens and the hooks through App.jsx.
node --experimental-test-coverage --test \
  --test-coverage-include='src/app/**/*.js' \
  --test-coverage-include='src/services/**/*.js' \
  --test-coverage-include='src/*.js' \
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
