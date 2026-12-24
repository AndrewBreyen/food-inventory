import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { fakeDb } from './fake-dynamodb.js';

process.env.INVENTORY_TABLE_NAME = 'Inventory';
const token = 'a'.repeat(64);
process.env.SCANNER_TOKEN_SHA256 = createHash('sha256').update(token).digest('hex');
const { handler } = await import('../server/aws-handler.mjs');
const { createHandler } = await import('../server/lambda-entry.mjs');

const foodPk = 'HOME#primary';
const homePk = 'HOME#primary#home';
const scannerAuth = { authorization: `Bearer ${token}` };

function request(method, rawPath, { body, query, admin = false, headers = {} } = {}) {
  return handler({
    rawPath, queryStringParameters: query, headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    requestContext: {
      http: { method },
      ...(admin && { authorizer: { jwt: { claims: { 'cognito:groups': ['inventory-admins'] } } } }),
    },
  });
}
const post = (path, body, options) => request('POST', path, { body, ...options });
const get = (path, query, options) => request('GET', path, { query, ...options });
const jsonBody = response => JSON.parse(response.body);

test('Food and Home keep separate records under the same barcode', async t => {
  const db = fakeDb();
  db.install(t);

  const food = await post('/api/products', { barcode: '0001', name: 'Milk', brand: 'Farm', category: 'Dairy', unit: 'carton', location: 'Fridge', quantity: 2 });
  assert.equal(food.statusCode, 201);
  const home = await post('/api/spaces/home/products', { barcode: '0001', name: 'Batteries', brand: 'Power', category: 'Batteries', unit: 'pack', location: 'Garage', quantity: 2 });
  assert.equal(home.statusCode, 201);
  const homeProduct = jsonBody(home).product;
  assert.equal(homeProduct.category, 'Batteries');
  assert.equal(homeProduct.location, 'Garage');
  assert.deepEqual(homeProduct.stockByLocation, { Garage: 2 });

  let foodState = jsonBody(await get('/api/state', { recentActivity: '1' }));
  let homeState = jsonBody(await get('/api/spaces/home/state', { recentActivity: '1' }));
  assert.deepEqual(foodState.products.map(product => product.name), ['Milk']);
  assert.deepEqual(homeState.products.map(product => product.name), ['Batteries']);
  assert.equal(foodState.events.length, 1);
  assert.equal(homeState.events.length, 1);
  assert.match(foodState.events[0].location, /Fridge/);
  assert.match(homeState.events[0].location, /Garage/);

  const added = await post('/api/spaces/home/stock', { productId: '0001', location: 'Garage', delta: 2 });
  assert.equal(added.statusCode, 200);
  assert.equal(jsonBody(added).product.quantity, 4);
  assert.deepEqual(jsonBody(added).product.stockByLocation, { Garage: 4 });
  assert.equal((await get('/api/spaces/home/state')).statusCode, 200);

  const moved = await post('/api/spaces/home/products', {
    productId: '0001', barcode: '0001', name: 'Batteries', category: 'Batteries', location: 'Office', moveStockFrom: 'Garage',
  });
  assert.equal(moved.statusCode, 200);
  assert.deepEqual(jsonBody(moved).product.stockByLocation, { Office: 4 });
  assert.equal(jsonBody(await get('/api/state')).products[0].location, 'Fridge');

  assert.equal(db.item('PRODUCT#0001').name, 'Milk');
  assert.equal(db.item('PRODUCT#0001').pk, foodPk);
  assert.equal(db.item('PRODUCT#0001', homePk).name, 'Batteries');
  assert.equal(db.item('PRODUCT#0001', homePk).pk, homePk);
  assert.equal(db.calls.some(call => call.kind === 'query' && call.pk === homePk), true);
  assert.equal((await get('/api/spaces/garage/state')).statusCode, 404);
  assert.equal(jsonBody(await get('/api/spaces/garage/state')).error, 'Space not found.');
  const explicitFood = await get('/api/spaces/food/state');
  assert.equal(explicitFood.statusCode, 200);
  assert.equal(jsonBody(explicitFood).products[0].name, 'Milk');
});

