import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apiPath, defaultSpaceId, formatList, parseSpacePath, resolveSpace, spaceList, spaces } from '../src/spaces.js';
import { pageFromPath, pageUrl, productLookupPath, spacePageUrl, spaceRouteFromPath } from '../src/app/constants.js';
import { itemEmoji, foodEmoji } from '../src/app/formatters.js';
import { categoryBreakdown, locationBreakdown, stockRows, visibleRows } from '../src/app/inventory-view.js';
import { initialStock, locationName, pendingChange, scanLocation, stockChange, stockLocations } from '../src/locations.js';

test('spaces define separate keys, locations, categories, and features', () => {
  assert.equal(defaultSpaceId, 'food');
  assert.equal(resolveSpace('food'), spaces.food);
  assert.equal(resolveSpace('home'), spaces.home);
  assert.equal(resolveSpace('missing'), null);
  assert.deepEqual(spaceList.map(space => space.id), ['food', 'home']);
  assert.equal(spaces.food.pk, 'HOME#primary');
  assert.equal(spaces.home.pk, 'HOME#primary#home');
  assert.equal(spaces.home.defaultLocation, 'Main Level Double Cabinet');
  assert.deepEqual(spaces.home.locations, ['Main Level Double Cabinet', 'Bathroom', 'Garage', 'Laundry', 'Office', 'Game Room', 'Basement', 'Print Farm']);
  assert.equal(spaces.home.features.expiration, false);
  assert.equal(spaces.home.features.waste, false);
  assert.equal(spaces.home.features.lookup, true);
  assert.equal(spaces.food.features.recipes, true);
  assert.equal(spaces.home.features.recipes, false);
  assert.ok(spaces.food.pages.includes('recipes'));
  assert.equal(spaces.home.pages.includes('recipes'), false);
  assert.equal(spaces.food.lookupSite.name, 'Open Food Facts');
  assert.equal(spaces.home.lookupSite.name, 'Open Products Facts');
  assert.equal(spaces.home.lookupSite.productBase, 'https://world.openproductsfacts.org/product/');
});

test('space paths default to Food and reject unknown spaces', () => {
  assert.deepEqual(parseSpacePath('/api/state'), { ok: true, spaceId: 'food', path: '/api/state' });
  assert.deepEqual(parseSpacePath('/api/spaces/home/state'), { ok: true, spaceId: 'home', path: '/api/state' });
  assert.deepEqual(parseSpacePath('/api/spaces/home'), { ok: true, spaceId: 'home', path: '/api' });
  assert.deepEqual(parseSpacePath('/api/spaces/food/items'), { ok: true, spaceId: 'food', path: '/api/items' });
  assert.deepEqual(parseSpacePath('/api/spaces/garage/state'), { ok: false, status: 404, error: 'Space not found.' });
  assert.equal(apiPath('food', '/api/state?recentActivity=1'), '/api/state?recentActivity=1');
  assert.equal(apiPath('home', '/api/state?recentActivity=1'), '/api/spaces/home/state?recentActivity=1');
  assert.equal(apiPath('unknown', '/api/state'), '/api/state');
  assert.equal(formatList([]), '');
  assert.equal(formatList(['Shelf']), 'Shelf');
  assert.equal(formatList(['A', 'B']), 'A, or B');
  assert.equal(formatList(['Bathroom', 'Garage', 'Office']), 'Bathroom, Garage, or Office');
});

test('space routes keep Food paths and add Home paths', () => {
  assert.equal(pageUrl('scan'), '/scan');
  assert.equal(spacePageUrl('food', 'items'), '/items');
  assert.equal(spacePageUrl('home', 'dashboard'), '/home');
  assert.equal(spacePageUrl('home', 'items'), '/home/items');
  assert.equal(spacePageUrl('missing', 'scan'), '/scan');
  assert.deepEqual(spaceRouteFromPath('/'), { spaceId: 'food', page: 'dashboard' });
  assert.deepEqual(spaceRouteFromPath('/waste'), { spaceId: 'food', page: 'waste' });
  assert.deepEqual(spaceRouteFromPath('/recipes'), { spaceId: 'food', page: 'recipes' });
  assert.deepEqual(spaceRouteFromPath('/home/recipes'), { spaceId: 'home', page: 'dashboard' });
  assert.deepEqual(spaceRouteFromPath('/home'), { spaceId: 'home', page: 'dashboard' });
  assert.deepEqual(spaceRouteFromPath('/home/items'), { spaceId: 'home', page: 'items' });
  assert.deepEqual(spaceRouteFromPath('/home/scan'), { spaceId: 'home', page: 'scan' });
  assert.deepEqual(spaceRouteFromPath('/home/profile'), { spaceId: 'home', page: 'profile' });
  assert.deepEqual(spaceRouteFromPath('/home/waste'), { spaceId: 'home', page: 'dashboard' });
  assert.deepEqual(spaceRouteFromPath('/food-inventory/home/items', '/food-inventory/'), { spaceId: 'home', page: 'items' });
  assert.equal(pageFromPath('/home/items'), 'items');
  assert.equal(productLookupPath('A B', 'home'), '/api/spaces/home/products/lookup/A%20B');
  assert.equal(productLookupPath('A B'), '/api/products/lookup/A%20B');
});

