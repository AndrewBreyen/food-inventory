import { randomUUID } from 'node:crypto';
import { productFactsFor } from '../product-facts.mjs';
import { addProductLot, lotsWithDate, mergeLots, productLots, productsWithLots, validExpirationDate } from '../../src/expiration.js';
import { initialStock, locationName } from '../../src/locations.js';
import { parseProductInput } from '../validation.mjs';
import { currentSpace, getItem, home, json, livePrompt, productRow, store } from './shared.mjs';
import { deleteExpirationRequest, deletePending, expirationKey, initialEvents, resolveExpirationRequest, stockEvent, writeEvent } from './writes.mjs';

export async function productLookupRoute(path) {
  const space = currentSpace();
  const { canLookUpBarcode, lookUpBarcode } = productFactsFor(space);
  const barcode = path.slice('/api/products/lookup/'.length);
  if (!canLookUpBarcode(barcode)) return json(200, { details: null });
  try {
    return json(200, { details: await lookUpBarcode(barcode) });
  } catch {
    return json(503, { error: `${space.lookupSite.name} is unavailable right now.` });
  }
}

// Returns the first place where dated groups hold more units than stock, or null.
function overflowLocation(lots, stockByLocation) {
  const totals = new Map();
  for (const lot of lots) totals.set(lot.location, (totals.get(lot.location) || 0) + lot.quantity);
  for (const [location, quantity] of totals) {
    if (quantity > Number(stockByLocation[location] || 0)) return location;
  }
  return null;
}

