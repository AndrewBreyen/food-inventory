import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { DynamoDBDocumentClient, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { fakeDb } from './fake-dynamodb.js';

process.env.PRODUCTS_TABLE_NAME = 'Products';
process.env.EVENTS_TABLE_NAME = 'Events';
process.env.SCANS_TABLE_NAME = 'Scans';
process.env.SETTINGS_TABLE_NAME = 'Settings';
const token = 'e'.repeat(64);
process.env.SCANNER_TOKEN_SHA256 = createHash('sha256').update(token).digest('hex');
const { handler } = await import('../server/aws-handler.mjs');

const pk = 'HOME#primary';
const scannerPath = '/api/integrations/home-assistant/scans';
const eventId = value => String(value).padStart(26, '0');

function product(overrides = {}) {
  return {
    pk, sk: 'PRODUCT#0001', kind: 'product', id: '0001', barcode: '0001',
    name: 'Milk', brand: 'Farm', category: 'Dairy', unit: 'carton', location: 'Fridge',
    quantity: 2, stockByLocation: { Fridge: 2 }, createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z', revision: 'rev-1', ...overrides,
  };
}

const post = body => handler({ rawPath: '/api/scans', body: JSON.stringify(body), requestContext: { http: { method: 'POST' } } });
const get = queryStringParameters => handler({ rawPath: '/api/state', queryStringParameters, requestContext: { http: { method: 'GET' } } });
const scan = (barcode, id) => handler({
  rawPath: scannerPath, headers: { authorization: `Bearer ${token}` },
  body: JSON.stringify({ barcode, eventId: eventId(id) }), requestContext: { http: { method: 'POST' } },
});
const conflict = reason => Object.assign(new Error('conflict'), { name: 'TransactionCanceledException', CancellationReasons: [{ Code: reason }] });

function confirmation(prompt, overrides = {}) {
  return {
    action: 'confirm_waste', barcode: prompt.barcode, productId: prompt.productId,
    location: prompt.location, revision: prompt.revision, reason: 'expired',
    requestId: 'confirm-1', ...overrides,
  };
}

test('Waste mode accepts the mode and a scan asks for a reason without changing stock', async t => {
  const db = fakeDb({ 'PRODUCT#0001': product() });
  db.install(t);

  const mode = await post({ action: 'set_scanner_mode', mode: 'waste' });
  assert.equal(mode.statusCode, 200);
  assert.equal(JSON.parse(mode.body).status, 'mode_changed');
  assert.equal(JSON.parse(mode.body).mode, 'waste');

  const writes = db.transactions.length;
  const prompted = await post({ action: 'waste', barcode: '0001' });
  assert.equal(prompted.statusCode, 200);
  assert.deepEqual(JSON.parse(prompted.body), {
    status: 'waste_prompt', barcode: '0001', productId: '0001', productName: 'Milk',
    location: 'Fridge', quantity: 2, revision: 'rev-1',
  });
  assert.equal(db.transactions.length, writes, 'the popup does not write stock');
  assert.equal(db.item('PRODUCT#0001').quantity, 2);

  const unknown = await post({ action: 'waste', barcode: '0009' });
  assert.deepEqual(JSON.parse(unknown.body), { status: 'not_in_inventory', barcode: '0009' });
  assert.equal(db.item('PENDING#0009'), undefined, 'waste does not queue or remove pending scans');
  assert.equal(db.transactions.length, writes);
});

test('confirming waste removes one unit, takes the earliest date first, and records the waste event', async t => {
  let item = product({
    expirationDate: '2026-12-10',
    lots: [
      { expirationDate: '2026-12-10', quantity: 1, location: 'Fridge' },
      { expirationDate: '2027-01-10', quantity: 1, location: 'Fridge' },
    ],
  });
  const db = fakeDb({ 'PRODUCT#0001': item });
  db.install(t);

  const prompt = JSON.parse((await post({ action: 'waste', barcode: '0001' })).body);
  const response = await post(confirmation(prompt));
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);

  assert.equal(body.status, 'recorded');
  assert.equal(body.product.quantity, 1);
  assert.deepEqual(body.product.lots, [{ expirationDate: '2027-01-10', quantity: 1, location: 'Fridge' }]);
  assert.equal(body.event.delta, -1);
  assert.equal(body.event.location, 'Fridge');
  assert.equal(body.event.source, 'app');
  assert.equal(body.event.wasteReason, 'expired');
  assert.equal(body.event.wasteNote, undefined);
  assert.equal(body.event.category, 'Dairy');
  assert.equal(body.event.unit, 'carton');
  assert.equal(body.event.expirationDate, '2026-12-10');

  item = db.item('PRODUCT#0001');
  assert.equal(item.quantity, 1);
  const events = [...db.store.values()].filter(entry => entry.sk?.startsWith('EVENT#'));
  assert.equal(events.length, 1);
  assert.equal(events[0].wasteReason, 'expired');
  assert.ok(db.item('SCAN#confirm-1'), 'the confirmation keeps a replay receipt');
  assert.ok(db.item('SCAN#confirm-1').expiresAt > Date.now() / 1000);
});

