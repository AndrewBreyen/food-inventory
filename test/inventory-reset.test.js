import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
process.env.INVENTORY_TABLE_NAME = 'Inventory';
const { handler } = await import('../server/aws-handler.mjs');

test('only an admin can clear inventory, and interrupted resets can finish without clearing new scans', async t => {
  const pk = 'HOME#primary';
  const resetKey = 'SETTINGS#RESET';
  const scannerKey = 'SETTINGS#SCANNER';
  const entries = new Map([
    [scannerKey, { pk, sk: scannerKey, mode: 'audit', location: 'Freezer', auditId: 'legacy' }],
    ['SCAN#receipt', { pk, sk: 'SCAN#receipt', expiresAt: 1900000000 }],
  ]);
  for (const prefix of ['PENDING#', 'EXPIRATION#', 'EVENT#', 'AUDIT#', 'AUDITSCAN#', 'AUDITMISS#', 'AUDITFEED#', 'LABEL#']) {
    entries.set(`${prefix}one`, { pk, sk: `${prefix}one` });
  }
  for (let index = 0; index < 10; index++) {
    const sk = `PRODUCT#${index}`;
    entries.set(sk, { pk, sk });
  }

  const calls = t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof GetCommand) return { Item: entries.get(command.input.Key.sk) };
    if (command instanceof UpdateCommand) {
      const values = command.input.ExpressionAttributeValues;
      if (command.input.UpdateExpression.includes('stopped =')) {
        const current = entries.get(resetKey);
        assert(current.leaseUntil <= values[':now']);
        const item = { ...current, active: false, stopped: true };
        entries.set(resetKey, item);
        return { Attributes: item };
      }
      assert.equal(command.input.ConditionExpression, 'attribute_not_exists(pk)');
      const item = { pk, sk: resetKey, id: values[':id'], active: true, step: 0, prefixIndex: 0, leaseUntil: values[':leaseUntil'] };
      entries.set(resetKey, item);
      return { Attributes: item };
    }
    if (command instanceof QueryCommand) {
      const { Limit, ProjectionExpression, ExpressionAttributeValues } = command.input;
      assert.equal(ProjectionExpression, 'pk, sk');
      assert.equal(ExpressionAttributeValues[':pk'], pk);
      const items = [...entries.values()].filter(row => row.sk.startsWith(ExpressionAttributeValues[':prefix']));
      return { Items: items.slice(0, Limit), LastEvaluatedKey: items.length > Limit ? items[Limit - 1] : undefined };
    }
    assert(command instanceof TransactWriteCommand);
    const [progress, ...changes] = command.input.TransactItems;
    const current = entries.get(resetKey);
    const values = progress.Update.ExpressionAttributeValues;
    assert.equal(current.id, values[':id']);
    assert.equal(current.step, values[':step']);
    assert.equal(current.active, true);
    assert(current.leaseUntil > values[':now']);
    assert.match(progress.Update.ConditionExpression, /step = :step/);
    entries.set(resetKey, {
      ...current, active: values[':active'], step: values[':next'], prefixIndex: values[':prefix'],
      leaseUntil: values[':leaseUntil'], scannerLocation: values[':location'],
    });
    for (const { Delete, Update } of changes) {
      if (Delete) entries.delete(Delete.Key.sk);
      if (Update) {
        assert.equal(Update.Key.sk, scannerKey);
        entries.set(scannerKey, { ...entries.get(scannerKey), mode: 'add', auditId: values[':id'] });
      }
    }
    return {};
  });

  const request = {
    action: 'delete_all_inventory', confirmation: 'DELETE ALL',
    id: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', previousId: null,
  };
  const admin = '[family, inventory-admins]';
  function post(body, groups) {
    return handler({
      rawPath: '/api/scans', body: JSON.stringify(body),
      requestContext: { http: { method: 'POST' }, authorizer: { jwt: { claims: { 'cognito:groups': groups } } } },
    });
  }

  assert.equal((await post(request, ['family', 'not-inventory-admins'])).statusCode, 403);
  assert.equal((await post({ ...request, confirmation: 'delete all' }, admin)).statusCode, 400);
  assert.equal(calls.mock.callCount(), 0);
  assert.deepEqual(JSON.parse((await post(request, admin)).body), { status: 'deleting', phase: 'products', deleted: 8 });
  assert.equal([...entries.keys()].filter(key => key.startsWith('PRODUCT#')).length, 2);
  assert.equal((await post({ action: 'set_scanner_mode', mode: 'remove' }, admin)).statusCode, 409);

  const state = await handler({
    rawPath: '/api/state',
    requestContext: { http: { method: 'GET' }, authorizer: { jwt: { claims: { 'cognito:groups': ['inventory-admins'] } } } },
  });
  assert.deepEqual(JSON.parse(state.body).inventoryReset, { id: request.id, active: true });

  let result;
  for (let step = 0; step < 12; step++) {
    result = JSON.parse((await post(request, admin)).body);
    if (result.status === 'inventory_deleted') break;
    assert.equal(result.status, 'deleting');
  }
  assert.deepEqual(result, { status: 'inventory_deleted', mode: 'add', location: 'Freezer', auditId: request.id });
  assert.deepEqual([...entries.keys()], [scannerKey, resetKey]);
  assert.equal(entries.get(scannerKey).mode, 'add');
  entries.set('PRODUCT#new-scan', { pk, sk: 'PRODUCT#new-scan' });
  assert.deepEqual(JSON.parse((await post(request, admin)).body), result);
  assert(entries.has('PRODUCT#new-scan'));

  const abandonedId = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
  entries.set(resetKey, { pk, sk: resetKey, id: abandonedId, active: true, leaseUntil: Date.now() - 1000 });
  const abandoned = { ...request, id: abandonedId, previousId: request.id };
  assert.equal((await post(abandoned, admin)).statusCode, 409);
  assert.equal(JSON.parse((await post({ barcode: 'PANTRY-TEST-SCAN', action: 'add' }, admin)).body).status, 'test_scan');
  assert.equal(entries.get(resetKey).stopped, true);
  assert.equal((await post(abandoned, admin)).statusCode, 409);
  assert(entries.has('PRODUCT#new-scan'));
});