test('Home uses its own locations and wording', () => {
  assert.equal(locationName(' garage ', spaces.home), 'Garage');
  assert.equal(locationName('Fridge', spaces.home), 'Fridge');
  assert.equal(scanLocation('GARAGE', spaces.home), 'Garage');
  assert.equal(scanLocation('Fridge', spaces.home), undefined);
  assert.deepEqual(stockLocations({ location: 'Garage', quantity: 2 }, spaces.home), { Garage: 2 });
  assert.deepEqual(stockLocations({ location: '', quantity: 0 }, spaces.home), { 'Main Level Double Cabinet': 0 });
  assert.deepEqual(stockChange({ location: 'Garage', quantity: 0, stockByLocation: { Office: 2 } }, -1, undefined, spaces.home), {
    location: 'Office', delta: -1, stockByLocation: { Office: 1 }, quantity: 1,
  });
  assert.deepEqual(stockChange({ location: 'Garage', quantity: 0, stockByLocation: { Office: 2 } }, -1, 'Garage', spaces.home), {
    location: 'Garage', delta: 0, stockByLocation: { Office: 2, Garage: 0 }, quantity: 2,
  });
  assert.deepEqual(pendingChange({ count: 1, stockByLocation: { Garage: 1 } }, 1, 'Office', spaces.home), {
    count: 2, delta: 2, stockByLocation: { Garage: 1, Office: 1 },
  });
  assert.deepEqual(initialStock(null, 'Garage', 3, undefined, spaces.home), {
    location: 'Garage', quantity: 3, stockByLocation: { Garage: 3 },
  });
  assert.deepEqual(initialStock(null, '', 0, undefined, spaces.home), {
    location: '', quantity: 0, stockByLocation: { 'Main Level Double Cabinet': 0 },
  });
  assert.equal(foodEmoji('Batteries'), '🥣');
  assert.equal(itemEmoji('Batteries', spaces.home), '🔋');
  assert.equal(itemEmoji('Filament', spaces.home), '🧵');
  assert.equal(itemEmoji('Electronics', spaces.home), '🔌');
  assert.equal(itemEmoji('Other', spaces.home), '📦');
  assert.equal(itemEmoji('Unknown', spaces.home), '📦');
  assert.equal(itemEmoji('Dairy', spaces.food), '🥛');
});

test('Home rows, breakdowns, and filters use Home categories and locations', () => {
  const products = [
    { id: 'b1', barcode: 'b1', name: 'AA Batteries', brand: 'Power', category: 'Batteries', location: 'Garage', quantity: 4, stockByLocation: { Garage: 4 }, expirationDate: '2027-01-01' },
    { id: 'b2', barcode: 'b2', name: 'Soap', brand: 'Clean', category: 'Personal care', location: 'Bathroom', quantity: 1, stockByLocation: { Bathroom: 1, Office: 2 } },
  ];
  const rows = stockRows(products, spaces.home);
  assert.equal(rows.length, 3);
  assert.equal(Object.hasOwn(rows[0], 'expirationDate'), false);
  const locations = locationBreakdown(products, spaces.home);
  assert.equal(locations.find(item => item.location === 'Garage').quantity, 4);
  assert.equal(locations.find(item => item.location === 'Office').quantity, 2);
  assert.equal(locations.some(item => item.location === 'Fridge'), false);
  assert.equal(categoryBreakdown(products, spaces.home).find(item => item.name === 'Batteries').count, 1);
  assert.equal(categoryBreakdown(products, spaces.home).some(item => item.name === 'Dairy'), false);
  assert.deepEqual(visibleRows(rows, { query: '', category: 'All items', locationFilter: 'Office', sortOrder: 'name', space: spaces.home }).map(row => row.name), ['Soap']);
  assert.deepEqual(visibleRows(rows, { query: 'soap', category: 'All items', locationFilter: '', sortOrder: 'quantity', space: spaces.home }).map(row => row.name), ['Soap', 'Soap']);
  assert.deepEqual(visibleRows(rows, { query: '', category: 'Batteries', locationFilter: '', sortOrder: 'name', space: spaces.home }).map(row => row.name), ['AA Batteries']);
});
