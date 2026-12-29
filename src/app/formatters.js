export function pluralUnit(unit, count) {
  const name = String(unit || 'item').trim() || 'item';
  if (Number(count) === 1) return name;
  if (/^(?:g|kg|mg|ml|l|oz|lb)$/i.test(name)) return name;
  if (/ss$/i.test(name)) return `${name}es`;
  if (/s$/i.test(name)) return name;
  if (/(x|z|ch|sh)$/i.test(name)) return `${name}es`;
  if (/[^aeiou]y$/i.test(name)) return `${name.slice(0, -1)}ies`;
  if (/fe$/i.test(name)) return `${name.slice(0, -2)}ves`;
  if (/(?:loaf|leaf)$/i.test(name)) return `${name.slice(0, -1)}ves`;
  if (/[^aeiou]f$/i.test(name) && !/ff$/i.test(name)) return `${name.slice(0, -1)}ves`;
  return `${name}s`;
}

export function stockSummary(stock) {
  return Object.entries(stock || {}).map(([location, quantity]) => `${location} × ${quantity}`).join(' · ');
}

export function foodEmoji(category) {
  return ({ Pantry: '🌾', Produce: '🥬', Dairy: '🥛', 'Meat & seafood': '🍗', Bakery: '🍞', Frozen: '🧊', Beverages: '🧃', Snacks: '🥨', Condiments: '🫙', Other: '🥣' })[category] || '🥣';
}

export function itemEmoji(category, space) {
  if (space?.id !== 'home') return foodEmoji(category);
  return ({
    Household: '🧺', 'Personal care': '🧴', Pets: '🐾', Tools: '🔧', Batteries: '🔋', Filament: '🧵',
    Clothing: '👕', Electronics: '🔌', Kitchen: '🍳', Office: '📎', Toys: '🧸', Sports: '⚽',
    Automotive: '🚗', Decor: '🖼️', Holiday: '🎄', Other: '📦',
  })[category] || '📦';
}
