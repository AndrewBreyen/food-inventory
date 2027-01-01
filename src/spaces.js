// Each space keeps its own records under one household partition key. Food
// keeps the old partition key, so existing records and local data files work
// without a migration.
export const spaces = {
  food: {
    id: 'food',
    name: 'Food',
    item: 'food',
    items: 'foods',
    itemTitle: 'Food',
    pk: 'HOME#primary',
    defaultLocation: 'Cabinets',
    locations: ['Fridge', 'Freezer', 'Cabinets'],
    locationAliases: { pantry: 'Cabinets', cabinet: 'Cabinets' },
    categories: ['Pantry', 'Produce', 'Dairy', 'Meat & seafood', 'Bakery', 'Frozen', 'Beverages', 'Snacks', 'Condiments', 'Other'],
    pages: ['dashboard', 'scan', 'items', 'recipes', 'waste', 'profile'],
    lookupSite: { name: 'Open Food Facts', productBase: 'https://world.openfoodfacts.org/product/' },
    features: { expiration: true, waste: true, lookup: true, recipes: true },
  },
  home: {
    id: 'home',
    name: 'Home',
    item: 'item',
    items: 'items',
    itemTitle: 'Item',
    pk: 'HOME#primary#home',
    defaultLocation: 'Main Level Double Cabinet',
    locations: ['Main Level Double Cabinet', 'Bathroom', 'Garage', 'Laundry', 'Office', 'Game Room', 'Basement', 'Print Farm'],
    locationAliases: { closet: 'Main Level Double Cabinet' },
    categories: [
      'Household', 'Personal care', 'Pets', 'Tools', 'Batteries', 'Filament',
      'Clothing', 'Electronics', 'Kitchen', 'Office', 'Toys', 'Sports', 'Automotive', 'Decor', 'Holiday', 'Other',
    ],
    pages: ['dashboard', 'scan', 'items', 'profile'],
    lookupSite: { name: 'Open Products Facts', productBase: 'https://world.openproductsfacts.org/product/' },
    features: { expiration: false, waste: false, lookup: true, recipes: false },
  },
};

export const defaultSpaceId = 'food';
export const spaceList = Object.values(spaces);

export function resolveSpace(id) {
  return Object.hasOwn(spaces, id) ? spaces[id] : null;
}

// A request that does not name a space belongs to Food.
export function parseSpacePath(path) {
  const match = /^\/api\/spaces\/([^/]+)(\/.*)?$/.exec(path);
  if (!match) return { ok: true, spaceId: defaultSpaceId, path };
  const space = resolveSpace(match[1]);
  if (!space) return { ok: false, status: 404, error: 'Space not found.' };
  return { ok: true, spaceId: space.id, path: `/api${match[2] || ''}` };
}

// Food keeps the old paths. Other spaces use /api/spaces/<id>.
export function apiPath(spaceId, path) {
  const space = resolveSpace(spaceId) || spaces.food;
  return space.id === defaultSpaceId ? path : `/api/spaces/${space.id}${path.slice(4)}`;
}

export function formatList(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')}, or ${items[items.length - 1]}`;
}
