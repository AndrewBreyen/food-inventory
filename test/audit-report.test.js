import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditFeedLimit, auditScanLifetimeMs, legacyAuditId } from '../src/scan-commands.js';
import { emptyAudit, mergeAuditReport } from '../src/app/audit-report.js';

const now = Date.parse('2026-06-01T12:00:00.000Z');
const ago = ms => new Date(now - ms).toISOString();
const report = (auditId, scans, misses = []) => ({ auditId, auditScans: scans, auditMisses: misses });

test('the empty report uses the legacy audit id', () => {
  assert.deepEqual(emptyAudit, { auditId: legacyAuditId, auditScans: [], auditMisses: [] });
});

test('new scans go in front and a seen scan is not added twice', () => {
  const current = report('a1', [{ id: 's1', at: ago(2000) }]);
  const merged = mergeAuditReport(current, { auditScans: [{ id: 's1', at: ago(2000) }, { id: 's2', at: ago(1000) }] }, 'a1', now);
  assert.deepEqual(merged.auditScans.map(scan => scan.id), ['s2', 's1']);
  assert.deepEqual(merged.auditMisses, []);
});

test('scans older than the feed window are dropped', () => {
  const current = report('a1', [{ id: 'old', at: ago(auditScanLifetimeMs + 60_000) }]);
  const merged = mergeAuditReport(current, { auditScans: [{ id: 'new', at: ago(1000) }] }, 'a1', now);
  assert.deepEqual(merged.auditScans.map(scan => scan.id), ['new']);
});

test('the list stops at the feed limit', () => {
  const scans = Array.from({ length: auditFeedLimit + 5 }, (item, index) => ({ id: `s${index}`, at: ago(index * 1000) }));
  const merged = mergeAuditReport(emptyAudit, { auditScans: scans }, legacyAuditId, now);
  assert.equal(merged.auditScans.length, auditFeedLimit);
  assert.equal(merged.auditScans[0].id, 's0');
});

test('a new audit id starts a fresh report and keeps the new misses', () => {
  const current = report('a1', [{ id: 's1', at: ago(1000) }], [{ barcode: '0001', count: 1 }]);
  const merged = mergeAuditReport(current, { auditId: 'a2', auditScans: [{ id: 's9', at: ago(500) }], auditMisses: [] }, 'a2', now);
  assert.equal(merged.auditId, 'a2');
  assert.deepEqual(merged.auditScans.map(scan => scan.id), ['s9']);
  assert.deepEqual(merged.auditMisses, []);
});

test('a snapshot without scans keeps the report still, and an unchanged report keeps its identity', () => {
  const current = report('a1', [{ id: 's1', at: ago(1000) }], [{ barcode: '0001', count: 1 }]);
  const withMisses = mergeAuditReport(current, { auditMisses: [{ barcode: '0002', count: 1 }] }, 'a1', now);
  assert.equal(withMisses.auditScans, current.auditScans);
  assert.deepEqual(withMisses.auditMisses, [{ barcode: '0002', count: 1 }]);

  const same = mergeAuditReport(current, {}, 'a1', now);
  assert.equal(same, current);
});
