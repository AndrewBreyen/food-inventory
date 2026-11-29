const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const { DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand } = require('@aws-sdk/lib-dynamodb');
const { handler } = require('../server/aws-handler.cjs');

test('Eyoyo Audit and Test report results, then Add resumes the previous destination', async t => {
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
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof GetCommand) {
      const { sk } = command.input.Key;
      return { Item: sk === 'SETTINGS#SCANNER' ? settings : sk === product.sk ? product : undefined };
    }
    if (command instanceof QueryCommand) {
      assert.equal(command.input.ExpressionAttributeValues[':prefix'], 'AUDITSCAN#');
      assert.equal(command.input.ScanIndexForward, false);
      return { Items: [...auditEntries].reverse() };
    }
    assert(command instanceof TransactWriteCommand);
    for (const { Update: update, Put: put } of command.input.TransactItems) {
      if (put?.Item.sk.startsWith('AUDITSCAN#')) auditEntries.push(put.Item);
      if (!update) continue;
      if (update.Key.sk === 'SETTINGS#SCANNER') {
        const values = update.ExpressionAttributeValues;
        settings = { ...settings, mode: values[':mode'] };
        if (Object.hasOwn(values, ':location')) settings.location = values[':location'];
      } else if (update.Key.sk === product.sk) {
        stockUpdate = update.ExpressionAttributeValues[':stock'];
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
  assert.deepEqual(JSON.parse(remove.body), { status: 'mode_changed', mode: 'remove', location: 'Fridge' });
  assert.deepEqual(JSON.parse((await scan('PANTRY-MODE-AUDIT')).body), {
    status: 'mode_changed', mode: 'audit', location: 'Fridge',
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
  const feed = await handler({
    rawPath: '/api/state',
    queryStringParameters: { auditFeed: '1' },
    requestContext: { http: { method: 'GET' } },
  });
  assert.equal(feed.statusCode, 200);
  assert.deepEqual(JSON.parse(feed.body).auditScans, [missing, found]);

  const resume = await scan('PANTRY-MODE-ADD');
  assert.equal(resume.statusCode, 200);
  assert.deepEqual(JSON.parse(resume.body), { status: 'mode_changed', mode: 'add', location: 'Fridge' });

  const item = await scan(product.barcode);
  assert.equal(item.statusCode, 200);
  assert.equal(JSON.parse(item.body).event.location, 'Fridge');
  assert.deepEqual(stockUpdate, { Cabinets: 2, Fridge: 1 });
});
