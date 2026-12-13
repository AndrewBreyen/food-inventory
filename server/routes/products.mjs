import { randomUUID } from 'node:crypto';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import foodFacts from '../open-food-facts.cjs';
import { validExpirationDate } from '../../src/expiration.js';
import { initialStock, locationName } from '../../src/locations.js';
import { clean, db, getItem, home, json, productRow, tables } from './shared.mjs';
import { deleteExpirationRequest, deletePending, expirationKey, initialEvents, resolveExpirationRequest, stockEvent, writeEvent } from './writes.mjs';

const { canLookUpBarcode, lookUpBarcode } = foodFacts;

export async function productLookupRoute(path) {
  const barcode = path.slice('/api/products/lookup/'.length);
  if (!canLookUpBarcode(barcode)) return json(200, { details: null });
  try {
    return json(200, { details: await lookUpBarcode(barcode) });
  } catch {
    return json(503, { error: 'Open Food Facts is unavailable right now.' });
  }
}

// POST /api/products: create, edit, or answer an expiration prompt.
export async function productsRoute(input, write) {
  const barcode = clean(input.barcode);
  const { expirationRequestId, expirationDate } = input;
  const fromExpiration = expirationRequestId !== undefined;
  if (!input.name?.trim()) return json(400, { error: 'Product name is required.' });
  if (fromExpiration && (!barcode || Buffer.byteLength(barcode) > 1000 || typeof expirationRequestId !== 'string' || !expirationRequestId)) {
    return json(400, { error: 'An expiration scan is required.' });
  }
  if (expirationDate !== undefined && !validExpirationDate(expirationDate)) return json(400, { error: 'Enter a valid expiration date.' });
  const requestedQuantity = Math.max(0, Number(input.quantity || 0));
  if (!Number.isFinite(requestedQuantity)) return json(400, { error: 'Enter a valid quantity.' });
  const now = new Date().toISOString();
  const id = barcode || input.productId || randomUUID();
  const key = { pk: home, sk: `PRODUCT#${id}` };
  const pendingKey = { pk: home, sk: `PENDING#${barcode}` };
  const [old, foundPending, prompt] = barcode ? await Promise.all([
    getItem(key), getItem(pendingKey), fromExpiration ? getItem(expirationKey(barcode)) : null,
  ]) : input.productId ? [await getItem(key), null, null] : [];
  const pending = fromExpiration && !prompt?.afterAdd ? null : foundPending;
  if (input.productId && (!old || old.id !== input.productId)) return json(404, { error: 'This food no longer exists. Refresh and try again.' });
  if (fromExpiration && prompt?.id !== expirationRequestId) return json(409, { error: 'This expiration prompt has already been handled.' });
  if (fromExpiration && !prompt.afterAdd && !expirationDate) return json(400, { error: 'Enter a valid expiration date.' });
  const details = {
    name: input.name.trim(), brand: (input.brand || '').trim(), category: input.category || old?.category || 'Other',
    location: locationName(input.location || old?.location) || 'Cabinets', unit: input.unit || old?.unit || 'item', updatedAt: now,
  };
  if (old) {
    if (fromExpiration) return resolveExpirationRequest(write, {
      action: expirationDate ? 'save_expiration' : 'skip_expiration', barcode, requestId: expirationRequestId, expirationDate,
    }, old, expirationDate ? {
      name: details.name, brand: details.brand, category: details.category,
      unit: details.unit, updatedAt: now,
    } : null);
    if (input.productId) return await editProduct(input, old, details, key, expirationDate, now, write);
    const fields = Object.entries(details);
    const result = await db.send(new UpdateCommand({
      TableName: tables.products, Key: key,
      UpdateExpression: `SET ${fields.map(([field]) => `#${field} = :${field}`).join(', ')}`,
      ConditionExpression: 'createdAt = :createdAt',
      ExpressionAttributeNames: Object.fromEntries(fields.map(([field]) => [`#${field}`, field])),
      ExpressionAttributeValues: { ...Object.fromEntries(fields.map(([field, value]) => [`:${field}`, value])), ':createdAt': old.createdAt },
      ReturnValues: 'ALL_NEW',
    }));
    return json(201, { product: productRow(result.Attributes) });
  }
  const startingQuantity = fromExpiration && prompt?.afterAdd && input.pendingDelta === undefined
    ? Math.max(requestedQuantity, pending?.delta ?? pending?.count ?? 0) : requestedQuantity;
  const product = {
    id, barcode, ...details, ...initialStock(pending, details.location, startingQuantity, input.pendingDelta), createdAt: now,
    ...(fromExpiration && expirationDate && { expirationDate }),
  };
  const operations = [{ Put: { TableName: tables.products, Item: { ...key, kind: 'product', ...product }, ConditionExpression: 'attribute_not_exists(pk)' } }];
  if (pending) operations.push(deletePending(pendingKey, pending));
  if (fromExpiration) operations.push(deleteExpirationRequest(barcode, expirationRequestId));
  operations.push(...initialEvents(product, 'setup', now).map(writeEvent));
  try {
    await write(operations);
  } catch (error) {
    if (error.name === 'TransactionCanceledException') return json(409, { error: 'Inventory changed while saving. Refresh and try again.' });
    throw error;
  }
  return json(201, { product });
}

