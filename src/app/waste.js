import { wasteReasonLabel } from '../waste.js';

export const recentWasteLimit = 20;
export const topWasteProductsLimit = 5;
const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;

const quantityOf = event => Math.abs(Number(event.delta) || 0);

function addCount(counts, name, quantity) {
  counts.set(name, (counts.get(name) || 0) + quantity);
}

function ranked(counts, total) {
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count, percent: Math.round(count / total * 100) }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

// Waste is a stock removal with a wasteReason. Older removals have no reason
// and stay out of these totals.
export function summarizeWaste(events = [], now = Date.now()) {
  const waste = (events || []).filter(event => event?.wasteReason && Number(event?.delta) < 0);
  const total = waste.reduce((sum, event) => sum + quantityOf(event), 0);
  const since = now - thirtyDaysMs;
  const last30 = waste.reduce((sum, event) => Date.parse(event.at) >= since ? sum + quantityOf(event) : sum, 0);
  const reasonCounts = new Map();
  const categoryCounts = new Map();
  const locationCounts = new Map();
  const products = new Map();

  for (const event of waste) {
    const quantity = quantityOf(event);
    addCount(reasonCounts, wasteReasonLabel(event.wasteReason), quantity);
    addCount(categoryCounts, event.category || 'Other', quantity);
    addCount(locationCounts, event.location || 'Unknown', quantity);
    const key = event.productId || event.barcode || event.productName || 'unknown';
    const saved = products.get(key) || {
      id: key, name: event.productName || 'Unknown food',
      unit: event.unit || 'item', category: event.category || 'Other', count: 0,
    };
    saved.count += quantity;
    products.set(key, saved);
  }

  const reasons = ranked(reasonCounts, total);
  const categories = ranked(categoryCounts, total);
  const locations = ranked(locationCounts, total);
  const topProducts = [...products.values()]
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, topWasteProductsLimit);
  const recent = [...waste]
    .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
    .slice(0, recentWasteLimit)
    .map(event => ({
      id: event.id,
      productName: event.productName || 'Unknown food',
      unit: event.unit || 'item',
      location: event.location || 'Unknown',
      quantity: quantityOf(event),
      reasonLabel: wasteReasonLabel(event.wasteReason),
      note: event.wasteNote || '',
      at: event.at || '',
    }));

  return {
    total,
    last30,
    productCount: products.size,
    topReason: reasons[0] || null,
    topCategory: categories[0] || null,
    reasons,
    categories,
    locations,
    products: topProducts,
    recent,
  };
}
