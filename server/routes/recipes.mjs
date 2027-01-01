import { dailyRecipeLimit, recipeStock } from '../../src/app/recipes.js';
import {
  buildRecipeMessages, pacificDate, parseRecipeInput, parseRecipeOutput,
  recipeModelDefault, recipeQuotaSk, recipeTimeoutMs,
} from '../recipe-prompt.mjs';
import { currentSpace, json, productRow, rows, store } from './shared.mjs';

export const groqChatUrl = 'https://api.groq.com/openai/v1/chat/completions';
const unavailable = () => json(502, { error: 'Recipe suggestions are not available right now. Try again later.' });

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

// POST /api/recipes: Food only. Reads the inventory here, then calls Groq on the free tier.
export async function recipesRoute(input) {
  const space = currentSpace();
  if (!space.features.recipes) return json(400, { error: `Recipes are not available in ${space.name}.` });
  const parsed = parseRecipeInput(input);
  if (!parsed.ok) return json(400, { error: parsed.error });
  const apiKey = process.env.GROQ_API_KEY || '';
  if (!apiKey) return json(503, { error: 'Recipe suggestions are not set up yet. Ask the household owner to add the Groq API key.' });

  const products = (await rows('PRODUCT#')).map(productRow);
  const stock = recipeStock(products);
  if (!stock.length) return json(400, { error: 'Add some food to your inventory before asking for recipes.' });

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
        messages: buildRecipeMessages(stock, parsed.values),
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
  return json(200, { recipes });
}
