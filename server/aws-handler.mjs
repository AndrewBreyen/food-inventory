import { inventoryResetRoute } from './routes/reset.mjs';
import { productLookupRoute, productsRoute } from './routes/products.mjs';
import { scansRoute, stockRoute } from './routes/scans.mjs';
import { stateRoute } from './routes/state.mjs';
import { isSitePath, serveWebsite } from './routes/site.mjs';
import { authorizedScanner, json, reset, scannerPath, storeWriter } from './routes/shared.mjs';

export const handler = async event => {
  if (event.type === 'REQUEST') {
    return { isAuthorized: event.routeKey === `POST ${scannerPath}` && authorizedScanner(event) };
  }
  try {
    const method = event.requestContext?.http?.method || 'GET';
    const path = event.rawPath || '';
    if (method === 'GET' && isSitePath(path)) return await serveWebsite(path);
    const scannerRequest = method === 'POST' && path === scannerPath;
    if (scannerRequest && !authorizedScanner(event)) return json(401, { error: 'Unauthorized.' });
    const input = event.body ? JSON.parse(event.body) : {};
    if (method === 'POST' && path === '/api/scans' && input.action === 'delete_all_inventory') {
      return await inventoryResetRoute(event, input);
    }
    if (method === 'GET' && path.startsWith('/api/products/lookup/')) return await productLookupRoute(path);
    if (method === 'GET' && path === '/api/health') return json(200, { ok: true });
    if (method === 'GET' && path === '/api/state') return await stateRoute(event);

    const writesInventory = method === 'POST' && (scannerRequest || ['/api/products', '/api/scans', '/api/stock'].includes(path));
    const resetState = writesInventory ? await reset.beforeWrite() : null;
    if (resetState?.active) return json(409, { error: 'Inventory is being cleared. Wait for the reset to finish before trying again.' });
    const write = writesInventory && storeWriter(resetState);

    if (method === 'POST' && path === '/api/products') return await productsRoute(input, write);
    if (scannerRequest || (method === 'POST' && path === '/api/scans')) return await scansRoute({ input, scannerRequest, write });
    if (method === 'POST' && path === '/api/stock') return await stockRoute(input, write);
    return json(404, { error: 'Not found.' });
  } catch (error) {
    console.error('Inventory request failed', { name: error.name, message: error.message });
    if (['ProvisionedThroughputExceededException', 'ThrottlingException', 'RequestLimitExceeded'].includes(error.name) ||
        error.CancellationReasons?.some(reason => ['ProvisionedThroughputExceeded', 'ThrottlingError'].includes(reason.Code))) {
      return json(503, { error: 'Inventory is busy. Try again in a moment.' });
    }
    return json(400, { error: 'Request failed. Please try again.' });
  }
};
