import { randomUUID } from 'node:crypto';
import { stockChange } from '../../src/locations.js';
import { stockEvent, writeEvent } from './writes.mjs';
import { getItem, home, json, productRow } from './shared.mjs';
import { canRetryTransaction, commitScan } from './transactions.mjs';

// Adds or removes stock. It reads the product again when another device wins the race.
export async function applyStock(write, item, requestedDelta, source, now, receipt, requestedLocation) {
  const key = { pk: home, sk: item.sk };
  for (let attempt = 0; attempt < 5 && item; attempt++) {
    const { delta, location, quantity, stockByLocation } = stockChange(item, requestedDelta, requestedLocation);
    if (receipt && delta === 0) return commitScan(write, receipt, { status: 'nothing_to_remove' });
    const product = { ...productRow(item), quantity, stockByLocation, updatedAt: now };
    const event = stockEvent(product, location, delta, source, now);
    const condition = {
      exists: true,
      ...(item.revision ? { revision: item.revision } : { noRevision: true }),
      ...(item.location === undefined ? {} : { location: item.location }),
    };
    const stockOperation = quantity === 0
      ? { type: 'delete', sk: key.sk, if: condition }
      : {
        type: 'update',
        sk: key.sk,
        set: { quantity, stockByLocation, updatedAt: now, revision: randomUUID() },
        if: condition,
      };
    const operations = [stockOperation, writeEvent(event)];
    if (quantity === 0 && product.barcode) operations.push({ type: 'delete', sk: `EXPIRATION#${product.barcode}` });
    try {
      return await commitScan(write, receipt, { product, event, status: quantity === 0 ? 'removed' : 'recorded' }, ...operations);
    } catch (error) {
      if (!canRetryTransaction(error)) throw error;
      item = await getItem(key);
    }
  }
  return json(409, { error: 'Stock changed on another device. Refresh and try again.' });
}