test('Home scanner mode, scans, audit, and unknown barcodes stay inside Home', async t => {
  const db = fakeDb();
  db.install(t);
  await post('/api/products', { barcode: '0001', name: 'Milk', quantity: 2, location: 'Fridge' });
  await post('/api/spaces/home/products', { barcode: '0002', name: 'Soap', quantity: 1, location: 'Closet', category: 'Household' });

  assert.equal((await post('/api/scans', { action: 'set_scanner_mode', mode: 'add', location: 'Fridge' })).statusCode, 200);
  assert.equal((await post('/api/spaces/home/scans', { action: 'set_scanner_mode', mode: 'add', location: 'Garage' })).statusCode, 200);
  assert.equal(jsonBody(await get('/api/state', { scanner: '1' })).location, 'Fridge');
  assert.equal(jsonBody(await get('/api/spaces/home/state', { scanner: '1' })).location, 'Garage');

  const scanned = await post('/api/spaces/home/scans', { barcode: '0002', action: 'add', location: 'Garage', source: 'app' });
  assert.equal(jsonBody(scanned).status, 'recorded');
  assert.deepEqual(jsonBody(scanned).product.stockByLocation, { 'Main Level Double Cabinet': 1, Garage: 1 });
  assert.equal(jsonBody(await get('/api/state')).products[0].quantity, 2);

  const scopedScanner = (body, auth = true) => post('/api/spaces/home/integrations/home-assistant/scans', body, auth ? { headers: scannerAuth } : {});
  const labeled = await scopedScanner({ barcode: 'PANTRY-MODE-OFFICE', eventId: '01M8G1EF6TPQT2351TT9YEWDA1' });
  assert.equal(labeled.statusCode, 200);
  assert.deepEqual(jsonBody(labeled), { status: 'mode_changed', mode: 'add', location: 'Office' });
  assert.equal(jsonBody(await get('/api/spaces/home/state', { scanner: '1' })).location, 'Office');
  assert.equal(jsonBody(await get('/api/state', { scanner: '1' })).location, 'Fridge');

  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error('short barcode must not call lookup'); };
  t.after(() => { globalThis.fetch = originalFetch; });
  const unknown = await scopedScanner({ barcode: '0009', eventId: '01M8G1EF6TPQT2351TT9YEWDA2' });
  assert.equal(unknown.statusCode, 200);
  const unknownBody = jsonBody(unknown);
  assert.equal(unknownBody.status, 'needs_product');
  assert.equal(unknownBody.lookupStatus, 'not_attempted');
  assert.equal(fetchCalls, 0);
  assert.ok(db.item('PENDING#0009', homePk));
  assert.equal(db.item('PENDING#0009'), undefined);
  assert.equal((await scopedScanner({ barcode: '0009', eventId: '01M8G1EF6TPQT2351TT9YEWDA3' }, false)).statusCode, 401);

  const scoped = createHandler(async () => ({ email: 'home@example.com' }));
  const lambdaEvent = (rawPath, event, headers = {}, method = 'POST') => scoped({
    rawPath, headers, requestContext: { http: { method } },
    ...(event === undefined ? {} : { body: JSON.stringify(event) }),
  });
  assert.equal((await lambdaEvent('/api/spaces/home/integrations/home-assistant/scans', {
    barcode: 'PANTRY-MODE-GARAGE', eventId: '01M8G1EF6TPQT2351TT9YEWDA4',
  })).statusCode, 401);
  const lambdaScanner = await lambdaEvent('/api/spaces/home/integrations/home-assistant/scans', {
    barcode: 'PANTRY-MODE-GARAGE', eventId: '01M8G1EF6TPQT2351TT9YEWDA5',
  }, scannerAuth);
  assert.equal(lambdaScanner.statusCode, 200);
  assert.equal(jsonBody(lambdaScanner).location, 'Garage');
  assert.equal(jsonBody(await lambdaEvent('/api/spaces/home/state', undefined, { authorization: 'Bearer good' }, 'GET')).products[0].name, 'Soap');

  assert.equal((await post('/api/spaces/home/scans', { action: 'set_scanner_mode', mode: 'audit' })).statusCode, 200);
  const audited = await post('/api/spaces/home/scans', { barcode: '0002', action: 'audit' });
  assert.equal(jsonBody(audited).status, 'audit_matched');
  const homeAudit = jsonBody(await get('/api/spaces/home/state', { auditFeed: '1' }));
  assert.equal(homeAudit.auditScans[0].productName, 'Soap');
  assert.deepEqual(jsonBody(await get('/api/state', { auditFeed: '1' })).auditScans, []);

  assert.equal((await post('/api/spaces/home/scans', { action: 'set_scanner_mode', mode: 'remove' })).statusCode, 200);
  const removed = await post('/api/spaces/home/scans', { barcode: '0002', action: 'remove' });
  assert.equal(jsonBody(removed).status, 'recorded');
  assert.equal(jsonBody(removed).product.quantity, 1);
  assert.equal(jsonBody(await get('/api/state')).products[0].quantity, 2);
});

