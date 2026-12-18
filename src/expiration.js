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

export function expirationQueueOrder(a, b) {
  return a.requestedAt.localeCompare(b.requestedAt) || a.id.localeCompare(b.id);
}

// A product can carry several dated groups. Older products with one date read as one group.
export function productLots(product) {
  const lots = Array.isArray(product?.lots)
    ? product.lots.filter(lot => lot && validExpirationDate(lot.expirationDate))
    : [];
  if (lots.length) return lots;
  return validExpirationDate(product?.expirationDate)
    ? [{ expirationDate: product.expirationDate, quantity: Number(product.quantity || 0), location: product.location || 'Cabinets' }]
    : [];
}

export function earliestExpiration(product) {
  const dates = productLots(product).map(lot => lot.expirationDate).sort();
  return dates[0] || null;
}

export function expirationDates(product) {
  return [...new Set(productLots(product).map(lot => lot.expirationDate))].sort();
}

function mergeLots(lots) {
  const merged = [];
  for (const lot of lots) {
    const location = lot.location || 'Cabinets';
    const same = merged.find(item => item.expirationDate === lot.expirationDate && item.location === location);
    if (same) same.quantity = Number(same.quantity || 0) + Number(lot.quantity || 0);
    else merged.push({ ...lot, location, quantity: Math.max(0, Number(lot.quantity || 0)) });
  }
  return merged.sort((a, b) => a.expirationDate.localeCompare(b.expirationDate) || a.location.localeCompare(b.location));
}

// Adds a new dated group, or grows the group with the same date and place.
export function addProductLot(product, { expirationDate, quantity = 1, location } = {}) {
  const lots = productLots(product).map(lot => ({ ...lot }));
  const place = location || product?.location || 'Cabinets';
  const amount = Math.max(0, Number(quantity) || 0);
  const existing = lots.find(lot => lot.expirationDate === expirationDate && (lot.location || 'Cabinets') === place);
  if (existing) existing.quantity = Number(existing.quantity || 0) + amount;
  else lots.push({ expirationDate, quantity: amount, location: place });
  return mergeLots(lots);
}

// Changes the date on a single group. A product with several groups updates its earliest group.
export function lotsWithDate(product, expirationDate, { quantity, location } = {}) {
  const lots = productLots(product).map(lot => ({ ...lot }));
  const place = location || product?.location || 'Cabinets';
  if (lots.length <= 1) {
    if (lots.length === 1) lots[0] = { ...lots[0], expirationDate, location: lots[0].location || place };
    else lots.push({ expirationDate, quantity: Math.max(0, Number(quantity ?? product?.quantity ?? 0)), location: place });
    return mergeLots(lots);
  }
  lots.sort((a, b) => a.expirationDate.localeCompare(b.expirationDate));
  return mergeLots([{ ...lots[0], expirationDate }, ...lots.slice(1)]);
}

// Takes units from the earliest dated groups at the place they left.
export function lotsAfterRemoval(product, { amount, location } = {}) {
  let left = Math.max(0, Number(amount) || 0);
  const lots = productLots(product).map(lot => ({ ...lot }));
  const ordered = [
    ...lots.filter(lot => !location || lot.location === location),
    ...lots.filter(lot => location && lot.location !== location),
  ];
  const kept = [];
  for (const lot of ordered) {
    if (left <= 0) {
      kept.push(lot);
      continue;
    }
    const take = Math.min(Number(lot.quantity || 0), left);
    left -= take;
    const remaining = Number(lot.quantity || 0) - take;
    if (remaining > 0) kept.push({ ...lot, quantity: remaining });
  }
  return mergeLots(kept);
}

export function productsWithLots(product, lots) {
  return { lots, expirationDate: earliestExpiration({ lots }) || null };
}
