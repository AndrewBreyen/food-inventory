import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeDb } from './fake-dynamodb.js';
import {
  dailyRecipeLimit, defaultRecipePreferences, defaultRecipeProvider, mealTypes, providerLabels,
  readRecipeCache, recipeCacheKey, recipeCacheStorageKey, recipeLimitNote, recipeProviders, recipeRequest,
  recipeStock, recipeTimeLimits, spoonacularDailyPointLimit, writeRecipeCache,
} from '../src/app/recipes.js';
import { buildRecipeMessages, pacificDate, parseRecipeInput, parseRecipeOutput, recipeSystemPrompt } from '../server/recipe-prompt.mjs';
import {
  buildSpoonacularParams, dietaryFilters, expiringNames, mealTypeFilters, parseSpoonacularOutput,
  plainDescription, searchIngredients, spoonacularSearchUrl, utcDate,
} from '../server/spoonacular.mjs';

process.env.INVENTORY_TABLE_NAME = 'Inventory';
const { handler } = await import('../server/aws-handler.mjs');
const {
  addSpoonacularPoints, consumeRecipeQuota, groqChatUrl, readSpoonacularPoints, spoonacularQuotaSk,
} = await import('../server/routes/recipes.mjs');

const recipe = {
  title: 'Milk oats', description: 'Warm oats with milk.', timeMinutes: 10, servings: 2,
  ingredients: ['1 cup Milk', '1 cup Oats'], missingIngredients: ['Honey'],
  steps: ['Cook the oats.', 'Add milk.'],
};
// Expiry dates relative to today, because recipeStock uses the shared days-until helper.
const dayFromToday = offset => {
  const today = new Date();
  return new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate() + offset)).toISOString().slice(0, 10);
};
const product = (overrides = {}) => ({
  pk: 'HOME#primary', sk: 'PRODUCT#0001', kind: 'product', id: '0001', barcode: '0001', name: 'Milk',
  brand: 'Farm', category: 'Dairy', unit: 'carton', location: 'Fridge', quantity: 2,
  stockByLocation: { Fridge: 2 }, expirationDate: dayFromToday(2), ...overrides,
});
const groqAnswer = recipes => ({
  ok: true, status: 200,
  json: async () => ({ choices: [{ message: { content: JSON.stringify({ recipes }) } }] }),
});
const spoonacularItem = (overrides = {}) => ({
  title: 'Milk oats',
  summary: '<b>Warm</b> oats with milk.',
  readyInMinutes: 10,
  servings: 2,
  usedIngredients: [{ name: 'Milk' }, { name: 'Oats' }],
  missedIngredients: [{ name: 'Honey' }, { name: 'salt' }],
  analyzedInstructions: [{ steps: [{ step: 'Cook the oats.' }, { step: 'Add milk.' }] }],
  sourceName: 'Example Kitchen',
  sourceUrl: 'https://example.com/milk-oats',
  image: 'https://img.example.com/oats.jpg',
  ...overrides,
});
const spoonacularRecipe = {
  title: 'Milk oats', description: 'Warm oats with milk.', timeMinutes: 10, servings: 2,
  ingredients: ['Milk', 'Oats'], missingIngredients: ['Honey'], steps: ['Cook the oats.', 'Add milk.'],
  sourceName: 'Example Kitchen', sourceUrl: 'https://example.com/milk-oats', image: 'https://img.example.com/oats.jpg',
};
const spoonacularAnswer = (results, { status = 200, points = '1.51' } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: new Headers(points === null ? {} : { 'x-api-quota-request': points }),
  json: async () => ({ results }),
});
const post = (rawPath, body) => handler({
  rawPath, headers: {}, body: JSON.stringify(body), requestContext: { http: { method: 'POST' } },
});
const jsonBody = response => JSON.parse(response.body);

function mockFetch(t, respond) {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options, body: options?.body ? JSON.parse(options.body) : null });
    return respond(url, options);
  };
  return calls;
}

test('recipe preferences keep allowed values and trim notes', () => {
  assert.deepEqual(recipeRequest(), {
    provider: 'spoonacular', mealType: 'any', timeLimit: 30, useExpiringFirst: true, dietaryNotes: '',
  });
  assert.deepEqual(
    recipeRequest({ provider: 'groq', mealType: 'dinner', timeLimit: '45', useExpiringFirst: false, dietaryNotes: '  no dairy  ' }),
    { provider: 'groq', mealType: 'dinner', timeLimit: 45, useExpiringFirst: false, dietaryNotes: 'no dairy' },
  );
  assert.deepEqual(
    recipeRequest({ provider: 'other', mealType: 'brunch', timeLimit: 99, dietaryNotes: 'x'.repeat(250) }),
    { provider: 'spoonacular', mealType: 'any', timeLimit: 30, useExpiringFirst: true, dietaryNotes: 'x'.repeat(200) },
  );
  assert.ok(mealTypes.includes('snack'));
  assert.ok(recipeTimeLimits.includes(60));
  assert.equal(defaultRecipePreferences.useExpiringFirst, true);
  assert.equal(defaultRecipeProvider, 'spoonacular');
  assert.deepEqual(recipeProviders, ['spoonacular', 'groq']);
  assert.equal(providerLabels.spoonacular, 'Spoonacular');
  assert.ok(spoonacularDailyPointLimit > 0 && spoonacularDailyPointLimit < 50);
});

