import { parseSpacePath } from '../src/spaces.js';
import { inventoryResetRoute } from './routes/reset.mjs';
import { productLookupRoute, productsRoute } from './routes/products.mjs';
import { scansRoute, stockRoute } from './routes/scans.mjs';
import { stateRoute } from './routes/state.mjs';
import { labelsRoute } from './routes/labels.mjs';
import { recipeUsageRoute, recipesRoute } from './routes/recipes.mjs';
import { authorizedScanner, json, reset, runWithSpace, scannerPath, storeWriter } from './routes/shared.mjs';

export const handler = async event => {
  try {
    const parsed = parseSpacePath(event.rawPath || '');
    if (!parsed.ok) return json(parsed.status, { error: parsed.error });
    const path = parsed.path;
    return await runWithSpace(parsed.spaceId, async () => {
      const method = event.requestContext?.http?.method || 'GET';
      const scannerRequest = method === 'POST' && path === scannerPath;
      if (scannerRequest && !authorizedScanner(event)) return json(401, { error: 'Unauthorized.' });
      const input = event.body ? JSON.parse(event.body) : {};
      if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        return json(400, { error: 'Request body must be a JSON object.' });
      }
      const writesInventory = method === 'POST' && (scannerRequest || ['/api/products', '/api/scans', '/api/stock', '/api/labels'].includes(path));
      if (method === 'POST' && path === '/api/scans' && input.action === 'delete_all_inventory') {
        return await inventoryResetRoute(event, input);
      }
      if (method === 'GET' && path.startsWith('/api/products/lookup/')) return await productLookupRoute(path);
      if (method === 'GET' && path === '/api/health') return json(200, { ok: true });
      if (method === 'GET' && path === '/api/state') return await stateRoute(event);
      if (method === 'GET' && path === '/api/recipes/usage') return await recipeUsageRoute();
      if (method === 'POST' && path === '/api/recipes') return await recipesRoute(input);

      const resetState = writesInventory ? await reset.beforeWrite() : null;
      if (resetState?.active) return json(409, { error: 'Inventory is being cleared. Wait for the reset to finish before trying again.' });
      const write = writesInventory && storeWriter(resetState);

      if (method === 'POST' && path === '/api/products') return await productsRoute(input, write);
      if (scannerRequest || (method === 'POST' && path === '/api/scans')) return await scansRoute({ input, scannerRequest, write });
      if (method === 'POST' && path === '/api/stock') return await stockRoute(input, write);
      if (method === 'POST' && path === '/api/labels') return await labelsRoute(input, write);
      return json(404, { error: 'Not found.' });
    });
  } catch (error) {
    console.error('Inventory request failed', { name: error.name, message: error.message });
    if (error instanceof SyntaxError) return json(400, { error: 'Invalid request body.' });
    if (['ProvisionedThroughputExceededException', 'ThrottlingException', 'RequestLimitExceeded'].includes(error.name) ||
        error.CancellationReasons?.some(reason => ['ProvisionedThroughputExceeded', 'ThrottlingError'].includes(reason.Code))) {
      return json(503, { error: 'Inventory is busy. Try again in a moment.' });
    }
    return json(500, { error: 'Request failed. Please try again.' });
  }
};
