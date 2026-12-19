import { locationName } from './locations.js';

export function validExpirationDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function parseExpirationEntry(value) {
  const entry = value.trim();
  if (validExpirationDate(entry)) return entry;
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(entry)
    || /^(\d{2})(\d{2})(\d{2}|\d{4})$/.exec(entry);
  if (!parts) return '';
  const [, month, day, year] = parts;
  const fullYear = year.length === 2 ? `20${year}` : year;
  const date = `${fullYear}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  return validExpirationDate(date) ? date : '';
}

export function formatExpirationEntry(value) {
  if (!validExpirationDate(value)) return '';
  const [year, month, day] = value.split('-');
  return `${month}/${day}/${year.startsWith('20') ? year.slice(2) : year}`;
}

export function formatExpirationInput(value) {
  const date = parseExpirationEntry(value);
  if (date) return formatExpirationEntry(date);
  if (!/^[\d/]*$/.test(value)) return value;

  const sections = value.split('/');
  if ((sections.length > 1 && sections[0].length === 1) || (sections.length === 3 && sections[1].length === 1)) return value;
  const digits = value.replaceAll('/', '');
  if (digits.length > 8) return value;
  return [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)].filter(Boolean).join('/');
}

export function makeExpirationRequest(id, barcode, product, requestedAt, afterAdd = false, extra = {}) {
  return {
    id, barcode, requestedAt,
    productName: product?.name ?? null,
    expirationDate: product?.expirationDate ?? null,
    ...(afterAdd && { afterAdd: true }),
    ...extra,
  };
}

const lotLocation = lot => locationName(lot?.location) || 'Cabinets';

// A product can carry several dated groups. Older products with one date read as one group.
export function productLots(product) {
  const lots = Array.isArray(product?.lots)
    ? product.lots.filter(lot => lot && validExpirationDate(lot.expirationDate))
    : [];
  if (lots.length) return lots;
  return validExpirationDate(product?.expirationDate)
    ? [{ expirationDate: product.expirationDate, quantity: Number(product.quantity || 0), location: lotLocation(product) }]
    : [];
}

export function earliestExpiration(product) {
  const dates = productLots(product).map(lot => lot.expirationDate).sort();
  return dates[0] || null;
}

export function earliestExpirationAt(product, location) {
  const place = locationName(location);
  const dates = productLots(product).filter(lot => lot.location === place).map(lot => lot.expirationDate).sort();
  return dates[0] || null;
}

export function expirationDates(product) {
  return [...new Set(productLots(product).map(lot => lot.expirationDate))].sort();
}

export function mergeLots(lots) {
  const merged = [];
  for (const lot of lots || []) {
    if (!lot || !validExpirationDate(lot.expirationDate)) continue;
    const quantity = Math.max(0, Number(lot.quantity || 0));
    if (!quantity) continue;
    const location = lotLocation(lot);
    const same = merged.find(item => item.expirationDate === lot.expirationDate && item.location === location);
    if (same) same.quantity += quantity;
    else merged.push({ ...lot, expirationDate: lot.expirationDate, location, quantity });
  }
  return merged.sort((a, b) => a.expirationDate.localeCompare(b.expirationDate) || a.location.localeCompare(b.location));
}

// Adds a new dated group, or grows the group with the same date and place.
export function addProductLot(product, { expirationDate, quantity = 1, location } = {}) {
  const lots = mergeLots(productLots(product));
  const place = locationName(location) || lotLocation(product);
  const amount = Math.max(0, Number(quantity) || 0);
  if (!amount) return lots;
  const existing = lots.find(lot => lot.expirationDate === expirationDate && lot.location === place);
  if (existing) existing.quantity += amount;
  else lots.push({ expirationDate, quantity: amount, location: place });
  return mergeLots(lots);
}

// Changes the date on a single group. A product with several groups updates its earliest group.
export function lotsWithDate(product, expirationDate, { quantity, location } = {}) {
  const lots = mergeLots(productLots(product));
  const place = locationName(location) || lotLocation(product);
  if (lots.length <= 1) {
    if (lots.length === 1) lots[0] = { ...lots[0], expirationDate };
    else lots.push({ expirationDate, quantity: Math.max(0, Number(quantity ?? product?.quantity ?? 0)), location: place });
    return mergeLots(lots);
  }
  return mergeLots([{ ...lots[0], expirationDate }, ...lots.slice(1)]);
}

// Moves units from one existing group to a new date. It keeps the total quantity the same.
export function moveLotUnitsToDate(product, expirationDate, { quantity = 1, fromLot } = {}) {
  const lots = mergeLots(productLots(product));
  if (!lots.length) return lotsWithDate(product, expirationDate, { quantity: product?.quantity });
  const index = Number.isInteger(fromLot) ? Math.min(Math.max(fromLot, 0), lots.length - 1) : 0;
  const source = lots[index];
  const amount = Math.min(source.quantity, Math.max(0, Number(quantity) || 0));
  if (!amount) return lots;
  const kept = lots.filter((_, lotIndex) => lotIndex !== index);
  if (source.quantity > amount) kept.push({ ...source, quantity: source.quantity - amount });
  kept.push({ expirationDate, quantity: amount, location: source.location });
  return mergeLots(kept);
}

function stockAtLocation(product, location) {
  const stock = product?.stockByLocation;
  if (stock && typeof stock === 'object') {
    const key = Object.keys(stock).find(name => locationName(name) === locationName(location));
    return key === undefined ? 0 : Math.max(0, Number(stock[key] || 0));
  }
  if (product?.quantity === undefined) return undefined;
  return locationName(product?.location) === locationName(location) ? Math.max(0, Number(product.quantity || 0)) : 0;
}

function totalStockCount(product) {
  const stock = product?.stockByLocation;
  if (stock && typeof stock === 'object') return Object.values(stock).reduce((sum, amount) => sum + Math.max(0, Number(amount || 0)), 0);
  return product?.quantity === undefined ? undefined : Math.max(0, Number(product.quantity || 0));
}

function lotsAreInconsistent(product, lots) {
  const totalStock = totalStockCount(product);
  const totalLots = lots.reduce((sum, lot) => sum + lot.quantity, 0);
  if (totalStock !== undefined && totalLots > totalStock) return true;
  const byLocation = new Map();
  for (const lot of lots) byLocation.set(lot.location, (byLocation.get(lot.location) || 0) + lot.quantity);
  for (const [location, lotQuantity] of byLocation) {
    const stock = stockAtLocation(product, location);
    if (stock !== undefined && lotQuantity > stock) return true;
  }
  return false;
}

// Takes units from the earliest dated groups at the place they left.
// It only uses groups at other places to repair lot data that is already inconsistent.
export function lotsAfterRemoval(product, { amount, location, onCrossLocation } = {}) {
  let left = Math.max(0, Number(amount) || 0);
  const lots = mergeLots(productLots(product));
  const place = locationName(location || product?.location) || 'Cabinets';
  const inconsistent = lotsAreInconsistent(product, lots);
  const ordered = [
    { items: lots.filter(lot => lot.location === place), elsewhere: false },
    { items: lots.filter(lot => lot.location !== place), elsewhere: true },
  ];
  const kept = [];
  for (const group of ordered) {
    if (left <= 0 || (group.elsewhere && !inconsistent)) {
      kept.push(...group.items);
      continue;
    }
    for (const lot of group.items) {
      if (left <= 0) {
        kept.push(lot);
        continue;
      }
      const take = Math.min(lot.quantity, left);
      left -= take;
      if (take > 0 && group.elsewhere) onCrossLocation?.({ requestedLocation: place, lot });
      if (lot.quantity > take) kept.push({ ...lot, quantity: lot.quantity - take });
    }
  }
  return mergeLots(kept);
}

export function productsWithLots(product, lots) {
  return { lots, expirationDate: earliestExpiration({ lots }) || null };
}
