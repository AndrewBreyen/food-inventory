import { earliestExpiration } from '../expiration.js';
import { daysUntilExpiration } from './constants.js';

export const dailyRecipeLimit = 30;
export const spoonacularDailyPointLimit = 45;
export const recipeNoteLimit = 200;
export const recipeCacheTtlMs = 10 * 60 * 1000;
export const recipeCacheStorageKey = 'pantry-recipe-cache';
export const mealTypes = ['any', 'breakfast', 'lunch', 'dinner', 'snack'];
export const mealTypeLabels = {
  any: 'Any meal',
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  dinner: 'Dinner',
  snack: 'Snack',
};
export const recipeTimeLimits = [15, 30, 45, 60];
export const recipeProviders = ['spoonacular', 'groq'];
export const defaultRecipeProvider = 'spoonacular';
export const providerLabels = { spoonacular: 'Spoonacular', groq: 'Groq AI' };
export const defaultRecipePreferences = { mealType: 'any', timeLimit: 30, useExpiringFirst: true, dietaryNotes: '' };

// One short line for the daily limit, with the remaining amount when known.
export function recipeLimitNote(provider, usage) {
  const spoonacular = provider === 'spoonacular';
  const limit = usage?.limit ?? (spoonacular ? spoonacularDailyPointLimit : dailyRecipeLimit);
  const unit = spoonacular ? 'Spoonacular points' : 'suggestions';
  const base = `Daily limit: ${limit} ${unit}.`;
  if (!usage) return base;
  const left = Math.max(0, Math.round((limit - Number(usage.used || 0)) * 10) / 10);
  return `${base} ${left} left today.`;
}

export function recipeRequest(preferences = {}) {
  const mealType = mealTypes.includes(preferences.mealType) ? preferences.mealType : 'any';
  const timeLimit = recipeTimeLimits.includes(Number(preferences.timeLimit)) ? Number(preferences.timeLimit) : 30;
  const provider = recipeProviders.includes(preferences.provider) ? preferences.provider : defaultRecipeProvider;
  return {
    provider,
    mealType,
    timeLimit,
    useExpiringFirst: preferences.useExpiringFirst !== false,
    dietaryNotes: String(preferences.dietaryNotes ?? '').trim().slice(0, recipeNoteLimit),
  };
}

// The in-stock food sent to the recipe model. It leaves out barcodes, brands, and account data.
export function recipeStock(products = []) {
  const stock = [];
  for (const product of products) {
    const quantity = Number(product?.quantity || 0);
    const name = typeof product?.name === 'string' ? product.name.trim() : '';
    if (quantity <= 0 || !name) continue;
    const expiration = earliestExpiration(product);
    const daysUntilExpiry = expiration ? daysUntilExpiration(expiration) : null;
    stock.push({
      name,
      quantity,
      unit: product.unit || 'item',
      location: product.location || '',
      ...(daysUntilExpiry !== null && { daysUntilExpiry }),
    });
  }
  return stock.sort((a, b) =>
    (a.daysUntilExpiry ?? Number.MAX_SAFE_INTEGER) - (b.daysUntilExpiry ?? Number.MAX_SAFE_INTEGER) || a.name.localeCompare(b.name));
}

export function recipeCacheKey(stock, request) {
  const items = stock.map(item => [item.name, item.quantity, item.unit, item.location, item.daysUntilExpiry ?? ''].join('~')).join('|');
  const preferences = [request.provider, request.mealType, request.timeLimit, request.useExpiringFirst ? '1' : '0', request.dietaryNotes].join('~');
  return `${items}::${preferences}`;
}

export function readRecipeCache(key, storage = globalThis.sessionStorage, now = Date.now()) {
  try {
    const saved = JSON.parse(storage.getItem(recipeCacheStorageKey) || 'null');
    if (!saved || saved.key !== key || !Array.isArray(saved.recipes) || now - Number(saved.savedAt) > recipeCacheTtlMs) return null;
    return saved.recipes;
  } catch {
    return null;
  }
}

export function writeRecipeCache(key, recipes, storage = globalThis.sessionStorage, now = Date.now()) {
  try {
    storage.setItem(recipeCacheStorageKey, JSON.stringify({ key, recipes, savedAt: now }));
  } catch { /* Keep the result for this view when storage is blocked. */ }
}