test('Home rejects food-only requests and skips lookup for non-barcodes', async t => {
  const db = fakeDb();
  db.install(t);
  await post('/api/products', { barcode: '0001', name: 'Milk', quantity: 2, location: 'Fridge' });

  for (const extra of [{ expirationDate: '2027-01-01' }, { lots: [] }, { expirationRequestId: 'req-1' }]) {
    const response = await post('/api/spaces/home/products', { barcode: '0002', name: 'Batteries', quantity: 2, location: 'Garage', ...extra });
    assert.equal(response.statusCode, 400);
    assert.equal(jsonBody(response).error, 'Expiration dates are not available in Home.');
  }
  const confirm = await post('/api/spaces/home/scans', { action: 'confirm_waste' });
  assert.equal(jsonBody(confirm).error, 'Waste is not available in Home.');
  for (const action of ['save_expiration', 'skip_expiration']) {
    assert.equal(jsonBody(await post('/api/spaces/home/scans', { action })).error, 'Expiration dates are not available in Home.');
  }
  assert.equal(jsonBody(await post('/api/spaces/home/scans', { barcode: '0001', action: 'add', location: 'Closet', askExpiration: true })).error,
    'Expiration dates are not available in Home.');
  assert.equal(jsonBody(await post('/api/spaces/home/scans', { action: 'set_scanner_mode', mode: 'waste' })).error,
    'Choose Add, Remove, or Audit.');
  assert.equal(jsonBody(await post('/api/spaces/home/scans', { action: 'set_scanner_mode', mode: 'add', location: 'Fridge' })).error,
    'Choose Main Level Double Cabinet, Bathroom, Garage, Laundry, Office, Game Room, Basement, or Print Farm for Add mode.');
  assert.equal(jsonBody(await post('/api/spaces/home/scans', { barcode: '0001', action: 'add', location: 'Fridge' })).error,
    'Choose Main Level Double Cabinet, Bathroom, Garage, Laundry, Office, Game Room, Basement, or Print Farm.');
  assert.equal(jsonBody(await post('/api/spaces/home/scans', { barcode: '0001', action: 'waste' })).error,
    'Waste is not available in Home.');
  const wasteLabel = await post('/api/spaces/home/integrations/home-assistant/scans', {
    barcode: 'PANTRY-MODE-WASTE', eventId: '01M8G1EF6TPQT2351TT9YEWDA6',
  }, { headers: scannerAuth });
  assert.equal(wasteLabel.statusCode, 400);
  assert.equal(jsonBody(wasteLabel).error, 'Choose Add, Remove, or Audit.');
  const wasteState = await get('/api/spaces/home/state', { waste: '1' });
  assert.equal(wasteState.statusCode, 400);
  assert.equal(jsonBody(wasteState).error, 'Waste is not available in Home.');

  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error('non-barcode must not call lookup'); };
  t.after(() => { globalThis.fetch = originalFetch; });
  const pending = await post('/api/spaces/home/scans', { barcode: '0009', action: 'add', location: 'Closet', askDetails: false });
  assert.equal(jsonBody(pending).status, 'needs_product');
  assert.equal(jsonBody(pending).lookupStatus, 'not_attempted');
  assert.equal(fetchCalls, 0);
});

