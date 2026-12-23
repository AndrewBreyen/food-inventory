import { randomUUID } from 'node:crypto';
import { productFactsFor } from '../product-facts.mjs';
import { initialStock, pendingChange } from '../../src/locations.js';
import { applyStock } from './stock.mjs';
import { deleteExpirationRequest, deletePending, expirationKey, expirationPrompt, initialEvents, pendingCondition, writeEvent } from './writes.mjs';
import { currentSpace, expirationRows, getItem, home, json, pendingRow, productRow, store } from './shared.mjs';
import { canRetryTransaction, isConditionalFailure, isDuplicateScan } from './transactions.mjs';

// A scan of a barcode that is not a product yet. It counts up a pending scan and
// turns it into a product as soon as the name is known.
export async function applyPendingScan(write, productKey, barcode, amount, source, now, receipt, location, expiration = false, lookUp = true) {
  const space = currentSpace();
  const key = { pk: home, sk: `PENDING#${barcode}` };
  const productAbsent = { type: 'check', sk: productKey.sk, if: { exists: false } };
  const removing = amount < 0;

  for (let attempt = 0; attempt < 5; attempt++) {
    const pending = await getItem(key);
    const next = pendingChange(pending, removing ? -1 : 1, location, space);
    const condition = pendingCondition(pending);
    let change = { type: 'check', sk: key.sk, if: condition };
    if (!removing || next.delta > 0) {
      change = {
        type: 'update',
        sk: key.sk,
        if: condition,
        ifNotExists: { id: randomUUID(), barcode, firstSeenAt: now },
        set: {
          lastSeenAt: now,
          kind: 'pending',
          count: next.count,
          delta: next.delta,
          stockByLocation: next.stockByLocation,
          revision: randomUUID(),
        },
      };
    } else if (pending) {
      change = { type: 'delete', sk: key.sk, if: condition };
    }

    const operations = [productAbsent, change];
    if (removing && pending && next.delta === 0 && space.features.expiration && Buffer.byteLength(barcode) <= 1000) {
      const prompts = (await expirationRows()).filter(prompt => prompt.barcode === barcode && prompt.afterAdd);
      for (const prompt of prompts) operations.push(deleteExpirationRequest(prompt.id, barcode));
    }
    if (receipt) operations.unshift(receipt);
    try {
      await write(operations);
    } catch (error) {
      if (isDuplicateScan(error, receipt)) return json(200, { status: 'duplicate' });
      if (!canRetryTransaction(error)) throw error;
      const product = await getItem(productKey);
      if (product) return await applyStock(write, product, amount, source, now, receipt, { location, expiration });
      continue;
    }

    if (removing) {
      return json(200, pending ? { status: 'pending_removed', remaining: next.delta } : { status: 'nothing_to_remove' });
    }
    const saved = await getItem(key);
    const resolved = saved && await resolvePendingProduct(write, saved, source, expiration ? { location } : null, lookUp);
    if (resolved) {
      return json(200, {
        ...resolved,
        ...(resolved.status === 'needs_product' && { pending: pendingRow(saved) }),
      });
    }
    const product = await getItem(productKey);
    if (product) return json(200, { status: 'recorded', product: productRow(product) });
    if (saved) return json(200, { status: 'needs_product', pending: pendingRow(saved) });
  }
  return json(409, { error: 'This pending scan changed. Refresh and try again.' });
}

// Looks the barcode up once, saves the details on the pending scan, and then
// creates the product. Returns null when another writer takes over.
export async function resolvePendingProduct(write, pending, source, expiration = null, lookUp = true) {
  const space = currentSpace();
  const { canLookUpBarcode, lookUpBarcode } = productFactsFor(space);
  const { barcode, pk, sk, id } = pending;
  if (!lookUp || !space.features.lookup || !canLookUpBarcode(barcode)) return { status: 'needs_product', barcode, lookupStatus: 'not_attempted' };
  const key = { pk, sk };
  const productKey = { pk, sk: `PRODUCT#${barcode}` };
  try {
    if (!pending.productDetails) {
      const now = Date.now();
      if (pending.lookupAfter && pending.lookupAfter > now) return { status: 'needs_product', barcode, lookupStatus: 'deferred' };
      try {
        pending = await store.update(key, { set: { lookupAfter: now + 15 * 60 * 1000 }, if: { id } });
      } catch (error) {
        if (isConditionalFailure(error)) return { status: 'needs_product', barcode, lookupStatus: 'deferred' };
        throw error;
      }
      let details;
      try { details = await lookUpBarcode(barcode); }
      catch { return { status: 'needs_product', barcode, lookupStatus: 'unavailable' }; }
      if (!details) return { status: 'needs_product', barcode, lookupStatus: 'not_found' };

      pending = await store.update(key, { set: { productDetails: details }, if: { id } });
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      if (pending?.id !== id) return null;
      const details = pending.productDetails;
      const at = new Date().toISOString();
      const stock = initialStock(pending, space.defaultLocation, pending.delta ?? pending.count, undefined, space);
      const product = {
        id: barcode, barcode, name: details.name, brand: details.brand,
        category: space.categories.includes(details.category) ? details.category : 'Other',
        ...stock, unit: 'item', createdAt: at, updatedAt: at, catalogCode: details.code,
      };
      const events = initialEvents(product, source, at);
      const operations = [
        { type: 'put', sk: productKey.sk, item: { kind: 'product', ...product }, if: { exists: false } },
        deletePending(key, pending),
        ...events.map(writeEvent),
      ];
      const prompts = (await expirationRows()).filter(prompt => prompt.barcode === barcode);
      for (const prompt of prompts) operations.push({
        type: 'update',
        sk: expirationKey(prompt.id).sk,
        set: { productName: product.name },
        if: { id: prompt.id },
      });
      const newPrompt = expiration && space.features.expiration && product.quantity > 0
        ? expirationPrompt(product, barcode, at, true, { quantity: product.quantity, location: expiration.location || product.location })
        : null;
      if (newPrompt) operations.push(newPrompt.operation);
      try {
        await write(operations);
        return {
          product, event: events.length === 1 ? events[0] : undefined, status: 'recorded',
          ...(newPrompt?.request && { expirationRequest: newPrompt.request }),
        };
      } catch (error) {
        if (!canRetryTransaction(error)) throw error;
        if (error.CancellationReasons[0]?.Code === 'ConditionalCheckFailed') return null;
        pending = await getItem(key);
      }
    }
    return null;
  } catch (error) {
    if (error.name !== 'ConditionalCheckFailedException' && error.CancellationReasons?.[0]?.Code !== 'ConditionalCheckFailed') {
      console.warn('Pending product lookup failed', { name: error.name, message: error.message });
    }
    return { status: 'needs_product', barcode, lookupStatus: 'unavailable' };
  }
}
