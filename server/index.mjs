import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { productLookupRoute, productsRoute } from './routes/products.mjs';
import { inventoryResetRoute } from './routes/reset.mjs';
import { scansRoute, stockRoute } from './routes/scans.mjs';
import { labelsRoute } from './routes/labels.mjs';
import { recipeUsageRoute, recipesRoute } from './routes/recipes.mjs';
import { parseSpacePath, spaceList } from '../src/spaces.js';
import { json, runWithSpace, scannerPath, setAdminCheck, setReset, setStore, store as activeStore } from './routes/shared.mjs';
import { readBody } from './read-body.mjs';
import { stateRoute } from './routes/state.mjs';
import { jsonReset } from './store/json-reset.mjs';
import { jsonStore } from './store/json-store.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const dataFile = join(root, 'data', 'inventory.json');
const distDir = join(root, 'dist');
const port = Number(process.env.PORT || 4179);
const host = process.env.HOST || '127.0.0.1';
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

await mkdir(join(root, 'data'), { recursive: true });

// The local server runs the same routes as Lambda, with one file store per space.
const localStores = Object.fromEntries(spaceList.map(space => [space.id, jsonStore(dataFile, space.pk)]));
for (const space of spaceList) {
  setStore(localStores[space.id], space.id);
  setReset(jsonReset(localStores[space.id]), space.id);
}
setAdminCheck(event => event.localAdmin === true);

function localAdmin(req) {
  const loopback = /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/;
  const forwarded = req.headers['x-forwarded-for']?.split(',').at(-1).trim();
  const requestHost = req.headers.host || '';
  const origin = req.headers.origin;
  return loopback.test(req.socket.remoteAddress) && (!forwarded || loopback.test(forwarded)) &&
    /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(requestHost) &&
    (!origin || origin === `http://${requestHost}` || origin === `https://${requestHost}`);
}

// The routes take a Lambda event, so the node request is wrapped in one shape.
async function toEvent(req, url) {
  return {
    rawPath: url.pathname,
    headers: req.headers,
    queryStringParameters: Object.fromEntries(url.searchParams),
    requestContext: { http: { method: req.method } },
    localAdmin: localAdmin(req),
    body: req.method === 'POST' ? await readBody(req) : undefined,
  };
}

async function respond(res, response) {
  res.writeHead(response.statusCode, response.headers);
  res.end(response.body);
}

async function staticFile(res, url) {
  if (!existsSync(join(distDir, 'index.html'))) {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    return res.end('Inventory API is running. Start the Vite app with npm run dev.');
  }
  const requested = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\]|\.\.(?:[/\\]|$))+/, '');
  const candidate = join(distDir, requested || 'index.html');
  const filePath = existsSync(candidate) ? candidate : join(distDir, 'index.html');
  const content = await readFile(filePath);
  res.writeHead(200, { 'content-type': mime[extname(filePath)] || 'application/octet-stream' });
  res.end(content);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    const event = await toEvent(req, url);
    const input = event.body ? JSON.parse(event.body) : {};
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      return await respond(res, json(400, { error: 'Request body must be a JSON object.' }));
    }
    const method = req.method;
    const path = url.pathname;

    if (path.startsWith('/api/')) {
      const parsed = parseSpacePath(path);
      if (!parsed.ok) return await respond(res, json(parsed.status, { error: parsed.error }));
      const routePath = parsed.path;
      const routeEvent = { ...event, rawPath: routePath };
      return await runWithSpace(parsed.spaceId, async () => {
        if (method === 'GET' && routePath === '/api/health') return await respond(res, json(200, { ok: true }));
        if (method === 'GET' && routePath === '/api/state') return await respond(res, await stateRoute(routeEvent));
        if (method === 'GET' && routePath.startsWith('/api/products/lookup/')) return await respond(res, await productLookupRoute(routePath));
        if (method === 'POST' && routePath === '/api/scans' && input.action === 'delete_all_inventory') {
          return await respond(res, await inventoryResetRoute(routeEvent, input));
        }
        if (method === 'POST' && routePath === '/api/products') return await respond(res, await productsRoute(input, activeStore.write));
        if (method === 'POST' && routePath === scannerPath) return await respond(res, json(401, { error: 'Unauthorized.' }));
        if (method === 'POST' && routePath === '/api/scans') {
          return await respond(res, await scansRoute({ input, scannerRequest: false, write: activeStore.write }));
        }
        if (method === 'POST' && routePath === '/api/stock') return await respond(res, await stockRoute(input, activeStore.write));
        if (method === 'POST' && routePath === '/api/labels') return await respond(res, await labelsRoute(input, activeStore.write));
        if (method === 'GET' && routePath === '/api/recipes/usage') return await respond(res, await recipeUsageRoute());
        if (method === 'POST' && routePath === '/api/recipes') return await respond(res, await recipesRoute(input));
        return await respond(res, json(404, { error: 'Not found.' }));
      });
    }
    return await staticFile(res, url);
  } catch (error) {
    if (res.headersSent) return res.end();
    if (error instanceof SyntaxError) return await respond(res, json(400, { error: 'Invalid request body.' }));
    if (error?.statusCode === 413) return await respond(res, json(413, { error: 'Request too large.' }));
    console.error('Local request failed', { name: error.name, message: error.message });
    return await respond(res, json(500, { error: 'Request failed. Please try again.' }));
  }
});

server.listen(port, host, () => console.log(`Inventory server listening on http://${host}:${port}`));
