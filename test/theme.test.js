import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyTheme, darkThemeColor, lightThemeColor, normalizeThemePreference, readThemePreference,
  resolveTheme, systemPrefersDark, themeOptions, themePreferenceKey, writeThemePreference,
} from '../src/app/theme.js';

test('theme preferences accept light, dark, and system only', () => {
  assert.deepEqual(themeOptions.map(option => option.id), ['light', 'dark', 'system']);
  for (const value of ['light', 'dark', 'system']) assert.equal(normalizeThemePreference(value), value);
  for (const value of [undefined, null, '', 'sepia', 'DARK']) assert.equal(normalizeThemePreference(value), 'system');
});

test('the saved theme is read and normalized safely', () => {
  const storage = value => ({ getItem: key => key === themePreferenceKey ? value : null });
  assert.equal(readThemePreference(storage('dark')), 'dark');
  assert.equal(readThemePreference(storage('light')), 'light');
  assert.equal(readThemePreference(storage('unknown')), 'system');
  assert.equal(readThemePreference(storage(null)), 'system');
  assert.equal(readThemePreference(undefined), 'system');
  assert.equal(readThemePreference({ getItem() { throw new Error('blocked'); } }), 'system');
});

test('a blocked localStorage getter cannot stop theme startup or saving', () => {
  const previousWindow = globalThis.window;
  const blockedWindow = {};
  Object.defineProperty(blockedWindow, 'localStorage', { get() { throw new Error('blocked'); } });
  globalThis.window = blockedWindow;
  try {
    assert.equal(readThemePreference(), 'system');
    assert.equal(writeThemePreference('dark'), 'dark');
    assert.equal(writeThemePreference('sepia'), 'system');
  } finally {
    if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow;
  }
});

test('the theme choice is saved and normalized safely', () => {
  const saved = [];
  const storage = { setItem: (key, value) => saved.push([key, value]) };
  assert.equal(writeThemePreference('dark', storage), 'dark');
  assert.equal(writeThemePreference('sepia', storage), 'system');
  assert.deepEqual(saved, [[themePreferenceKey, 'dark'], [themePreferenceKey, 'system']]);
  assert.equal(writeThemePreference('light'), 'light');
  assert.equal(writeThemePreference('dark', { setItem() { throw new Error('blocked'); } }), 'dark');
});

test('the resolved theme follows the choice and the device setting', () => {
  assert.equal(resolveTheme('dark', false), 'dark');
  assert.equal(resolveTheme('light', true), 'light');
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('system', false), 'light');
  assert.equal(resolveTheme('unknown', true), 'dark');
  assert.equal(systemPrefersDark(() => ({ matches: true })), true);
  assert.equal(systemPrefersDark(() => ({ matches: false })), false);
  assert.equal(systemPrefersDark(undefined), false);
  assert.equal(systemPrefersDark(() => { throw new Error('unsupported'); }), false);
});

test('applying a theme updates the root element and the browser theme color', () => {
  const root = { dataset: {}, style: {} };
  const meta = { attrs: {}, setAttribute(key, value) { this.attrs[key] = value; } };
  assert.equal(applyTheme('dark', { root, meta, matchMedia: () => ({ matches: false }) }), 'dark');
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(root.style.colorScheme, 'dark');
  assert.equal(meta.attrs.content, darkThemeColor);

  assert.equal(applyTheme('system', { root, meta, matchMedia: () => ({ matches: true }) }), 'dark');
  assert.equal(root.dataset.theme, 'dark');

  assert.equal(applyTheme('system', { root, meta, matchMedia: () => ({ matches: false }) }), 'light');
  assert.equal(root.dataset.theme, 'light');
  assert.equal(root.style.colorScheme, 'light');
  assert.equal(meta.attrs.content, lightThemeColor);

  assert.equal(applyTheme('light', { root, meta: null, matchMedia: () => ({ matches: true }) }), 'light');
  assert.equal(applyTheme('dark', { root: null, meta, matchMedia: () => ({ matches: false }) }), 'dark');
  assert.equal(meta.attrs.content, darkThemeColor);
  assert.equal(applyTheme('dark', { root: null, meta: null }), 'dark');
});

test('applying a theme uses the browser globals when no options are passed', () => {
  const root = { dataset: {}, style: {} };
  const meta = { attrs: {}, setAttribute(key, value) { this.attrs[key] = value; } };
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  globalThis.window = { matchMedia: () => ({ matches: true }) };
  globalThis.document = { documentElement: root, querySelector: () => meta };
  try {
    assert.equal(applyTheme('system'), 'dark');
    assert.equal(root.dataset.theme, 'dark');
    assert.equal(meta.attrs.content, darkThemeColor);
  } finally {
    if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow;
    if (previousDocument === undefined) delete globalThis.document; else globalThis.document = previousDocument;
  }
});