async function editProduct(input, old, details, key, expirationDate, now, write) {
  const fields = {
    name: details.name, brand: details.brand, category: details.category, unit: details.unit,
    updatedAt: now, revision: randomUUID(),
  };
  if (expirationDate !== undefined) fields.expirationDate = expirationDate;
  const stockByLocation = { ...(old.stockByLocation || { [locationName(old.location) || 'Cabinets']: Number(old.quantity || 0) }) };
  const requestedSource = input.moveStockFrom || old.location;
  const source = Object.hasOwn(stockByLocation, requestedSource)
    ? requestedSource
    : Object.keys(stockByLocation).find(name => locationName(name) === locationName(requestedSource)) || Object.keys(stockByLocation)[0] || locationName(requestedSource) || 'Cabinets';
  const primarySource = Object.hasOwn(stockByLocation, old.location)
    ? old.location
    : Object.keys(stockByLocation).find(name => locationName(name) === locationName(old.location)) || old.location;
  const target = details.location;
  const operations = [];
  if (target !== source) {
    const moving = Number(stockByLocation[source] || 0);
    if (moving > 0) {
      delete stockByLocation[source];
      stockByLocation[target] = Number(stockByLocation[target] || 0) + moving;
    }
    const quantity = Object.values(stockByLocation).reduce((sum, value) => sum + Number(value || 0), 0);
    fields.stockByLocation = stockByLocation;
    fields.quantity = quantity;
    if (moving > 0) {
      if (source === primarySource) fields.location = target;
      const movedProduct = { ...productRow(old), ...fields, id: old.id, barcode: old.barcode };
      operations.push(writeEvent(stockEvent(movedProduct, source, -moving, 'app', now)));
      operations.push(writeEvent(stockEvent(movedProduct, target, moving, 'app', now)));
    }
  }
  const names = Object.fromEntries(Object.keys(fields).map(field => [`#${field}`, field]));
  const values = Object.fromEntries(Object.entries(fields).map(([field, value]) => [`:${field}`, value]));
  const revisionCondition = old.revision ? 'revision = :savedRevision' : 'attribute_not_exists(revision)';
  if (old.revision) values[':savedRevision'] = old.revision;
  operations.unshift({ Update: {
    TableName: tables.products, Key: key,
    UpdateExpression: `SET ${Object.keys(fields).map(field => `#${field} = :${field}`).join(', ')}`,
    ConditionExpression: `id = :productId AND ${revisionCondition}`,
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: { ...values, ':productId': input.productId },
  } });
  try {
    await write(operations);
  } catch (error) {
    if (error.name === 'TransactionCanceledException') return json(409, { error: 'This food changed on another device. Refresh and try again.' });
    throw error;
  }
  return json(200, { product: productRow({ ...old, ...fields }) });
}
