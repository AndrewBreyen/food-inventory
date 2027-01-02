import { useEffect, useMemo, useState } from 'react';
import { api } from '../services/api.js';
import { apiPath } from '../spaces.js';
import { spacePageUrl } from '../app/constants.js';
import {
  defaultRecipePreferences, defaultRecipeProvider, mealTypeLabels, mealTypes, providerLabels,
  readRecipeCache, recipeCacheKey, recipeLimitNote, recipeNoteLimit, recipeProviders, recipeRequest,
  recipeStock, recipeTimeLimits, writeRecipeCache,
} from '../app/recipes.js';

export function RecipeCards({ recipes, provider }) {
  if (!recipes?.length) return null;
  const fromSpoonacular = provider === 'spoonacular';
  return <>
    <div className="recipe-results" aria-label="Recipe suggestions">
      {recipes.map((recipe, index) => <article className="profile-card recipe-card" key={recipe.sourceUrl || `${recipe.title}-${index}`}>
        {recipe.image && <img className="recipe-image" src={recipe.image} alt=""/>}
        <h3>{recipe.title}</h3>
        {recipe.description && <p>{recipe.description}</p>}
        <div className="recipe-meta">
          {recipe.timeMinutes > 0 && <span>{recipe.timeMinutes} min</span>}
          {recipe.servings > 0 && <span>{recipe.servings} serving{recipe.servings === 1 ? '' : 's'}</span>}
          {recipe.sourceUrl && <a href={recipe.sourceUrl} target="_blank" rel="noreferrer">{recipe.sourceName || 'Original recipe'}</a>}
        </div>
        <h4 className="eyebrow">From your kitchen</h4>
        <ul>{recipe.ingredients.map(item => <li key={item}>{item}</li>)}</ul>
        {recipe.missingIngredients?.length > 0 && <>
          <h4 className="eyebrow">You’ll also need</h4>
          <ul>{recipe.missingIngredients.map(item => <li key={item}>{item}</li>)}</ul>
        </>}
        <h4 className="eyebrow">Steps</h4>
        <ol>{recipe.steps.map((step, index) => <li key={index}>{step}</li>)}</ol>
      </article>)}
    </div>
    {fromSpoonacular
      ? <p className="profile-note" role="note">Recipes come from Spoonacular and the original recipe sites. Check for food allergies, safe cooking temperatures, and food that has spoiled before you cook. Powered by <a href="https://spoonacular.com/food-api" target="_blank" rel="noreferrer">Spoonacular</a>.</p>
      : <p className="profile-note" role="note">Recipe ideas come from an AI model. Check for food allergies, safe cooking temperatures, and food that has spoiled before you cook.</p>}
  </>;
}

export function RecipesPage({ space, products = [] }) {
  const [preferences, setPreferences] = useState(defaultRecipePreferences);
  const [provider, setProvider] = useState(defaultRecipeProvider);
  const [results, setResults] = useState({});
  const [usage, setUsage] = useState({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const request = recipeRequest({ ...preferences, provider });
  const stock = useMemo(() => recipeStock(products), [products]);
  const cacheKey = recipeCacheKey(stock, request);
  const recipes = results[provider];

  useEffect(() => {
    let active = true;
    api(apiPath(space.id, '/api/recipes/usage'))
      .then(answer => { if (active) setUsage(answer.usage || {}); })
      .catch(() => { /* Keep the page usable without usage numbers. */ });
    return () => { active = false; };
  }, [space.id]);

  function change(field, value) {
    setPreferences(current => ({ ...current, [field]: value }));
  }

  function chooseProvider(next) {
    if (loading) return;
    setError('');
    setProvider(next);
  }

  async function suggest(event) {
    event.preventDefault();
    if (loading) return;
    setError('');
    const saved = readRecipeCache(cacheKey);
    if (saved) {
      setResults(current => ({ ...current, [provider]: saved }));
      return;
    }
    setLoading(true);
    try {
      const answer = await api(apiPath(space.id, '/api/recipes'), { method: 'POST', body: JSON.stringify(request) });
      setResults(current => ({ ...current, [provider]: answer.recipes || [] }));
      if (answer.usage) setUsage(current => ({ ...current, [provider]: answer.usage }));
      writeRecipeCache(cacheKey, answer.recipes || []);
    } catch (failure) {
      setError(failure.message || 'Could not suggest recipes. Try again.');
    } finally {
      setLoading(false);
    }
  }

  if (!stock.length) {
    return <div className="empty-state waste-empty">
      <div className="empty-illustration">🍳</div>
      <h3>No food in the kitchen yet</h3>
      <p>Add food to your inventory first. Recipe ideas use the food you already have.</p>
      <a className="button button-primary" href={spacePageUrl(space.id, 'scan')}>Go to Scan</a>
    </div>;
  }

  return <>
    <div className="segmented recipe-tabs" role="tablist" aria-label="Recipe source">
      {recipeProviders.map(id => <button
        key={id} type="button" role="tab" aria-selected={provider === id}
        className={provider === id ? 'selected' : ''} disabled={loading}
        onClick={() => chooseProvider(id)}
      >{providerLabels[id]}</button>)}
    </div>
    <form className="profile-card recipe-form" onSubmit={suggest}>
      <div className="recipe-fields">
        <label className="recipe-field">Meal
          <select value={preferences.mealType} onChange={event => change('mealType', event.target.value)}>
            {mealTypes.map(type => <option key={type} value={type}>{mealTypeLabels[type]}</option>)}
          </select>
        </label>
        <label className="recipe-field">Time limit
          <select value={preferences.timeLimit} onChange={event => change('timeLimit', Number(event.target.value))}>
            {recipeTimeLimits.map(limit => <option key={limit} value={limit}>Up to {limit} minutes</option>)}
          </select>
        </label>
        <label className="recipe-field">Dietary notes
          <input type="text" maxLength={recipeNoteLimit} value={preferences.dietaryNotes} placeholder="Optional, for example: no dairy" onChange={event => change('dietaryNotes', event.target.value)}/>
        </label>
      </div>
      <label className="recipe-toggle">
        <input type="checkbox" checked={preferences.useExpiringFirst} onChange={event => change('useExpiringFirst', event.target.checked)}/>
        Use food that expires soon first
      </label>
      <div className="recipe-actions">
        <button type="submit" className="button button-primary" disabled={loading}>{loading ? 'Suggesting recipes…' : 'Suggest recipes'}</button>
        <p className="profile-note">{recipeLimitNote(provider, usage[provider])}</p>
      </div>
    </form>
    {error && <div className="error-banner" role="alert"><span>{error}</span><span className="error-actions"><button type="button" onClick={() => setError('')}>Dismiss</button></span></div>}
    {loading && <div className="inventory-loading" role="status"><p className="loading-note">{provider === 'spoonacular' ? 'Finding recipes…' : 'Thinking up recipes…'}</p></div>}
    {!loading && Array.isArray(recipes) && recipes.length === 0 && <p className="profile-note" role="note">No recipes matched your food and preferences. Try a longer time limit or fewer dietary notes.</p>}
    {!loading && <RecipeCards recipes={recipes} provider={provider}/>}
  </>;
}
