import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test('a long scanner label wraps in the top bar on a small screen', async () => {
  const css = await readFile(new URL('../src/styles.css', import.meta.url), 'utf8');
  const blocks = [...css.matchAll(/@media \(max-width: (\d+)px\)\s*\{\n([\s\S]*?)\n\}/g)]
    .map(match => ({ width: Number(match[1]), rules: match[2] }));
  const mobile = blocks.find(block => block.rules.includes('.scan-pill') && block.rules.includes('.topbar'));
  assert.ok(mobile, 'no mobile top-bar rules found');

  const topbar = mobile.rules.match(/\.topbar\s*\{([^}]*)\}/);
  assert.ok(topbar, 'the mobile top bar can grow for wrapped labels');
  assert.match(topbar[1], /height:\s*auto/);
  assert.match(topbar[1], /min-height:[^;]*58px/);

  const pill = mobile.rules.match(/\.scan-pill\s*\{([^}]*)\}/);
  assert.ok(pill, 'no mobile scanner pill rule found');
  assert.match(pill[1], /white-space:\s*normal/);
  assert.match(pill[1], /overflow-wrap:\s*anywhere/);
  assert.doesNotMatch(pill[1], /overflow:\s*hidden/);

  const narrow = blocks.find(block => block.width === 380);
  assert.ok(narrow, 'no narrow top-bar rule found');
  assert.match(narrow.rules, /\.topbar\s*\{[^}]*flex-wrap:\s*wrap/);
  const narrowPill = narrow.rules.match(/\.scan-pill\s*\{([^}]*)\}/);
  assert.match(narrowPill[1], /flex:\s*0 0 100%/);
  const detailRules = [...css.matchAll(/\.product-row-details\s*\{([^}]*)\}/g)].map(match => match[1]);
  assert.ok(detailRules.some(rules => /flex-wrap:\s*wrap/.test(rules)), 'item row details can wrap');
  const quantityRules = [...css.matchAll(/\.product-row-details \.quantity-cell\s*\{([^}]*)\}/g)].map(match => match[1]);
  assert.ok(quantityRules.some(rules => /margin-left:\s*auto/.test(rules)), 'quantity controls stay right aligned');
  assert.doesNotMatch(css, /\.mobile-brand > span:last-child\s*\{[^}]*display:\s*none/);
});
