import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { updateValue } from './fake-dynamodb.js';

process.env.PRODUCTS_TABLE_NAME = 'Products';
process.env.EVENTS_TABLE_NAME = 'Events';
process.env.SCANS_TABLE_NAME = 'Scans';
process.env.SETTINGS_TABLE_NAME = 'Settings';
const { handler } = await import('../server/aws-handler.mjs');

test('editing a food updates its details without changing stock or location', async t => {
  const product = {
    pk: 'HOME#primary', sk: 'PRODUCT#000123', id: '000123', barcode: '000123',
    name: 'Old name', brand: 'Old brand', category: 'Other', unit: 'bag',
    location: 'Cabinets', quantity: 4, stockByLocation: { Cabinets: 3, Freezer: 1 },
    createdAt: '2026-01-01T00:00:00.000Z', revision: 'revision-1',
  };
  let savedProduct;
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof GetCommand) {
      if (command.input.Key.sk === product.sk) return { Item: product };
      return {};
    }
    assert(command instanceof TransactWriteCommand);
    const update = command.input.TransactItems.find(item => item.Update)?.Update;
    assert.ok(update);
    assert.equal(update.TableName, 'Products');
    assert.match(update.ConditionExpression, /Id = /);
    savedProduct = { ...product };
    for (const name of Object.values(update.ExpressionAttributeNames)) {
      const value = updateValue(update, name);
      if (value !== undefined) savedProduct[name] = value;
    }
    return { Attributes: savedProduct };
  });

  const response = await handler({
    rawPath: '/api/products',
    body: JSON.stringify({
      productId: product.id, barcode: product.barcode, name: 'New name',
      brand: 'New brand', category: 'Snacks', unit: 'box',
    }),
    requestContext: { http: { method: 'POST' } },
  });

  assert.equal(response.statusCode, 200);
  const { updatedAt, ...saved } = JSON.parse(response.body).product;
  assert.equal(Number.isNaN(Date.parse(updatedAt)), false);
  assert.deepEqual(saved, {
    id: product.id, barcode: product.barcode, name: 'New name', brand: 'New brand',
    category: 'Snacks', unit: 'box', location: 'Cabinets', quantity: 4,
    stockByLocation: { Cabinets: 3, Freezer: 1 }, createdAt: product.createdAt,
  });
  assert.equal(savedProduct.location, 'Cabinets');
  assert.equal(savedProduct.quantity, 4);
  assert.deepEqual(savedProduct.stockByLocation, { Cabinets: 3, Freezer: 1 });
});
