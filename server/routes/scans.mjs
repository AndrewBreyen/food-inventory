import { locationName, scanLocation } from '../../src/locations.js';
import { scanModes, testScanBarcode, testScanResult } from '../../src/scan-commands.js';
import { auditScan } from './audit.mjs';
import { applyPendingScan } from './pending.mjs';
import { applyStock } from './stock.mjs';
import { scannerModeLabels, setScannerMode, stopAudit } from './scanner.mjs';
import { queueExpirationRequest, resolveExpirationRequest } from './writes.mjs';
import { clean, currentScannerMode, getItem, home, json, rows } from './shared.mjs';
import { commitScan, scanReceipt } from './transactions.mjs';

// POST /api/scans and the Home Assistant scanner route.
export async function scansRoute({ input, scannerRequest, write }) {
  if (!scannerRequest && input.action === 'clear_pending_scans') {
    const pending = await rows('PENDING#');
    let deleted = 0;
    for (const item of pending) {
      try {
        await write([{
          type: 'delete', sk: item.sk,
          if: item.revision ? { revision: item.revision } : { lastSeenAt: item.lastSeenAt },
        }]);
        deleted++;
      } catch (error) {
        if (error.name !== 'TransactionCanceledException' || error.CancellationReasons?.[0]?.Code !== 'ConditionalCheckFailed') throw error;
      }
    }
    return json(200, { status: 'pending_scans_cleared', deleted });
  }
  if (!scannerRequest && (input.action === 'save_expiration' || input.action === 'skip_expiration')) {
    return await resolveExpirationRequest(write, input);
  }
  if (!scannerRequest && input.action === 'stop_audit') return await stopAudit(input.auditId);
  if (!scannerRequest && input.action === 'set_scanner_mode') {
    const { mode } = input;
    const location = scanLocation(input.location);
    if (!scanModes.includes(mode)) return json(400, { error: 'Choose Add, Remove, Audit, or Expiration.' });
    if (input.location != null && (!location || mode !== 'add')) {
      return json(400, { error: 'Choose Fridge, Freezer, or Cabinets for Add mode.' });
    }
    return await setScannerMode(write, { mode, location });
  }
  if (scannerRequest && (typeof input.barcode !== 'string' || !/^[A-Z0-9]{26}$/.test(input.eventId || ''))) {
    return json(400, { error: 'A barcode string and Home Assistant event ID are required.' });
  }
  const barcode = scannerRequest ? input.barcode.trim() : clean(input.barcode);
  if (!barcode) return json(400, { error: 'Barcode is required.' });
  if (scannerRequest && Buffer.byteLength(barcode) > 1000) return json(400, { error: 'Barcode is too long.' });
  const receipt = scannerRequest ? scanReceipt(input.eventId) : null;
  if (barcode === testScanBarcode) {
    return receipt ? await commitScan(write, receipt, testScanResult) : json(200, testScanResult);
  }
  const label = scannerModeLabels.get(barcode);
  if (label) {
    if (!scannerRequest) return json(400, { error: 'Scan a mode label with a scanner.' });
    return await setScannerMode(write, label, receipt);
  }
  const productKey = { pk: home, sk: `PRODUCT#${barcode}` };
  const [product, settings] = await Promise.all([
    getItem(productKey), scannerRequest || input.action === 'audit' ? currentScannerMode() : null,
  ]);
  const scanner = scannerRequest ? settings : { mode: input.action, location: scanLocation(input.location) };
  const now = new Date().toISOString();
  const source = scannerRequest ? 'scanner' : input.source || 'scanner';
  if (scanner.mode === 'expiration') {
    if (Buffer.byteLength(barcode) > 1000) return json(400, { error: 'Barcode is too long.' });
    return await queueExpirationRequest(write, product, barcode, now, receipt);
  }
  if (scanner.mode === 'audit') {
    if (input.auditId != null && input.auditId !== settings.auditId) {
      return json(409, { error: 'This audit has already ended.' });
    }
    return await auditScan(write, productKey, product, barcode, now, receipt, settings.auditId);
  }
  const removing = scanner.mode === 'remove';
  const location = removing ? undefined : scanner.location;
  if (scannerRequest && !removing && !location) {
    return await commitScan(write, receipt, { status: 'needs_location', message: 'Choose Fridge, Freezer, or Cabinets before scanning items.' });
  }
  if (!scannerRequest && !removing && input.location != null && !location) return json(400, { error: 'Choose Fridge, Freezer, or Cabinets.' });
  const amount = scannerRequest ? 1 : Math.max(1, Number(input.quantity || 1));
  if (!Number.isFinite(amount)) return json(400, { error: 'Enter a valid scan quantity.' });
  const change = removing ? -amount : amount;
  const askExpiration = scanner.mode === 'add' && input.askExpiration === true;
  const response = !product
    ? await applyPendingScan(write, productKey, barcode, change, source, now, receipt, location)
    : await applyStock(write, product, change, source, now, receipt, location);
  if (!askExpiration) return response;
  const body = JSON.parse(response.body);
  if (response.statusCode !== 200 || body.status === 'duplicate') return response;
  if (body.status === 'recorded' ? !(body.event?.delta > 0) : body.status !== 'needs_product') return response;
  const named = body.product || (body.pending?.productDetails ? { name: body.pending.productDetails.name } : null);
  const queued = await queueExpirationRequest(write, named, barcode, now, null, true, { quantity: amount, location });
  const payload = JSON.parse(queued.body);
  return payload.request ? json(response.statusCode, { ...body, expirationRequest: payload.request }) : response;
}

// POST /api/stock: products are keyed by ID, so one GetItem replaces a full read.
export async function stockRoute(input, write) {
  const productId = typeof input.productId === 'string' ? input.productId : '';
  const item = productId ? await getItem({ pk: home, sk: `PRODUCT#${productId}` }) : null;
  if (!item || item.id !== productId) return json(404, { error: 'Product not found.' });
  const delta = Math.trunc(Number(input.delta));
  if (!Number.isFinite(delta)) return json(400, { error: 'Enter a valid quantity.' });
  return await applyStock(write, item, delta, 'app', new Date().toISOString(), null, locationName(input.location));
}
