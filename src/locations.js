import { spaces } from './spaces.js';

const scanLocations = spaces.food.locations;
const food = spaces.food;

function spaceConfig(space) {
  return space || food;
}

function locationName(value, space) {
  const config = spaceConfig(space);
  const name = String(value ?? '').trim();
  const lower = name.toLowerCase();
  const alias = config.locationAliases?.[lower];
  if (alias) return alias;
  return config.locations.find(location => location.toLowerCase() === lower) || name;
}

function scanLocation(value, space) {
  const config = spaceConfig(space);
  const location = locationName(value, config);
  return config.locations.includes(location) ? location : undefined;
}

function totalStock(stock) {
  return Object.values(stock).reduce((total, amount) => total + amount, 0);
}

function stockLocations(product, space) {
  const config = spaceConfig(space);
  return product.stockByLocation ?? { [locationName(product.location, config) || config.defaultLocation]: Number(product.quantity || 0) };
}

function stockChange(product, requestedDelta, requestedLocation, space) {
  const config = spaceConfig(space);
  const stock = stockLocations(product, config);
  const savedLocation = locationName(product.location, config) || config.defaultLocation;
  const savedStock = Object.hasOwn(stock, savedLocation) ? stock[savedLocation] : 0;
  const fallback = requestedDelta < 0 && savedStock <= 0 ? Object.keys(stock).find(name => stock[name] > 0) : undefined;
  const location = requestedLocation || fallback || savedLocation;
  const before = Object.hasOwn(stock, location) ? stock[location] : 0;
  const after = Math.max(0, before + requestedDelta);
  const stockByLocation = { ...stock, [location]: after };
  return { location, delta: after - before, stockByLocation, quantity: totalStock(stockByLocation) };
}

function pendingChange(pending, delta, location, space) {
  const config = spaceConfig(space);
  const before = pending?.delta ?? pending?.count ?? 0;
  const stockByLocation = { ...pending?.stockByLocation };
  // On Remove, cancel an unassigned unit first and then an assigned unit.
  const destination = delta < 0 && before <= totalStock(stockByLocation)
    ? Object.keys(stockByLocation).find(name => stockByLocation[name] > 0)
    : location;
  if (destination) {
    const normalized = locationName(destination, config);
    const quantity = (stockByLocation[normalized] || 0) + delta;
    if (quantity > 0) stockByLocation[normalized] = quantity;
    else delete stockByLocation[normalized];
  }
  return { count: Math.max(0, (pending?.count ?? 0) + delta), delta: Math.max(0, before + delta), stockByLocation };
}

function initialStock(pending, location, requestedQuantity, reviewedDelta, space) {
  const config = spaceConfig(space);
  const pendingQuantity = pending?.delta ?? pending?.count ?? 0;
  const stockByLocation = { ...pending?.stockByLocation };
  const assigned = totalStock(stockByLocation);
  const quantity = Math.max(assigned, requestedQuantity + (
    Number.isFinite(reviewedDelta) ? pendingQuantity - reviewedDelta : 0
  ));
  const unassigned = quantity - assigned;
  if (unassigned > 0 || !assigned) {
    const destination = locationName(location, config) || config.defaultLocation;
    stockByLocation[destination] = (Object.hasOwn(stockByLocation, destination) ? stockByLocation[destination] : 0) + unassigned;
  } else {
    location = Object.keys(stockByLocation)[0];
  }
  return { location, quantity, stockByLocation };
}

export { initialStock, locationName, pendingChange, scanLocation, scanLocations, stockChange, stockLocations, totalStock };
