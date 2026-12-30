import { productLots } from '../expiration.js';

// A bare function passed to a React state setter runs at once as an updater.
// Keep the undo action in a box, so it runs only when the Undo button is tapped.
export function undoEntry(action) {
  return action ? { run: action } : null;
}

// The product form body that puts a deleted food back with all of its dates.
export function restoreProductBody(product) {
  const lots = productLots(product);
  return {
    barcode: product.barcode, name: product.name, brand: product.brand,
    category: product.category, unit: product.unit,
    location: product.location, quantity: product.quantity,
    ...(lots.length > 0 && {
      lots: lots.map(({ expirationDate, quantity, location }) => ({ expirationDate, quantity, location })),
    }),
  };
}