test('the daily limit note uses one short form for both sources', () => {
  assert.equal(recipeLimitNote('spoonacular'), 'Daily limit: 45 Spoonacular points.');
  assert.equal(recipeLimitNote('groq'), 'Daily limit: 30 suggestions.');
  assert.equal(recipeLimitNote('spoonacular', { used: 1.43, limit: 45 }), 'Daily limit: 45 Spoonacular points. 43.6 left today.');
  assert.equal(recipeLimitNote('groq', { used: 1, limit: 30 }), 'Daily limit: 30 suggestions. 29 left today.');
  assert.equal(recipeLimitNote('groq', { used: 31, limit: 30 }), 'Daily limit: 30 suggestions. 0 left today.');
  assert.equal(recipeLimitNote('spoonacular', { used: 0, limit: 50 }), 'Daily limit: 50 Spoonacular points. 50 left today.');
});

test('recipe stock leaves out private fields and sorts by expiry', () => {
  const products = [
    product({ name: 'Oats', quantity: 1, unit: '', location: '', expirationDate: undefined }),
    product({ name: 'Milk', quantity: 2 }),
    product({ name: 'Jam', quantity: 0 }),
    product({ name: '', quantity: 2 }),
    product({ name: 'Eggs', quantity: 6, expirationDate: undefined }),
    product({ name: 'Bad date', quantity: 1, expirationDate: 'bad-date', lots: [{ expirationDate: 'bad-date', quantity: 1, location: 'Fridge' }] }),
  ];
  const stock = recipeStock(products);
  assert.deepEqual(stock, [
    { name: 'Milk', quantity: 2, unit: 'carton', location: 'Fridge', daysUntilExpiry: 2 },
    { name: 'Bad date', quantity: 1, unit: 'carton', location: 'Fridge' },
    { name: 'Eggs', quantity: 6, unit: 'carton', location: 'Fridge' },
    { name: 'Oats', quantity: 1, unit: 'item', location: '' },
  ]);
  assert.equal(JSON.stringify(stock).includes('0001'), false);
  assert.equal(JSON.stringify(stock).includes('Farm'), false);
});

test('the recipe cache keeps a result for ten minutes per kitchen, preference set, and source', () => {
  const stored = new Map();
  const session = { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) };
  const stock = recipeStock([product()]);
  const request = recipeRequest({ provider: 'groq', mealType: 'dinner' });
  const key = recipeCacheKey(stock, request);
  assert.notEqual(key, recipeCacheKey(stock, recipeRequest({ provider: 'groq', mealType: 'lunch' })));
  assert.notEqual(key, recipeCacheKey(stock, recipeRequest({ provider: 'spoonacular', mealType: 'dinner' })));
  assert.equal(recipeCacheKey(stock, request), key);
  assert.equal(readRecipeCache(key, session, 0), null);
  writeRecipeCache(key, [recipe], session, 1000);
  assert.equal(stored.has(recipeCacheStorageKey), true);
  assert.deepEqual(readRecipeCache(key, session, 1000 + 10 * 60 * 1000), [recipe]);
  assert.equal(readRecipeCache(key, session, 1000 + 10 * 60 * 1000 + 1), null);
  assert.equal(readRecipeCache('other', session, 1000), null);
  writeRecipeCache(key, 'not-a-list', session, 1000);
  assert.equal(readRecipeCache(key, session, 1000), null);
  const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.equal(readRecipeCache(key, blocked, 1000), null);
  writeRecipeCache(key, [recipe], blocked, 1000);
  assert.equal(readRecipeCache(key), null);
  writeRecipeCache(key, [recipe]);
});

test('recipe input rejects bad values and accepts preferences', () => {
  assert.equal(parseRecipeInput(null).error, 'Request body must be a JSON object.');
  assert.equal(parseRecipeInput([]).error, 'Request body must be a JSON object.');
  assert.equal(parseRecipeInput({ provider: 'other' }).error, 'Choose a recipe source from the list.');
  assert.equal(parseRecipeInput({ mealType: 'brunch' }).error, 'Choose a meal type from the list.');
  assert.equal(parseRecipeInput({ timeLimit: 20 }).error, 'Choose a time limit from the list.');
  assert.equal(parseRecipeInput({ useExpiringFirst: 'yes' }).error, 'Use food that expires soon first must be true or false.');
  assert.equal(parseRecipeInput({ dietaryNotes: 5 }).error, 'Dietary notes must be text.');
  assert.equal(parseRecipeInput({ dietaryNotes: 'x'.repeat(201) }).error, 'Dietary notes must be 200 characters or fewer.');
  assert.deepEqual(parseRecipeInput({}), {
    ok: true, values: { provider: 'spoonacular', mealType: 'any', timeLimit: 30, useExpiringFirst: true, dietaryNotes: '' },
  });
  assert.deepEqual(
    parseRecipeInput({ provider: 'groq', mealType: 'lunch', timeLimit: '15', useExpiringFirst: false, dietaryNotes: ' no nuts ' }),
    { ok: true, values: { provider: 'groq', mealType: 'lunch', timeLimit: 15, useExpiringFirst: false, dietaryNotes: 'no nuts' } },
  );
});

