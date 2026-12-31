import { locationName, scanLocation } from '../../src/locations.js';
import { scanModes, testScanBarcode, testScanResult } from '../../src/scan-commands.js';
import { formatList } from '../../src/spaces.js';
import { limits, parseQuantity, parseScanInput } from '../validation.mjs';
import { auditScan } from './audit.mjs';
import { applyPendingScan } from './pending.mjs';
import { applyStock } from './stock.mjs';
import { scannerModeLabel, setScannerMode, stopAudit } from './scanner.mjs';
import { queueExpirationRequest, resolveExpirationRequest } from './writes.mjs';
import { confirmWaste, wastePrompt } from './waste.mjs';
import { unknownWasteReason } from '../../src/waste.js';
import { currentScannerMode, currentSpace, getItem, home, json, rows } from './shared.mjs';
import { commitScan, scanReceipt } from './transactions.mjs';
import { isLabelCode, normalizeLabelCode } from '../../src/labels.js';
import { resolveLabelScan } from './labels.mjs';

// POST /api/scans and the Home Assistant scanner route.
export async function scansRoute({ input, scannerRequest, write }) {
  const space = currentSpace();
  const allowedModes = space.features.waste ? scanModes : scanModes.filter(mode => mode !== 'waste');
  const modeNames = space.features.waste ? 'Add, Remove, Audit, or Waste' : 'Add, Remove, or Audit';
  const locationsText = formatList(space.locations);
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
    if (!space.features.expiration) return json(400, { error: `Expiration dates are not available in ${space.name}.` });
    return await resolveExpirationRequest(write, input);
  }
  if (!scannerRequest && input.action === 'stop_audit') return await stopAudit(input.auditId);
  if (!scannerRequest && input.action === 'confirm_waste') {
    if (!space.features.waste) return json(400, { error: `Waste is not available in ${space.name}.` });
    return await confirmWaste(input, write);
  }
  if (!scannerRequest && input.action === 'set_scanner_mode') {
    const { mode } = input;
    const location = scanLocation(input.location, space);
    if (!allowedModes.includes(mode)) return json(400, { error: `Choose ${modeNames}.` });
    if (input.location != null && (!location || mode !== 'add')) {
      return json(400, { error: `Choose ${locationsText} for Add mode.` });
    }
    return await setScannerMode(write, { mode, location });
  }
  const parsed = parseScanInput(input, { scannerRequest });
  if (!parsed.ok) return json(400, { error: parsed.error });
  if (!scannerRequest && !space.features.expiration && input.askExpiration === true) {
    return json(400, { error: `Expiration dates are not available in ${space.name}.` });
  }
  let { barcode } = parsed.values;
  const { quantity: amount, location: requestedLocation } = parsed.values;
  const receipt = scannerRequest ? scanReceipt(input.eventId) : null;
  if (barcode === testScanBarcode) {
    return receipt ? await commitScan(write, receipt, testScanResult) : json(200, testScanResult);
  }
  const label = scannerModeLabel(barcode);
  if (label) {
    if (!allowedModes.includes(label.mode)) return json(400, { error: `Choose ${modeNames}.` });
    if (!scannerRequest) return json(400, { error: 'Scan a mode label with a scanner.' });
    return await setScannerMode(write, label, receipt);
  }
  // Printed label codes use their stored letter case, so a typed lowercase
  // code still matches a linked label or an item made from that label.
  if (isLabelCode(barcode)) barcode = normalizeLabelCode(barcode);
  const directKey = { pk: home, sk: `PRODUCT#${barcode}` };
  const [directProduct, settings] = await Promise.all([
    getItem(directKey), scannerRequest || input.action === 'audit' ? currentScannerMode() : null,
  ]);
  let productKey = directKey;
  let product = directProduct;
  // A label-shaped scan that is not a product is a printed label. A linked
  // label acts as its item. An unlinked label goes through the normal unknown
  // barcode flow, so it can be saved as a new item with the label as barcode.
  let itemBarcode = barcode;
  if (!product && isLabelCode(barcode)) {
    const labelScan = await resolveLabelScan(barcode);
    if (labelScan.status) {
      return receipt ? await commitScan(write, receipt, labelScan) : json(200, labelScan);
    }
    if (labelScan.product) {
      productKey = labelScan.productKey;
      product = labelScan.product;
      itemBarcode = product.barcode || labelScan.productId;
    }
  }
  const scanner = scannerRequest ? settings : { mode: input.action, location: scanLocation(requestedLocation, space) };
  const now = new Date().toISOString();
  const source = scannerRequest ? 'scanner' : input.source || 'scanner';
  if (scanner.mode === 'audit') {
    if (input.auditId != null && input.auditId !== settings.auditId) {
      return json(409, { error: 'This audit has already ended.' });
    }
    return await auditScan(write, productKey, product, barcode, now, receipt, settings.auditId);
  }
  if (scanner.mode === 'waste') {
    if (!space.features.waste) return json(400, { error: `Waste is not available in ${space.name}.` });
    if (!scannerRequest) {
      const prompt = product ? wastePrompt(product) : null;
      return json(200, prompt || { status: 'not_in_inventory', barcode });
    }
    if (!product || !wastePrompt(product)) return await commitScan(write, receipt, { status: 'not_in_inventory', barcode });
    return await applyStock(write, product, -1, source, now, receipt, { waste: { wasteReason: unknownWasteReason } });
  }
  const removing = scanner.mode === 'remove';
  const location = removing ? undefined : scanner.location;
  if (scannerRequest && !removing && !location) {
    return await commitScan(write, receipt, { status: 'needs_location', message: `Choose ${locationsText} before scanning items.` });
  }
  if (!scannerRequest && !removing && requestedLocation != null && !location) return json(400, { error: `Choose ${locationsText}.` });
  const change = removing ? -amount : amount;
  const askExpiration = space.features.expiration && scanner.mode === 'add' && input.askExpiration === true;
  const askDetails = input.askDetails !== false;
  const lookUp = scannerRequest || askDetails;
  const response = !product
    ? await applyPendingScan(write, productKey, barcode, change, source, now, receipt, location, askExpiration, lookUp)
    : await applyStock(write, product, change, source, now, receipt, { location, expiration: askExpiration });
  if (!askExpiration) return response;
  const body = JSON.parse(response.body);
  if (response.statusCode !== 200 || body.status === 'duplicate' || body.expirationRequest) return response;
  if (body.status === 'recorded' ? !(body.event?.delta > 0) : body.status !== 'needs_product') return response;
  if (body.status === 'needs_product' && !askDetails) return response;
  const named = body.product || (body.pending?.productDetails ? { name: body.pending.productDetails.name } : null);
  const addedQuantity = body.status === 'recorded'
    ? Number(body.event?.delta ?? body.product?.quantity ?? amount)
    : Number(body.pending?.delta ?? body.pending?.count ?? amount);
  const queued = await queueExpirationRequest(write, named, itemBarcode, now, null, true, {
    quantity: addedQuantity > 0 ? addedQuantity : amount, location,
  });
  const payload = JSON.parse(queued.body);
  return payload.request ? json(response.statusCode, { ...body, expirationRequest: payload.request }) : response;
}

// POST /api/stock: products are keyed by ID, so one GetItem replaces a full read.
export async function stockRoute(input, write) {
  const space = currentSpace();
  const productId = typeof input.productId === 'string' ? input.productId : '';
  if (!productId) return json(404, { error: 'Product not found.' });
  const delta = parseQuantity(input.delta, { min: -limits.quantity, max: limits.quantity });
  if (!delta.ok) return json(400, { error: delta.error });
  const item = await getItem({ pk: home, sk: `PRODUCT#${productId}` });
  if (!item || item.id !== productId) return json(404, { error: 'Product not found.' });
  return await applyStock(write, item, delta.value, 'app', new Date().toISOString(), null, { location: locationName(input.location, space) });
}