test('confirming waste can remove every unit at the location and rejects more than its stock', async t => {
  const db = fakeDb({
    'PRODUCT#0001': product({
      quantity: 3, stockByLocation: { Fridge: 2, Cabinets: 1 },
      lots: [
        { expirationDate: '2026-12-10', quantity: 1, location: 'Fridge' },
        { expirationDate: '2027-01-10', quantity: 1, location: 'Fridge' },
      ],
    }),
  });
  db.install(t);

  const prompt = JSON.parse((await post({ action: 'waste', barcode: '0001' })).body);
  assert.equal(prompt.quantity, 2);
  const tooMany = await post(confirmation(prompt, { quantity: 3, requestId: 'confirm-many' }));
  assert.equal(tooMany.statusCode, 409);
  assert.equal(JSON.parse(tooMany.body).error, 'This food changed. Scan it again.');
  assert.equal(db.item('PRODUCT#0001').quantity, 3);

  const response = await post(confirmation(prompt, { quantity: 2, requestId: 'confirm-all' }));
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.status, 'recorded');
  assert.equal(body.event.delta, -2);
  assert.equal(body.product.quantity, 1);
  assert.deepEqual(body.product.stockByLocation, { Fridge: 0, Cabinets: 1 });
  assert.deepEqual(body.product.lots, []);
});

test('waste prompt counts the removal location and records that location date', async t => {
  const db = fakeDb({
    'PRODUCT#0001': product({
      location: 'Fridge', quantity: 2, stockByLocation: { Fridge: 1, Cabinets: 1 },
      lots: [
        { expirationDate: '2026-12-10', quantity: 1, location: 'Cabinets' },
        { expirationDate: '2027-01-10', quantity: 1, location: 'Fridge' },
      ],
    }),
  });
  db.install(t);

  const prompt = JSON.parse((await post({ action: 'waste', barcode: '0001' })).body);
  assert.equal(prompt.location, 'Fridge');
  assert.equal(prompt.quantity, 1);
  const response = await post(confirmation(prompt, { requestId: 'confirm-multi' }));
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.event.expirationDate, '2027-01-10');
  assert.deepEqual(body.product.lots, [{ expirationDate: '2026-12-10', quantity: 1, location: 'Cabinets' }]);
});

test('wasting the last unit deletes the product, clears prompts, and saves the Other note', async t => {
  const db = fakeDb({
    'PRODUCT#0001': product({ quantity: 1, stockByLocation: { Fridge: 1 } }),
    'EXPIRATION#r1': { pk, sk: 'EXPIRATION#r1', id: 'r1', barcode: '0001' },
  });
  db.install(t);
  const prompt = JSON.parse((await post({ action: 'waste', barcode: '0001' })).body);
  const response = await post(confirmation(prompt, { reason: 'other', note: '  spilled it  ', requestId: 'confirm-2' }));
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.status, 'removed');
  assert.equal(body.product.quantity, 0);
  assert.equal(body.event.wasteReason, 'other');
  assert.equal(body.event.wasteNote, 'spilled it');
  assert.equal(body.event.category, 'Dairy');
  assert.equal(db.item('PRODUCT#0001'), undefined);
  assert.equal(db.item('EXPIRATION#r1'), undefined);
});

