import { legacyAuditId } from '../../src/scan-commands.js';
import { labelKey } from '../../src/labels.js';

// One record per item, keyed by a sort key that starts with the record type.
// Both drivers use these keys, so one set of routes can read either store.
const defaultPk = 'HOME#primary';

const auditFeedKey = (auditId, scan) =>
  auditId === legacyAuditId ? `AUDITSCAN#${scan.at}#${scan.id}` : `AUDITFEED#${auditId}#${scan.at}#${scan.id}`;
const auditMissKey = (auditId, miss) =>
  auditId === legacyAuditId ? `AUDIT#${miss.barcode}` : `AUDITMISS#${auditId}#${miss.barcode}`;

// Reads the audit a scan or miss belongs to from its key, so a stopped audit
// keeps its own entries instead of handing them to the next audit.
const auditIdOf = sk => {
  if (sk.startsWith('AUDITSCAN#') || sk.startsWith('AUDIT#')) return legacyAuditId;
  return sk.split('#')[1];
};

// Turns the local data file from the shape the app shows into keyed records.
export function stateToRecords(state, pk = defaultPk) {
  const records = new Map();
  const add = (sk, kind, item) => records.set(sk, { pk, sk, kind, ...item });
  // The routes find a product by its barcode, so that is the sort key.
  for (const product of state.products || []) add(`PRODUCT#${product.barcode || product.id}`, 'product', product);
  for (const event of state.events || []) add(`EVENT#${event.at}#${event.id}`, 'event', event);
  for (const pending of state.pendingScans || []) add(`PENDING#${pending.barcode}`, 'pending', pending);
  for (const label of state.labels || []) add(labelKey(label.labelCode), 'label', label);
  // Expired checks lived on DynamoDB's time to live, so drop them here.
  const nowSeconds = Math.floor(Date.now() / 1000);
  for (const scan of state.auditScans || []) {
    if (scan.expiresAt !== undefined && scan.expiresAt <= nowSeconds) continue;
    add(auditFeedKey(scan.auditId ?? state.auditId, scan), 'audit', scan);
  }
  for (const miss of state.auditMisses || []) add(auditMissKey(miss.auditId ?? state.auditId, miss), 'miss', miss);
  for (const request of state.expirationRequests || []) {
    if (request.expiresAt !== undefined && request.expiresAt <= nowSeconds) continue;
    add(`EXPIRATION#${request.id}`, 'expiration', request);
  }
  // The legacy audit was stored without an audit ID, and the routes test for that.
  // Keep the scanner mode even before the first audit, so it survives a restart.
  if (state.auditId !== undefined || state.scannerMode !== undefined || state.scannerLocation !== undefined) add('SETTINGS#SCANNER', 'settings', {
    mode: state.scannerMode,
    location: state.scannerLocation,
    auditId: state.auditId === legacyAuditId ? undefined : state.auditId,
  });
  // The daily recipe counter lives in its own settings record.
  if (state.recipeQuota) add('SETTINGS#RECIPES', 'settings', state.recipeQuota);
  if (state.recipePoints) add('SETTINGS#RECIPES#SPOONACULAR', 'settings', state.recipePoints);
  return records;
}

// Turns keyed records back into the local data file shape. A later step uses
// this to write the file from the same store calls the routes make.
export function recordsToState(records) {
  const state = { products: [], events: [], pendingScans: [], auditScans: [], auditMisses: [], expirationRequests: [], labels: [] };
  for (const [sk, item] of [...records].sort(([a], [b]) => a.localeCompare(b))) {
    const value = { ...item };
    delete value.pk;
    delete value.sk;
    delete value.kind;
    if (sk.startsWith('PRODUCT#')) state.products.push(value);
    else if (sk.startsWith('EVENT#')) state.events.push(value);
    else if (sk.startsWith('PENDING#')) state.pendingScans.push(value);
    else if (sk.startsWith('EXPIRATION#')) state.expirationRequests.push(value);
    else if (sk.startsWith('LABEL#')) state.labels.push(value);
    else if (sk.startsWith('AUDITSCAN#') || sk.startsWith('AUDITFEED#')) {
      value.auditId = auditIdOf(sk);
      state.auditScans.push(value);
    } else if (sk.startsWith('AUDIT#') || sk.startsWith('AUDITMISS#')) {
      value.auditId = auditIdOf(sk);
      state.auditMisses.push(value);
    }
    else if (sk === 'SETTINGS#RECIPES') {
      state.recipeQuota = value;
    }
    else if (sk === 'SETTINGS#RECIPES#SPOONACULAR') {
      state.recipePoints = value;
    }
    else if (sk.startsWith('SETTINGS#')) {
      state.auditId = value.auditId ?? legacyAuditId;
      if (value.mode !== undefined) state.scannerMode = value.mode;
      if (value.location !== undefined) state.scannerLocation = value.location;
    }
  }
  return state;
}
