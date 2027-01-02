import assert from 'node:assert/strict';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';
import { spaces } from '../src/spaces.js';
import { categoryBreakdown, inventoryTotals, locationBreakdown } from '../src/app/inventory-view.js';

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
    stdin: { contents: "export { App } from './src/App.jsx';\nexport { ScannerModeDialog } from './src/components/ScannerModeDialog.jsx';\nexport { ExpirationSummary } from './src/components/inventory/ExpirationSummary.jsx';\nexport { ScanPage } from './src/pages/ScanPage.jsx';\nexport { ItemListPage } from './src/pages/ItemListPage.jsx';\nexport { DashboardPage } from './src/pages/DashboardPage.jsx';\nexport { ProductDialog } from './src/components/inventory/ProductDialog.jsx';\nexport { ProductInfoDialog } from './src/components/inventory/ProductInfoDialog.jsx';\nexport { DeleteInventoryDialog } from './src/components/inventory/DeleteInventoryDialog.jsx';\nexport { ProfilePage } from './src/pages/ProfilePage.jsx';\nexport { WastePage } from './src/pages/WastePage.jsx';\nexport { RecipesPage, RecipeCards } from './src/pages/RecipesPage.jsx';\nexport { LinkLabelDialog } from './src/components/scanning/LinkLabelDialog.jsx';", resolveDir: process.cwd(), loader: 'js' },
    bundle: true, format: 'esm', platform: 'node', outfile, jsx: 'automatic', logLevel: 'silent',
    external: ['react', 'react-dom', 'react/jsx-runtime'],
    plugins: [stubPlugin],
  });
  const loaded = await import(pathToFileURL(outfile).href);
  appModule = {
    App: loaded.App, ScannerModeDialog: loaded.ScannerModeDialog, ExpirationSummary: loaded.ExpirationSummary,
    ScanPage: loaded.ScanPage, ItemListPage: loaded.ItemListPage, DashboardPage: loaded.DashboardPage,
    ProductDialog: loaded.ProductDialog, ProductInfoDialog: loaded.ProductInfoDialog,
    DeleteInventoryDialog: loaded.DeleteInventoryDialog, ProfilePage: loaded.ProfilePage, WastePage: loaded.WastePage,
    RecipesPage: loaded.RecipesPage, RecipeCards: loaded.RecipeCards,
    LinkLabelDialog: loaded.LinkLabelDialog,
  };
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
  assert.match(html, /class="server-status syncing"/);
  assert.match(html, />Syncing</);
  assert.match(html, />A</);
  assert.match(html, /class="brand-mark"[^>]*><img src="data:image\/svg\+xml/);
  assert.equal((html.match(/class="brand-mark"/g) || []).length, 2);
  assert.equal((html.match(/>Food Inventory</g) || []).length, 1);
  assert.equal((html.match(/>Inventory</g) || []).length, 1);
  assert.doesNotMatch(html, />food-inventory</);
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
    '/recipes': ['🍳', '🥘', '🍽️'],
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

test('expired rows show the expired lot amount and date', async () => {
  stubBrowser('/');
  const { ExpirationSummary } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const date = offset => {
    const day = new Date();
    day.setDate(day.getDate() + offset);
    return day.toISOString().slice(0, 10);
  };
  const expiredDate = date(-2);
  const freshDate = date(10);
  const html = renderToStaticMarkup(createElement(ExpirationSummary, {
    products: [{
      id: '1', name: 'Yogurt', quantity: 6, unit: 'cup', location: 'Fridge', stockByLocation: { Fridge: 6 },
      lots: [
        { expirationDate: expiredDate, quantity: 1, location: 'Fridge' },
        { expirationDate: freshDate, quantity: 5, location: 'Fridge' },
      ],
    }],
    onEdit() {},
  }));
  const format = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
  assert.match(html, /1 cup/);
  assert.doesNotMatch(html, /6 cups/);
  assert.ok(html.includes(format.format(new Date(`${expiredDate}T00:00:00Z`))));
  assert.ok(!html.includes(format.format(new Date(`${freshDate}T00:00:00Z`))));
});

test('the low badge says Low here for the location row', async () => {
  stubBrowser('/');
  const { ItemListPage } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const product = {
    id: 'milk', barcode: 'milk', name: 'Milk', brand: 'Farm', category: 'Dairy', unit: 'carton',
    location: 'Fridge', quantity: 10, stockByLocation: { Fridge: 10, Freezer: 1 },
  };
  const rows = [
    { ...product, location: 'Fridge', quantity: 10 },
    { ...product, location: 'Freezer', quantity: 1 },
  ];
  const html = renderToStaticMarkup(createElement(ItemListPage, {
    space: spaces.food,
    data: { products: [product], pendingScans: [], inventoryReset: null },
    list: { rows, hasFilters: false },
    filters: {
      query: '', setQuery() {}, category: 'All foods', setCategory() {}, categories: ['Dairy'],
      locationFilter: '', setLocationFilter() {}, locationOptions: ['Fridge', 'Freezer'],
      sortOrder: 'name', setSortOrder() {}, clear() {},
    },
    actions: { clearingPendingScans: false, clearPendingScans() {}, openDialog() {}, changeStock() {}, setStock() {}, moveProduct() {} },
    format: { stockSummary: () => '', foodEmoji: () => '🥛', daysUntilExpiration: () => 1, expirationDateFormat: { format: date => date.toISOString().slice(0, 10) } },
  }));
  const articles = html.split('<article').slice(1);
  const fridge = articles.find(article => article.includes('Fridge'));
  const freezer = articles.find(article => article.includes('Freezer'));
  assert.ok(fridge && freezer);
  assert.doesNotMatch(fridge, /LOW HERE/);
  assert.match(freezer, /LOW HERE/);
  assert.doesNotMatch(html, />LOW</);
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
  assert.match(render({}), /Link label<\/button>/);
  assert.match(render({ label: 'Choose a destination' }), /Scanner · Choose a destination/);
  assert.match(render({ settings: null }), /Checking scanner mode…/);
  assert.match(render({ saving: true }), /Setting scanner mode…/);
  assert.match(render({ saving: true }), /Wait for the scanner mode to update before scanning\./);
  for (const html of [render({}), render({ saving: true }), render({ settings: null })]) {
    assert.doesNotMatch(html, /Eyoyo/);
  }
  const paused = renderToStaticMarkup(createElement(ScanPage, {
    ...props({ auditing: true, action: 'audit' }),
    audit: { feedError: '', feedPaused: true, scans: [], misses: [], dateFormat: { format: () => '' }, shortDate: () => '' },
  }));
  assert.match(paused, /Paused after no activity/);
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

test('the link label dialog starts with the original item and hides the full item list', async () => {
  stubBrowser('/');
  const { LinkLabelDialog } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const products = [
    { id: '0001', barcode: '0001', name: 'Milk', brand: 'Farm', location: 'Fridge', quantity: 2 },
    { id: 'm1', barcode: '', name: 'Loose apples', brand: '', location: 'Cabinets', quantity: 6 },
  ];
  const render = props => renderToStaticMarkup(createElement(LinkLabelDialog, {
    space: spaces.food, products, onClose() {}, onLink() {}, ...props,
  }));
  const html = render({});
  assert.match(html, /<h2 id="link-label-title">Link a label<\/h2>/);
  assert.match(html, /Step 1 of 2 · Scan the barcode on the original food\. This picks the food and does not change stock\./);
  assert.match(html, /aria-label="Original food barcode or search"/);
  assert.match(html, /Scan with camera/);
  assert.doesNotMatch(html, /Milk/);
  assert.doesNotMatch(html, /Loose apples/);
  assert.doesNotMatch(html, /aria-label="Label code"/);
  assert.match(html, /disabled="">Link label<\/button>/);

  const empty = renderToStaticMarkup(createElement(LinkLabelDialog, { space: spaces.home, products: [], onClose() {}, onLink() {} }));
  assert.match(empty, /Add an item first, then link a label\./);
  assert.doesNotMatch(empty, /Scan with camera/);
  const filtered = render({ products: [] });
  assert.match(filtered, /Add a food first, then link a label\./);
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
    products: [
      { id: 'milk', name: 'Milk', category: 'Dairy', unit: 'carton', count: 2 },
      { id: 'cereal', name: 'Cereal', category: 'Pantry', unit: 'box', count: 2 },
    ],
    recent: [{ id: 'w1', productName: 'Milk', quantity: 1, unit: 'box', reasonLabel: 'Expired', location: 'Fridge', note: 'old', at: '2026-12-18T10:00:00.000Z' }],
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
  assert.match(html, /2 boxes/);
  assert.doesNotMatch(html, /boxs/);
  assert.match(html, /1 box/);
  assert.match(html, /old/);
  assert.match(html, /Expired/);

  assert.match(render({ summary: null, loading: true, error: '', onRetry() {} }), /Loading waste history/);
  assert.match(render({ summary: null, loading: false, error: 'Offline', onRetry() {} }), /Offline/);
  assert.match(render({ summary: { total: 0, last30: 0, productCount: 0, reasons: [], categories: [], locations: [], products: [], recent: [] }, loading: false, error: '', onRetry() {} }), /No wasted food yet/);
  assert.match(render({ summary, loading: false, error: 'Could not refresh', onRetry() {} }), /Could not refresh/);
});

test('Food has a Recipes page between Item list and Waste', async () => {
  const { html } = await render('/recipes', { signedInEmail: 'sam@example.com', onSignOut() {} });
  assert.match(html, /<h1>Recipes<\/h1>/);
  const nav = html.match(/<nav[^>]*>([\s\S]*?)<\/nav>/)[1];
  const itemList = nav.indexOf('>Item list<');
  const recipes = nav.indexOf('>Recipes<');
  const waste = nav.indexOf('>Waste<');
  assert.ok(itemList >= 0 && itemList < recipes && recipes < waste);
});

test('the Recipes page asks for food before it offers suggestions', async () => {
  stubBrowser('/recipes');
  const { RecipesPage } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const empty = renderToStaticMarkup(createElement(RecipesPage, { space: spaces.food, products: [] }));
  assert.match(empty, /No food in the kitchen yet/);
  assert.match(empty, /href="\/scan"[^>]*>Go to Scan<\/a>/);
  assert.doesNotMatch(empty, /Suggest recipes/);

  const stock = renderToStaticMarkup(createElement(RecipesPage, { space: spaces.food, products: [
    { id: '1', name: 'Milk', quantity: 2, unit: 'carton', location: 'Fridge', expirationDate: '2027-01-03' },
  ] }));
  assert.match(stock, /Suggest recipes/);
  assert.match(stock, /Use food that expires soon first/);
  assert.match(stock, /checked=""/);
  assert.match(stock, /Any meal/);
  assert.match(stock, /Up to 30 minutes/);
  assert.match(stock, /role="tablist"[^>]*aria-label="Recipe source"/);
  assert.match(stock, /aria-selected="true"[^>]*>Spoonacular</);
  assert.match(stock, /aria-selected="false"[^>]*>Groq AI</);
  assert.match(stock, /<p class="profile-note">Daily limit: 45 Spoonacular points\.<\/p>/);
  assert.doesNotMatch(stock, /daily limit of 30\./);
  assert.doesNotMatch(stock, /No food in the kitchen yet/);
});

test('recipe cards show ingredients, missing items, steps, and the safety note', async () => {
  stubBrowser('/recipes');
  const { RecipeCards } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const recipes = [
    { title: 'Milk oats', description: 'Warm oats.', timeMinutes: 10, servings: 2, ingredients: ['Milk', 'Oats'], missingIngredients: ['Honey'], steps: ['Cook.', 'Serve.'] },
    { title: 'Quick toast', description: '', timeMinutes: 0, servings: 0, ingredients: ['Bread'], missingIngredients: [], steps: ['Toast.'] },
  ];
  const html = renderToStaticMarkup(createElement(RecipeCards, { recipes, provider: 'groq' }));
  assert.match(html, /Milk oats/);
  assert.match(html, /10 min/);
  assert.match(html, /2 servings/);
  assert.match(html, /From your kitchen/);
  assert.match(html, /You’ll also need/);
  assert.match(html, /Honey/);
  assert.match(html, /Recipe ideas come from an AI model/);
  assert.match(html, /Check for food allergies/);
  assert.match(html, /Quick toast/);
  assert.doesNotMatch(html, /1 servings/);
  assert.doesNotMatch(html, /spoonacular\.com/);
  assert.equal(renderToStaticMarkup(createElement(RecipeCards, { recipes: [] })), '');

  const fromSpoonacular = [{
    ...recipes[0], sourceName: 'Example Kitchen', sourceUrl: 'https://example.com/milk-oats', image: 'https://img.example.com/oats.jpg',
  }];
  const spoonacularHtml = renderToStaticMarkup(createElement(RecipeCards, { recipes: fromSpoonacular, provider: 'spoonacular' }));
  assert.match(spoonacularHtml, /class="recipe-image" src="https:\/\/img\.example\.com\/oats\.jpg" alt=""/);
  assert.match(spoonacularHtml, /<a href="https:\/\/example\.com\/milk-oats" target="_blank" rel="noreferrer">Example Kitchen<\/a>/);
  assert.match(spoonacularHtml, /Recipes come from Spoonacular and the original recipe sites\./);
  assert.match(spoonacularHtml, /href="https:\/\/spoonacular\.com\/food-api"[^>]*>Spoonacular<\/a>/);
  assert.doesNotMatch(spoonacularHtml, /AI model/);
  const noSource = renderToStaticMarkup(createElement(RecipeCards, { recipes: [recipes[1]], provider: 'spoonacular' }));
  assert.doesNotMatch(noSource, /recipe-image|recipe-source/);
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

test('the Home route opens the Home space without Food-only pages', async () => {
  const { html } = await render('/home', { signedInEmail: 'sam@example.com', onSignOut() {} });
  assert.match(html, /<h1>Dashboard<\/h1>/);
  assert.match(html, /aria-label="Inventory space"/);
  assert.match(html, /aria-pressed="true"[^>]*>Home</);
  assert.match(html, /aria-pressed="false">Food</);
  assert.match(html, />HOME INVENTORY</);
  assert.equal((html.match(/>Home Inventory</g) || []).length, 1);
  assert.equal((html.match(/>Inventory</g) || []).length, 1);
  assert.doesNotMatch(html, />Food Inventory</);
  assert.match(html, /📦/);
  const nav = html.match(/<nav[^>]*>([\s\S]*?)<\/nav>/)[1];
  for (const label of ['Dashboard', 'Scan', 'Item list', 'Profile']) assert.match(nav, new RegExp(`>${label}<`));
  assert.doesNotMatch(nav, />Waste</);
  assert.doesNotMatch(nav, />Recipes</);
  assert.match(html, /Everything in its place,/);

  const items = await render('/home/items', { signedInEmail: 'sam@example.com', onSignOut() {} });
  assert.match(items.html, /<h1>Item list<\/h1>/);
});

test('the Home dashboard shows Home wording and hides expiration', async () => {
  stubBrowser('/home');
  const { DashboardPage } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const home = spaces.home;
  const html = renderToStaticMarkup(createElement(DashboardPage, {
    space: home,
    data: { products: [{ id: 'b1', name: 'AA Batteries', category: 'Batteries', location: 'Garage', quantity: 4, stockByLocation: { Garage: 4 } }], pendingScans: [] },
    stats: {
      total: 4, low: 0, pendingScanTotal: 0,
      locationTotals: home.locations.map(location => ({ location, quantity: location === 'Garage' ? 4 : 0 })),
      activeCategoryTotals: [{ name: 'Batteries', count: 1 }], activeLocationCount: 1,
      datedFoods: 0, expirationStats: { expired: 0, expiring: 0 },
    },
    view: { categories: home.categories, latest: [], shortDate: () => 'Jan 1', onEditFood() {} },
  }));
  assert.match(html, />ITEMS TRACKED</);
  assert.match(html, />HOME MIX</);
  assert.match(html, />Items by category</);
  assert.match(html, /Batteries/);
  assert.doesNotMatch(html, /EXPIRING SOON|Foods by category|Add foods/);
});

test('the Food dashboard counts custom stock locations', async () => {
  stubBrowser('/');
  const { DashboardPage } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const products = [
    { id: 'f1', barcode: 'f1', name: 'Milk', brand: 'Farm', category: 'Dairy', unit: 'carton', location: 'Fridge', quantity: 2, stockByLocation: { Fridge: 2 } },
    { id: 'f2', barcode: 'f2', name: 'Jam', brand: 'Home', category: 'Pantry', unit: 'jar', location: 'Garage Shelf', quantity: 3, stockByLocation: { 'Garage Shelf': 3 } },
  ];
  const locationTotals = locationBreakdown(products, spaces.food);
  const totals = inventoryTotals(products, []);
  const html = renderToStaticMarkup(createElement(DashboardPage, {
    space: spaces.food,
    data: { products, pendingScans: [] },
    stats: {
      ...totals, locationTotals,
      activeCategoryTotals: categoryBreakdown(products, spaces.food).filter(item => item.count > 0),
      activeLocationCount: locationTotals.filter(location => location.quantity > 0).length,
    },
    view: { categories: spaces.food.categories, latest: [], shortDate: () => 'Jan 1', onEditFood() {} },
  }));
  assert.match(html, /Garage Shelf/);
  assert.ok(html.includes('3 items · 60%'));
  assert.ok(html.includes('2 of 4 in use · 5 items total'));
});

test('the Home item list uses Home categories, locations, and item wording', async () => {
  stubBrowser('/home/items');
  const { ItemListPage } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const product = {
    id: 'b1', barcode: 'b1', name: 'AA Batteries', brand: 'Power', category: 'Batteries', unit: 'pack',
    location: 'Garage', quantity: 4, stockByLocation: { Garage: 4 },
  };
  const props = {
    space: spaces.home,
    data: { products: [product], pendingScans: [], inventoryReset: null },
    list: { rows: [product], hasFilters: false },
    filters: {
      query: '', setQuery() {}, category: 'All items', setCategory() {}, categories: spaces.home.categories,
      locationFilter: '', setLocationFilter() {}, locationOptions: spaces.home.locations,
      sortOrder: 'name', setSortOrder() {}, clear() {},
    },
    actions: { clearingPendingScans: false, clearPendingScans() {}, openDialog() {}, changeStock() {}, setStock() {}, moveProduct() {} },
    format: { stockSummary: () => '', foodEmoji: () => '🥣', daysUntilExpiration: () => 1, expirationDateFormat: { format: date => date.toISOString().slice(0, 10) } },
  };
  const html = renderToStaticMarkup(createElement(ItemListPage, props));
  assert.match(html, /Your items/);
  assert.match(html, /Add item/);
  assert.match(html, /All items/);
  assert.match(html, /Sort items/);
  assert.match(html, /Batteries/);
  assert.match(html, /Garage/);
  assert.doesNotMatch(html, /All foods|Add food|Add expiration date|Expiration date/);

  const empty = renderToStaticMarkup(createElement(ItemListPage, {
    ...props, data: { ...props.data, products: [] }, list: { rows: [], hasFilters: false },
  }));
  assert.match(empty, /Add your first item/);
});

test('the Home item dialog hides expiration and uses Open Products Facts lookup', async () => {
  stubBrowser('/home/items');
  const { ProductDialog } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const existing = {
    id: 'b1', barcode: 'b1', name: 'AA Batteries', brand: 'Power', category: 'Batteries', unit: 'pack',
    location: 'Garage', quantity: 2, stockByLocation: { Garage: 2 },
  };
  const edit = renderToStaticMarkup(createElement(ProductDialog, {
    space: spaces.home, existingProduct: existing, onClose() {}, onSave() {},
  }));
  assert.match(edit, /<h2 id="product-heading">Edit item<\/h2>/);
  assert.match(edit, /Item name/);
  assert.match(edit, />Save changes</);
  assert.match(edit, /<option[^>]*>Main Level Double Cabinet<\/option>/);
  assert.match(edit, /<option[^>]*>Garage<\/option>/);
  assert.doesNotMatch(edit, /Expiration|Open Food Facts|Look up|Food name/);

  const add = renderToStaticMarkup(createElement(ProductDialog, {
    space: spaces.home, initialBarcode: 'b2', lookUpOnOpen: true, onClose() {}, onSave() {},
  }));
  assert.match(add, /<h2 id="product-heading">Add an item<\/h2>/);
  assert.match(add, />Save item</);
  assert.match(add, /<option[^>]*>Household<\/option>/);
  assert.match(add, />Look up</);
  assert.doesNotMatch(add, /Expiration|Open Food Facts/);

  const lookedUp = renderToStaticMarkup(createElement(ProductDialog, {
    space: spaces.home, initialBarcode: '0030772177532',
    initialDetails: { name: 'Dishwasher Detergent', brand: 'Cascade', category: 'Household', code: '0030772177532' },
    onClose() {}, onSave() {},
  }));
  assert.match(lookedUp, /Details from <a href="https:\/\/world\.openproductsfacts\.org\/product\/0030772177532"[^>]*>Open Products Facts<\/a>/);
  assert.doesNotMatch(lookedUp, /Open Food Facts/);
});

test('Food dialogs link to Open Food Facts', async () => {
  stubBrowser('/');
  const { ProductDialog, ProductInfoDialog } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const lookedUp = renderToStaticMarkup(createElement(ProductDialog, {
    space: spaces.food, initialBarcode: '3017620422003',
    initialDetails: { name: 'Nutella', brand: 'Ferrero', category: 'Snacks', code: '3017620422003' },
    onClose() {}, onSave() {},
  }));
  assert.match(lookedUp, /Details from <a href="https:\/\/world\.openfoodfacts\.org\/product\/3017620422003"[^>]*>Open Food Facts<\/a>/);
  assert.doesNotMatch(lookedUp, /Open Products Facts/);
  const info = renderToStaticMarkup(createElement(ProductInfoDialog, {
    space: spaces.food,
    product: { id: '3017620422003', barcode: '3017620422003', catalogCode: '3017620422003', name: 'Nutella', brand: 'Ferrero', category: 'Snacks', location: 'Cabinets', quantity: 1, stockByLocation: { Cabinets: 1 } },
    onClose() {},
  }));
  assert.match(info, /href="https:\/\/world\.openfoodfacts\.org\/product\/3017620422003"[^>]*>View on Open Food Facts/);
  assert.doesNotMatch(info, /Open Products Facts/);
});

test('item details show the printed label codes linked to the item', async () => {
  stubBrowser('/');
  const { ProductInfoDialog } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const labels = [
    { labelCode: 'K7M2-9QXA', productId: 'p1', name: 'Loose apples' },
    { labelCode: 'ABCD-EFGH', productId: 'p1', name: 'Loose apples' },
    { labelCode: 'WXYZ-2345', productId: 'p2', name: 'Packing tape' },
  ];
  const product = { id: 'p1', barcode: '', name: 'Loose apples', brand: '', category: 'Produce', location: 'Fridge', quantity: 6, stockByLocation: { Fridge: 6 } };
  const info = renderToStaticMarkup(createElement(ProductInfoDialog, { space: spaces.food, product, labels, onClose() {} }));
  assert.match(info, /<dt>Printed labels<\/dt><dd><span><code>ABCD-EFGH<\/code><\/span><span> · <code>K7M2-9QXA<\/code><\/span><\/dd>/);
  assert.doesNotMatch(info, /WXYZ-2345/);
  const none = renderToStaticMarkup(createElement(ProductInfoDialog, { space: spaces.food, product: { ...product, id: 'p3' }, labels, onClose() {} }));
  assert.match(none, /<dt>Printed labels<\/dt><dd>None<\/dd>/);
});

test('the Home scan controls hide Waste and expiration and use Home locations', async () => {
  stubBrowser('/home/scan');
  const { ScanPage, ScannerModeDialog } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const dialog = renderToStaticMarkup(createElement(ScannerModeDialog, {
    space: spaces.home, action: 'add', destination: 'Garage', locations: spaces.home.locations,
    busy: false, onChoose() {}, onClose() {},
  }));
  for (const location of spaces.home.locations) assert.match(dialog, new RegExp(`>${location}<`));
  assert.doesNotMatch(dialog, />Waste<|Ask for expiration date|Expiration/);
  assert.match(dialog, /Ask for details for unknown items/);

  const page = renderToStaticMarkup(createElement(ScanPage, {
    space: spaces.home,
    scanner: {
      cloudAuth: true, saving: false, settings: { mode: 'add' }, label: 'Choose a destination', action: 'add',
      busy: false, chooseMode() {}, auditing: false, disabled: true, scanLabel: 'Add item',
      rememberedLocation: '', askExpiration: false, setAskExpiration() {}, askDetails: true, setAskDetails() {},
    },
    form: { open: false, setOpen() {}, inputRef: { current: null }, barcode: '', setBarcode() {}, submit() {}, submitDisabled: false },
    locations: { list: spaces.home.locations, destination: undefined, openDialog() {} },
    audit: { feedError: '', scans: [], misses: [], dateFormat: { format: () => '' }, shortDate: () => '' },
  }));
  assert.doesNotMatch(page, />Waste<|Ask for expiration date/);
  assert.match(page, />Audit</);
  assert.match(page, /Choose Main Level Double Cabinet, Bathroom, Garage, Laundry, Office, Game Room, Basement, or Print Farm before scanning\./);
});

test('Home details and the reset dialog hide Food-only fields and wording', async () => {
  stubBrowser('/home/items');
  const { ProductInfoDialog, DeleteInventoryDialog } = await loadApp();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const info = renderToStaticMarkup(createElement(ProductInfoDialog, {
    space: spaces.home,
    product: { id: 'b1', barcode: 'b1', catalogCode: '0030772177532', name: 'AA Batteries', brand: 'Power', category: 'Batteries', location: 'Garage', quantity: 4, stockByLocation: { Garage: 4 } },
    onClose() {},
  }));
  assert.match(info, /Garage: 4/);
  assert.match(info, /href="https:\/\/world\.openproductsfacts\.org\/product\/0030772177532"[^>]*>View on Open Products Facts/);
  assert.doesNotMatch(info, /Expiration|Open Food Facts/);
  const reset = renderToStaticMarkup(createElement(DeleteInventoryDialog, {
    space: spaces.home, reset: { id: 'r1', active: false }, onClose() {}, onDelete() {}, onComplete() {},
  }));
  assert.match(reset, /every item, stock history, audit result, pending scan, and scan replay receipt/);
  assert.doesNotMatch(reset, /waste history|expiration request|product/);
});
