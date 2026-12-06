const productFields = ['code', 'product_name', 'brands', 'categories', 'obsolete'];
const userAgent = 'PantryFoodInventory/0.1 (https://4uv3yu7aih.execute-api.us-east-1.amazonaws.com/)';
const recentRequests = [];
const categoryPatterns = [
  ['Frozen', /frozen|ice-?creams|frozen-desserts/],
  ['Meat & seafood', /meats|meat-products|poultry|fish|seafood|sausages|ham-products/],
  ['Dairy', /dairies|dairy|cheeses|yogurts?|milks|eggs/],
  ['Bakery', /bakeries|breads|bread-products|pastries|cakes|croissants|bagels/],
  ['Produce', /fresh-fruit|fresh-vegetables|raw-vegetables|fresh-produce|fruits|vegetables/],
  ['Beverages', /beverages|drinks|juices|waters|soft-drinks|teas|coffees/],
  ['Snacks', /snacks|confectioneries|biscuits|cookies|crisps|chips|chocolates/],
  ['Condiments', /sauces|spreads|condiments|seasonings|vinegars|mustards|ketchups|mayonnaises|jams/],
  ['Pantry', /pasta|rice|cereals|canned|flours|cooking-oils|pulses|legumes|grains/],
];

function canLookUpBarcode(barcode) {
  return typeof barcode === 'string' && /^\d{7,14}$/.test(barcode);
}

function label(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function normalizeBarcode(barcode) {
  const digits = barcode.replace(/^0+/, '');
  if (digits.length <= 7) return digits.padStart(8, '0');
  return digits.length > 8 ? digits.padStart(13, '0') : digits;
}

function brandLabel(brands) {
  if (!Array.isArray(brands)) return label(brands, 120);
  return label(brands.filter(brand => typeof brand === 'string').map(brand => {
    const text = brand.replace(/^[a-z]{2}:/, '').replaceAll('-', ' ');
    return text.replace(/(^| )\p{Ll}/gu, match => match.toUpperCase());
  }).join(', '), 120);
}

async function lookUpBarcode(barcode) {
  if (!canLookUpBarcode(barcode)) return null;

  const now = Date.now();
  while (recentRequests[0] <= now - 60_000) recentRequests.shift();
  if (recentRequests.length >= 12) throw new Error('Open Food Facts lookup limit reached');
  recentRequests.push(now);

  const code = normalizeBarcode(barcode);
  const url = new URL('https://search.openfoodfacts.org/search');
  url.searchParams.set('q', `code:${code}`);
  url.searchParams.set('page_size', '1');
  for (const field of productFields) url.searchParams.append('fields', field);
  const response = await fetch(url, {
    headers: { 'User-Agent': userAgent },
    signal: AbortSignal.timeout(2200),
  });
  if (!response.ok) throw new Error(`Open Food Facts returned HTTP ${response.status}`);

  const { hits, timed_out: timedOut } = await response.json();
  if (timedOut || !Array.isArray(hits)) throw new Error('Open Food Facts did not complete the lookup');
  const product = hits.find(hit => canLookUpBarcode(hit?.code) && normalizeBarcode(hit.code) === code && !hit.obsolete);
  const name = label(product?.product_name, 180);
  if (!name) return null;

  const tags = Array.isArray(product.categories) ? product.categories.join(' ') : '';
  const category = categoryPatterns.find(([, pattern]) => pattern.test(tags))?.[0] || '';
  return { name, brand: brandLabel(product.brands), category, code: product.code };
}

module.exports = { canLookUpBarcode, lookUpBarcode };
