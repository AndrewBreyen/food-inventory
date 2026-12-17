import assert from 'node:assert/strict';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';

// App.jsx imports browser-only packages. Esbuild swaps them for these stubs so
// the file can run under plain Node.
const stubs = `
export const Amplify = { configure() {} };
export const fetchAuthSession = async () => null;
export const getCurrentUser = async () => null;
export const signIn = async () => ({ isSignedIn: false, nextStep: { signInStep: 'DONE' } });
export const signInWithRedirect = async () => {};
export const signOut = async () => {};
export const confirmSignIn = async () => ({});
export const resetPassword = async () => ({});
export const confirmResetPassword = async () => ({});
export const updatePassword = async () => ({});
export const cognitoUserPoolsTokenProvider = { setKeyValueStorage() {} };
export const defaultStorage = {};
export const sessionStorage = {};
export const Hub = { listen: () => () => {} };
export class BrowserQRCodeReader {}
`;

const stubPlugin = {
  name: 'stub-browser-packages',
  setup(context) {
    context.onResolve({ filter: /^(aws-amplify(\/.*)?|@zxing\/.*)$/ }, args => ({ path: args.path, namespace: 'stub' }));
    context.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: stubs, loader: 'js' }));
  },
};

// The bundle must sit inside the project so Node can find react in node_modules.
const dir = join(process.cwd(), 'node_modules', '.cache', 'app-render');
const outfile = join(dir, 'app.mjs');
let appModule;

async function loadApp() {
  if (appModule) return appModule;
  await mkdir(dir, { recursive: true });
  await build({
    stdin: { contents: "export { App } from './src/App.jsx';\nexport { ScannerModeDialog } from './src/components/ScannerModeDialog.jsx';\nexport { ExpirationSummary } from './src/components/inventory/ExpirationSummary.jsx';\nexport { ScanPage } from './src/pages/ScanPage.jsx';", resolveDir: process.cwd(), loader: 'js' },
    bundle: true, format: 'esm', platform: 'node', outfile, jsx: 'automatic', logLevel: 'silent',
    external: ['react', 'react-dom', 'react/jsx-runtime'],
    plugins: [stubPlugin],
  });
  const loaded = await import(pathToFileURL(outfile).href);
  appModule = { App: loaded.App, ScannerModeDialog: loaded.ScannerModeDialog, ExpirationSummary: loaded.ExpirationSummary, ScanPage: loaded.ScanPage };
  return appModule;
}

function stubBrowser(pathname) {
  globalThis.window = {
    location: { pathname },
    history: { replaceState: () => {}, pushState: () => {} },
    addEventListener() {}, removeEventListener() {}, scrollTo() {}, confirm: () => true,
    setInterval: () => 0, clearInterval() {}, setTimeout: () => 0, clearTimeout() {},
  };
  globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });
}

async function render(pathname, props = {}) {
  stubBrowser(pathname);
  const { App } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  return { html: renderToStaticMarkup(createElement(App, props)) };
}

test.after(() => rm(dir, { recursive: true, force: true }));

test('the dashboard shows the frame, the pages, and the loading cards', async () => {
  const { html } = await render('/', { signedInEmail: 'amy@example.com', onSignOut() {} });
  assert.match(html, /<h1>Dashboard<\/h1>/);
  assert.match(html, /aria-label="Main navigation"/);
  for (const label of ['Dashboard', 'Scan', 'Item list', 'Profile']) assert.match(html, new RegExp(`>${label}<`));
  assert.match(html, /Loading your inventory…/);
  assert.match(html, /INVENTORY saved|Inventory saved/);
  assert.match(html, />A</);
});

test('the path picks the page and the wrong path is fixed in place', async () => {
  const items = await render('/items');
  assert.match(items.html, /<h1>Item list<\/h1>/);

  const wrong = await render('/not-a-page');
  assert.match(wrong.html, /<h1>Dashboard<\/h1>/);
});

test('the profile page shows the signed-in email', async () => {
  const { html } = await render('/profile', { signedInEmail: 'sam@example.com', onSignOut() {} });
  assert.match(html, /<h1>Profile<\/h1>/);
  assert.match(html, /sam@example\.com/);
  assert.match(html, /Account details/);
  assert.match(html, />S</);
});

test('no dialog is open on the first render', async () => {
  const { html } = await render('/scan');
  assert.doesNotMatch(html, /role="dialog"/);
  assert.doesNotMatch(html, /class="toast"/);
});

test('the scanner mode pill is a button that opens the mode dialog on every page', async () => {
  for (const path of ['/', '/scan', '/items', '/profile']) {
    const { html } = await render(path, { signedInEmail: 'sam@example.com', onSignOut() {} });
    assert.match(html, /<button type="button" class="scan-pill" aria-haspopup="dialog" aria-label="Scanner mode: Choose a destination\. Change scanner mode\.">Choose a destination/);
  }
});

