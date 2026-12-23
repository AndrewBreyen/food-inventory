import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { updateValue } from './fake-dynamodb.js';

process.env.INVENTORY_TABLE_NAME = 'Inventory';
const { handler } = await import('../server/aws-handler.mjs');

test('stopping Audit clears the scanner feed and resumes the previous destination', async t => {
  const token = 'a'.repeat(64);
  const previousDigest = process.env.SCANNER_TOKEN_SHA256;
  process.env.SCANNER_TOKEN_SHA256 = createHash('sha256').update(token).digest('hex');
  t.after(() => {
    if (previousDigest === undefined) delete process.env.SCANNER_TOKEN_SHA256;
    else process.env.SCANNER_TOKEN_SHA256 = previousDigest;
  });

  const product = { id: '000100', barcode: '000100', name: 'Soup', location: 'Pantry', quantity: 2, sk: 'PRODUCT#000100' };
  let settings;
  let stockUpdate;
  let auditUpdate;
  const auditEntries = [];
  const expirationPrompts = [];
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof GetCommand) {
      const { sk } = command.input.Key;
      return { Item: sk === 'SETTINGS#SCANNER' ? settings : sk === product.sk ? product : undefined };
    }
    if (command instanceof QueryCommand) {
      const prefix = command.input.ExpressionAttributeValues[':prefix'];
      return { Items: auditEntries.filter(entry => entry.sk.startsWith(prefix)).reverse() };
    }
    if (command instanceof UpdateCommand) {
      assert.equal(settings.mode, 'audit');
      assert.match(command.input.ConditionExpression, /attribute_not_exists/);
      settings = { ...settings, mode: updateValue(command.input, 'mode'), auditId: updateValue(command.input, 'auditId') };
      return { Attributes: settings };
    }
    assert(command instanceof TransactWriteCommand);
    for (const { Update: update, Put: put } of command.input.TransactItems) {
      if (put?.Item.sk.startsWith('AUDITSCAN#')) auditEntries.push(put.Item);
      if (!update) continue;
      if (update.Key.sk === 'SETTINGS#SCANNER') {
        const location = updateValue(update, 'location');
        settings = { ...settings, mode: updateValue(update, 'mode') };
        if (location !== undefined) settings.location = location;
      } else if (update.Key.sk === product.sk) {
        stockUpdate = updateValue(update, 'stockByLocation');
      } else if (update.Key.sk.startsWith('EXPIRATION#')) {
        expirationPrompts.push(update.ExpressionAttributeValues);
      } else {
        auditUpdate = update.Key.sk;
      }
    }
    return {};
  });

  const post = (rawPath, body, headers) => handler({
    rawPath,
    headers,
    body: JSON.stringify(body),
    requestContext: { http: { method: 'POST' } },
  });
  let nextEventId = 0;
  const scan = barcode => post('/api/integrations/home-assistant/scans', {
    barcode,
    eventId: String(++nextEventId).padStart(26, '0'),
  }, { authorization: `Bearer ${token}` });

  assert.equal(JSON.parse((await scan(product.barcode)).body).status, 'needs_location');
  assert.equal(stockUpdate, undefined);

  const change = await post('/api/scans', { action: 'set_scanner_mode', mode: 'add', location: 'Fridge' });
  assert.equal(change.statusCode, 200);
  assert.deepEqual(JSON.parse(change.body), { status: 'mode_changed', mode: 'add', location: 'Fridge' });

  const remove = await scan('PANTRY-MODE-REMOVE');
  assert.equal(remove.statusCode, 200);
  assert.deepEqual(JSON.parse(remove.body), { status: 'mode_changed', mode: 'remove', location: 'Fridge', auditId: 'legacy' });
  assert.deepEqual(JSON.parse((await scan('PANTRY-MODE-AUDIT')).body), {
    status: 'mode_changed', mode: 'audit', location: 'Fridge', auditId: 'legacy',
  });
  const { auditScan: found, ...matched } = JSON.parse((await scan(product.barcode)).body);
  assert.deepEqual(matched, {
    status: 'audit_matched', barcode: product.barcode, productName: 'Soup',
  });
  const { auditScan: missing, ...unmatched } = JSON.parse((await scan('000200')).body);
  assert.deepEqual(unmatched, {
    status: 'audit_unmatched', barcode: '000200',
  });
  assert.equal(found.matched, true);
  assert.equal(missing.matched, false);
  assert.equal(auditUpdate, 'AUDIT#000200');
  assert.deepEqual(JSON.parse((await scan('PANTRY-TEST-SCAN')).body), { status: 'test_scan', message: 'Scan successful' });
  assert.equal(auditUpdate, 'AUDIT#000200');
  assert.equal(stockUpdate, undefined);
  assert.deepEqual(expirationPrompts, []);
  const readFeed = () => handler({
    rawPath: '/api/state',
    queryStringParameters: { auditFeed: '1' },
    requestContext: { http: { method: 'GET' } },
  });
  const feed = await readFeed();
  assert.equal(feed.statusCode, 200);
  // Same timestamp, so the sort key decides: the higher id comes first.
  const feedScans = JSON.parse(feed.body).auditScans;
  assert.equal(feedScans.length, 2);
  assert.deepEqual(new Set(feedScans.map(scan => scan.id)), new Set([found.id, missing.id]));

  const stop = await post('/api/scans', { action: 'stop_audit', auditId: 'legacy' });
  assert.equal(stop.statusCode, 200);
  const stopped = JSON.parse(stop.body);
  assert.deepEqual(stopped, {
    status: 'audit_stopped', mode: 'add', location: 'Fridge', auditId: settings.auditId, auditScans: [], auditMisses: [],
  });
  assert.notEqual(stopped.auditId, 'legacy');
  assert.deepEqual(JSON.parse((await readFeed()).body), { auditId: stopped.auditId, auditScans: [] });

  const item = await scan(product.barcode);
  assert.equal(item.statusCode, 200);
  assert.equal(JSON.parse(item.body).event.location, 'Fridge');
  assert.deepEqual(stockUpdate, { Cabinets: 2, Fridge: 1 });
  assert.deepEqual(expirationPrompts, []);

  const scannerEvent = {
    pk: 'HOME#primary',
    sk: 'EVENT#2026-11-28T12:00:00.000Z#scanner-event',
    kind: 'event',
    id: 'scanner-event',
    productName: 'Soup',
    location: 'Fridge',
    delta: 1,
    source: 'scanner',
    at: '2026-11-28T12:00:00.000Z',
  };
  auditEntries.push(scannerEvent);
  const scannerFeed = await handler({
    rawPath: '/api/state',
    queryStringParameters: { scannerEvents: '1' },
    requestContext: { http: { method: 'GET' } },
  });
  assert.equal(scannerFeed.statusCode, 200);
  assert.deepEqual(JSON.parse(scannerFeed.body).events, [{
    id: 'scanner-event',
    productName: 'Soup',
    location: 'Fridge',
    delta: 1,
    source: 'scanner',
    at: '2026-11-28T12:00:00.000Z',
  }]);
});

