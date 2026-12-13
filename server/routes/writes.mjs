import { randomUUID } from 'node:crypto';
import { makeExpirationRequest, validExpirationDate } from '../../src/expiration.js';
import { home, tables, clean, getItem, json, pendingRow, productRow } from './shared.mjs';
import { canRetryTransaction, commitScan } from './transactions.mjs';

export const expirationKey = barcode => ({ pk: home, sk: `EXPIRATION#${barcode}` });

export function deleteExpirationRequest(barcode, requestId) {
  return { Delete: {
    TableName: tables.scans, Key: expirationKey(barcode),
    ConditionExpression: 'id = :id',
    ExpressionAttributeValues: { ':id': requestId },
  } };
}

export function expirationPrompt(product, barcode, at, afterAdd = false) {
  const request = makeExpirationRequest(randomUUID(), barcode, product, at, afterAdd);
  return { Update: {
    TableName: tables.scans, Key: expirationKey(barcode),
    UpdateExpression: `SET id = if_not_exists(id, :id), barcode = :barcode, requestedAt = if_not_exists(requestedAt, :at), lastScannedAt = :at, productName = :productName, expirationDate = :date, afterAdd = ${afterAdd ? ':afterAdd' : 'if_not_exists(afterAdd, :afterAdd)'}`,
    ExpressionAttributeValues: {
      ':id': request.id, ':barcode': barcode, ':at': at,
      ':productName': request.productName, ':date': request.expirationDate, ':afterAdd': afterAdd,
    },
  } };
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
    operations.push({ Update: {
      TableName: tables.products, Key: { pk: home, sk: `PRODUCT#${barcode}` },
      ConditionExpression: 'attribute_exists(pk)',
      UpdateExpression: `SET ${Object.keys(fields).map(field => `#${field} = :${field}`).join(', ')}`,
      ExpressionAttributeNames: Object.fromEntries(Object.keys(fields).map(field => [`#${field}`, field])),
      ExpressionAttributeValues: Object.fromEntries(Object.entries(fields).map(([field, value]) => [`:${field}`, value])),
    } });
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

export function pendingCondition(key, pending) {
  const item = { TableName: tables.scans, Key: key };
  if (!pending) return { ...item, ConditionExpression: 'attribute_not_exists(pk)' };
  if (pending.revision) {
    return { ...item, ConditionExpression: 'revision = :previousRevision', ExpressionAttributeValues: { ':previousRevision': pending.revision } };
  }
  return {
    ...item,
    ConditionExpression: 'attribute_not_exists(revision) AND id = :id AND #count = :count AND lastSeenAt = :lastSeenAt',
    ExpressionAttributeNames: { '#count': 'count' },
    ExpressionAttributeValues: { ':id': pending.id, ':count': pending.count, ':lastSeenAt': pending.lastSeenAt },
  };
}

export function deletePending(key, pending) {
  return { Delete: pendingCondition(key, pending) };
}

export function stockEvent(product, location, delta, source, at) {
  return { id: randomUUID(), productId: product.id, barcode: product.barcode, productName: product.name, location, delta, source, at };
}

export function writeEvent(event) {
  return { Put: { TableName: tables.events, Item: { pk: home, sk: `EVENT#${event.at}#${event.id}`, kind: 'event', ...event } } };
}

export function initialEvents(product, source, now) {
  return Object.entries(product.stockByLocation)
    .filter(([, quantity]) => quantity > 0)
    .map(([location, quantity]) => stockEvent(product, location, quantity, source, now));
}
