export const themePreferenceKey = 'pantry-theme';
export const lightThemeColor = '#f6f7f3';
export const darkThemeColor = '#0f1410';

export const themeOptions = [
  { id: 'light', label: 'Light', description: 'Bright background and dark text.', icon: '☀' },
  { id: 'dark', label: 'Dark', description: 'Dim background and light text.', icon: '☾' },
  { id: 'system', label: 'System', description: 'Match your device setting.', icon: '◐' },
];

const themePreferences = new Set(themeOptions.map(option => option.id));

export function normalizeThemePreference(value) {
  return themePreferences.has(value) ? value : 'system';
}

export function readThemePreference(storage) {
  try {
    const store = storage === undefined ? globalThis.window?.localStorage : storage;
    return normalizeThemePreference(store?.getItem(themePreferenceKey));
  } catch {
    return 'system';
  }
}

export function writeThemePreference(preference, storage) {
  const next = normalizeThemePreference(preference);
  try {
    const store = storage === undefined ? globalThis.window?.localStorage : storage;
    store?.setItem(themePreferenceKey, next);
  } catch {
    /* Keep the choice for this session. */
  }
  return next;
}

export function resolveTheme(preference, systemPrefersDark = false) {
  const next = normalizeThemePreference(preference);
  return next === 'dark' || (next === 'system' && systemPrefersDark) ? 'dark' : 'light';
}

export function systemPrefersDark(matchMedia = globalThis.window?.matchMedia) {
  try {
    return Boolean(matchMedia?.('(prefers-color-scheme: dark)')?.matches);
  } catch {
    return false;
  }
}

export function applyTheme(preference, {
  root = globalThis.document?.documentElement,
  meta = globalThis.document?.querySelector?.('meta[name="theme-color"]'),
  matchMedia = globalThis.window?.matchMedia,
} = {}) {
  const resolved = resolveTheme(preference, systemPrefersDark(matchMedia));
  if (root) {
    root.dataset.theme = resolved;
    root.style.colorScheme = resolved;
  }
  if (meta) meta.setAttribute('content', resolved === 'dark' ? darkThemeColor : lightThemeColor);
  return resolved;
}
