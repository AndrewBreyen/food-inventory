import { createServer } from 'node:http';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import foodFacts from './open-food-facts.cjs';
import { initialStock, locationName, pendingChange, scanLocation, stockChange, stockLocations, totalStock } from '../src/locations.js';
import { auditFeedLimit, auditScanLifetimeMs, auditScanResult, deleteAllConfirmation, legacyAuditId, testScanBarcode, testScanResult } from '../src/scan-commands.js';
import { expirationQueueOrder, makeExpirationRequest, validExpirationDate } from '../src/expiration.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const dataDir = join(root, 'data');
const dataFile = join(dataDir, 'inventory.json');
const distDir = join(root, 'dist');
const port = Number(process.env.PORT || 4179);
const host = process.env.HOST || '127.0.0.1';
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

const emptyState = () => ({ products: [], events: [], pendingScans: [], auditId: legacyAuditId, auditMisses: [], auditScans: [], expirationRequests: [] });
await mkdir(dataDir, { recursive: true });
if (!existsSync(dataFile)) await writeFile(dataFile, JSON.stringify(emptyState(), null, 2));

async function loadState() {
  try { return { ...emptyState(), ...JSON.parse(await readFile(dataFile, 'utf8')) }; }
  catch { return emptyState(); }
}
let writeQueue = Promise.resolve();
function updateState(fn) {
  const job = writeQueue.then(async () => {
    const state = await loadState();
    const result = await fn(state);
    const nextFile = `${dataFile}.tmp`;
    await writeFile(nextFile, JSON.stringify(state, null, 2));
    await rename(nextFile, dataFile);
    return result;
  });
  writeQueue = job.catch(() => {});
  return job;
}
const json = (res, status, value) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
};
async function body(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (raw.length > 100_000) throw new Error('Request too large');
  return raw ? JSON.parse(raw) : {};
}
function normalizeCode(code) { return String(code || '').replace(/\s/g, ''); }

function localAdmin(req) {
  const loopback = /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/;
  const forwarded = req.headers['x-forwarded-for']?.split(',').at(-1).trim();
  const requestHost = req.headers.host || '';
  const origin = req.headers.origin;
  return loopback.test(req.socket.remoteAddress) && (!forwarded || loopback.test(forwarded)) &&
    /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(requestHost) &&
    (!origin || origin === `http://${requestHost}` || origin === `https://${requestHost}`);
}

function queueExpiration(state, barcode, product, afterAdd = false) {
  const existing = state.expirationRequests.find(item => item.barcode === barcode);
  const now = new Date().toISOString();
  const request = makeExpirationRequest(existing?.id || randomUUID(), barcode, product,
    existing?.requestedAt || now, afterAdd || existing?.afterAdd);
  request.lastScannedAt = now;
  state.expirationRequests = [...state.expirationRequests.filter(item => item.barcode !== barcode), request];
  return request;
}