test('a repeated waste confirmation is a duplicate and does not remove another unit', async t => {
  const db = fakeDb({ 'PRODUCT#0001': product() });
  db.install(t);
  const prompt = JSON.parse((await post({ action: 'waste', barcode: '0001' })).body);
  const first = await post(confirmation(prompt));
  assert.equal(JSON.parse(first.body).status, 'recorded');

  const replay = await post(confirmation(prompt));
  assert.equal(replay.statusCode, 200);
  assert.deepEqual(JSON.parse(replay.body), { status: 'duplicate' });
  assert.equal(db.item('PRODUCT#0001').quantity, 1);
  assert.equal([...db.store.values()].filter(entry => entry.sk?.startsWith('EVENT#')).length, 1);
});

test('stale stock, a bad confirmation, and a transaction race make no change', async t => {
  const db = fakeDb({
    'PRODUCT#0001': product(),
    'PRODUCT#0002': product({ sk: 'PRODUCT#0002', id: '0002', barcode: '0002', quantity: 0, stockByLocation: {} }),
  });
  db.install(t);
  const prompt = JSON.parse((await post({ action: 'waste', barcode: '0001' })).body);
  const writes = db.transactions.length;

  const checks = [
    [confirmation(prompt, { reason: 'sideways' }), 400, 'Choose a waste reason.'],
    [confirmation(prompt, { barcode: '9999', productId: '9999' }), 409, 'This food changed. Scan it again.'],
    [confirmation(prompt, { productId: 'another' }), 409, 'This food changed. Scan it again.'],
    [confirmation(prompt, { location: 'Freezer' }), 409, 'This food changed. Scan it again.'],
    [confirmation(prompt, { revision: 'old-revision' }), 409, 'This food changed. Scan it again.'],
    [confirmation(prompt, { barcode: '0002', productId: '0002', location: 'Fridge', revision: 'rev-1' }), 409, 'This food changed. Scan it again.'],
  ];
  for (const [body, status, error] of checks) {
    const response = await post(body);
    assert.equal(response.statusCode, status, JSON.stringify(body));
    assert.equal(JSON.parse(response.body).error, error);
  }
  assert.equal(db.transactions.length, writes, 'no refused confirmation writes stock');
  assert.equal(db.item('PRODUCT#0001').quantity, 2);

  db.failNextWrite(conflict('TransactionConflict'));
  const raced = await post(confirmation(prompt, { requestId: 'confirm-race' }));
  assert.equal(raced.statusCode, 409);
  assert.deepEqual(JSON.parse(raced.body), { error: 'This food changed. Scan it again.' });
  assert.equal(db.item('PRODUCT#0001').quantity, 2);
  assert.equal(db.item('PENDING#0001'), undefined);
});

test('Home Assistant waste removes stock at once with No reason given', async t => {
  const db = fakeDb({
    'SETTINGS#SCANNER': { pk, sk: 'SETTINGS#SCANNER', mode: 'add', location: 'Fridge', auditId: 'legacy' },
    'PRODUCT#0001': product(),
    'PRODUCT#0002': product({ sk: 'PRODUCT#0002', id: '0002', barcode: '0002', quantity: 0, stockByLocation: {} }),
  });
  db.install(t);

  const label = await scan('PANTRY-MODE-WASTE', 1);
  assert.equal(label.statusCode, 200);
  const labelled = JSON.parse(label.body);
  assert.equal(labelled.status, 'mode_changed');
  assert.equal(labelled.mode, 'waste');
  assert.equal(db.item('SETTINGS#SCANNER').mode, 'waste');

  const response = await scan('0001', 2);
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.status, 'recorded');
  assert.equal(body.product.quantity, 1);
  assert.equal(body.event.wasteReason, 'unknown');
  assert.equal(body.event.source, 'scanner');
  assert.equal(body.event.location, 'Fridge');
  assert.ok(db.item(`SCAN#${eventId(2)}`));

  db.failNextWrite(conflict('TransactionConflict'));
  const retried = await scan('0001', 5);
  assert.equal(retried.statusCode, 200);
  const retriedBody = JSON.parse(retried.body);
  assert.equal(retriedBody.status, 'removed');
  assert.equal(retriedBody.product.quantity, 0);
  assert.equal(retriedBody.event.wasteReason, 'unknown');

  const missing = await scan('0009', 3);
  assert.deepEqual(JSON.parse(missing.body), { status: 'not_in_inventory', barcode: '0009' });
  assert.ok(db.item(`SCAN#${eventId(3)}`), 'a missing scan keeps its replay receipt');

  const empty = await scan('0002', 4);
  assert.deepEqual(JSON.parse(empty.body), { status: 'not_in_inventory', barcode: '0002' });
  assert.ok(db.item(`SCAN#${eventId(4)}`));
});

