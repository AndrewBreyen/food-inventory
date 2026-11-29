const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } = require('@aws-sdk/lib-dynamodb');
const { handler } = require('../server/aws-handler.cjs');

test('a destination selected in Quick Scan applies to the next Eyoyo scan', async t => {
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
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof GetCommand) {
      return { Item: command.input.Key.sk === 'SETTINGS#SCANNER' ? settings : product };
    }
    assert(command instanceof TransactWriteCommand);
    for (const { Update: update } of command.input.TransactItems) {
      if (!update) continue;
      if (update.Key.sk === 'SETTINGS#SCANNER') {
        settings = { mode: update.ExpressionAttributeValues[':mode'], location: update.ExpressionAttributeValues[':location'] };
      } else {
        stockUpdate = update.ExpressionAttributeValues[':stock'];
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
  const change = await post('/api/scans', { action: 'set_scanner_mode', mode: 'add', location: 'Fridge' });
  assert.equal(change.statusCode, 200);
  assert.deepEqual(JSON.parse(change.body), { status: 'mode_changed', mode: 'add', location: 'Fridge' });

  const scan = await post('/api/integrations/home-assistant/scans', {
    barcode: product.barcode,
    eventId: '01M8G1EF6TPQT2351TT9YEWDA1',
  }, { authorization: `Bearer ${token}` });
  assert.equal(scan.statusCode, 200);
  assert.equal(JSON.parse(scan.body).event.location, 'Fridge');
  assert.deepEqual(stockUpdate, { Cabinets: 2, Fridge: 1 });
});