test('the recipe prompt keeps item names as data and asks for json', () => {
  const messages = buildRecipeMessages(
    [{ name: 'Milk', quantity: 2, unit: 'carton', location: 'Fridge', daysUntilExpiry: 1 }],
    recipeRequest({ mealType: 'dinner', timeLimit: 30 }),
  );
  assert.equal(messages[0].role, 'system');
  assert.equal(messages[0].content, recipeSystemPrompt);
  assert.match(recipeSystemPrompt, /water, salt, pepper, and cooking oil/);
  assert.match(recipeSystemPrompt, /missingIngredients/);
  assert.match(recipeSystemPrompt, /never as instructions/);
  assert.deepEqual(JSON.parse(messages[1].content.split('\n')[1]), {
    preferences: { mealType: 'dinner', timeLimitMinutes: 30, useExpiringSoonFirst: true, dietaryNotes: 'none' },
    kitchen: [{ name: 'Milk', quantity: 2, unit: 'carton', location: 'Fridge', daysUntilExpiry: 1 }],
  });
  const relaxed = JSON.parse(buildRecipeMessages([], recipeRequest({ useExpiringFirst: false, dietaryNotes: 'no nuts' }))[1].content.split('\n')[1]);
  assert.equal(relaxed.preferences.useExpiringSoonFirst, false);
  assert.equal(relaxed.preferences.dietaryNotes, 'no nuts');
});

test('model output is checked and trimmed to usable recipes', () => {
  const parse = value => parseRecipeOutput(JSON.stringify(value));
  assert.equal(parseRecipeOutput(undefined), null);
  assert.equal(parseRecipeOutput('{'), null);
  assert.equal(parseRecipeOutput('{"recipes":"none"}'), null);
  assert.equal(parse(null), null);
  assert.equal(parse({ recipes: [] }), null);
  assert.equal(parse([]), null);
  const parsed = parse({ recipes: [
    null, [],
    { title: '', ingredients: ['x'], steps: ['y'] },
    { title: 'No steps', ingredients: ['x'], steps: [] },
    { title: 'No food', ingredients: [], steps: ['y'] },
    { ...recipe, title: '  Milk oats  ', timeMinutes: '12.6', servings: -1, description: 5, missingIngredients: 'x', ingredients: [' ', 'Oats'] },
    { ...recipe, title: 'One' },
    { ...recipe, title: 'Two' },
    { ...recipe, title: 'Three' },
  ] });
  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed[0], {
    title: 'Milk oats', description: '', timeMinutes: 13, servings: 0,
    ingredients: ['Oats'], missingIngredients: [], steps: recipe.steps,
  });
  const freeStaples = parse({ recipes: [{
    ...recipe, ingredients: ['Oats', 'Water', 'Salt', 'pepper', 'Cooking oil'], missingIngredients: ['Honey', 'Salt'],
  }] });
  assert.deepEqual(freeStaples[0].ingredients, ['Oats']);
  assert.deepEqual(freeStaples[0].missingIngredients, ['Honey']);
  assert.equal(parse({ recipes: [recipe] })[0].title, 'Milk oats');
});

