export const spoonacularSearchUrl = 'https://api.spoonacular.com/recipes/complexSearch';
export const spoonacularTimeoutMs = 15_000;
// Points charged when the API response has no quota header.
export const spoonacularFallbackPoints = 1.5;

const maxIngredients = 12;
const freeStaples = new Set(['water', 'salt', 'pepper', 'cooking oil']);

// Spoonacular meal types. Lunch has no own type there, so it uses main course.
export const mealTypeFilters = {
  any: '',
  breakfast: 'breakfast',
  lunch: 'main course',
  dinner: 'main course',
  snack: 'snack',
};

const intoleranceRules = [
  { value: 'dairy', pattern: /\b(dairy|lactose)\b/ },
  { value: 'gluten', pattern: /\bgluten\b/ },
  { value: 'wheat', pattern: /\bwheat\b/ },
  { value: 'peanut', pattern: /\bpeanuts?\b/ },
  { value: 'tree nut', pattern: /\b(tree ?nuts?|nuts?)\b/ },
  { value: 'egg', pattern: /\beggs?\b/ },
  { value: 'soy', pattern: /\bsoy(a)?\b/ },
  { value: 'shellfish', pattern: /\bshellfish\b/ },
  { value: 'seafood', pattern: /\b(seafood|fish)\b/ },
  { value: 'sesame', pattern: /\bsesame\b/ },
  { value: 'grain', pattern: /\bgrains?\b/ },
  { value: 'sulfite', pattern: /\bsulfites?\b/ },
];

const dietRules = [
  { value: 'vegan', pattern: /\bvegan\b/ },
  { value: 'vegetarian', pattern: /\bvegetarian\b/ },
  { value: 'ketogenic', pattern: /\b(keto|ketogenic)\b/ },
  { value: 'paleo', pattern: /\bpaleo\b/ },
  { value: 'pescatarian', pattern: /\bpescatarian\b/ },
  { value: 'whole30', pattern: /\bwhole ?30\b/ },
  { value: 'primal', pattern: /\bprimal\b/ },
  { value: 'low FODMAP', pattern: /\bfodmap\b/ },
];

// Maps free-text dietary notes to Spoonacular diet and intolerance filters.
// Notes outside the list are ignored.
export function dietaryFilters(notes = '') {
  const text = String(notes).toLowerCase();
  const intolerances = intoleranceRules.filter(rule => rule.pattern.test(text)).map(rule => rule.value);
  const diets = dietRules.filter(rule => rule.pattern.test(text)).map(rule => rule.value);
  if (diets.includes('vegan')) return { diet: diets.filter(value => value !== 'vegetarian'), intolerances };
  return { diet: diets, intolerances };
}

// The Pacific day no longer resets Spoonacular points; a UTC date matches its quota.
export function utcDate(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

const uniqueNames = items => {
  const seen = new Set();
  const names = [];
  for (const item of items) {
    const name = String(item || '').trim();
    const key = name.toLowerCase();
    if (!name || freeStaples.has(key) || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names;
};

// In-stock names for the search. Soonest-expiring food goes first.
export function searchIngredients(stock = []) {
  return uniqueNames(stock.map(item => item.name)).slice(0, maxIngredients);
}

// The names of the food that expires soonest, used to rank the search results.
export function expiringNames(stock = [], useExpiringFirst = true) {
  if (!useExpiringFirst) return [];
  return uniqueNames(stock
    .filter(item => Number.isFinite(item.daysUntilExpiry))
    .sort((a, b) => a.daysUntilExpiry - b.daysUntilExpiry)
    .map(item => item.name)
    .slice(0, 5)).map(name => name.toLowerCase());
}

// Search parameters for complexSearch. The API key is added by the route.
export function buildSpoonacularParams(stock, preferences) {
  const { diet, intolerances } = dietaryFilters(preferences.dietaryNotes);
  const type = mealTypeFilters[preferences.mealType];
  return {
    includeIngredients: searchIngredients(stock).join(','),
    number: '5',
    sort: 'max-used-ingredients',
    ignorePantry: 'true',
    instructionsRequired: 'true',
    fillIngredients: 'true',
    addRecipeInformation: 'true',
    addRecipeInstructions: 'true',
    maxReadyTime: String(preferences.timeLimit),
    ...(type && { type }),
    ...(diet.length && { diet: diet.join(',') }),
    ...(intolerances.length && { intolerances: intolerances.join(',') }),
  };
}

const cleanText = value => (typeof value === 'string' ? value.trim() : '');
const cleanList = value => (Array.isArray(value) ? value.map(cleanText).filter(Boolean) : []);
const positiveInteger = value => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
};
const webUrl = value => {
  const text = cleanText(value);
  return /^https?:\/\//i.test(text) ? text : '';
};

const entities = { amp: '&', quot: '"', '#39': "'", apos: "'", nbsp: ' ', lt: '<', gt: '>' };

// Removes HTML and shortens the summary to a short card description.
export function plainDescription(value) {
  const text = cleanText(value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(amp|quot|#39|apos|nbsp|lt|gt);/g, (_, name) => entities[name])
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= 180) return text;
  const cut = text.slice(0, 180);
  const space = cut.lastIndexOf(' ');
  return `${(space > 80 ? cut.slice(0, space) : cut).trim()}…`;
}

// Checks the search answer. It returns up to three usable recipes, an empty
// list when nothing matched, or null when the answer shape is wrong.
export function parseSpoonacularOutput(data, { expiring = [] } = {}) {
  if (!data || !Array.isArray(data.results)) return null;
  const expiringSet = new Set(expiring);
  const usable = [];
  for (const item of data.results) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const title = cleanText(item.title);
    const ingredients = uniqueNames((item.usedIngredients || []).map(ingredient => ingredient?.name));
    const missingIngredients = uniqueNames((item.missedIngredients || []).map(ingredient => ingredient?.name));
    const steps = cleanList((item.analyzedInstructions || [])
      .flatMap(group => (group?.steps || []).map(step => step?.step)));
    if (!title || !ingredients.length || !steps.length) continue;
    const recipe = {
      title,
      description: plainDescription(item.summary),
      timeMinutes: positiveInteger(item.readyInMinutes),
      servings: positiveInteger(item.servings),
      ingredients,
      missingIngredients,
      steps,
      sourceName: cleanText(item.sourceName),
      sourceUrl: webUrl(item.sourceUrl),
      image: webUrl(item.image),
    };
    const soonestMatches = expiringSet.size
      ? ingredients.filter(name => expiringSet.has(name.toLowerCase())).length
      : 0;
    usable.push({ recipe, soonestMatches });
  }
  // Recipes that use the soonest-expiring food come first.
  if (expiringSet.size) usable.sort((a, b) => b.soonestMatches - a.soonestMatches);
  return usable.slice(0, 3).map(entry => entry.recipe);
}
