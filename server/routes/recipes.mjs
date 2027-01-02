import { dailyRecipeLimit, recipeStock, spoonacularDailyPointLimit } from '../../src/app/recipes.js';
import {
  buildRecipeMessages, pacificDate, parseRecipeInput, parseRecipeOutput,
  recipeModelDefault, recipeQuotaSk, recipeTimeoutMs,
} from '../recipe-prompt.mjs';
import {
  buildSpoonacularParams, expiringNames, parseSpoonacularOutput, spoonacularFallbackPoints,
  spoonacularSearchUrl, spoonacularTimeoutMs, utcDate,
} from '../spoonacular.mjs';
import { currentSpace, json, productRow, rows, store } from './shared.mjs';

export const groqChatUrl = 'https://api.groq.com/openai/v1/chat/completions';
export const spoonacularQuotaSk = 'SETTINGS#RECIPES#SPOONACULAR';
const unavailable = () => json(502, { error: 'Recipe suggestions are not available right now. Try again later.' });
const spoonacularLimitError = `Daily recipe limit reached. You can use ${spoonacularDailyPointLimit} Spoonacular points each day. Try again tomorrow.`;
const spoonacularKeyError = 'Recipe suggestions are not set up yet. Ask the household owner to check the Spoonacular API key.';

const quotaConflict = error =>
  error?.name === 'ConditionalCheckFailedException'
  || (error?.name === 'TransactionCanceledException' && error?.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed');

// Counts one generation for today and stops at the daily cap. The condition
// rejects a write when another request changed the record first.
export async function consumeRecipeQuota(storage, now = new Date()) {
  const day = pacificDate(now);
  const key = { sk: recipeQuotaSk };
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await storage.readOne(key);
    if (current?.day === day && Number(current.count || 0) >= dailyRecipeLimit) {
      return { ok: false, reason: 'limit' };
    }
    const count = current?.day === day ? Number(current.count || 0) + 1 : 1;
    const condition = current
      ? { exists: true, ...(current.day !== undefined && { day: current.day }), ...(current.count !== undefined && { count: current.count }) }
      : { exists: false };
    try {
      await storage.update(key, { set: { day, count, updatedAt: now.toISOString() }, if: condition });
      return { ok: true, count, limit: dailyRecipeLimit };
    } catch (error) {
      if (!quotaConflict(error)) throw error;
    }
  }
  return { ok: false, reason: 'busy' };
}

// Spoonacular points used today (UTC). The counter only covers this feature.
export async function readSpoonacularPoints(storage, now = new Date()) {
  const current = await storage.readOne({ sk: spoonacularQuotaSk });
  return current?.day === utcDate(now) ? Number(current.points || 0) : 0;
}

// Adds the points a Spoonacular call cost and returns the new total. It retries
// a lost race up to three times, then keeps the best total it computed.
export async function addSpoonacularPoints(storage, used, now = new Date()) {
  const day = utcDate(now);
  const key = { sk: spoonacularQuotaSk };
  let points = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await storage.readOne(key);
    const base = current?.day === day ? Number(current.points || 0) : 0;
    points = Math.round((base + used) * 100) / 100;
    const condition = current
      ? { exists: true, ...(current.day !== undefined && { day: current.day }), ...(current.points !== undefined && { points: current.points }) }
      : { exists: false };
    try {
      await storage.update(key, { set: { day, points, updatedAt: now.toISOString() }, if: condition });
      return points;
    } catch (error) {
      if (!quotaConflict(error)) throw error;
    }
  }
  return points;
}

// GET /api/recipes/usage: Food only. Shows today's used amount and limit per source.
export async function recipeUsageRoute() {
  const space = currentSpace();
  if (!space.features.recipes) return json(400, { error: `Recipes are not available in ${space.name}.` });
  const groq = await store.readOne({ sk: recipeQuotaSk });
  return json(200, {
    usage: {
      spoonacular: { used: await readSpoonacularPoints(store), limit: spoonacularDailyPointLimit },
      groq: { used: groq?.day === pacificDate() ? Number(groq.count || 0) : 0, limit: dailyRecipeLimit },
    },
  });
}