test('a repeated Home Assistant waste event is a duplicate and removes only one unit', async t => {
  const db = fakeDb({
    'SETTINGS#SCANNER': { pk, sk: 'SETTINGS#SCANNER', mode: 'waste', location: 'Fridge', auditId: 'legacy' },
    'PRODUCT#0001': product(),
  });
  const receiptKey = `SCAN#${eventId(9)}`;
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof TransactWriteCommand) {
      const items = command.input.TransactItems;
      const receiptIndex = items.findIndex(item => item.Put?.Item?.sk === receiptKey);
      if (receiptIndex >= 0 && db.item(receiptKey)) {
        throw Object.assign(new Error('cancelled'), {
          name: 'TransactionCanceledException',
          CancellationReasons: items.map((_, index) => ({ Code: index === receiptIndex ? 'ConditionalCheckFailed' : 'None' })),
        });
      }
    }
    return db.send(command);
  });

  const first = await scan('0001', 9);
  assert.equal(JSON.parse(first.body).status, 'recorded');
  const replay = await scan('0001', 9);
  assert.equal(replay.statusCode, 200);
  assert.deepEqual(JSON.parse(replay.body), { status: 'duplicate' });
  assert.equal(db.item('PRODUCT#0001').quantity, 1);
  assert.equal([...db.store.values()].filter(entry => entry.sk?.startsWith('EVENT#')).length, 1);
  assert.ok(db.transactions.at(-1).some(item => item.ConditionCheck?.TableName === 'Settings'), 'the reset guard is part of the write');
});

test('the waste state view summarizes waste events and excludes ordinary stock history', async t => {
  const now = new Date().toISOString();
  const db = fakeDb({
    [`EVENT#${now}#w1`]: {
      pk, sk: `EVENT#${now}#w1`, kind: 'event', id: 'w1', at: now, delta: -1,
      wasteReason: 'expired', category: 'Dairy', unit: 'carton', location: 'Fridge',
      productId: 'milk', productName: 'Milk', source: 'app',
    },
    [`EVENT#${now}#w2`]: {
      pk, sk: `EVENT#${now}#w2`, kind: 'event', id: 'w2', at: now, delta: -1,
      wasteReason: 'unknown', category: 'Bakery', location: 'Cabinets',
      productId: 'bread', productName: 'Bread', source: 'scanner',
    },
    [`EVENT#${now}#r1`]: {
      pk, sk: `EVENT#${now}#r1`, kind: 'event', id: 'r1', at: now, delta: -1,
      category: 'Dairy', location: 'Fridge', productId: 'milk', productName: 'Milk', source: 'app',
    },
  });
  db.install(t);

  const response = await get({ waste: '1' });
  assert.equal(response.statusCode, 200);
  const { waste, products, events } = JSON.parse(response.body);
  assert.equal(waste.total, 2);
  assert.equal(waste.last30, 2);
  assert.equal(waste.productCount, 2);
  assert.deepEqual(waste.reasons.map(reason => [reason.name, reason.count]), [
    ['Expired', 1], ['No reason given', 1],
  ]);
  assert.equal(waste.recent[0].sk, undefined);
  assert.equal(products, undefined);
  assert.equal(events, undefined);
});
