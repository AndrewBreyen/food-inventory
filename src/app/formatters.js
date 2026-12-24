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