test('the expired and expiring lists do not show a use one button', async () => {
  stubBrowser('/');
  const { ExpirationSummary } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const date = offset => {
    const day = new Date();
    day.setDate(day.getDate() + offset);
    return day.toISOString().slice(0, 10);
  };
  const html = renderToStaticMarkup(createElement(ExpirationSummary, {
    products: [
      { id: '1', name: 'Old Milk', quantity: 2, location: 'Fridge', expirationDate: date(-2) },
      { id: '2', name: 'Fresh Eggs', quantity: 3, location: 'Fridge', expirationDate: date(2) },
    ],
    onEdit() {},
  }));
  assert.match(html, /Old Milk/);
  assert.match(html, /Fresh Eggs/);
  assert.doesNotMatch(html, /Use one/);
  assert.doesNotMatch(html, />−1</);
});

test('the scanner mode dialog offers every mode and marks the current destination', async () => {
  stubBrowser('/');
  const { ScannerModeDialog } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const html = renderToStaticMarkup(createElement(ScannerModeDialog, {
    action: 'add', destination: 'Freezer', locations: ['Fridge', 'Freezer', 'Cabinets'],
    busy: false, onChoose() {}, onClose() {},
  }));
  assert.match(html, /<h2 id="scanner-mode-title">Scanner mode<\/h2>/);
  for (const label of ['Fridge', 'Freezer', 'Cabinets', '− Remove', 'Audit', 'Expiration']) {
    assert.match(html, new RegExp(`>${label}<`));
  }
  assert.match(html, /aria-pressed="true"[^>]*>Freezer</);
  assert.match(html, /aria-pressed="false"[^>]*>− Remove</);
  assert.match(html, />＋ ADD TO</);
});

test('Quick scan uses scanner wording that works with any scanner', async () => {
  stubBrowser('/');
  const { ScanPage } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const props = scanner => ({
    scanner: {
      cloudAuth: true, saving: false, settings: { mode: 'add' }, label: 'Add to Fridge', action: 'add',
      busy: false, chooseMode() {}, auditing: false, settingExpiration: false, disabled: false,
      scanLabel: 'Add', rememberedLocation: '', ...scanner,
    },
    form: { open: false, setOpen() {}, inputRef: { current: null }, barcode: '', setBarcode() {}, submit() {}, submitDisabled: false },
    locations: { list: ['Fridge', 'Freezer', 'Cabinets'], destination: 'Fridge', openDialog() {}, expiration: 'Fridge', setExpiration() {} },
    audit: { feedError: '', scans: [], misses: [], dateFormat: { format: () => '' } },
    expiration: { error: '', requests: [], shortDate: () => '', open() {} },
  });
  const render = scanner => renderToStaticMarkup(createElement(ScanPage, props(scanner)));
  assert.match(render({ label: 'Choose a destination' }), /Scanner · Choose a destination/);
  assert.match(render({ settings: null }), /Checking scanner mode…/);
  assert.match(render({ saving: true }), /Setting scanner mode…/);
  assert.match(render({ saving: true }), /Wait for the scanner mode to update before scanning\./);
  for (const html of [render({}), render({ saving: true }), render({ settings: null })]) {
    assert.doesNotMatch(html, /Eyoyo/);
  }
  const useScanner = await readFile('src/hooks/useScanner.js', 'utf8');
  assert.match(useScanner, /Could not set the scanner mode\./);
  assert.doesNotMatch(useScanner, /Eyoyo/);
});

test('the app source still exports App', async () => {
  const source = await readFile('src/App.jsx', 'utf8');
  assert.match(source, /export function App/);
});

test('the native apps keep sign-in tokens on the device; the website keeps them per tab', async () => {
  const outfile = join(dir, 'sign-in-gate.mjs');
  await build({
    stdin: { contents: "export { usesNativeStorage } from './src/auth/SignInGate.jsx';", resolveDir: process.cwd(), loader: 'js' },
    bundle: true, format: 'esm', platform: 'node', outfile, jsx: 'automatic', logLevel: 'silent',
    external: ['react', 'react-dom', 'react/jsx-runtime'],
    plugins: [stubPlugin],
  });
  const { usesNativeStorage } = await import(pathToFileURL(outfile).href);
  assert.equal(usesNativeStorage('ios'), true);
  assert.equal(usesNativeStorage('android'), true);
  assert.equal(usesNativeStorage('aws'), false);
  assert.equal(usesNativeStorage('github-pages'), false);
});