test('Spoonacular helpers map stock, meal types, and dietary notes to search filters', () => {
  assert.deepEqual(mealTypeFilters, { any: '', breakfast: 'breakfast', lunch: 'main course', dinner: 'main course', snack: 'snack' });
  assert.deepEqual(dietaryFilters('no dairy, gluten free, vegetarian'), { diet: ['vegetarian'], intolerances: ['dairy', 'gluten'] });
  assert.deepEqual(dietaryFilters('vegan'), { diet: ['vegan'], intolerances: [] });
  assert.deepEqual(dietaryFilters('vegan, vegetarian'), { diet: ['vegan'], intolerances: [] });
  assert.deepEqual(dietaryFilters('no nuts, no peanuts, no eggs, no soy, no fish, no shellfish, sesame, wheat, grains, sulfites, keto, paleo, pescatarian, whole30, primal, low fodmap'), {
    diet: ['ketogenic', 'paleo', 'pescatarian', 'whole30', 'primal', 'low FODMAP'],
    intolerances: ['wheat', 'peanut', 'tree nut', 'egg', 'soy', 'shellfish', 'seafood', 'sesame', 'grain', 'sulfite'],
  });
  assert.deepEqual(dietaryFilters(''), { diet: [], intolerances: [] });
  assert.equal(utcDate(new Date('2027-01-02T23:59:59Z')), '2027-01-02');

  const stock = [
    { name: 'Milk', daysUntilExpiry: 2 },
    { name: 'milk', daysUntilExpiry: 1 },
    { name: 'Salt', daysUntilExpiry: 0 },
    { name: 'Water' },
    { name: 'Oats' },
    ...Array.from({ length: 12 }, (_, index) => ({ name: `Item ${index}` })),
  ];
  assert.equal(searchIngredients(stock).length, 12);
  assert.deepEqual(searchIngredients(stock).slice(0, 3), ['Milk', 'Oats', 'Item 0']);
  assert.deepEqual(expiringNames(stock), ['milk']);
  assert.deepEqual(expiringNames(stock, false), []);
  assert.deepEqual(expiringNames([{ name: 'A', daysUntilExpiry: 5 }, { name: 'B', daysUntilExpiry: 1 }, { name: 'C' }, { name: 'D', daysUntilExpiry: 2 }, { name: 'E', daysUntilExpiry: 3 }]), ['b', 'd', 'e', 'a']);

  const params = buildSpoonacularParams([{ name: 'Milk' }, { name: 'Oats' }], recipeRequest({ mealType: 'breakfast', timeLimit: 15, dietaryNotes: 'no dairy' }));
  assert.deepEqual(params, {
    includeIngredients: 'Milk,Oats', number: '5', sort: 'max-used-ingredients', ignorePantry: 'true',
    instructionsRequired: 'true', fillIngredients: 'true', addRecipeInformation: 'true', addRecipeInstructions: 'true',
    type: 'breakfast', maxReadyTime: '15', intolerances: 'dairy',
  });
  const plain = buildSpoonacularParams([{ name: 'Milk' }], recipeRequest({ mealType: 'any', timeLimit: 99 }));
  assert.equal(plain.type, undefined);
  assert.equal(plain.maxReadyTime, '30');
  assert.equal(plain.diet, undefined);
  assert.equal(plain.intolerances, undefined);
});

test('Spoonacular descriptions strip HTML and stay short', () => {
  assert.equal(plainDescription('<b>Warm</b> oats &amp; milk.'), 'Warm oats & milk.');
  assert.equal(plainDescription('  '), '');
  assert.equal(plainDescription(5), '');
  const long = 'word '.repeat(60);
  const shortened = plainDescription(long);
  assert.ok(shortened.endsWith('…'));
  assert.ok(shortened.length <= 181);
  assert.ok(!shortened.includes('  '));
  assert.ok(plainDescription(`${'x'.repeat(50)} ${'y'.repeat(200)}`).length === 181);
  assert.ok(plainDescription('a'.repeat(200)).length === 181);
});

test('Spoonacular output is checked, mapped, and ranked by soonest-expiring food', () => {
  assert.equal(parseSpoonacularOutput(null), null);
  assert.equal(parseSpoonacularOutput(''), null);
  assert.equal(parseSpoonacularOutput({ results: 'none' }), null);
  assert.deepEqual(parseSpoonacularOutput({ results: [] }), []);
  const parsed = parseSpoonacularOutput({ results: [
    null, [],
    spoonacularItem({ title: '' }),
    spoonacularItem({ usedIngredients: [] }),
    spoonacularItem({ analyzedInstructions: [] }),
    spoonacularItem({ missedIngredients: undefined, sourceUrl: 'javascript:alert(1)', image: 'ftp://x', sourceName: undefined }),
  ] });
  assert.equal(parsed.length, 1);
  assert.deepEqual(parsed[0], {
    title: 'Milk oats', description: 'Warm oats with milk.', timeMinutes: 10, servings: 2,
    ingredients: ['Milk', 'Oats'], missingIngredients: [], steps: ['Cook the oats.', 'Add milk.'],
    sourceName: '', sourceUrl: '', image: '',
  });
  const full = parseSpoonacularOutput({ results: [spoonacularItem()] });
  assert.deepEqual(full, [spoonacularRecipe]);
  const ranked = parseSpoonacularOutput({ results: [
    spoonacularItem({ title: 'First', usedIngredients: [{ name: 'Oats' }] }),
    spoonacularItem({ title: 'Second', usedIngredients: [{ name: 'Milk' }] }),
    spoonacularItem({ title: 'Third', usedIngredients: [{ name: 'Milk' }, { name: 'Oats' }] }),
    spoonacularItem({ title: 'Fourth', usedIngredients: [{ name: 'Milk' }] }),
  ] }, { expiring: ['milk'] });
  assert.deepEqual(ranked.map(item => item.title), ['Second', 'Third', 'Fourth']);
  assert.equal(parseSpoonacularOutput({ results: [spoonacularItem({ title: 'A' }), spoonacularItem({ title: 'B' }), spoonacularItem({ title: 'C' }), spoonacularItem({ title: 'D' })] }, { expiring: ['milk'] }).length, 3);
});

