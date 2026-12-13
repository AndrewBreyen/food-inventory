import { randomUUID } from 'node:crypto';
import { makeExpirationRequest, validExpirationDate } from '../../src/expiration.js';
import { clean, getItem, home, json, pendingRow, productRow } from './shared.mjs';
import { canRetryTransaction, commitScan } from './transactions.mjs';

export const expirationKey = barcode => ({ pk: home, sk: `EXPIRATION#${barcode}` });

export function deleteExpirationRequest(barcode, requestId) {
  return { type: 'delete', sk: `EXPIRATION#${barcode}`, if: { id: requestId } };
}

export function expirationPrompt(product, barcode, at, afterAdd = false) {
  const request = makeExpirationRequest(randomUUID(), barcode, product, at, afterAdd);
  return {
    type: 'update',
    sk: `EXPIRATION#${barcode}`,
    ifNotExists: { id: request.id, requestedAt: at, afterAdd: false },
    set: {
      barcode,
      lastScannedAt: at,
      productName: request.productName,
      expirationDate: request.expirationDate,
      ...(afterAdd ? { afterAdd: true } : {}),
    },
  };
}

export async function queueExpirationRequest(write, product, barcode, at, receipt) {
  return commitScan(write, receipt, async () => {
    const queued = receipt ? null : await getItem(expirationKey(barcode));
    return { status: 'expiration_requested', request: queued ? pendingRow(queued) : null };
  }, expirationPrompt(product, barcode, at));
}

export async function resolveExpirationRequest(write, input, savedProduct, productDetails) {
  const barcode = clean(input.barcode);
  const { requestId, expirationDate } = input;
  const saving = input.action === 'save_expiration';
  if (!barcode || Buffer.byteLength(barcode) > 1000 || typeof requestId !== 'string' || !requestId) {
    return json(400, { error: 'An expiration scan is required.' });
  }
  if (saving && !validExpirationDate(expirationDate)) return json(400, { error: 'Enter a valid expiration date.' });

  const operations = [deleteExpirationRequest(barcode, requestId)];
  if (saving) {
    const fields = { expirationDate };
    if (productDetails) Object.assign(fields, productDetails, { revision: randomUUID() });
    operations.push({ type: 'update', sk: `PRODUCT#${barcode}`, set: fields, if: { exists: true } });
  }
  try {
    if (savedProduct) {
      await write(operations);
      return json(201, { product: { ...productRow(savedProduct), ...(saving && { ...productDetails, expirationDate }) } });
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
