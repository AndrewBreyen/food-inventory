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
    loader: { '.svg': 'dataurl' },
    stdin: { contents: "export { App } from './src/App.jsx';\nexport { ScannerModeDialog } from './src/components/ScannerModeDialog.jsx';\nexport { ExpirationSummary } from './src/components/inventory/ExpirationSummary.jsx';\nexport { ScanPage } from './src/pages/ScanPage.jsx';\nexport { ItemListPage } from './src/pages/ItemListPage.jsx';\nexport { ProductDialog } from './src/components/inventory/ProductDialog.jsx';\nexport { ProfilePage } from './src/pages/ProfilePage.jsx';\nexport { WastePage } from './src/pages/WastePage.jsx';", resolveDir: process.cwd(), loader: 'js' },
    bundle: true, format: 'esm', platform: 'node', outfile, jsx: 'automatic', logLevel: 'silent',
    external: ['react', 'react-dom', 'react/jsx-runtime'],
    plugins: [stubPlugin],
  });
  const loaded = await import(pathToFileURL(outfile).href);
  appModule = { App: loaded.App, ScannerModeDialog: loaded.ScannerModeDialog, ExpirationSummary: loaded.ExpirationSummary, ScanPage: loaded.ScanPage, ItemListPage: loaded.ItemListPage, ProductDialog: loaded.ProductDialog, ProfilePage: loaded.ProfilePage, WastePage: loaded.WastePage };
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
  for (const label of ['Dashboard', 'Scan', 'Item list', 'Waste', 'Profile']) assert.match(html, new RegExp(`>${label}<`));
  assert.match(html, /Loading your inventory…/);
  assert.match(html, /INVENTORY saved|Inventory saved/);
  assert.match(html, />A</);
  assert.match(html, /class="brand-mark"[^>]*><img src="data:image\/svg\+xml/);
  assert.equal((html.match(/class="brand-mark"/g) || []).length, 2);
});

test('the path picks the page and the wrong path is fixed in place', async () => {
  const items = await render('/items');
  assert.match(items.html, /<h1>Item list<\/h1>/);

  const waste = await render('/waste');
  assert.match(waste.html, /<h1>Waste<\/h1>/);

  const wrong = await render('/not-a-page');
  assert.match(wrong.html, /<h1>Dashboard<\/h1>/);
});

test('each page shows its own kitchen art beside the heading', async () => {
  const expected = {
    '/': ['🥬', '🥫', '🍋'],
    '/scan': ['🏷️', '📷', '🛒'],
    '/items': ['🥕', '🧺', '🥛'],
    '/waste': ['🗑️', '♻️', '📉'],
    '/profile': ['🎨', '👤', '🔒'],
  };
  for (const [path, icons] of Object.entries(expected)) {
    const { html } = await render(path, { signedInEmail: 'sam@example.com', onSignOut() {} });
    assert.match(html, /class="welcome-art" aria-hidden="true"/);
    for (const icon of icons) assert.ok(html.includes(icon), `${path} is missing ${icon}`);
  }
});

test('the profile page shows the signed-in email', async () => {
  const { html } = await render('/profile', { signedInEmail: 'sam@example.com', onSignOut() {} });
  assert.match(html, /<h1>Profile<\/h1>/);
  assert.match(html, /sam@example\.com/);
  assert.match(html, /Account details/);
  assert.match(html, />S</);
});

test('the profile page offers light, dark, and system themes', async () => {
  const { html } = await render('/profile', { signedInEmail: 'sam@example.com', onSignOut() {} });
  assert.match(html, /id="profile-appearance-heading">Theme</);
  for (const label of ['Light', 'Dark', 'System']) assert.match(html, new RegExp(`<strong>${label}</strong>`));
  assert.match(html, /aria-pressed="true"[^>]*><span[^>]*>[^<]*<\/span><strong>System<\/strong>/);
});