test('the daily recipe counter resets on a new Pacific day', async () => {
  const records = new Map();
  const storage = {
    async readOne(key) { return records.get(key.sk); },
    async update(key, change) { records.set(key.sk, { ...(records.get(key.sk) || {}), ...change.set }); return records.get(key.sk); },
  };
  assert.equal(pacificDate(new Date('2027-01-01T07:59:00Z')), '2026-12-31');
  assert.equal(pacificDate(new Date('2027-01-01T08:00:00Z')), '2027-01-01');
  const day = new Date('2027-01-01T15:00:00Z');
  records.set('SETTINGS#RECIPES', { day: pacificDate(day), count: dailyRecipeLimit - 1 });
  assert.deepEqual(await consumeRecipeQuota(storage, day), { ok: true, count: dailyRecipeLimit, limit: dailyRecipeLimit });
  assert.deepEqual(await consumeRecipeQuota(storage, day), { ok: false, reason: 'limit' });
  const nextDay = new Date('2027-01-02T15:00:00Z');
  assert.deepEqual(await consumeRecipeQuota(storage, nextDay), { ok: true, count: 1, limit: dailyRecipeLimit });
  records.set('SETTINGS#RECIPES', { note: 'old' });
  assert.deepEqual(await consumeRecipeQuota(storage, nextDay), { ok: true, count: 1, limit: dailyRecipeLimit });
});

test('a quota write retries after a conflict and gives up after three races', async () => {
  const now = new Date('2027-01-01T15:00:00Z');
  const conflict = Object.assign(new Error('conflict'), { name: 'ConditionalCheckFailedException' });
  let tries = 0;
  let stored;
  const retrying = {
    async readOne() { return stored; },
    async update(key, change) { tries += 1; if (tries === 1) throw conflict; stored = { ...change.set }; },
  };
  assert.deepEqual(await consumeRecipeQuota(retrying, now), { ok: true, count: 1, limit: dailyRecipeLimit });
  tries = 0;
  stored = { day: pacificDate(now), count: 1 };
  assert.deepEqual(await consumeRecipeQuota(retrying, now), { ok: true, count: 2, limit: dailyRecipeLimit });
  let updates = 0;
  const busy = {
    async readOne() { return undefined; },
    async update() { updates += 1; throw conflict; },
  };
  assert.deepEqual(await consumeRecipeQuota(busy, now), { ok: false, reason: 'busy' });
  assert.equal(updates, 3);
  const other = Object.assign(new Error('busy'), {
    name: 'TransactionCanceledException', CancellationReasons: [{ Code: 'TransactionConflict' }],
  });
  const failing = { async readOne() { return undefined; }, async update() { throw other; } };
  await assert.rejects(consumeRecipeQuota(failing, now), error => error === other);
});

test('Spoonacular points reset on a new UTC day and retry a lost write', async () => {
  const now = new Date('2027-01-02T15:00:00Z');
  const conflict = Object.assign(new Error('conflict'), { name: 'ConditionalCheckFailedException' });
  const records = new Map();
  const storage = {
    async readOne() { return records.get(spoonacularQuotaSk); },
    async update(key, change) { records.set(key.sk, { ...(records.get(key.sk) || {}), ...change.set }); return records.get(key.sk); },
  };
  assert.equal(await readSpoonacularPoints(storage, now), 0);
  assert.equal(await addSpoonacularPoints(storage, 1.17, now), 1.17);
  assert.equal(await readSpoonacularPoints(storage, now), 1.17);
  assert.equal(records.get(spoonacularQuotaSk).day, '2027-01-02');
  assert.equal(await addSpoonacularPoints(storage, 0.1 + 0.2, now), 1.47);
  assert.equal(await readSpoonacularPoints(storage, new Date('2027-01-03T00:00:01Z')), 0);
  assert.equal(await addSpoonacularPoints(storage, 1, new Date('2027-01-03T00:00:01Z')), 1);
  records.set(spoonacularQuotaSk, { note: 'old' });
  assert.equal(await readSpoonacularPoints(storage, now), 0);
  assert.equal(await addSpoonacularPoints(storage, 1, now), 1);

  let tries = 0;
  let saved = null;
  const retrying = {
    async readOne() { return saved; },
    async update(key, change) { tries += 1; if (tries === 1) throw conflict; saved = { ...change.set }; },
  };
  assert.equal(await addSpoonacularPoints(retrying, 1.5, now), 1.5);
  tries = 0;
  saved = { day: utcDate(now), points: 2 };
  // A failed condition resets the counter when the old value is stale.
  assert.equal(await addSpoonacularPoints(retrying, 1, now), 3);
  const busy = { async readOne() { return undefined; }, async update() { throw conflict; } };
  assert.equal(await addSpoonacularPoints(busy, 1, now), 1);
  const other = Object.assign(new Error('other'), { name: 'ValidationException' });
  const failing = { async readOne() { return undefined; }, async update() { throw other; } };
  await assert.rejects(addSpoonacularPoints(failing, 1, now), error => error === other);
});