test('Home scans look up items on Open Products Facts and keep Home categories', async t => {
  const db = fakeDb();
  db.install(t);
  await post('/api/products', { barcode: '0030772177532', name: 'Food Milk', quantity: 2, location: 'Fridge' });
  await post('/api/spaces/home/scans', { action: 'set_scanner_mode', mode: 'add', location: 'Garage' });

  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let fetchCalls = 0;
  globalThis.fetch = async url => {
    fetchCalls += 1;
    const requested = /\/product\/(\d+)\.json/.exec(String(url));
    assert.ok(requested);
    if (requested[1] === '8412214121242') {
      return {
        status: 200, ok: true,
        json: async () => ({ status: 1, product: {
          code: '8412214121242', product_name: 'Toilet Paper', brands: 'Isma', categories: 'Tissue Paper',
        } }),
      };
    }
    assert.match(String(url), /^https:\/\/world\.openproductsfacts\.org\/api\/v2\/product\/0030772177532\.json\?/);
    return {
      status: 200, ok: true,
      json: async () => ({
        status: 1,
        product: {
          code: '0030772177532', product_name: ' Dishwasher Detergent ', brands: 'Cascade, P&G',
          categories: 'Dishwasher Detergent, Dish Detergent & Soap',
        },
      }),
    };
  };
  const scanned = await post('/api/spaces/home/scans', { barcode: '0030772177532', action: 'add', location: 'Garage', source: 'scanner' });
  assert.equal(scanned.statusCode, 200);
  const body = jsonBody(scanned);
  assert.equal(body.status, 'recorded');
  assert.equal(fetchCalls, 1);
  assert.equal(body.product.name, 'Dishwasher Detergent');
  assert.equal(body.product.brand, 'Cascade, P&G');
  assert.equal(body.product.category, 'Household');
  assert.equal(body.product.location, 'Garage');
  assert.deepEqual(body.product.stockByLocation, { Garage: 1 });
  assert.equal(db.item('PRODUCT#0030772177532', homePk).name, 'Dishwasher Detergent');
  assert.equal(db.item('PRODUCT#0030772177532').name, 'Food Milk');
  assert.equal(db.item('PENDING#0030772177532', homePk), undefined);

  const lookedUp = await get('/api/spaces/home/products/lookup/0030772177532');
  assert.equal(lookedUp.statusCode, 200);
  assert.deepEqual(jsonBody(lookedUp).details, {
    name: 'Dishwasher Detergent', brand: 'Cascade, P&G', category: 'Household', code: '0030772177532',
  });
  const invalid = await get('/api/spaces/home/products/lookup/ABC-1');
  assert.deepEqual(jsonBody(invalid), { details: null });
  assert.equal(fetchCalls, 2);

  const queued = await post('/api/spaces/home/scans', { barcode: '8412214121242', action: 'add', location: 'Garage', askDetails: false });
  assert.equal(queued.statusCode, 200);
  assert.equal(jsonBody(queued).status, 'needs_product');
  assert.equal(jsonBody(queued).lookupStatus, 'not_attempted');
  assert.equal(fetchCalls, 2);
  assert.equal(db.item('PENDING#8412214121242', homePk).count, 1);
  assert.equal(db.item('PRODUCT#8412214121242', homePk), undefined);
  const resolved = await post('/api/spaces/home/scans', { barcode: '8412214121242', action: 'add', location: 'Garage' });
  assert.equal(jsonBody(resolved).status, 'recorded');
  assert.equal(jsonBody(resolved).product.name, 'Toilet Paper');
  assert.equal(jsonBody(resolved).product.brand, 'Isma');
  assert.equal(jsonBody(resolved).product.category, 'Household');
  assert.deepEqual(jsonBody(resolved).product.stockByLocation, { Garage: 2 });
  assert.equal(fetchCalls, 3);
  assert.equal(db.item('PENDING#8412214121242', homePk), undefined);

  globalThis.fetch = async () => { fetchCalls += 1; return { status: 404, ok: false }; };
  const notFound = await post('/api/spaces/home/scans', { barcode: '8412214121243', action: 'add', location: 'Garage' });
  assert.equal(jsonBody(notFound).status, 'needs_product');
  assert.equal(jsonBody(notFound).lookupStatus, 'not_found');
  assert.equal(fetchCalls, 4);
  assert.ok(db.item('PENDING#8412214121243', homePk));
  assert.equal(db.item('PENDING#8412214121243'), undefined);

  globalThis.fetch = async () => { fetchCalls += 1; throw new Error('offline'); };
  const outage = await get('/api/spaces/home/products/lookup/0030772177532');
  assert.equal(outage.statusCode, 503);
  assert.equal(jsonBody(outage).error, 'Open Products Facts is unavailable right now.');
  assert.equal(fetchCalls, 5);
});

test('the Home reset clears Home records and keeps Food records and settings', async t => {
  const db = fakeDb();
  db.install(t);
  await post('/api/products', { barcode: '0001', name: 'Milk', quantity: 2, location: 'Fridge' });
  await post('/api/scans', { action: 'set_scanner_mode', mode: 'add', location: 'Fridge' });
  await post('/api/spaces/home/products', { barcode: '0002', name: 'Batteries', quantity: 3, location: 'Garage' });
  await post('/api/spaces/home/scans', { action: 'set_scanner_mode', mode: 'add', location: 'Garage' });

  const requestBody = {
    action: 'delete_all_inventory', confirmation: 'DELETE ALL',
    id: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', previousId: null, batchSize: 1,
  };
  let result;
  for (let step = 0; step < 40; step++) {
    const response = await post('/api/spaces/home/scans', requestBody, { admin: true });
    assert.equal(response.statusCode, 200);
    result = jsonBody(response);
    if (result.status === 'inventory_deleted') break;
  }
  assert.equal(result.status, 'inventory_deleted');
  assert.equal(result.mode, 'add');
  assert.equal(result.location, 'Garage');
  assert.equal(jsonBody(await get('/api/spaces/home/state')).products.length, 0);
  assert.deepEqual(jsonBody(await get('/api/state')).products.map(product => product.name), ['Milk']);
  assert.equal(jsonBody(await get('/api/spaces/home/state', { scanner: '1' })).location, 'Garage');
  assert.deepEqual(jsonBody(await get('/api/state', { scanner: '1' })).location, 'Fridge');
  assert.equal(db.item('PRODUCT#0001').name, 'Milk');
  assert.equal(db.item('PRODUCT#0002'), undefined);
  assert.equal(db.item('PRODUCT#0002', homePk), undefined);
  assert.equal(db.item('SETTINGS#RESET', homePk).active, false);
  assert.equal(db.item('SETTINGS#RESET'), undefined);
});
