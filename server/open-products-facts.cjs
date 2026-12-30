const { canLookUpBarcode } = require('./open-food-facts.cjs');
const { label, lookupLimiter, userAgent } = require('./lookup-helpers.cjs');

const checkLimit = lookupLimiter('Open Products Facts');
const categoryPatterns = [
  ['Filament', /filament|3d[- ]?print/i],
  ['Batteries', /batter(?:y|ies)|accumulator/i],
  ['Pets', /\b(?:pets?|dogs?|cats?|birds?|fish|animals?)\b|pet[- ](?:care|food|supplies)/i],
  ['Personal care', /personal[- ]care|beauty|cosmetic|hygiene|shampoo|conditioner|toothpaste|toothbrush|deodorant|shav(?:e|ing)|skin[- ]?care|hair[- ]?care|hand[- ]?sanitizer/i],
  ['Tools', /\btools?\b|hardware|garden(?:ing)?|paint|construction|electrical/i],
  ['Electronics', /electron|headphone|charger|speaker|computer|laptop|monitor|camera|cable|phone/i],
  ['Automotive', /automotive|vehicle|car[- ](?:parts|care)|motor oil|\btires?\b|windscreen/i],
  ['Toys', /\btoys?\b|puzzle|\bdolls?\b|action figure|board game/i],
  ['Sports', /sports?|fitness|bicycl|exercise|outdoor recreation/i],
  ['Clothing', /cloth(?:ing|es)?|apparel|shirt|trousers|socks|shoes|jacket/i],
  ['Kitchen', /kitchen|cookware|utensil|tableware|bakeware|dinnerware/i],
  ['Office', /office|stationery|notebook|binder|envelope/i],
  ['Decor', /d[ée]cor|decoration|furniture|furnishing|picture frame|candle/i],
  ['Holiday', /holiday|christmas|halloween|easter|ornament/i],
  ['Household', /household|clean(?:er|ing)?|detergent|soap|laundry|dishwash(?:er)?|sanitizer|paper|tissue|trash|storage|lighting/i],
];

function brandLabel(brands) {
  if (Array.isArray(brands)) return label(brands.filter(brand => typeof brand === 'string').join(', '), 120);
  return label(brands, 120);
}

function categoryFor(categories, name) {
  const tags = `${Array.isArray(categories) ? categories.join(' ') : typeof categories === 'string' ? categories : ''} ${name}`;
  return categoryPatterns.find(([, pattern]) => pattern.test(tags))?.[0] || 'Other';
}

async function lookUpBarcode(barcode) {
  if (!canLookUpBarcode(barcode)) return null;

  checkLimit();

  const url = new URL(`https://world.openproductsfacts.org/api/v2/product/${encodeURIComponent(barcode)}.json`);
  url.searchParams.set('fields', 'code,product_name,brands,categories,obsolete');
  const response = await fetch(url, {
    headers: { 'User-Agent': userAgent },
    signal: AbortSignal.timeout(2200),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Open Products Facts returned HTTP ${response.status}`);

  const payload = await response.json();
  const product = payload?.product;
  if (payload?.status !== 1 || !product || product.obsolete) return null;
  const name = label(product.product_name, 180);
  if (!name) return null;
  return {
    name,
    brand: brandLabel(product.brands),
    category: categoryFor(product.categories, name),
    code: String(product.code || barcode),
  };
}

module.exports = { canLookUpBarcode, lookUpBarcode };
