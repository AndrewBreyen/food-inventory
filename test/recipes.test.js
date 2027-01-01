import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeDb } from './fake-dynamodb.js';
import {
  dailyRecipeLimit, defaultRecipePreferences, mealTypes, readRecipeCache, recipeCacheKey,
  recipeCacheStorageKey, recipeRequest, recipeStock, recipeTimeLimits, writeRecipeCache,
} from '../src/app/recipes.js';
import { buildRecipeMessages, pacificDate, parseRecipeInput, parseRecipeOutput, recipeSystemPrompt } from '../server/recipe-prompt.mjs';

process.env.INVENTORY_TABLE_NAME = 'Inventory';
const { handler } = await import('../server/aws-handler.mjs');
const { consumeRecipeQuota, groqChatUrl } = await import('../server/routes/recipes.mjs');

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
  assert.deepEqual(recipeRequest(), { mealType: 'any', timeLimit: 30, useExpiringFirst: true, dietaryNotes: '' });
  assert.deepEqual(
    recipeRequest({ mealType: 'dinner', timeLimit: '45', useExpiringFirst: false, dietaryNotes: '  no dairy  ' }),
    { mealType: 'dinner', timeLimit: 45, useExpiringFirst: false, dietaryNotes: 'no dairy' },
  );
  assert.deepEqual(
    recipeRequest({ mealType: 'brunch', timeLimit: 99, dietaryNotes: 'x'.repeat(250) }),
    { mealType: 'any', timeLimit: 30, useExpiringFirst: true, dietaryNotes: 'x'.repeat(200) },
  );
  assert.ok(mealTypes.includes('snack'));
  assert.ok(recipeTimeLimits.includes(60));
  assert.equal(defaultRecipePreferences.useExpiringFirst, true);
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

test('the recipe cache keeps a result for ten minutes per kitchen and preference set', () => {
  const stored = new Map();
  const session = { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) };
  const stock = recipeStock([product()]);
  const request = recipeRequest({ mealType: 'dinner' });
  const key = recipeCacheKey(stock, request);
  assert.notEqual(key, recipeCacheKey(stock, recipeRequest({ mealType: 'lunch' })));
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
  assert.equal(parseRecipeInput({ mealType: 'brunch' }).error, 'Choose a meal type from the list.');
  assert.equal(parseRecipeInput({ timeLimit: 20 }).error, 'Choose a time limit from the list.');
  assert.equal(parseRecipeInput({ useExpiringFirst: 'yes' }).error, 'Use food that expires soon first must be true or false.');
  assert.equal(parseRecipeInput({ dietaryNotes: 5 }).error, 'Dietary notes must be text.');
  assert.equal(parseRecipeInput({ dietaryNotes: 'x'.repeat(201) }).error, 'Dietary notes must be 200 characters or fewer.');
  assert.deepEqual(parseRecipeInput({}), { ok: true, values: { mealType: 'any', timeLimit: 30, useExpiringFirst: true, dietaryNotes: '' } });
  assert.deepEqual(
    parseRecipeInput({ mealType: 'lunch', timeLimit: '15', useExpiringFirst: false, dietaryNotes: ' no nuts ' }),
    { ok: true, values: { mealType: 'lunch', timeLimit: 15, useExpiringFirst: false, dietaryNotes: 'no nuts' } },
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

test('the recipe route sends the Food stock to Groq and returns checked recipes', async t => {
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

  const response = await post('/api/recipes', { mealType: 'dinner', timeLimit: 30, useExpiringFirst: true, dietaryNotes: 'no dairy' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(jsonBody(response).recipes, [recipe]);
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
});

test('recipes stay off without a key or Food stock, and reject bad preferences', async t => {
  const db = fakeDb();
  db.install(t);
  const calls = mockFetch(t, () => groqAnswer([recipe]));
  delete process.env.GROQ_API_KEY;

  const keyless = await post('/api/recipes', {});
  assert.equal(keyless.statusCode, 503);
  assert.match(jsonBody(keyless).error, /not set up yet/);

  process.env.GROQ_API_KEY = 'test-key';
  t.after(() => { delete process.env.GROQ_API_KEY; });
  const empty = await post('/api/recipes', {});
  assert.equal(empty.statusCode, 400);
  assert.match(jsonBody(empty).error, /Add some food/);
  assert.equal(db.item('SETTINGS#RECIPES'), undefined);

  const home = await post('/api/spaces/home/recipes', {});
  assert.equal(home.statusCode, 400);
  assert.equal(jsonBody(home).error, 'Recipes are not available in Home.');

  const bad = await post('/api/recipes', { mealType: 'brunch' });
  assert.equal(bad.statusCode, 400);
  assert.equal(jsonBody(bad).error, 'Choose a meal type from the list.');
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

  const response = await post('/api/recipes', {});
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

  const response = await post('/api/recipes', {});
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
    const response = await post('/api/recipes', {});
    assert.equal(response.statusCode, status, next);
    assert.equal(jsonBody(response).error, error, next);
  }
});