// POST /api/products: create, edit, or answer an expiration prompt.
export async function productsRoute(input, write) {
  const space = currentSpace();
  const parsed = parseProductInput(input);
  if (!parsed.ok) return json(400, { error: parsed.error });
  if (!space.features.expiration && ['expirationDate', 'lots', 'expirationRequestId'].some(field => input[field] !== undefined)) {
    return json(400, { error: `Expiration dates are not available in ${space.name}.` });
  }
  const { barcode, quantity: requestedQuantity, pendingDelta, productId, expirationRequestId, lots: requestedLots } = parsed.values;
  const { expirationDate } = input;
  const fromExpiration = expirationRequestId !== undefined;
  if (fromExpiration && (!barcode || !expirationRequestId)) return json(400, { error: 'An expiration scan is required.' });
  if (expirationDate !== undefined && !validExpirationDate(expirationDate)) return json(400, { error: 'Enter a valid expiration date.' });
  const now = new Date().toISOString();
  const id = barcode || productId || randomUUID();
  const key = { pk: home, sk: `PRODUCT#${id}` };
  const pendingKey = { pk: home, sk: `PENDING#${barcode}` };
  const [old, foundPending, storedPrompt] = barcode ? await Promise.all([
    getItem(key), getItem(pendingKey), fromExpiration ? getItem(expirationKey(expirationRequestId)) : null,
  ]) : productId ? [await getItem(key), null, null] : [];
  const prompt = fromExpiration ? livePrompt(storedPrompt) : null;
  const pending = fromExpiration && !prompt?.afterAdd ? null : foundPending;
  if (productId && (!old || old.id !== productId)) return json(404, { error: `This ${space.item} no longer exists. Refresh and try again.` });
  if (fromExpiration && (prompt?.id !== expirationRequestId || prompt.barcode !== barcode)) return json(409, { error: 'This expiration prompt has already been handled.' });
  if (fromExpiration && !prompt.afterAdd && !expirationDate) return json(400, { error: 'Enter a valid expiration date.' });
  const details = {
    name: parsed.values.name,
    brand: parsed.values.brand || '',
    category: parsed.values.category || old?.category || 'Other',
    location: locationName(parsed.values.location || old?.location, space) || space.defaultLocation,
    unit: parsed.values.unit || old?.unit || 'item',
    updatedAt: now,
  };
  if (old) {
    if (fromExpiration) return resolveExpirationRequest(write, {
      action: expirationDate ? 'save_expiration' : 'skip_expiration', barcode, requestId: expirationRequestId, expirationDate,
    }, old, expirationDate ? {
      name: details.name, brand: details.brand, category: details.category,
      unit: details.unit, updatedAt: now,
    } : null, prompt);
    if (productId) return await editProduct({ productId, moveStockFrom: parsed.values.moveStockFrom, lots: parsed.values.lots }, old, details, key, expirationDate, now, write, space);
    const saved = await store.update({ sk: key.sk }, { set: details, if: { createdAt: old.createdAt } });
    return json(201, { product: productRow(saved) });
  }
  const startingQuantity = fromExpiration && prompt?.afterAdd && pendingDelta === undefined
    ? Math.max(requestedQuantity, pending?.delta ?? pending?.count ?? 0) : requestedQuantity;
  const product = {
    id, barcode, ...details, ...initialStock(pending, details.location, startingQuantity, pendingDelta, space), createdAt: now,
  };
  // A food can come back with its old dates, for example when an undo puts it back.
  if (requestedLots !== undefined) {
    const lots = mergeLots(requestedLots.map(lot => ({
      ...lot,
      location: locationName(lot.location, space) || product.location || details.location,
    })));
    const location = overflowLocation(lots, product.stockByLocation);
    if (location) return json(400, { error: `Expiration dates for ${location} cannot exceed the stock there.` });
    Object.assign(product, productsWithLots(product, lots));
  } else if (expirationDate) {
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

async function editProduct(input, old, details, key, expirationDate, now, write, space) {
  const fields = {
    name: details.name, brand: details.brand, category: details.category, unit: details.unit,
    updatedAt: now, revision: randomUUID(),
  };
  const stockByLocation = { ...(old.stockByLocation || { [locationName(old.location, space) || space.defaultLocation]: Number(old.quantity || 0) }) };
  const requestedSource = input.moveStockFrom || old.location;
  const source = Object.hasOwn(stockByLocation, requestedSource)
    ? requestedSource
    : Object.keys(stockByLocation).find(name => locationName(name, space) === locationName(requestedSource, space)) || Object.keys(stockByLocation)[0] || locationName(requestedSource, space) || space.defaultLocation;
  const primarySource = Object.hasOwn(stockByLocation, old.location)
    ? old.location
    : Object.keys(stockByLocation).find(name => locationName(name, space) === locationName(old.location, space)) || old.location;
  const target = details.location;
  const operations = [];
  let lots = mergeLots(productLots(old));
  let moved = false;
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
      moved = true;
      if (source === primarySource) fields.location = target;
      if (lots.length) lots = mergeLots(lots.map(lot => (locationName(lot.location, space) === locationName(source, space) ? { ...lot, location: target } : lot)));
      const movedProduct = { ...productRow(old), ...fields, id: old.id, barcode: old.barcode };
      operations.push(writeEvent(stockEvent(movedProduct, source, -moving, 'app', now)));
      operations.push(writeEvent(stockEvent(movedProduct, target, moving, 'app', now)));
    }
  }
  if (input.lots !== undefined) {
    lots = mergeLots(input.lots.map(lot => {
      const location = moved && locationName(lot.location, space) === locationName(source, space) ? target : locationName(lot.location, space) || target;
      return { ...lot, location };
    }));
    const location = overflowLocation(lots, stockByLocation);
    if (location) return json(400, { error: `Expiration dates for ${location} cannot exceed the stock there.` });
    Object.assign(fields, productsWithLots(old, lots));
  } else if (expirationDate !== undefined) {
    lots = lotsWithDate({ ...old, lots }, expirationDate, {
      quantity: old.quantity, location: target !== source ? target : old.location,
    });
    if (lots.length) Object.assign(fields, productsWithLots(old, lots));
  } else if (moved && productLots(old).length) {
    Object.assign(fields, productsWithLots(old, lots));
  }
  const condition = { id: input.productId, ...(old.revision ? { revision: old.revision } : { noRevision: true }) };
  operations.unshift({ type: 'update', sk: key.sk, set: fields, if: condition });
  try {
    await write(operations);
  } catch (error) {
    if (error.name === 'TransactionCanceledException') return json(409, { error: `This ${space.item} changed on another device. Refresh and try again.` });
    throw error;
  }
  return json(200, { product: productRow({ ...old, ...fields }) });
}
