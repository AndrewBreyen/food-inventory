import { createHash, randomUUID } from 'node:crypto';
import { auditFeedLimit, auditScanLifetimeMs, auditScanResult, legacyAuditId } from '../../src/scan-commands.js';
import { getItem, json, rows, store } from './shared.mjs';
import { canRetryTransaction, commitScan } from './transactions.mjs';

export const auditMissPrefix = auditId => auditId === legacyAuditId ? 'AUDIT#' : `AUDITMISS#${auditId}#`;
export const auditFeedPrefix = auditId => auditId === legacyAuditId ? 'AUDITSCAN#' : `AUDITFEED#${auditId}#`;

export async function auditMisses(auditId) {
  const misses = await rows(auditMissPrefix(auditId));
  return misses.map(({ barcode, count, lastSeenAt }) => ({ barcode, count, lastSeenAt }))
    .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
}

export async function recentAuditScans(auditId) {
  const items = await store.readMany(auditFeedPrefix(auditId));
  const now = Math.floor(Date.now() / 1000);
  return items
    .filter(item => item.expiresAt === undefined || item.expiresAt > now)
    .sort((a, b) => b.sk.localeCompare(a.sk))
    .slice(0, auditFeedLimit)
    .map(({ pk, sk, expiresAt, auditId, ...scan }) => scan);
}

// One barcode check. It writes the result, the miss counter and the feed entry together.
export async function auditScan(write, productKey, product, barcode, now, receipt, auditId) {
  const id = randomUUID();
  const expiresAt = Math.floor((Date.parse(now) + auditScanLifetimeMs) / 1000);
  const absent = { type: 'check', sk: productKey.sk, if: { exists: false } };
  const missKey = auditId === legacyAuditId ? barcode : createHash('sha256').update(barcode).digest('hex');
  const reportMiss = {
    type: 'update',
    sk: auditMissPrefix(auditId) + missKey,
    set: { barcode, lastSeenAt: now },
    add: { count: 1 },
  };

  for (let attempt = 0; attempt < 5; attempt++) {
    const result = auditScanResult(id, now, barcode, product);
    const entry = { type: 'put', sk: `${auditFeedPrefix(auditId)}${now}#${id}`, item: { expiresAt, ...result.auditScan } };
    try {
      if (product) return await commitScan(write, receipt, result, entry);
      return await commitScan(write, receipt, result, absent, reportMiss, entry);
    } catch (error) {
      if (!canRetryTransaction(error)) throw error;
      product = await getItem(productKey);
    }
  }
  return json(409, { error: 'Inventory changed while checking this barcode. Scan it again.' });
}
