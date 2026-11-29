export function validExpirationDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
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
