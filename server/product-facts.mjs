import foodFacts from './open-food-facts.cjs';
import productFacts from './open-products-facts.cjs';

export function productFactsFor(space) {
  return space.id === 'home' ? productFacts : foodFacts;
}
