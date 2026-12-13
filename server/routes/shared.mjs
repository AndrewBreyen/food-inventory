import { createHash, timingSafeEqual } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { inventoryReset } from '../inventory-reset.mjs';
import { scanLocation } from '../../src/locations.js';
import { legacyAuditId, scanModes } from '../../src/scan-commands.js';

export const scannerPath = '/api/integrations/home-assistant/scans';
export const home = 'HOME#primary';
export const scannerModeKey = { pk: home, sk: 'SETTINGS#SCANNER' };

export const tables = {
  products: process.env.PRODUCTS_TABLE_NAME,
  events: process.env.EVENTS_TABLE_NAME,
  scans: process.env.SCANS_TABLE_NAME,
  settings: process.env.SETTINGS_TABLE_NAME,
};

export const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
export const reset = inventoryReset(db, tables, home, scannerModeKey);

export const json = (statusCode, value) => ({ statusCode, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(value) });
export const clean = value => String(value || '').replace(/\s/g, '');

// One record lives in one table, so the SK prefix picks the table.
export function tableFor(skOrPrefix) {
  if (skOrPrefix.startsWith('PRODUCT#')) return tables.products;
  if (skOrPrefix.startsWith('EVENT#')) return tables.events;
  if (skOrPrefix.startsWith('SETTINGS#')) return tables.settings;
  return tables.scans;
}

export const getItem = async (key, consistentRead = true) =>
  (await db.send(new GetCommand({ TableName: tableFor(key.sk), Key: key, ConsistentRead: consistentRead }))).Item;

export async function rows(prefix, consistentRead = true) {
  const Items = [];
  let ExclusiveStartKey;
  do {
    const page = await db.send(new QueryCommand({
      TableName: tableFor(prefix),
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
      ExpressionAttributeValues: { ':pk': home, ':prefix': prefix },
      ConsistentRead: consistentRead,
      ExclusiveStartKey,
    }));
    Items.push(...(page.Items || []));
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return Items;
}

export async function recentEvents(limit, since) {
  const cursor = Date.parse(since);
  const start = Number.isFinite(cursor) ? new Date(Math.max(0, Math.min(cursor, Date.now()) - 20_000)).toISOString() : null;
  const { Items = [] } = await db.send(new QueryCommand({
    TableName: tables.events,
    KeyConditionExpression: start ? 'pk = :pk AND sk BETWEEN :start AND :end' : 'pk = :pk AND begins_with(sk, :prefix)',
    ExpressionAttributeValues: start ? { ':pk': home, ':start': `EVENT#${start}#`, ':end': 'EVENT$' } : { ':pk': home, ':prefix': 'EVENT#' },
    ConsistentRead: false,
    ScanIndexForward: false,
    Limit: limit,
  }));
  return Items;
}

export const productRow = item => { const { pk, sk, kind, revision, ...product } = item; return product; };
export const eventRow = item => { const { pk, sk, kind, ...event } = item; return event; };
export const pendingRow = item => { const { pk, sk, kind, revision, ...pending } = item; return pending; };

export async function currentScannerMode(consistentRead = true) {
  const setting = await getItem(scannerModeKey, consistentRead);
  const mode = setting?.mode;
  return {
    mode: scanModes.includes(mode) ? mode : 'add',
    location: scanLocation(setting?.location),
    auditId: setting?.auditId || legacyAuditId,
  };
}

export function authorizedScanner(event) {
  const digest = process.env.SCANNER_TOKEN_SHA256 || '';
  const authorization = event.headers?.authorization || '';
  if (!/^[a-f0-9]{64}$/.test(digest) || !/^Bearer [a-f0-9]{64}$/.test(authorization)) return false;
  const supplied = createHash('sha256').update(authorization.slice(7)).digest();
  return timingSafeEqual(supplied, Buffer.from(digest, 'hex'));
}
