import { validExpirationDate } from '../src/expiration.js';
import { isWasteReason } from '../src/waste.js';

// Boundary checks for request bodies. Routes return the first error as a 400
// before they read or write inventory records.
export const limits = {
  quantity: 9999,
  name: 120,
  brand: 80,
  category: 60,
  unit: 30,
  location: 80,
  productIdBytes: 1016,
  barcodeBytes: 1000,
  wasteReason: 20,
  wasteNote: 200,
  wasteRequestId: 128,
  revision: 200,
};

const failure = error => ({ ok: false, error });
const success = value => ({ ok: true, value });

function text(input, field, label, max, { required = false } = {}) {
  const value = input[field];
  if (value === undefined || value === null) {
    return required ? failure(`${label} is required.`) : success(undefined);
  }
  if (typeof value !== 'string') return failure(`${label} must be text.`);
  const trimmed = value.trim();
  if (required && !trimmed) return failure(`${label} is required.`);
  if (trimmed.length > max) return failure(`${label} must be ${max} characters or fewer.`);
  return success(trimmed);
}

export function parseQuantity(value, { min = 0, max = limits.quantity, fallback, error = 'Enter a valid quantity.' } = {}) {
  if (value === undefined || value === null || value === '') {
    return fallback === undefined ? failure(error) : success(fallback);
  }
  let number;
  if (typeof value === 'number') number = value;
  else if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) number = Number(value.trim());
  else return failure(error);
  if (!Number.isInteger(number) || number < min || number > max) return failure(error);
  return success(number);
}

export function parseBarcode(value, { required = false, mode = 'clean' } = {}) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') return failure('Barcode must be text.');
  const barcode = mode === 'clean' ? value.replace(/\s/g, '') : value.trim();
  if (required && !barcode) return failure('Barcode is required.');
  if (Buffer.byteLength(barcode) > limits.barcodeBytes) return failure('Barcode is too long.');
  return success(barcode);
}

function productIdText(input) {
  const result = text(input, 'productId', 'Product ID', limits.productIdBytes);
  if (!result.ok) return result;
  if (result.value !== undefined && Buffer.byteLength(result.value) > limits.productIdBytes) {
    return failure('Product ID is too long.');
  }
  return result;
}

export function parseProductInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return failure('Request body must be a JSON object.');
  const name = text(input, 'name', 'Product name', limits.name, { required: true });
  if (!name.ok) return name;
  const brand = text(input, 'brand', 'Brand', limits.brand);
  if (!brand.ok) return brand;
  const category = text(input, 'category', 'Category', limits.category);
  if (!category.ok) return category;
  const unit = text(input, 'unit', 'Unit', limits.unit);
  if (!unit.ok) return unit;
  const location = text(input, 'location', 'Location', limits.location);
  if (!location.ok) return location;
  const moveStockFrom = text(input, 'moveStockFrom', 'Previous location', limits.location);
  if (!moveStockFrom.ok) return moveStockFrom;
  const productId = productIdText(input);
  if (!productId.ok) return productId;
  const expirationRequestId = text(input, 'expirationRequestId', 'Expiration request', limits.name);
  if (!expirationRequestId.ok) return expirationRequestId;
  const barcode = parseBarcode(input.barcode);
  if (!barcode.ok) return barcode;
  const quantity = parseQuantity(input.quantity, { fallback: 0 });
  if (!quantity.ok) return quantity;
  let lots;
  if (input.lots !== undefined) {
    if (!Array.isArray(input.lots)) return failure('Expiration lots must be a list.');
    lots = [];
    for (const lot of input.lots) {
      if (!lot || typeof lot !== 'object' || Array.isArray(lot)) return failure('Each expiration lot must be an object.');
      if (!validExpirationDate(lot.expirationDate)) return failure('Enter a valid expiration date.');
      const lotQuantity = parseQuantity(lot.quantity, { min: 1 });
      if (!lotQuantity.ok) return lotQuantity;
      const lotLocation = text(lot, 'location', 'Location', limits.location);
      if (!lotLocation.ok) return lotLocation;
      lots.push({ expirationDate: lot.expirationDate, quantity: lotQuantity.value, location: lotLocation.value });
    }
  }
  let pendingDelta;
  if (input.pendingDelta !== undefined && input.pendingDelta !== null && input.pendingDelta !== '') {
    const parsed = parseQuantity(input.pendingDelta);
    if (!parsed.ok) return parsed;
    pendingDelta = parsed.value;
  }
  return {
    ok: true,
    values: {
      name: name.value,
      brand: brand.value,
      category: category.value,
      unit: unit.value,
      location: location.value,
      moveStockFrom: moveStockFrom.value,
      productId: productId.value,
      expirationRequestId: expirationRequestId.value,
      barcode: barcode.value,
      quantity: quantity.value,
      ...(lots !== undefined && { lots }),
      pendingDelta,
    },
  };
}

export function parseWasteInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return failure('Request body must be a JSON object.');
  const barcode = parseBarcode(input.barcode, { required: true });
  if (!barcode.ok) return barcode;
  const productId = text(input, 'productId', 'Product ID', limits.productIdBytes, { required: true });
  if (!productId.ok) return productId;
  const location = text(input, 'location', 'Location', limits.location, { required: true });
  if (!location.ok) return location;
  const revision = text(input, 'revision', 'Revision', limits.revision);
  if (!revision.ok) return revision;
  const requestId = text(input, 'requestId', 'Confirmation ID', limits.wasteRequestId, { required: true });
  if (!requestId.ok) return requestId;
  const reason = text(input, 'reason', 'Waste reason', limits.wasteReason, { required: true });
  if (!reason.ok) return reason;
  if (!isWasteReason(reason.value)) return failure('Choose a waste reason.');
  const note = text(input, 'note', 'Note', limits.wasteNote);
  if (!note.ok) return note;
  const quantity = input.quantity === undefined || input.quantity === null || input.quantity === ''
    ? success(undefined)
    : parseQuantity(input.quantity, { min: 1, error: 'Enter a valid waste quantity.' });
  if (!quantity.ok) return quantity;
  return {
    ok: true,
    values: {
      barcode: barcode.value,
      productId: productId.value,
      location: location.value,
      revision: revision.value,
      requestId: requestId.value,
      reason: reason.value,
      note: reason.value === 'other' ? note.value : undefined,
      ...(quantity.value !== undefined && { quantity: quantity.value }),
    },
  };
}

export function parseScanInput(input, { scannerRequest = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return failure('Request body must be a JSON object.');
  if (scannerRequest && (typeof input.barcode !== 'string' || !/^[A-Z0-9]{26}$/.test(input.eventId || ''))) {
    return failure('A barcode string and Home Assistant event ID are required.');
  }
  const barcode = parseBarcode(input.barcode, { required: true, mode: scannerRequest ? 'trim' : 'clean' });
  if (!barcode.ok) return barcode;
  const quantity = scannerRequest ? success(1) : parseQuantity(input.quantity, { min: 1, fallback: 1, error: 'Enter a valid scan quantity.' });
  if (!quantity.ok) return quantity;
  const location = scannerRequest ? success(undefined) : text(input, 'location', 'Location', limits.location);
  if (!location.ok) return location;
  return { ok: true, values: { barcode: barcode.value, quantity: quantity.value, location: location.value } };
}