test('the profile page marks the saved theme as selected', async () => {
  stubBrowser('/');
  const { ProfilePage } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const html = renderToStaticMarkup(createElement(ProfilePage, {
    email: 'sam@example.com', cloudAccount: true, onSignOut() {}, themePreference: 'dark', onThemeChange() {},
  }));
  assert.match(html, /aria-pressed="true"[^>]*><span[^>]*>[^<]*<\/span><strong>Dark<\/strong>/);
  assert.equal((html.match(/aria-pressed="true"/g) || []).length, 1);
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
      { id: '3', name: 'Greek Yogurt', quantity: 2, location: 'Fridge', lots: [
        { expirationDate: date(1), quantity: 1, location: 'Fridge' },
        { expirationDate: date(3), quantity: 1, location: 'Fridge' },
      ] },
    ],
    onEdit() {},
  }));
  assert.match(html, /Old Milk/);
  assert.match(html, /Fresh Eggs/);
  assert.match(html, /Greek Yogurt/);
  const format = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
  assert.ok(html.includes(format.format(new Date(`${date(1)}T00:00:00Z`))));
  assert.ok(html.includes(format.format(new Date(`${date(3)}T00:00:00Z`))));
  assert.doesNotMatch(html, /Use one/);
  assert.doesNotMatch(html, />−1</);
});

test('the item list shows every expiration date for a food', async () => {
  stubBrowser('/');
  const { ItemListPage } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const product = {
    id: 'yogurt', barcode: '0021000000013', name: 'Greek Yogurt', brand: 'Chobani',
    category: 'Dairy', unit: 'cup', location: 'Fridge', quantity: 2, expirationDate: '2026-12-24',
    lots: [
      { expirationDate: '2026-12-24', quantity: 1, location: 'Fridge' },
      { expirationDate: '2027-01-05', quantity: 1, location: 'Fridge' },
    ],
  };
  const html = renderToStaticMarkup(createElement(ItemListPage, {
    data: { products: [product], pendingScans: [], inventoryReset: null },
    list: { rows: [product], hasFilters: false },
    filters: {
      query: '', setQuery() {}, category: 'All foods', setCategory() {}, categories: ['Dairy'],
      locationFilter: '', setLocationFilter() {}, locationOptions: ['Fridge'],
      sortOrder: 'name', setSortOrder() {}, clear() {},
    },
    actions: { clearingPendingScans: false, clearPendingScans() {}, openDialog() {}, changeStock() {}, setStock() {}, moveProduct() {} },
    format: {
      stockSummary: () => '', foodEmoji: () => '🥛', daysUntilExpiration: () => 1,
      expirationDateFormat: { format: date => date.toISOString().slice(0, 10) },
    },
  }));
  assert.match(html, /2026-12-24/);
  assert.match(html, /2027-01-05/);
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
  for (const label of ['Fridge', 'Freezer', 'Cabinets', '− Remove', 'Audit', 'Waste']) {
    assert.match(html, new RegExp(`>${label}<`));
  }
  assert.doesNotMatch(html, /Expiration/);
  assert.match(html, /aria-pressed="true"[^>]*>Freezer</);
  assert.match(html, /aria-pressed="false"[^>]*>− Remove</);
  assert.match(html, />＋ ADD TO</);
  assert.match(html, /class="scan-toggles mode-toggles"/);
  assert.match(html, /Ask for expiration date/);
  assert.match(html, /Ask for details for unknown items/);
  assert.match(html, /class="scan-toggle-track"/);
  const removeHtml = renderToStaticMarkup(createElement(ScannerModeDialog, {
    action: 'remove', destination: 'Freezer', locations: ['Fridge', 'Freezer', 'Cabinets'],
    busy: false, onChoose() {}, onClose() {},
  }));
  assert.doesNotMatch(removeHtml, /Ask for expiration date/);
  assert.doesNotMatch(removeHtml, /Ask for details for unknown items/);
});