async function spoonacularRecipes(stock, preferences) {
  const apiKey = process.env.SPOONACULAR_API_KEY || '';
  const now = new Date();
  if (await readSpoonacularPoints(store, now) >= spoonacularDailyPointLimit) {
    return json(429, { error: spoonacularLimitError });
  }
  const url = new URL(spoonacularSearchUrl);
  for (const [name, value] of Object.entries(buildSpoonacularParams(stock, preferences))) {
    url.searchParams.set(name, value);
  }
  url.searchParams.set('apiKey', apiKey);

  let response;
  try {
    response = await fetch(url.toString(), { signal: AbortSignal.timeout(spoonacularTimeoutMs) });
  } catch (error) {
    if (error?.name === 'TimeoutError') return json(504, { error: 'Recipe suggestions took too long. Try again.' });
    return unavailable();
  }
  if (response.status === 402) return json(429, { error: spoonacularLimitError });
  if (response.status === 401 || response.status === 403) return json(503, { error: spoonacularKeyError });
  if (response.status === 429) return json(429, { error: 'Recipe suggestions are busy right now. Wait a minute and try again.' });
  if (!response.ok) return unavailable();

  // A call that reaches Spoonacular counts even if its answer is unusable.
  const headerPoints = Number(response.headers?.get?.('x-api-quota-request'));
  const points = Number.isFinite(headerPoints) && headerPoints > 0 ? headerPoints : spoonacularFallbackPoints;
  const used = await addSpoonacularPoints(store, points, now);

  const answer = await response.json().catch(() => null);
  const recipes = parseSpoonacularOutput(answer, { expiring: expiringNames(stock, preferences.useExpiringFirst) });
  if (!recipes) return json(502, { error: 'Recipe suggestions came back in an unexpected format. Try again.' });
  return json(200, { recipes, usage: { used, limit: spoonacularDailyPointLimit } });
}

async function groqRecipes(stock, preferences) {
  const apiKey = process.env.GROQ_API_KEY || '';
  const quota = await consumeRecipeQuota(store);
  if (!quota.ok) {
    return quota.reason === 'limit'
      ? json(429, { error: `Daily recipe limit reached. You can make ${dailyRecipeLimit} recipe suggestions each day. Try again tomorrow.` })
      : json(409, { error: 'Recipe suggestions are updating. Try again in a moment.' });
  }

  let content;
  try {
    const response = await fetch(groqChatUrl, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: recipeModelDefault,
        messages: buildRecipeMessages(stock, preferences),
        response_format: { type: 'json_object' },
        reasoning_effort: 'low',
        temperature: 0.6,
        max_completion_tokens: 1500,
      }),
      signal: AbortSignal.timeout(recipeTimeoutMs),
    });
    if (response.status === 429) return json(429, { error: 'Recipe suggestions are busy right now. Wait a minute and try again.' });
    if (!response.ok) return unavailable();
    const answer = await response.json().catch(() => null);
    content = answer?.choices?.[0]?.message?.content;
  } catch (error) {
    if (error?.name === 'TimeoutError') return json(504, { error: 'Recipe suggestions took too long. Try again.' });
    return unavailable();
  }

  const recipes = parseRecipeOutput(content);
  if (!recipes) return json(502, { error: 'Recipe suggestions came back in an unexpected format. Try again.' });
  return json(200, { recipes, usage: { used: quota.count, limit: quota.limit } });
}

// POST /api/recipes: Food only. Reads the inventory here, then calls the chosen
// source: Spoonacular by default, or Groq when the page asks for AI recipes.
export async function recipesRoute(input) {
  const space = currentSpace();
  if (!space.features.recipes) return json(400, { error: `Recipes are not available in ${space.name}.` });
  const parsed = parseRecipeInput(input);
  if (!parsed.ok) return json(400, { error: parsed.error });
  const { provider } = parsed.values;

  if (provider === 'spoonacular' && !process.env.SPOONACULAR_API_KEY) {
    return json(503, { error: 'Recipe suggestions are not set up yet. Ask the household owner to add the Spoonacular API key.' });
  }
  if (provider === 'groq' && !process.env.GROQ_API_KEY) {
    return json(503, { error: 'Recipe suggestions are not set up yet. Ask the household owner to add the Groq API key.' });
  }

  const products = (await rows('PRODUCT#')).map(productRow);
  const stock = recipeStock(products);
  if (!stock.length) return json(400, { error: 'Add some food to your inventory before asking for recipes.' });

  return provider === 'spoonacular'
    ? spoonacularRecipes(stock, parsed.values)
    : groqRecipes(stock, parsed.values);
}
