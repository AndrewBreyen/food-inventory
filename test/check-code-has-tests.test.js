import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeWithoutTests } from '../scripts/check-code-has-tests.mjs';

test('a code change needs a test change with it', () => {
  assert.deepEqual(codeWithoutTests(['src/app/undo.js']), ['src/app/undo.js']);
  assert.deepEqual(codeWithoutTests(['src/App.jsx', 'server/routes/stock.mjs']), ['src/App.jsx', 'server/routes/stock.mjs']);
  assert.deepEqual(codeWithoutTests(['scripts/check-code-has-tests.mjs']), ['scripts/check-code-has-tests.mjs']);
});

test('a test change covers the code change', () => {
  assert.deepEqual(codeWithoutTests(['src/App.jsx', 'test/app.test.js']), []);
  assert.deepEqual(codeWithoutTests(['server/routes/scans.mjs', 'test/aws-scans.test.js', 'README.md']), []);
});

test('docs, CSS, and config need no test', () => {
  assert.deepEqual(codeWithoutTests(['README.md', 'src/styles.css', 'docs/deploy.md', '.github/workflows/checks.yml']), []);
  assert.deepEqual(codeWithoutTests([]), []);
});
