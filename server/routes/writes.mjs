import { randomUUID } from 'node:crypto';
import { addProductLot, lotsWithDate, makeExpirationRequest, productLots, productsWithLots, validExpirationDate } from '../../src/expiration.js';
import { clean, getItem, home, json, productRow } from './shared.mjs';
import { canRetryTransaction, commitScan } from './transactions.mjs';

export const expirationKey = requestId => ({ pk: home, sk: `EXPIRATION#${requestId}` });

export function deleteExpirationRequest(requestId, barcode) {
  return {
    type: 'delete',
    sk: expirationKey(requestId).sk,
    if: { id: requestId, ...(barcode ? { barcode } : {}) },
  };
}

export function expirationPrompt(product, barcode, at, afterAdd = false, details = {}) {
  const id = randomUUID();
  const request = makeExpirationRequest(id, barcode, product, at, afterAdd, details);
  return {
    request: { ...request, lastScannedAt: at },
    operation: {
      type: 'put',
      sk: expirationKey(id).sk,
      item: { kind: 'expiration', ...request, lastScannedAt: at },
      if: { exists: false },
    },
  };
}

export async function queueExpirationRequest(write, product, barcode, at, receipt, afterAdd = false, details = {}) {
  const { request, operation } = expirationPrompt(product, barcode, at, afterAdd, details);
  return commitScan(write, receipt, { status: 'expiration_requested', request: receipt ? null : request }, operation);
}

// The dated groups to write when an expiration scan is answered.
export function expirationFieldsForProduct(product, expirationDate, prompt) {
  const lots = prompt?.afterAdd
    ? addProductLot(product, { expirationDate, quantity: prompt.quantity ?? 1, location: prompt.location })
    : productLots(product).length
      ? addProductLot(product, { expirationDate, quantity: 1, location: product.location })
      : lotsWithDate(product, expirationDate, { quantity: product.quantity, location: product.location });
  return productsWithLots(product, lots);
}

export async function resolveExpirationRequest(write, input, savedProduct, productDetails, prompt) {
  const barcode = clean(input.barcode);
  const { requestId, expirationDate } = input;
  const saving = input.action === 'save_expiration';
  if (!barcode || Buffer.byteLength(barcode) > 1000 || typeof requestId !== 'string' || !requestId) {
    return json(400, { error: 'An expiration scan is required.' });
  }
  if (saving && !validExpirationDate(expirationDate)) return json(400, { error: 'Enter a valid expiration date.' });

  const operations = [deleteExpirationRequest(requestId, barcode)];
  let fields = null;
  if (saving) {
    fields = { expirationDate };
    const product = savedProduct || await getItem({ pk: home, sk: `PRODUCT#${barcode}` });
    const requestPrompt = prompt || await getItem(expirationKey(requestId));
    if (product) Object.assign(fields, expirationFieldsForProduct(product, expirationDate, requestPrompt));
    if (productDetails) Object.assign(fields, productDetails, { revision: randomUUID() });
    operations.push({ type: 'update', sk: `PRODUCT#${barcode}`, set: fields, if: { exists: true } });
  }
  try {
    if (savedProduct) {
      await write(operations);
      const { revision, ...savedFields } = fields || {};
      return json(201, { product: { ...productRow(savedProduct), ...(saving && savedFields) } });
    }
    return await commitScan(write, null, { status: saving ? 'expiration_saved' : 'expiration_skipped' }, ...operations);
  } catch (error) {
    if (canRetryTransaction(error)) {
      return json(409, { error: 'The scan was already handled or the product is unavailable. Scan it again if needed.' });
    }
    throw error;
  }
}

// A pending record only changes when the caller saw the same version.
export function pendingCondition(pending) {
  if (!pending) return { exists: false };
  if (pending.revision) return { revision: pending.revision };
  return { noRevision: true, id: pending.id, count: pending.count, lastSeenAt: pending.lastSeenAt };
}

export function deletePending(key, pending) {
  return { type: 'delete', sk: key.sk, if: pendingCondition(pending) };
}

export function stockEvent(product, location, delta, source, at) {
  return { id: randomUUID(), productId: product.id, barcode: product.barcode, productName: product.name, location, delta, source, at };
}

export function writeEvent(event) {
  return { type: 'put', sk: `EVENT#${event.at}#${event.id}`, item: { kind: 'event', ...event } };
}

export function initialEvents(product, source, now) {
  return Object.entries(product.stockByLocation)
    .filter(([, quantity]) => quantity > 0)
    .map(([location, quantity]) => stockEvent(product, location, quantity, source, now));
}
