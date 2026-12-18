import { randomUUID } from 'node:crypto';
import foodFacts from '../open-food-facts.cjs';
import { addProductLot, lotsWithDate, productLots, productsWithLots, validExpirationDate } from '../../src/expiration.js';
import { initialStock, locationName } from '../../src/locations.js';
import { clean, getItem, home, json, productRow, store } from './shared.mjs';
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
    getItem(key), getItem(pendingKey), fromExpiration ? getItem(expirationKey(expirationRequestId)) : null,
  ]) : input.productId ? [await getItem(key), null, null] : [];
  const pending = fromExpiration && !prompt?.afterAdd ? null : foundPending;
  if (input.productId && (!old || old.id !== input.productId)) return json(404, { error: 'This food no longer exists. Refresh and try again.' });
  if (fromExpiration && (prompt?.id !== expirationRequestId || prompt.barcode !== barcode)) return json(409, { error: 'This expiration prompt has already been handled.' });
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
    } : null, prompt);
    if (input.productId) return await editProduct(input, old, details, key, expirationDate, now, write);
    const saved = await store.update({ sk: key.sk }, { set: details, if: { createdAt: old.createdAt } });
    return json(201, { product: productRow(saved) });
  }
  const startingQuantity = fromExpiration && prompt?.afterAdd && input.pendingDelta === undefined
    ? Math.max(requestedQuantity, pending?.delta ?? pending?.count ?? 0) : requestedQuantity;
  const product = {
    id, barcode, ...details, ...initialStock(pending, details.location, startingQuantity, input.pendingDelta), createdAt: now,
  };
  // A food can come back with its old date, for example when an undo puts it back.
  if (expirationDate) {
    const quantity = Number(product.quantity || startingQuantity || 0);
    const lots = addProductLot(product, { expirationDate, quantity, location: product.location || details.location });
    Object.assign(product, productsWithLots(product, lots));
  }
  const operations = [{ type: 'put', sk: key.sk, item: { kind: 'product', ...product }, if: { exists: false } }];
  if (pending) operations.push(deletePending(pendingKey, pending));
  if (fromExpiration) operations.push(deleteExpirationRequest(expirationRequestId, barcode));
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
  let lots = productLots(old).map(lot => ({ ...lot }));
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
      if (lots.length) lots = lots.map(lot => (locationName(lot.location) === locationName(source) ? { ...lot, location: target } : lot));
      const movedProduct = { ...productRow(old), ...fields, id: old.id, barcode: old.barcode };
      operations.push(writeEvent(stockEvent(movedProduct, source, -moving, 'app', now)));
      operations.push(writeEvent(stockEvent(movedProduct, target, moving, 'app', now)));
    }
  }
  if (expirationDate !== undefined) {
    lots = lotsWithDate({ ...old, lots }, expirationDate, {
      quantity: old.quantity, location: target !== source ? target : old.location,
    });
  }
  if (lots.length && (expirationDate !== undefined || (target !== source && productLots(old).length))) {
    Object.assign(fields, productsWithLots(old, lots));
  }
  const condition = { id: input.productId, ...(old.revision ? { revision: old.revision } : { noRevision: true }) };
  operations.unshift({ type: 'update', sk: key.sk, set: fields, if: condition });
  try {
    await write(operations);
  } catch (error) {
    if (error.name === 'TransactionCanceledException') return json(409, { error: 'This food changed on another device. Refresh and try again.' });
    throw error;
  }
  return json(200, { product: productRow({ ...old, ...fields }) });
}
