import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recordsToState, stateToRecords } from '../server/store/records.mjs';

const legacyAuditId = 'legacy';
const newAuditId = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const product = { id: '0001', barcode: '0001', name: 'Milk', quantity: 2, stockByLocation: { Fridge: 2 } };
const event = { id: 'e1', at: '2026-06-01T10:00:00.000Z', barcode: '0001', delta: 1, location: 'Fridge' };
const scan = { id: 's1', at: '2026-06-01T10:00:00.000Z', barcode: '0001', matched: true };
const miss = { barcode: '0002', count: 1, lastSeenAt: '2026-06-01T10:00:00.000Z' };
const request = { id: 'r1', barcode: '0001', requestedAt: '2026-06-01T10:00:00.000Z' };

const state = auditId => ({
  products: [product], events: [event], pendingScans: [{ id: 'p1', barcode: '0003', count: 1 }],
  auditScans: [scan], auditMisses: [miss], expirationRequests: [request], auditId,
});

test('every record gets a key, a home key, and a kind', () => {
  const records = stateToRecords(state(newAuditId));
  assert.deepEqual([...records.keys()].sort(), [
    `AUDITFEED#${newAuditId}#2026-06-01T10:00:00.000Z#s1`,
    `AUDITMISS#${newAuditId}#0002`,
    'EVENT#2026-06-01T10:00:00.000Z#e1',
    'EXPIRATION#r1',
    'PENDING#0003',
    'PRODUCT#0001',
    'SETTINGS#SCANNER',
  ]);
  assert.equal(records.get('PRODUCT#0001').pk, 'HOME#primary');
  assert.equal(records.get('PRODUCT#0001').kind, 'product');
  assert.equal(records.get('SETTINGS#SCANNER').auditId, newAuditId);
});

test('the legacy audit uses the short prefixes', () => {
  const records = stateToRecords(state(legacyAuditId));
  assert.ok(records.has('AUDITSCAN#2026-06-01T10:00:00.000Z#s1'));
  assert.ok(records.has('AUDIT#0002'));
});

test('records go back to the state shape', () => {
  const back = recordsToState(stateToRecords(state(legacyAuditId)));
  // A scan and a miss remember the audit they belong to.
  assert.deepEqual(back, {
    ...state(legacyAuditId),
    auditScans: [{ ...scan, auditId: legacyAuditId }],
    auditMisses: [{ ...miss, auditId: legacyAuditId }],
    labels: [],
  });
});

test('printed label links keep their keys in the local data file', () => {
  const label = { labelCode: '123e4567-e89b-42d3-a456-426614174000', productId: '0001', name: 'Milk' };
  const records = stateToRecords({ ...state(newAuditId), labels: [label] });
  assert.equal(records.get(`LABEL#${label.labelCode}`).kind, 'label');
  assert.deepEqual(recordsToState(records).labels, [label]);
});

test('a scan stays with the audit that recorded it', () => {
  const records = stateToRecords({ ...state(newAuditId), auditScans: [{ ...scan, auditId: newAuditId }] });
  assert.ok(records.has(`AUDITFEED#${newAuditId}#2026-06-01T10:00:00.000Z#s1`));
  assert.equal(recordsToState(records).auditScans[0].auditId, newAuditId);
});

test('expired audit scans are not loaded', () => {
  const records = stateToRecords({ ...state(newAuditId), auditScans: [{ ...scan, expiresAt: 1 }] });
  assert.equal([...records.keys()].some(key => key.startsWith('AUDITFEED#')), false);
});

test('expired expiration prompts are not loaded', () => {
  const records = stateToRecords({
    ...state(newAuditId),
    expirationRequests: [
      { ...request, id: 'old', expiresAt: 1 },
      { ...request, id: 'live', expiresAt: Math.floor(Date.now() / 1000) + 3600 },
    ],
  });
  assert.equal(records.has('EXPIRATION#old'), false);
  assert.equal(records.has('EXPIRATION#live'), true);
});

test('records without a kind still go back to the right list', () => {
  const records = new Map([
    ['PRODUCT#0001', { pk: 'HOME#primary', sk: 'PRODUCT#0001', ...product }],
    ['EVENT#2026-06-01T10:00:00.000Z#e1', { pk: 'HOME#primary', sk: 'EVENT#2026-06-01T10:00:00.000Z#e1', ...event }],
    ['AUDIT#0002', { pk: 'HOME#primary', sk: 'AUDIT#0002', ...miss }],
  ]);
  const back = recordsToState(records);
  assert.deepEqual(back.products, [product]);
  assert.deepEqual(back.events, [event]);
  assert.deepEqual(back.auditMisses, [{ ...miss, auditId: legacyAuditId }]);
  assert.deepEqual(back.pendingScans, []);
});

test('scanner settings load before the first audit', () => {
  const records = stateToRecords({ scannerMode: 'remove', scannerLocation: 'Freezer' });
  assert.equal(records.get('SETTINGS#SCANNER').mode, 'remove');
  assert.equal(records.get('SETTINGS#SCANNER').location, 'Freezer');
  assert.equal(recordsToState(records).scannerMode, 'remove');
  assert.equal(recordsToState(records).auditId, legacyAuditId);
});

test('an empty state makes no records', () => {
  assert.equal(stateToRecords({}).size, 0);
  assert.deepEqual(recordsToState(new Map()).products, []);
});
