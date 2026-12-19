import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { fakeDb, conditionalFailure } from './fake-dynamodb.js';

process.env.PRODUCTS_TABLE_NAME = 'Products';
process.env.EVENTS_TABLE_NAME = 'Events';
process.env.SCANS_TABLE_NAME = 'Scans';
process.env.SETTINGS_TABLE_NAME = 'Settings';
const { handler } = await import('../server/aws-handler.mjs');

const token = 'a'.repeat(64);
process.env.SCANNER_TOKEN_SHA256 = createHash('sha256').update(token).digest('hex');
const eventId = '01M8G1EF6TPQT2351TT9YEWDA1';
const scannerPath = '/api/integrations/home-assistant/scans';

function scan(body, authorization = `Bearer ${token}`) {
  return handler({ rawPath: scannerPath, headers: { authorization }, body: JSON.stringify(body), requestContext: { http: { method: 'POST' } } });
}

function appScan(body) {
  return handler({ rawPath: '/api/scans', body: JSON.stringify(body), requestContext: { http: { method: 'POST' } } });
}

const conditionalCheckFailed = () => Object.assign(new Error('failed'), { name: 'ConditionalCheckFailedException' });

const milk = () => ({
  pk: 'HOME#primary', sk: 'PRODUCT#0001', kind: 'product', id: '0001', barcode: '0001',
  name: 'Milk', brand: 'Farm', category: 'Dairy', unit: 'item', location: 'Fridge',
  quantity: 2, stockByLocation: { Fridge: 2 }, createdAt: '2026-01-01T00:00:00.000Z', revision: 'rev-1',
});

test('the scanner route refuses a wrong or missing token', async () => {
  const wrongToken = await scan({ barcode: '0001', eventId }, `Bearer ${'b'.repeat(64)}`);
  assert.equal(wrongToken.statusCode, 401);
  assert.deepEqual(JSON.parse(wrongToken.body), { error: 'Unauthorized.' });

  const missing = await handler({ rawPath: scannerPath, body: JSON.stringify({ barcode: '0001', eventId }), requestContext: { http: { method: 'POST' } } });
  assert.equal(missing.statusCode, 401);
  assert.deepEqual(JSON.parse(missing.body), { error: 'Unauthorized.' });
});

test('a scanner mode label changes the mode and keeps the destination', async t => {
  const db = fakeDb();
  db.install(t);

  const freezer = await scan({ barcode: 'PANTRY-MODE-FREEZER', eventId });
  assert.equal(freezer.statusCode, 200);
  assert.deepEqual(JSON.parse(freezer.body), { status: 'mode_changed', mode: 'add', location: 'Freezer' });
  assert.equal(db.item('SETTINGS#SCANNER').location, 'Freezer');

  const remove = await scan({ barcode: 'PANTRY-MODE-REMOVE', eventId: '01M8G1EF6TPQT2351TT9YEWDA2' });
  assert.deepEqual(JSON.parse(remove.body), { status: 'mode_changed', mode: 'remove', location: 'Freezer', auditId: 'legacy' });

  const app = await appScan({ barcode: 'PANTRY-MODE-ADD', action: 'add' });
  assert.equal(app.statusCode, 400);
  assert.equal(JSON.parse(app.body).error, 'Scan a mode label with a scanner.');
});

test('a test scan, a missing destination, and a replay each answer correctly', async t => {
  const db = fakeDb({ 'SETTINGS#SCANNER': { pk: 'HOME#primary', sk: 'SETTINGS#SCANNER', mode: 'add', auditId: 'legacy' } });
  db.install(t);

  const testScan = await scan({ barcode: 'PANTRY-TEST-SCAN', eventId });
  assert.deepEqual(JSON.parse(testScan.body), { status: 'test_scan', message: 'Scan successful' });

  const noLocation = await scan({ barcode: '0001', eventId: '01M8G1EF6TPQT2351TT9YEWDA3' });
  assert.deepEqual(JSON.parse(noLocation.body), {
    status: 'needs_location', message: 'Choose Fridge, Freezer, or Cabinets before scanning items.',
  });

  db.failNextWrite(conditionalFailure());
  const replay = await scan({ barcode: '0001', eventId: '01M8G1EF6TPQT2351TT9YEWDA4' });
  assert.deepEqual(JSON.parse(replay.body), { status: 'duplicate' });

  const badId = await scan({ barcode: '0001', eventId: 'short' });
  assert.equal(badId.statusCode, 400);
});

test('a scanner add records stock for the chosen destination', async t => {
  const db = fakeDb({
    'SETTINGS#SCANNER': { pk: 'HOME#primary', sk: 'SETTINGS#SCANNER', mode: 'add', location: 'Freezer', auditId: 'legacy' },
    'PRODUCT#0001': milk(),
  });
  db.install(t);

  const response = await scan({ barcode: '0001', eventId });
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.status, 'recorded');
  assert.equal(body.event.location, 'Freezer');
  assert.deepEqual(body.product.stockByLocation, { Fridge: 2, Freezer: 1 });
});