test('scanner polling reads a recent window and exposes throttling as retryable', async t => {
  const cursor = '2026-11-28T12:00:30.000Z';
  const scannerEvent = { id: 's1', source: 'scanner', at: cursor };
  const queries = [];
  let throttle = false;
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof GetCommand) return {};
    assert(command instanceof QueryCommand);
    queries.push(command.input);
    if (throttle) throw Object.assign(new Error('Read capacity exceeded'), { name: 'ProvisionedThroughputExceededException' });
    const values = command.input.ExpressionAttributeValues;
    return { Items: values[':start'] || values[':prefix'] === 'EVENT#' ? [scannerEvent, { ...scannerEvent, source: 'app' }] : [] };
  });
  const get = queryStringParameters => handler({
    rawPath: '/api/state', queryStringParameters, requestContext: { http: { method: 'GET' } },
  });

  const feed = await get({ scannerEvents: '1', since: cursor });
  assert.equal(feed.statusCode, 200);
  const payload = JSON.parse(feed.body);
  assert.deepEqual(payload.events, [scannerEvent]);
  assert(Number.isFinite(Date.parse(payload.nextSince)));
  assert.equal(queries[0].ExpressionAttributeValues[':start'], 'EVENT#2026-11-28T12:00:10.000Z#');
  assert.equal(queries[0].ExpressionAttributeValues[':end'], 'EVENT$');
  assert.equal(queries[0].ConsistentRead, false);
  assert.equal(queries[0].Limit, undefined);

  assert.equal((await get({ recentActivity: '1' })).statusCode, 200);
  const history = queries.find(query => query.ExpressionAttributeValues[':prefix'] === 'EVENT#');
  assert.equal(history.Limit, 5);
  assert.equal(history.ScanIndexForward, false);
  assert.equal(history.ConsistentRead, false);
  assert.equal(queries.find(query => query.ExpressionAttributeValues[':prefix'] === 'PRODUCT#').ConsistentRead, true);

  throttle = true;
  t.mock.method(console, 'error', () => {});
  assert.equal((await get({ scannerEvents: '1', since: cursor })).statusCode, 503);
});