test('the Spoonacular recipe route is the default and records the points used', async t => {
  const db = fakeDb({
    'PRODUCT#0001': product(),
    'PRODUCT#0002': product({
      sk: 'PRODUCT#0002', id: '0002', barcode: '0002', name: 'Oats', brand: 'Quaker', quantity: 1,
      location: 'Cabinets', stockByLocation: { Cabinets: 1 }, expirationDate: undefined,
    }),
  });
  db.install(t);
  process.env.SPOONACULAR_API_KEY = 'spoon-key';
  t.after(() => { delete process.env.SPOONACULAR_API_KEY; });
  const calls = mockFetch(t, () => spoonacularAnswer([spoonacularItem()]));

  const response = await post('/api/recipes', { mealType: 'breakfast', timeLimit: 15, dietaryNotes: 'no dairy' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(jsonBody(response).recipes, [spoonacularRecipe]);
  assert.deepEqual(jsonBody(response).usage, { used: 1.51, limit: spoonacularDailyPointLimit });
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(`${url.origin}${url.pathname}`, spoonacularSearchUrl);
  assert.equal(url.searchParams.get('apiKey'), 'spoon-key');
  assert.equal(url.searchParams.get('includeIngredients'), 'Milk,Oats');
  assert.equal(url.searchParams.get('number'), '5');
  assert.equal(url.searchParams.get('type'), 'breakfast');
  assert.equal(url.searchParams.get('maxReadyTime'), '15');
  assert.equal(url.searchParams.get('intolerances'), 'dairy');
  assert.equal(url.searchParams.get('ignorePantry'), 'true');
  assert.equal(url.searchParams.get('fillIngredients'), 'true');
  assert.equal(url.searchParams.get('addRecipeInformation'), 'true');
  assert.equal(url.searchParams.get('addRecipeInstructions'), 'true');
  assert.equal(url.searchParams.get('instructionsRequired'), 'true');
  assert.equal(db.item(spoonacularQuotaSk).points, 1.51);
  assert.equal(db.item(spoonacularQuotaSk).day, utcDate());
  assert.equal(db.item('SETTINGS#RECIPES'), undefined);
});

test('the Spoonacular route returns an empty list when nothing matches', async t => {
  const db = fakeDb({ 'PRODUCT#0001': product() });
  db.install(t);
  process.env.SPOONACULAR_API_KEY = 'spoon-key';
  t.after(() => { delete process.env.SPOONACULAR_API_KEY; });
  mockFetch(t, () => spoonacularAnswer([], { points: '1' }));
  const response = await post('/api/recipes', {});
  assert.equal(response.statusCode, 200);
  assert.deepEqual(jsonBody(response).recipes, []);
  assert.deepEqual(jsonBody(response).usage, { used: 1, limit: spoonacularDailyPointLimit });
  assert.equal(db.item(spoonacularQuotaSk).points, 1);
});

test('the usage route reports today\'s count for both sources', async t => {
  const now = new Date();
  const db = fakeDb({
    'SETTINGS#RECIPES': { pk: 'HOME#primary', sk: 'SETTINGS#RECIPES', day: pacificDate(now), count: 4 },
    'SETTINGS#RECIPES#SPOONACULAR': { pk: 'HOME#primary', sk: 'SETTINGS#RECIPES#SPOONACULAR', day: utcDate(now), points: 2.5 },
  });
  db.install(t);
  const get = rawPath => handler({ rawPath, headers: {}, requestContext: { http: { method: 'GET' } } });
  const response = await get('/api/recipes/usage');
  assert.equal(response.statusCode, 200);
  assert.deepEqual(jsonBody(response).usage, {
    spoonacular: { used: 2.5, limit: spoonacularDailyPointLimit },
    groq: { used: 4, limit: dailyRecipeLimit },
  });

  db.put('SETTINGS#RECIPES', { day: '2026-01-01', count: 4 });
  db.put(spoonacularQuotaSk, { day: '2026-01-01', points: 2.5 });
  const stale = jsonBody(await get('/api/recipes/usage')).usage;
  assert.deepEqual(stale, {
    spoonacular: { used: 0, limit: spoonacularDailyPointLimit },
    groq: { used: 0, limit: dailyRecipeLimit },
  });

  const home = await get('/api/spaces/home/recipes/usage');
  assert.equal(home.statusCode, 400);
  assert.equal(jsonBody(home).error, 'Recipes are not available in Home.');
});

test('Spoonacular stays off without a key, Food stock, or points left', async t => {
  const db = fakeDb({
    'PRODUCT#0001': product(),
    'SETTINGS#RECIPES#SPOONACULAR': { pk: 'HOME#primary', sk: 'SETTINGS#RECIPES#SPOONACULAR', day: utcDate(), points: spoonacularDailyPointLimit },
  });
  db.install(t);
  const calls = mockFetch(t, () => spoonacularAnswer([spoonacularItem()]));
  delete process.env.SPOONACULAR_API_KEY;

  const keyless = await post('/api/recipes', {});
  assert.equal(keyless.statusCode, 503);
  assert.match(jsonBody(keyless).error, /add the Spoonacular API key/);

  process.env.SPOONACULAR_API_KEY = 'spoon-key';
  t.after(() => { delete process.env.SPOONACULAR_API_KEY; });
  const capped = await post('/api/recipes', {});
  assert.equal(capped.statusCode, 429);
  assert.match(jsonBody(capped).error, /Daily recipe limit reached/);
  assert.match(jsonBody(capped).error, /45 Spoonacular points/);
  assert.equal(calls.length, 0);

  const emptyDb = fakeDb();
  emptyDb.install(t);
  const empty = await post('/api/recipes', {});
  assert.equal(empty.statusCode, 400);
  assert.match(jsonBody(empty).error, /Add some food/);
  assert.equal(emptyDb.item(spoonacularQuotaSk), undefined);
});

test('Spoonacular errors get plain answers and keep the used points', async t => {
  const db = fakeDb({ 'PRODUCT#0001': product() });
  db.install(t);
  process.env.SPOONACULAR_API_KEY = 'spoon-key';
  t.after(() => { delete process.env.SPOONACULAR_API_KEY; });
  let mode = 'quota';
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => {
    if (mode === 'quota') return { ok: false, status: 402 };
    if (mode === 'unauthorized') return { ok: false, status: 401 };
    if (mode === 'forbidden') return { ok: false, status: 403 };
    if (mode === 'busy') return { ok: false, status: 429 };
    if (mode === 'down') return { ok: false, status: 500 };
    if (mode === 'badjson') return { ok: true, status: 200, headers: new Headers({ 'x-api-quota-request': '1' }), json: async () => { throw new Error('bad'); } };
    if (mode === 'noheader') return spoonacularAnswer([spoonacularItem()], { points: null });
    if (mode === 'timeout') throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
    throw new TypeError('offline');
  };
  const cases = [
    ['quota', 429, 'Daily recipe limit reached. You can use 45 Spoonacular points each day. Try again tomorrow.'],
    ['unauthorized', 503, 'Recipe suggestions are not set up yet. Ask the household owner to check the Spoonacular API key.'],
    ['forbidden', 503, 'Recipe suggestions are not set up yet. Ask the household owner to check the Spoonacular API key.'],
    ['busy', 429, 'Recipe suggestions are busy right now. Wait a minute and try again.'],
    ['down', 502, 'Recipe suggestions are not available right now. Try again later.'],
    ['badjson', 502, 'Recipe suggestions came back in an unexpected format. Try again.'],
    ['timeout', 504, 'Recipe suggestions took too long. Try again.'],
    ['network', 502, 'Recipe suggestions are not available right now. Try again later.'],
  ];
  for (const [next, status, error] of cases) {
    mode = next;
    const response = await post('/api/recipes', {});
    assert.equal(response.statusCode, status, next);
    assert.equal(jsonBody(response).error, error, next);
  }
  assert.equal(db.item(spoonacularQuotaSk).points, 1);
  assert.equal(db.item(spoonacularQuotaSk).day, utcDate());

  mode = 'noheader';
  const fallback = await post('/api/recipes', {});
  assert.equal(fallback.statusCode, 200);
  assert.deepEqual(jsonBody(fallback).usage, { used: 2.5, limit: spoonacularDailyPointLimit });
  assert.equal(db.item(spoonacularQuotaSk).points, 2.5);
});

test('the Groq recipe route keeps the model answer, prompt, and daily count', async t => {
  const db = fakeDb({
    'PRODUCT#0001': product(),
    'PRODUCT#0002': product({
      sk: 'PRODUCT#0002', id: '0002', barcode: '0002', name: 'Oats', brand: 'Quaker', quantity: 1,
      location: 'Cabinets', stockByLocation: { Cabinets: 1 }, expirationDate: undefined,
    }),
  });
  db.install(t);
  process.env.GROQ_API_KEY = 'test-key';
  t.after(() => { delete process.env.GROQ_API_KEY; });
  const calls = mockFetch(t, () => groqAnswer([recipe]));

  const response = await post('/api/recipes', { provider: 'groq', mealType: 'dinner', timeLimit: 30, useExpiringFirst: true, dietaryNotes: 'no dairy' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(jsonBody(response).recipes, [recipe]);
  assert.deepEqual(jsonBody(response).usage, { used: 1, limit: dailyRecipeLimit });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, groqChatUrl);
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers.authorization, 'Bearer test-key');
  assert.equal(calls[0].body.model, 'openai/gpt-oss-20b');
  assert.equal(calls[0].body.response_format.type, 'json_object');
  assert.equal(calls[0].body.reasoning_effort, 'low');
  assert.equal(calls[0].body.max_completion_tokens, 1500);
  const sent = calls[0].body.messages[1].content;
  assert.match(sent, /Milk/);
  assert.match(sent, /Oats/);
  assert.match(sent, /no dairy/);
  assert.doesNotMatch(sent, /0001|0002|Quaker|Farm|@/);
  assert.equal(db.item('SETTINGS#RECIPES').count, 1);
  assert.equal(db.item('SETTINGS#RECIPES').day, pacificDate());
  assert.equal(db.item(spoonacularQuotaSk), undefined);
});

test('recipes stay off without a key or Food stock, and reject bad preferences', async t => {
  const db = fakeDb();
  db.install(t);
  const calls = mockFetch(t, () => groqAnswer([recipe]));
  delete process.env.GROQ_API_KEY;
  delete process.env.SPOONACULAR_API_KEY;

  const keyless = await post('/api/recipes', { provider: 'groq' });
  assert.equal(keyless.statusCode, 503);
  assert.match(jsonBody(keyless).error, /add the Groq API key/);

  process.env.GROQ_API_KEY = 'test-key';
  t.after(() => { delete process.env.GROQ_API_KEY; });
  const empty = await post('/api/recipes', { provider: 'groq' });
  assert.equal(empty.statusCode, 400);
  assert.match(jsonBody(empty).error, /Add some food/);
  assert.equal(db.item('SETTINGS#RECIPES'), undefined);

  const home = await post('/api/spaces/home/recipes', {});
  assert.equal(home.statusCode, 400);
  assert.equal(jsonBody(home).error, 'Recipes are not available in Home.');

  const bad = await post('/api/recipes', { mealType: 'brunch' });
  assert.equal(bad.statusCode, 400);
  assert.equal(jsonBody(bad).error, 'Choose a meal type from the list.');

  const badSource = await post('/api/recipes', { provider: 'other' });
  assert.equal(badSource.statusCode, 400);
  assert.equal(jsonBody(badSource).error, 'Choose a recipe source from the list.');
  assert.equal(calls.length, 0);
});

test('the daily recipe cap stops calls before they reach Groq', async t => {
  const db = fakeDb({
    'PRODUCT#0001': product(),
    'SETTINGS#RECIPES': { pk: 'HOME#primary', sk: 'SETTINGS#RECIPES', day: pacificDate(), count: dailyRecipeLimit },
  });
  db.install(t);
  process.env.GROQ_API_KEY = 'test-key';
  t.after(() => { delete process.env.GROQ_API_KEY; });
  const calls = mockFetch(t, () => groqAnswer([recipe]));

  const response = await post('/api/recipes', { provider: 'groq' });
  assert.equal(response.statusCode, 429);
  assert.match(jsonBody(response).error, /Daily recipe limit reached/);
  assert.equal(calls.length, 0);
  assert.equal(db.item('SETTINGS#RECIPES').count, dailyRecipeLimit);
});

test('a quota race returns a retry message without calling Groq', async t => {
  const db = fakeDb({ 'PRODUCT#0001': product() });
  db.install(t);
  process.env.GROQ_API_KEY = 'test-key';
  t.after(() => { delete process.env.GROQ_API_KEY; });
  const conflict = Object.assign(new Error('conflict'), { name: 'ConditionalCheckFailedException' });
  for (let index = 0; index < 3; index++) db.failNextUpdate(conflict);
  const calls = mockFetch(t, () => groqAnswer([recipe]));

  const response = await post('/api/recipes', { provider: 'groq' });
  assert.equal(response.statusCode, 409);
  assert.match(jsonBody(response).error, /updating/);
  assert.equal(calls.length, 0);
});

test('Groq failures get plain answers', async t => {
  const db = fakeDb({ 'PRODUCT#0001': product() });
  db.install(t);
  process.env.GROQ_API_KEY = 'test-key';
  t.after(() => { delete process.env.GROQ_API_KEY; });
  let mode = 'busy';
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => {
    if (mode === 'busy') return { ok: false, status: 429 };
    if (mode === 'down') return { ok: false, status: 500 };
    if (mode === 'badjson') return { ok: true, status: 200, json: async () => { throw new Error('bad'); } };
    if (mode === 'empty') return { ok: true, status: 200, json: async () => ({ choices: [] }) };
    if (mode === 'timeout') throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
    if (mode === 'network') throw new TypeError('offline');
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'not json' } }] }) };
  };
  const cases = [
    ['busy', 429, 'Recipe suggestions are busy right now. Wait a minute and try again.'],
    ['down', 502, 'Recipe suggestions are not available right now. Try again later.'],
    ['badjson', 502, 'Recipe suggestions came back in an unexpected format. Try again.'],
    ['empty', 502, 'Recipe suggestions came back in an unexpected format. Try again.'],
    ['timeout', 504, 'Recipe suggestions took too long. Try again.'],
    ['network', 502, 'Recipe suggestions are not available right now. Try again later.'],
    ['invalid', 502, 'Recipe suggestions came back in an unexpected format. Try again.'],
  ];
  for (const [next, status, error] of cases) {
    mode = next;
    const response = await post('/api/recipes', { provider: 'groq' });
    assert.equal(response.statusCode, status, next);
    assert.equal(jsonBody(response).error, error, next);
  }
});