function applyStock(state, product, requestedDelta, source, requestedLocation) {
  const { delta, location, quantity, stockByLocation } = stockChange(product, requestedDelta, requestedLocation);
  product.quantity = quantity;
  product.stockByLocation = stockByLocation;
  product.updatedAt = new Date().toISOString();
  const event = { id: randomUUID(), productId: product.id, barcode: product.barcode, productName: product.name, delta, location, source, at: product.updatedAt };
  state.events.unshift(event);
  if (quantity === 0) {
    state.products = state.products.filter(item => item.id !== product.id);
    state.expirationRequests = state.expirationRequests.filter(request => request.barcode !== product.barcode);
    return { product, event, status: 'removed' };
  }
  return { product, event, status: 'recorded' };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname === '/api/health') return json(res, 200, { ok: true });
    if (url.pathname === '/api/state' && req.method === 'GET') {
      const state = await loadState();
      if (url.searchParams.get('expirationQueue') === '1') {
        return json(res, 200, { expirationRequests: state.expirationRequests.sort(expirationQueueOrder) });
      }
      if (url.searchParams.get('auditFeed') === '1') {
        const cutoff = Date.now() - auditScanLifetimeMs;
        return json(res, 200, { auditId: state.auditId, auditScans: state.auditScans.filter(scan => Date.parse(scan.at) > cutoff) });
      }
      if (url.searchParams.get('scannerEvents') === '1') {
        return json(res, 200, { events: state.events.filter(event => event.source === 'scanner').slice(0, 50) });
      }
      return json(res, 200, { ...state, ...(localAdmin(req) && { inventoryReset: { id: null, active: false } }) });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/products/lookup/')) {
      const barcode = url.pathname.slice('/api/products/lookup/'.length);
      try {
        return json(res, 200, { details: await foodFacts.lookUpBarcode(barcode) });
      } catch {
        return json(res, 503, { error: 'Open Food Facts is unavailable right now.' });
      }
    }

    if (url.pathname === '/api/products' && req.method === 'POST') {
      const input = await body(req);
      const barcode = normalizeCode(input.barcode);
      const { expirationRequestId, expirationDate } = input;
      const fromExpiration = expirationRequestId !== undefined;
      if (!input.name?.trim()) return json(res, 400, { error: 'Product name is required.' });
      if (fromExpiration && (!barcode || typeof expirationRequestId !== 'string' || !expirationRequestId)) {
        return json(res, 400, { error: 'An expiration scan is required.' });
      }
      if (fromExpiration && expirationDate !== undefined && !validExpirationDate(expirationDate)) return json(res, 400, { error: 'Enter a valid expiration date.' });
      if (!fromExpiration && expirationDate !== undefined && !validExpirationDate(expirationDate)) return json(res, 400, { error: 'Enter a valid expiration date.' });
      const requestedQuantity = Math.max(0, Number(input.quantity || 0));
      if (!Number.isFinite(requestedQuantity)) return json(res, 400, { error: 'Enter a valid quantity.' });
      const product = await updateState(state => {
        const existing = input.productId
          ? state.products.find(item => item.id === input.productId)
          : barcode && state.products.find(item => item.barcode === barcode);
        if (input.productId && !existing) return { error: 'This food no longer exists. Refresh and try again.' };
        let expirationRequest;
        if (fromExpiration) {
          expirationRequest = state.expirationRequests.find(item => item.barcode === barcode && item.id === expirationRequestId);
          if (!expirationRequest) return null;
          if (!expirationRequest.afterAdd && !expirationDate) return { error: 'Enter a valid expiration date.' };
          state.expirationRequests = state.expirationRequests.filter(item => item.id !== expirationRequest.id);
          if (existing) {
            existing.name = input.name.trim();
            existing.brand = (input.brand || '').trim();
            existing.category = input.category || existing.category || 'Other';
            existing.unit = input.unit || existing.unit || 'item';
            if (expirationDate) existing.expirationDate = expirationDate;
            existing.updatedAt = new Date().toISOString();
            return existing;
          }
        }
        if (existing) {
          existing.name = input.name.trim();
          existing.brand = (input.brand || '').trim();
          existing.category = input.category || existing.category || 'Other';
          if (!input.productId) existing.location = input.location || existing.location || 'Pantry';
          existing.unit = input.unit || existing.unit || 'item';
          if (input.productId) {
            if (expirationDate !== undefined) existing.expirationDate = expirationDate;
            const currentStock = stockLocations(existing);
            const requestedSource = input.moveStockFrom || existing.location;
            const source = Object.hasOwn(currentStock, requestedSource)
              ? requestedSource
              : Object.keys(currentStock).find(name => locationName(name) === locationName(requestedSource)) || Object.keys(currentStock)[0] || locationName(requestedSource);
            const primarySource = Object.hasOwn(currentStock, existing.location)
              ? existing.location
              : Object.keys(currentStock).find(name => locationName(name) === locationName(existing.location)) || existing.location;
            const target = locationName(input.location) || source;
            if (target !== source) {
              const moving = Number(currentStock[source] || 0);
              const nextStock = { ...currentStock };
              if (moving > 0) {
                delete nextStock[source];
                nextStock[target] = Number(nextStock[target] || 0) + moving;
                const at = new Date().toISOString();
                state.events.unshift(
                  { id: randomUUID(), productId: existing.id, barcode: existing.barcode, productName: existing.name, delta: -moving, location: source, source: 'app', at },
                  { id: randomUUID(), productId: existing.id, barcode: existing.barcode, productName: existing.name, delta: moving, location: target, source: 'app', at },
                );
              }
              existing.stockByLocation = nextStock;
              existing.quantity = totalStock(nextStock);
              if (source === primarySource && moving > 0) existing.location = target;
            }
          }
          existing.updatedAt = new Date().toISOString();
          return existing;
        }
        const pending = !fromExpiration || expirationRequest?.afterAdd
          ? state.pendingScans.find(scan => scan.barcode === barcode) : null;
        const startingQuantity = fromExpiration && expirationRequest?.afterAdd && input.pendingDelta === undefined
          ? Math.max(requestedQuantity, pending?.delta ?? pending?.count ?? 0) : requestedQuantity;
        const stock = initialStock(pending, input.location || 'Pantry', startingQuantity, input.pendingDelta);
        const created = {
          id: randomUUID(), barcode,
          name: input.name.trim(), brand: (input.brand || '').trim(),
          category: input.category || 'Other', unit: input.unit || 'item', ...stock,
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
          ...(fromExpiration && expirationDate && { expirationDate }),
        };
        state.products.unshift(created);
        for (const [location, delta] of Object.entries(created.stockByLocation)) {
          if (delta > 0) state.events.unshift({ id: randomUUID(), productId: created.id, barcode, productName: created.name, delta, location, source: 'setup', at: created.createdAt });
        }
        if (pending) state.pendingScans = state.pendingScans.filter(scan => scan.barcode !== barcode);
        return created;
      });
      if (product?.error) return json(res, input.productId ? 404 : 400, product);
      return product ? json(res, 201, { product }) : json(res, 409, { error: 'This expiration prompt has already been handled.' });
    }

    if (url.pathname === '/api/scans' && req.method === 'POST') {
      const input = await body(req);
      if (input.action === 'clear_pending_scans') {
        const deleted = await updateState(state => {
          const count = state.pendingScans.length;
          state.pendingScans = [];
          return count;
        });
        return json(res, 200, { status: 'pending_scans_cleared', deleted });
      }
      if (input.action === 'delete_all_inventory') {
        if (!localAdmin(req)) return json(res, 403, { error: 'Open the app on this Mac to manage inventory.' });
        if (input.confirmation !== deleteAllConfirmation) return json(res, 400, { error: `Type ${deleteAllConfirmation} to confirm.` });
        const auditId = await updateState(state => {
          const nextAuditId = randomUUID();
          Object.assign(state, emptyState(), { auditId: nextAuditId });
          return nextAuditId;
        });
        return json(res, 200, { status: 'inventory_deleted', mode: 'add', auditId });
      }
      if (input.action === 'stop_audit') {
        const stopped = await updateState(state => {
          if (input.auditId !== state.auditId) return null;
          state.auditId = randomUUID();
          state.auditMisses = [];
          state.auditScans = [];
          return { status: 'audit_stopped', mode: 'add', auditId: state.auditId, auditMisses: [], auditScans: [] };
        });
        return stopped ? json(res, 200, stopped) : json(res, 409, { error: 'This audit has already ended.' });
      }
      const barcode = normalizeCode(input.barcode);
      if (!barcode) return json(res, 400, { error: 'Barcode is required.' });
      if (barcode === testScanBarcode) return json(res, 200, testScanResult);
      if (input.action === 'save_expiration' || input.action === 'skip_expiration') {
        const saving = input.action === 'save_expiration';
        if (saving && !validExpirationDate(input.expirationDate)) return json(res, 400, { error: 'Enter a valid expiration date.' });
        const resolved = await updateState(state => {
          const request = state.expirationRequests.find(item => item.barcode === barcode && item.id === input.requestId);
          if (!request) return false;
          if (saving) {
            const product = state.products.find(item => item.barcode === barcode);
            if (!product) return false;
            product.expirationDate = input.expirationDate;
          }
          state.expirationRequests = state.expirationRequests.filter(item => item.id !== request.id);
          return true;
        });
        return resolved ? json(res, 200, { status: saving ? 'expiration_saved' : 'expiration_skipped' })
          : json(res, 409, { error: 'The scan was already handled or the product is unavailable. Scan it again if needed.' });
      }
      if (input.action === 'expiration') {
        const request = await updateState(state => {
          const product = state.products.find(item => item.barcode === barcode);
          return queueExpiration(state, barcode, product);
        });
        return json(res, 200, { status: 'expiration_requested', request });
      }
      if (input.action === 'audit') {
        const result = await updateState(state => {
          if (input.auditId != null && input.auditId !== state.auditId) return null;
          const product = state.products.find(item => item.barcode === barcode);
          const at = new Date().toISOString();
          const checked = auditScanResult(randomUUID(), at, barcode, product);
          state.auditScans = [checked.auditScan, ...state.auditScans].slice(0, auditFeedLimit);
          if (!product) {
            const previous = state.auditMisses.find(item => item.barcode === barcode);
            const miss = { barcode, count: (previous?.count || 0) + 1, lastSeenAt: at };
            state.auditMisses = [miss, ...state.auditMisses.filter(item => item.barcode !== barcode)];
          }
          return checked;
        });
        return result ? json(res, 200, result) : json(res, 409, { error: 'This audit has already ended.' });
      }
      const removing = input.action === 'remove';
      const location = removing ? undefined : scanLocation(input.location);
      if (!removing && input.location != null && !location) return json(res, 400, { error: 'Choose Fridge, Freezer, or Cabinets.' });
      const amount = Math.max(1, Number(input.quantity || 1));
      if (!Number.isFinite(amount)) return json(res, 400, { error: 'Enter a valid scan quantity.' });
      const result = await updateState(state => {
        const product = state.products.find(item => item.barcode === barcode);
        if (!product) {
          let pending = state.pendingScans.find(scan => scan.barcode === barcode);
          if (removing) {
            if (!pending) return { status: 'nothing_to_remove' };
            const next = pendingChange(pending, -1);
            const remaining = next.delta;
            if (remaining === 0) {
              state.pendingScans = state.pendingScans.filter(scan => scan.id !== pending.id);
              state.expirationRequests = state.expirationRequests.filter(request => request.barcode !== barcode || !request.afterAdd);
            } else {
              Object.assign(pending, next, { lastSeenAt: new Date().toISOString() });
            }
            return { status: 'pending_removed', remaining };
          }
          if (!pending) {
            pending = { id: randomUUID(), barcode, count: 0, delta: 0, firstSeenAt: new Date().toISOString(), lastSeenAt: new Date().toISOString() };
            state.pendingScans.unshift(pending);
          }
          Object.assign(pending, pendingChange(pending, 1, location), { lastSeenAt: new Date().toISOString() });
          return { status: 'needs_product', pending };
        }
        const saved = applyStock(state, product, removing ? -amount : amount, input.source || 'scanner', location);
        return saved;
      });
      return json(res, 200, result);
    }

    if (url.pathname === '/api/stock' && req.method === 'POST') {
      const input = await body(req);
      const requested = Math.trunc(Number(input.delta));
      if (!Number.isFinite(requested)) return json(res, 400, { error: 'Enter a valid quantity.' });
      const result = await updateState(state => {
        const product = state.products.find(item => item.id === input.productId);
        if (!product) return null;
        const { product: saved, event } = applyStock(state, product, requested, 'app', locationName(input.location));
        return { product: saved, event };
      });
      if (!result) return json(res, 404, { error: 'Product not found.' });
      return json(res, 200, result);
    }

    if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'Not found.' });
    if (existsSync(join(distDir, 'index.html'))) {
      const requested = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\]|\.\.(?:[/\\]|$))+/, '');
      const candidate = join(distDir, requested || 'index.html');
      const filePath = existsSync(candidate) ? candidate : join(distDir, 'index.html');
      const content = await readFile(filePath);
      res.writeHead(200, { 'content-type': mime[extname(filePath)] || 'application/octet-stream' });
      return res.end(content);
    }
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Food Inventory API is running. Start the Vite app with npm run dev.');
  } catch (error) {
    json(res, 400, { error: error.message || 'Request failed.' });
  }
});
server.listen(port, host, () => console.log(`Inventory server listening on http://${host}:${port}`));
