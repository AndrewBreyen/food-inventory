import { spaces } from '../spaces.js';
import { daysUntilExpiration } from './constants.js';
import { earliestExpiration } from '../expiration.js';
import { stockLocations } from '../locations.js';
import { scanModeCommand, scannerModeOptions, testScanBarcode } from '../scan-commands.js';

const scanLabels = Object.fromEntries(scannerModeOptions.map(option => [option.id, option.submitLabel]));
const scannerLabels = Object.fromEntries(scannerModeOptions.map(option => [option.id, option.label]));

// The button states and the two labels that the scan page shows.
export function scanControls({ action, settings, saving, resetInProgress, rememberedLocation, barcode, space = spaces.food }) {
  const destination = action === 'add' ? rememberedLocation : undefined;
  const busy = !settings || saving || resetInProgress;
  const disabled = busy || (action === 'add' && !destination);
  const cleaned = barcode.replace(/\s/g, '');
  return {
    destination,
    busy,
    disabled,
    submitDisabled: busy || (disabled && cleaned !== testScanBarcode && !scanModeCommand(cleaned, space)),
    scanLabel: scanLabels[action],
    scannerLabel: action === 'add'
      ? destination ? `Add to ${destination}` : 'Choose a destination'
      : scannerLabels[action],
  };
}

// One row per product and location, which is what the item list shows.
export function stockRows(products, space = spaces.food) {
  return products.flatMap(product => {
    const base = { ...product };
    if (!space.features.expiration) { delete base.expirationDate; delete base.lots; }
    return Object.entries(stockLocations(base, space)).map(([location, quantity]) => ({
      ...base, location, quantity,
      ...(space.features.expiration && { expirationDate: earliestExpiration(product) }),
    }));
  });
}

export function locationBreakdown(products, space = spaces.food) {
  return space.locations.map(location => ({
    location,
    quantity: products.reduce((sum, product) => sum + Number(stockLocations(product, space)[location] || 0), 0),
  }));
}

export function categoryBreakdown(products, space = spaces.food) {
  return space.categories.map(name => ({
    name,
    count: products.filter(product => (product.category || 'Other') === name).length,
  }));
}

export function visibleRows(rows, { query, category, locationFilter, sortOrder, space = spaces.food }) {
  const allCategory = `All ${space.items}`;
  return rows.filter(product =>
    (category === allCategory || product.category === category) &&
    (!locationFilter || product.location === locationFilter) &&
    `${product.name} ${product.brand} ${product.barcode} ${product.location}`.toLowerCase().includes(query.toLowerCase()),
  ).sort((a, b) => {
    if (sortOrder === 'updated') return String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) || a.name.localeCompare(b.name);
    if (sortOrder === 'expiration') return (earliestExpiration(a) || '9999-12-31').localeCompare(earliestExpiration(b) || '9999-12-31') || a.name.localeCompare(b.name);
    if (sortOrder === 'quantity') return Number(b.quantity) - Number(a.quantity) || a.name.localeCompare(b.name);
    return a.name.localeCompare(b.name) || a.location.localeCompare(b.location);
  });
}

export function expirationTotals(products) {
  return products.reduce((counts, product) => {
    const date = earliestExpiration(product);
    if (!date) return counts;
    const days = daysUntilExpiration(date);
    if (days < 0) counts.expired++;
    else if (days <= 7) counts.expiring++;
    return counts;
  }, { expired: 0, expiring: 0 });
}

export function inventoryTotals(products, pendingScans) {
  const total = products.reduce((sum, product) => sum + Number(product.quantity || 0), 0);
  const datedFoods = products.filter(product => earliestExpiration(product)).length;
  return {
    total,
    low: products.filter(product => product.quantity > 0 && product.quantity <= 2).length,
    datedFoods,
    expirationCoverage: products.length ? Math.round(datedFoods / products.length * 100) : 0,
    pendingScanTotal: pendingScans.reduce((sum, item) => sum + Number(item.count || item.delta || 0), 0),
    expirationStats: expirationTotals(products),
  };
}
