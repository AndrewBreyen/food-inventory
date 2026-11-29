const scanLocations = ['Fridge', 'Freezer', 'Cabinets'];

function locationName(value) {
  const name = String(value ?? '').trim();
  const lower = name.toLowerCase();
  if (lower === 'pantry' || lower === 'cabinet') return 'Cabinets';
  return scanLocations.find(location => location.toLowerCase() === lower) || name;
}

function scanLocation(value) {
  const location = locationName(value);
  return scanLocations.includes(location) ? location : undefined;
}

function totalStock(stock) {
  return Object.values(stock).reduce((total, amount) => total + amount, 0);
}

function stockLocations(product) {
  return product.stockByLocation ?? { [locationName(product.location) || 'Cabinets']: Number(product.quantity || 0) };
}

function stockChange(product, requestedDelta, requestedLocation) {
  const stock = stockLocations(product);
  const savedLocation = locationName(product.location) || 'Cabinets';
  const savedStock = Object.hasOwn(stock, savedLocation) ? stock[savedLocation] : 0;
  const fallback = requestedDelta < 0 && savedStock <= 0 ? Object.keys(stock).find(name => stock[name] > 0) : undefined;
  const location = requestedLocation || fallback || savedLocation;
  const before = Object.hasOwn(stock, location) ? stock[location] : 0;
  const after = Math.max(0, before + requestedDelta);
  const stockByLocation = { ...stock, [location]: after };
  return { location, delta: after - before, stockByLocation, quantity: totalStock(stockByLocation) };
}

function pendingChange(pending, delta, location) {
  const before = pending?.delta ?? pending?.count ?? 0;
  const stockByLocation = { ...pending?.stockByLocation };
  // On Remove, cancel an unassigned unit first and then an assigned unit.
  const destination = delta < 0 && before <= totalStock(stockByLocation)
    ? Object.keys(stockByLocation).find(name => stockByLocation[name] > 0)
    : location;
  if (destination) {
    const quantity = (stockByLocation[destination] || 0) + delta;
    if (quantity > 0) stockByLocation[destination] = quantity;
    else delete stockByLocation[destination];
  }
  return { count: Math.max(0, (pending?.count ?? 0) + delta), delta: Math.max(0, before + delta), stockByLocation };
}

function initialStock(pending, location, requestedQuantity, reviewedDelta) {
  const pendingQuantity = pending?.delta ?? pending?.count ?? 0;
  const stockByLocation = { ...pending?.stockByLocation };
  const assigned = totalStock(stockByLocation);
  const quantity = Math.max(assigned, requestedQuantity + (
    Number.isFinite(reviewedDelta) ? pendingQuantity - reviewedDelta : 0
  ));
  const unassigned = quantity - assigned;
  if (unassigned > 0 || !assigned) {
    const destination = locationName(location) || 'Cabinets';
    stockByLocation[destination] = (Object.hasOwn(stockByLocation, destination) ? stockByLocation[destination] : 0) + unassigned;
  } else {
    location = Object.keys(stockByLocation)[0];
  }
  return { location, quantity, stockByLocation };
}

export { initialStock, locationName, pendingChange, scanLocation, scanLocations, stockChange, stockLocations, totalStock };