test('the app can set the scanner mode, with validation', async t => {
  const db = fakeDb();
  db.install(t);

  const set = await appScan({ action: 'set_scanner_mode', mode: 'add', location: 'Fridge' });
  assert.equal(set.statusCode, 200);
  assert.deepEqual(JSON.parse(set.body), { status: 'mode_changed', mode: 'add', location: 'Fridge' });

  const unknownMode = await appScan({ action: 'set_scanner_mode', mode: 'sideways' });
  assert.equal(unknownMode.statusCode, 400);
  assert.equal(JSON.parse(unknownMode.body).error, 'Choose Add, Remove, Audit, or Waste.');

  const locationOnRemove = await appScan({ action: 'set_scanner_mode', mode: 'remove', location: 'Fridge' });
  assert.equal(locationOnRemove.statusCode, 400);
  assert.equal(JSON.parse(locationOnRemove.body).error, 'Choose Fridge, Freezer, or Cabinets for Add mode.');
});

test('stopping an audit clears it, and a stale audit id is refused', async t => {
  const db = fakeDb({ 'SETTINGS#SCANNER': { pk: 'HOME#primary', sk: 'SETTINGS#SCANNER', mode: 'audit', location: 'Fridge', auditId: 'legacy' } });
  db.install(t);

  const stopped = await appScan({ action: 'stop_audit', auditId: 'legacy' });
  assert.equal(stopped.statusCode, 200);
  const body = JSON.parse(stopped.body);
  assert.equal(body.status, 'audit_stopped');
  assert.equal(body.mode, 'add');
  assert.equal(body.location, 'Fridge');
  assert.equal(typeof body.auditId, 'string');

  db.failNextUpdate(conditionalCheckFailed());
  const stale = await appScan({ action: 'stop_audit', auditId: 'legacy' });
  assert.equal(stale.statusCode, 409);
  assert.equal(JSON.parse(stale.body).error, 'This audit has already ended or the scanner mode changed.');

  const missingId = await appScan({ action: 'stop_audit' });
  assert.equal(missingId.statusCode, 400);
});

test('Add mode with the expiration switch prompts, then saves or skips the date', async t => {
  const db = fakeDb({ 'PRODUCT#0001': milk() });
  db.install(t);

  const added = await appScan({ action: 'add', barcode: '0001', location: 'Fridge', askExpiration: true });
  assert.equal(added.statusCode, 200);
  const prompt = JSON.parse(added.body);
  assert.equal(prompt.status, 'recorded');
  assert.equal(prompt.expirationRequest.barcode, '0001');
  assert.equal(prompt.expirationRequest.productName, 'Milk');
  assert.equal(prompt.expirationRequest.afterAdd, true);
  assert.equal(prompt.expirationRequest.sk, undefined);

  const saved = await appScan({ action: 'save_expiration', barcode: '0001', requestId: prompt.expirationRequest.id, expirationDate: '2026-02-01' });
  assert.equal(saved.statusCode, 200);
  assert.deepEqual(JSON.parse(saved.body), { status: 'expiration_saved' });
  assert.equal(db.item('PRODUCT#0001').expirationDate, '2026-02-01');
  assert.equal(db.item('EXPIRATION#0001'), undefined);
  assert.equal(db.item(`EXPIRATION#${prompt.expirationRequest.id}`), undefined);
  assert.deepEqual(db.item('PRODUCT#0001').lots, [{ expirationDate: '2026-02-01', quantity: 1, location: 'Fridge' }]);

  const addedAgain = await appScan({ action: 'add', barcode: '0001', location: 'Fridge', askExpiration: true });
  const secondPrompt = JSON.parse(addedAgain.body).expirationRequest;
  const skipped = await appScan({ action: 'skip_expiration', barcode: '0001', requestId: secondPrompt.id });
  assert.deepEqual(JSON.parse(skipped.body), { status: 'expiration_skipped' });

  const badDate = await appScan({ action: 'save_expiration', barcode: '0001', requestId: 'r1', expirationDate: '2026-02-30' });
  assert.equal(badDate.statusCode, 400);
  assert.equal(JSON.parse(badDate.body).error, 'Enter a valid expiration date.');

  const noRequest = await appScan({ action: 'save_expiration', barcode: '0001', expirationDate: '2026-02-01' });
  assert.equal(noRequest.statusCode, 400);
  assert.equal(JSON.parse(noRequest.body).error, 'An expiration scan is required.');

  const raced = await appScan({ action: 'add', barcode: '0001', location: 'Fridge', askExpiration: true });
  db.failNextWrite(conditionalFailure());
  const conflicted = await appScan({ action: 'skip_expiration', barcode: '0001', requestId: JSON.parse(raced.body).expirationRequest.id });
  assert.equal(conflicted.statusCode, 409);
  assert.equal(JSON.parse(conflicted.body).error, 'The scan was already handled or the product is unavailable. Scan it again if needed.');
});
