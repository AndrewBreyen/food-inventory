import { expirationQueueOrder } from '../../src/expiration.js';
import { isInventoryAdmin, resetInProgress } from '../inventory-reset.mjs';
import { auditMisses, recentAuditScans } from './audit.mjs';
import { currentScannerMode, eventRow, json, pendingRow, productRow, recentEvents, reset, rows } from './shared.mjs';

// GET /api/state: one route with a few read shapes, picked by query string.
export async function stateRoute(event) {
  const query = event.queryStringParameters || {};
  if (query.inventoryAdmin === '1') {
    if (!isInventoryAdmin(event)) return json(200, {});
    const state = await reset.read();
    return json(200, { inventoryReset: { id: state?.id ?? null, active: resetInProgress(state) } });
  }
  if (query.expirationQueue === '1') {
    const requests = await rows('EXPIRATION#', false);
    return json(200, { expirationRequests: requests.map(pendingRow).sort(expirationQueueOrder) });
  }
  if (query.auditFeed === '1') {
    const { auditId } = await currentScannerMode(false);
    return json(200, { auditId, auditScans: await recentAuditScans(auditId) });
  }
  if (query.scannerEvents === '1') {
    // Overlap polls because a scan's timestamp is assigned before its write reaches DynamoDB.
    const nextSince = new Date().toISOString();
    const events = await recentEvents(50, query.since);
    return json(200, { events: events.map(eventRow).filter(item => item.source === 'scanner'), nextSince });
  }
  if (query.scanner === '1') {
    const scanner = await currentScannerMode(false);
    if (scanner.mode === 'audit' || query.audit === '1') {
      return json(200, { ...scanner, auditMisses: await auditMisses(scanner.auditId) });
    }
    return json(200, scanner);
  }
  // Read both settings records together, then load the inventory and audit report in one wave.
  const [resetState, scanner] = await Promise.all([reset.read(), currentScannerMode(false)]);
  const resetActive = resetInProgress(resetState);
  const admin = isInventoryAdmin(event) ? { inventoryReset: { id: resetState?.id ?? null, active: resetActive } } : {};
  if (resetActive) {
    return json(200, { products: [], pendingScans: [], events: [], inventoryResetInProgress: true, ...admin });
  }
  const [products, events, pendingScans, auditMissList] = await Promise.all([
    rows('PRODUCT#'), query.recentActivity === '1' ? recentEvents(5) : rows('EVENT#', false),
    rows('PENDING#'), auditMisses(scanner.auditId),
  ]);
  return json(200, {
    products: products.map(productRow).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    events: events.map(eventRow).sort((a, b) => b.at.localeCompare(a.at)),
    pendingScans: pendingScans.map(pendingRow).sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt)),
    auditId: scanner.auditId, auditMisses: auditMissList,
    scannerMode: scanner.mode, scannerLocation: scanner.location,
    ...admin,
  });
}
