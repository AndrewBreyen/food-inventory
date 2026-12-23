const userAgent = 'PantryFoodInventory/0.1 (https://github.com/AndrewBreyen/food-inventory)';

function label(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function lookupLimiter(serviceName) {
  const recentRequests = [];
  return () => {
    const now = Date.now();
    while (recentRequests[0] <= now - 60_000) recentRequests.shift();
    if (recentRequests.length >= 12) throw new Error(`${serviceName} lookup limit reached`);
    recentRequests.push(now);
  };
}

module.exports = { label, lookupLimiter, userAgent };
