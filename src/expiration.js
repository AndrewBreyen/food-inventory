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

export function makeExpirationRequest(id, barcode, product, requestedAt) {
  return {
    id, barcode, requestedAt,
    productName: product?.name ?? null,
    expirationDate: product?.expirationDate ?? null,
  };
}

export function expirationQueueOrder(a, b) {
  return a.requestedAt.localeCompare(b.requestedAt) || a.id.localeCompare(b.id);
}
