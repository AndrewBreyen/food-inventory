import { createHash, randomUUID } from 'node:crypto';
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { auditFeedLimit, auditScanLifetimeMs, auditScanResult, legacyAuditId } from '../../src/scan-commands.js';
import { db, getItem, home, json, rows, tables } from './shared.mjs';
import { canRetryTransaction, commitScan } from './transactions.mjs';

export const auditMissPrefix = auditId => auditId === legacyAuditId ? 'AUDIT#' : `AUDITMISS#${auditId}#`;
export const auditFeedPrefix = auditId => auditId === legacyAuditId ? 'AUDITSCAN#' : `AUDITFEED#${auditId}#`;

export async function auditMisses(auditId) {
  const misses = await rows(auditMissPrefix(auditId));
  return misses.map(({ barcode, count, lastSeenAt }) => ({ barcode, count, lastSeenAt }))
    .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
}

export async function recentAuditScans(auditId) {
  const { Items = [] } = await db.send(new QueryCommand({
    TableName: tables.scans,
    KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
    ExpressionAttributeValues: { ':pk': home, ':prefix': auditFeedPrefix(auditId) },
    ScanIndexForward: false,
    Limit: auditFeedLimit,
  }));
  const now = Math.floor(Date.now() / 1000);
  return Items.filter(item => item.expiresAt > now).map(({ pk, sk, expiresAt, ...scan }) => scan);
}

// One barcode check. It writes the result, the miss counter and the feed entry together.
export async function auditScan(write, productKey, product, barcode, now, receipt, auditId) {
  const id = randomUUID();
  const expiresAt = Math.floor((Date.parse(now) + auditScanLifetimeMs) / 1000);
  const absent = { ConditionCheck: { TableName: tables.products, Key: productKey, ConditionExpression: 'attribute_not_exists(pk)' } };
  const missKey = auditId === legacyAuditId ? barcode : createHash('sha256').update(barcode).digest('hex');
  const reportMiss = { Update: {
    TableName: tables.scans, Key: { pk: home, sk: auditMissPrefix(auditId) + missKey },
    UpdateExpression: 'SET barcode = :barcode, lastSeenAt = :now ADD #count :one',
    ExpressionAttributeNames: { '#count': 'count' },
    ExpressionAttributeValues: { ':barcode': barcode, ':now': now, ':one': 1 },
  } };

  for (let attempt = 0; attempt < 5; attempt++) {
    const result = auditScanResult(id, now, barcode, product);
    const entry = { Put: { TableName: tables.scans, Item: { pk: home, sk: `${auditFeedPrefix(auditId)}${now}#${id}`, expiresAt, ...result.auditScan } } };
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
