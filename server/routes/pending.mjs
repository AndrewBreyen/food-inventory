import { randomUUID } from 'node:crypto';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import foodFacts from '../open-food-facts.cjs';
import { initialStock, pendingChange } from '../../src/locations.js';
import { applyStock } from './stock.mjs';
import { deleteExpirationRequest, deletePending, expirationKey, initialEvents, pendingCondition, writeEvent } from './writes.mjs';
import { db, getItem, home, json, pendingRow, productRow, tables } from './shared.mjs';
import { canRetryTransaction, isConditionalFailure, isDuplicateScan } from './transactions.mjs';

const { canLookUpBarcode, lookUpBarcode } = foodFacts;

// A scan of a barcode that is not a product yet. It counts up a pending scan and
// turns it into a product as soon as the name is known.
export async function applyPendingScan(write, productKey, barcode, amount, source, now, receipt, location) {
  const key = { pk: home, sk: `PENDING#${barcode}` };
  const productAbsent = { ConditionCheck: { TableName: tables.products, Key: productKey, ConditionExpression: 'attribute_not_exists(pk)' } };
  const removing = amount < 0;

  for (let attempt = 0; attempt < 5; attempt++) {
    const pending = await getItem(key);
    const next = pendingChange(pending, removing ? -1 : 1, location);
    const condition = pendingCondition(key, pending);
    let change = { ConditionCheck: condition };
    if (!removing || next.delta > 0) {
      change = { Update: {
        ...condition,
        UpdateExpression: 'SET id = if_not_exists(id, :newId), barcode = if_not_exists(barcode, :barcode), firstSeenAt = if_not_exists(firstSeenAt, :now), lastSeenAt = :now, #kind = :kind, #count = :newCount, delta = :remaining, stockByLocation = :stock, revision = :revision',
        ExpressionAttributeNames: { ...condition.ExpressionAttributeNames, '#count': 'count', '#kind': 'kind' },
        ExpressionAttributeValues: {
          ...condition.ExpressionAttributeValues,
          ':newId': randomUUID(),
          ':barcode': barcode,
          ':newCount': next.count,
          ':remaining': next.delta,
          ':stock': next.stockByLocation,
          ':revision': randomUUID(),
          ':kind': 'pending',
          ':now': now,
        },
      } };
    } else if (pending) {
      change = { Delete: condition };
    }

    const operations = [productAbsent, change];
    if (removing && pending && next.delta === 0 && Buffer.byteLength(barcode) <= 1000) {
      const prompt = await getItem(expirationKey(barcode));
      if (prompt?.afterAdd) operations.push(deleteExpirationRequest(barcode, prompt.id));
    }
    if (receipt) operations.unshift(receipt);
    try {
      await write(operations);
    } catch (error) {
      if (isDuplicateScan(error, receipt)) return json(200, { status: 'duplicate' });
      if (!canRetryTransaction(error)) throw error;
      const product = await getItem(productKey);
      if (product) return await applyStock(write, product, amount, source, now, receipt, location);
      continue;
    }

    if (removing) {
      return json(200, pending ? { status: 'pending_removed', remaining: next.delta } : { status: 'nothing_to_remove' });
    }
    const saved = await getItem(key);
    const resolved = saved && await resolvePendingProduct(write, saved, source);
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
export async function resolvePendingProduct(write, pending, source) {
  const { barcode, pk, sk, id } = pending;
  if (!canLookUpBarcode(barcode)) return { status: 'needs_product', barcode, lookupStatus: 'not_attempted' };
  const key = { pk, sk };
  const productKey = { pk, sk: `PRODUCT#${barcode}` };
  try {
    if (!pending.productDetails) {
      const now = Date.now();
      try {
        await db.send(new UpdateCommand({
          TableName: tables.scans,
          Key: key,
          UpdateExpression: 'SET lookupAfter = :later',
          ConditionExpression: 'id = :id AND attribute_not_exists(productDetails) AND (attribute_not_exists(lookupAfter) OR lookupAfter <= :now)',
          ExpressionAttributeValues: { ':id': id, ':now': now, ':later': now + 15 * 60 * 1000 },
        }));
      } catch (error) {
        if (isConditionalFailure(error)) return { status: 'needs_product', barcode, lookupStatus: 'deferred' };
        throw error;
      }
      let details;
      try { details = await lookUpBarcode(barcode); }
      catch { return { status: 'needs_product', barcode, lookupStatus: 'unavailable' }; }
      if (!details) return { status: 'needs_product', barcode, lookupStatus: 'not_found' };

      const updated = await db.send(new UpdateCommand({
        TableName: tables.scans,
        Key: key,
        UpdateExpression: 'SET productDetails = :details',
        ConditionExpression: 'id = :id AND attribute_not_exists(productDetails)',
        ExpressionAttributeValues: { ':id': id, ':details': details },
        ReturnValues: 'ALL_NEW',
      }));
      pending = updated.Attributes;
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      if (pending?.id !== id) return null;
      const details = pending.productDetails;
      const at = new Date().toISOString();
      const stock = initialStock(pending, 'Pantry', pending.delta ?? pending.count);
      const product = {
        id: barcode, barcode, name: details.name, brand: details.brand, category: details.category || 'Other',
        ...stock, unit: 'item', createdAt: at, updatedAt: at, catalogCode: details.code,
      };
      const events = initialEvents(product, source, at);
      const operations = [
        { Put: { TableName: tables.products, Item: { ...productKey, kind: 'product', ...product }, ConditionExpression: 'attribute_not_exists(pk)' } },
        deletePending(key, pending),
        ...events.map(writeEvent),
      ];
      const prompt = await getItem(expirationKey(barcode));
      if (prompt) operations.push({ Update: {
        TableName: tables.scans, Key: expirationKey(barcode),
        UpdateExpression: 'SET productName = :name', ConditionExpression: 'id = :id',
        ExpressionAttributeValues: { ':name': product.name, ':id': prompt.id },
      } });
      try {
        await write(operations);
        return { product, event: events.length === 1 ? events[0] : undefined, status: 'recorded' };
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
