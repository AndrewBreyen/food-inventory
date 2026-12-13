import { randomUUID } from 'node:crypto';
import { stockChange } from '../../src/locations.js';
import { expirationKey, stockEvent, writeEvent } from './writes.mjs';
import { getItem, home, json, productRow, tables } from './shared.mjs';
import { canRetryTransaction, commitScan } from './transactions.mjs';

// Adds or removes stock. It reads the product again when another device wins the race.
export async function applyStock(write, item, requestedDelta, source, now, receipt, requestedLocation) {
  const key = { pk: home, sk: item.sk };
  for (let attempt = 0; attempt < 5 && item; attempt++) {
    const { delta, location, quantity, stockByLocation } = stockChange(item, requestedDelta, requestedLocation);
    if (receipt && delta === 0) return commitScan(write, receipt, { status: 'nothing_to_remove' });
    const product = { ...productRow(item), quantity, stockByLocation, updatedAt: now };
    const event = stockEvent(product, location, delta, source, now);
    const previousRevision = item.revision ? 'revision = :previousRevision' : 'attribute_not_exists(revision)';
    const previousLocation = item.location === undefined ? 'attribute_not_exists(#location)' : '#location = :savedLocation';
    const condition = `attribute_exists(pk) AND ${previousRevision} AND ${previousLocation}`;
    const names = { '#location': 'location' };
    const values = {
      ...(item.revision ? { ':previousRevision': item.revision } : {}),
      ...(item.location === undefined ? {} : { ':savedLocation': item.location }),
    };
    const stockOperation = quantity === 0
      ? { Delete: { TableName: tables.products, Key: key, ConditionExpression: condition, ExpressionAttributeNames: names, ExpressionAttributeValues: values } }
      : { Update: {
        TableName: tables.products, Key: key,
        UpdateExpression: 'SET quantity = :quantity, stockByLocation = :stock, updatedAt = :updatedAt, revision = :revision',
        ConditionExpression: condition,
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: { ...values, ':quantity': quantity, ':stock': stockByLocation, ':updatedAt': now, ':revision': randomUUID() },
      } };
    const operations = [stockOperation, writeEvent(event)];
    if (quantity === 0 && product.barcode) operations.push({ Delete: { TableName: tables.scans, Key: expirationKey(product.barcode) } });
    try {
      return await commitScan(write, receipt, { product, event, status: quantity === 0 ? 'removed' : 'recorded' }, ...operations);
    } catch (error) {
      if (!canRetryTransaction(error)) throw error;
      item = await getItem(key);
    }
  }
  return json(409, { error: 'Stock changed on another device. Refresh and try again.' });
}
