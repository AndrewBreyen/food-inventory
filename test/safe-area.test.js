import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test('the sidebar and the mobile drawer stay clear of the iPhone safe areas', async () => {
  const css = await readFile(new URL('../src/styles.css', import.meta.url), 'utf8');
  const rules = [...css.matchAll(/\.sidebar\s*\{([^}]*)\}/g)].map(match => match[1]);
  const drawer = rules.find(rule => rule.includes('100dvh'));
  const sidebar = rules.find(rule => rule.includes('env(safe-area-inset-top') && !rule.includes('100dvh'));

  assert.ok(drawer, 'no mobile drawer rule found');
  assert.match(drawer, /padding:[^;]*env\(safe-area-inset-top/);
  assert.match(drawer, /padding:[^;]*env\(safe-area-inset-bottom/);

  assert.ok(sidebar, 'no desktop sidebar rule with safe-area padding');
  assert.match(sidebar, /padding:[^;]*env\(safe-area-inset-top/);
  assert.match(sidebar, /padding:[^;]*env\(safe-area-inset-bottom/);
});
