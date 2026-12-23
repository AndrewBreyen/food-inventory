// The migration keeps both layouts available. When INVENTORY_TABLE_NAME is set,
// every record type uses that one table. Otherwise the old four tables are used.
export function resolveTables(env = process.env) {
  const single = String(env.INVENTORY_TABLE_NAME || '').trim();
  if (single) return { single };
  return {
    products: env.PRODUCTS_TABLE_NAME,
    events: env.EVENTS_TABLE_NAME,
    scans: env.SCANS_TABLE_NAME,
    settings: env.SETTINGS_TABLE_NAME,
  };
}

export function tableFor(tables, sk) {
  if (tables.single) return tables.single;
  if (sk.startsWith('PRODUCT#')) return tables.products;
  if (sk.startsWith('EVENT#')) return tables.events;
  if (sk.startsWith('SETTINGS#')) return tables.settings;
  return tables.scans;
}
