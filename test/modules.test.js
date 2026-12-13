import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const root = new URL('..', import.meta.url).pathname;

function modulesIn(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : modulesIn(path);
    return entry.name.endsWith('.js') ? [path] : [];
  });
}

test('every src module loads and exports something', async () => {
  const files = modulesIn(join(root, 'src')).sort();
  assert.ok(files.length >= 8, `expected several modules, found ${files.length}`);
  for (const file of files) {
    const loaded = await import(pathToFileURL(file).href);
    assert.ok(Object.keys(loaded).length > 0, `${relative(root, file)} exports nothing`);
  }
});
