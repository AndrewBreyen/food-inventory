export function stockSummary(stock) {
  return Object.entries(stock || {}).map(([location, quantity]) => `${location} × ${quantity}`).join(' · ');
}

export function foodEmoji(category) {
  return ({ Pantry: '🌾', Produce: '🥬', Dairy: '🥛', 'Meat & seafood': '🍗', Bakery: '🍞', Frozen: '🧊', Beverages: '🧃', Snacks: '🥨', Condiments: '🫙', Other: '🥣' })[category] || '🥣';
}