test('Quick scan uses scanner wording that works with any scanner', async () => {
  stubBrowser('/');
  const { ScanPage } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const props = scanner => ({
    scanner: {
      cloudAuth: true, saving: false, settings: { mode: 'add' }, label: 'Add to Fridge', action: 'add',
      busy: false, chooseMode() {}, auditing: false, disabled: false,
      scanLabel: 'Add', rememberedLocation: '', ...scanner,
    },
    form: { open: false, setOpen() {}, inputRef: { current: null }, barcode: '', setBarcode() {}, submit() {}, submitDisabled: false },
    locations: { list: ['Fridge', 'Freezer', 'Cabinets'], destination: 'Fridge', openDialog() {} },
    audit: { feedError: '', scans: [], misses: [], dateFormat: { format: () => '' }, shortDate: () => '' },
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

test('Add mode shows the remembered expiration switch and opens a date form per scan', async () => {
  stubBrowser('/');
  const { ScanPage } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const html = renderToStaticMarkup(createElement(ScanPage, {
    scanner: {
      cloudAuth: true, saving: false, settings: { mode: 'add' }, label: 'Add to Fridge', action: 'add',
      busy: false, chooseMode() {}, auditing: false, disabled: false,
      scanLabel: 'Add', rememberedLocation: 'Fridge', askExpiration: true, setAskExpiration() {},
      askDetails: true, setAskDetails() {},
    },
    form: { open: false, setOpen() {}, inputRef: { current: null }, barcode: '', setBarcode() {}, submit() {}, submitDisabled: false },
    locations: { list: ['Fridge', 'Freezer', 'Cabinets'], destination: 'Fridge', openDialog() {} },
    audit: { feedError: '', scans: [], misses: [], dateFormat: { format: () => '' }, shortDate: () => 'Jan 1' },
  }));
  assert.match(html, /Ask for expiration date/);
  assert.match(html, /Ask for details for unknown items/);
  assert.match(html, /class="scan-toggle-track"/);
  assert.match(html, /checked=""/);
  assert.match(html, /Each scan opens its expiration date form\./);
  assert.doesNotMatch(html, /Unknown items go to the pending queue/);
  assert.doesNotMatch(html, /Expiration dates/);
  assert.doesNotMatch(html, /No expiration scans waiting/);
  assert.doesNotMatch(html, /Expiration mode/);
});

test('Add mode with the details switch off says unknown items go to the pending queue', async () => {
  stubBrowser('/');
  const { ScanPage } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const html = renderToStaticMarkup(createElement(ScanPage, {
    scanner: {
      cloudAuth: true, saving: false, settings: { mode: 'add' }, label: 'Add to Fridge', action: 'add',
      busy: false, chooseMode() {}, auditing: false, disabled: false,
      scanLabel: 'Add', rememberedLocation: 'Fridge', askExpiration: false, setAskExpiration() {},
      askDetails: false, setAskDetails() {},
    },
    form: { open: false, setOpen() {}, inputRef: { current: null }, barcode: '', setBarcode() {}, submit() {}, submitDisabled: false },
    locations: { list: ['Fridge', 'Freezer', 'Cabinets'], destination: 'Fridge', openDialog() {} },
    audit: { feedError: '', scans: [], misses: [], dateFormat: { format: () => '' }, shortDate: () => '' },
  }));
  assert.match(html, /Ask for details for unknown items/);
  assert.match(html, /Unknown items go to the pending queue\./);
});

test('an existing food asks for a new expiration date and shows its current dates', async () => {
  stubBrowser('/');
  const { ProductDialog } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const html = renderToStaticMarkup(createElement(ProductDialog, {
    existingProduct: {
      id: 'FAKE123', barcode: 'FAKE123', name: 'Test', brand: '', category: 'Other', unit: 'item',
      location: 'Fridge', quantity: 2, stockByLocation: { Fridge: 2 },
      expirationDate: '2027-01-02', lots: [{ expirationDate: '2027-01-02', quantity: 1, location: 'Fridge' }],
    },
    expirationRequest: { id: 'r1', barcode: 'FAKE123', afterAdd: true, quantity: 1, location: 'Fridge' },
    onClose() {}, onSave() {}, onSkipExpiration() {},
  }));
  assert.match(html, /<h2 id="product-heading">Add expiration date<\/h2>/);
  assert.match(html, /Add a date for 1 new item in Fridge\./);
  assert.match(html, /Current dates: Jan 2, 2027/);
  assert.match(html, /placeholder="MM\/DD\/YY"/);
  assert.match(html, /value=""/);
  assert.match(html, />Save date</);
  assert.doesNotMatch(html, /Edit food/);
  assert.doesNotMatch(html, /Food name/);
});

test('an existing food lists each expiration date with a remove button', async () => {
  stubBrowser('/');
  const { ProductDialog } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const html = renderToStaticMarkup(createElement(ProductDialog, {
    existingProduct: {
      id: 'FAKE123', barcode: 'FAKE123', name: 'Test', brand: '', category: 'Other', unit: 'item',
      location: 'Fridge', quantity: 2, stockByLocation: { Fridge: 2 },
      expirationDate: '2027-01-10', lots: [
        { expirationDate: '2027-01-10', quantity: 1, location: 'Fridge' },
        { expirationDate: '2027-04-01', quantity: 1, location: 'Fridge' },
      ],
    },
    onClose() {}, onSave() {},
  }));
  assert.match(html, /<h2 id="product-heading">Edit food<\/h2>/);
  assert.match(html, /Expiration dates/);
  assert.match(html, /1 item · Fridge/);
  assert.match(html, /value="01\/10\/27"/);
  assert.match(html, /value="04\/01\/27"/);
  assert.match(html, /Remove<\/button>/);
  assert.match(html, />Save changes</);
});

test('the Waste page shows totals, reasons, foods, and recent records', async () => {
  stubBrowser('/waste');
  const { WastePage } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const summary = {
    total: 3, last30: 2, productCount: 2,
    topReason: { name: 'Expired', count: 2, percent: 67 },
    topCategory: { name: 'Dairy', count: 2, percent: 67 },
    reasons: [{ name: 'Expired', count: 2, percent: 67 }, { name: 'Other', count: 1, percent: 33 }],
    categories: [{ name: 'Dairy', count: 2, percent: 67 }, { name: 'Produce', count: 1, percent: 33 }],
    locations: [{ name: 'Fridge', count: 3, percent: 100 }],
    products: [{ id: 'milk', name: 'Milk', category: 'Dairy', unit: 'carton', count: 2 }],
    recent: [{ id: 'w1', productName: 'Milk', quantity: 1, unit: 'carton', reasonLabel: 'Expired', location: 'Fridge', note: 'old', at: '2026-12-18T10:00:00.000Z' }],
  };
  const render = props => renderToStaticMarkup(createElement(WastePage, props));
  const html = render({ summary, loading: false, error: '', onRetry() {} });
  assert.match(html, /WASTED ITEMS/);
  assert.match(html, /3<\/strong><small>2 in the last 30 days/);
  assert.match(html, /By reason/);
  assert.match(html, /By category/);
  assert.match(html, /By location/);
  assert.match(html, /Milk/);
  assert.match(html, /2 cartons/);
  assert.match(html, /old/);
  assert.match(html, /Expired/);

  assert.match(render({ summary: null, loading: true, error: '', onRetry() {} }), /Loading waste history/);
  assert.match(render({ summary: null, loading: false, error: 'Offline', onRetry() {} }), /Offline/);
  assert.match(render({ summary: { total: 0, last30: 0, productCount: 0, reasons: [], categories: [], locations: [], products: [], recent: [] }, loading: false, error: '', onRetry() {} }), /No wasted food yet/);
  assert.match(render({ summary, loading: false, error: 'Could not refresh', onRetry() {} }), /Could not refresh/);
});

test('the app source still exports App', async () => {
  const source = await readFile('src/App.jsx', 'utf8');
  assert.match(source, /export function App/);
});

test('the native apps keep sign-in tokens on the device; the website keeps them per tab', async () => {
  const outfile = join(dir, 'sign-in-gate.mjs');
  await build({
    loader: { '.svg': 'dataurl' },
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
