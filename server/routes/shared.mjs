import { createHash, timingSafeEqual } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { inventoryReset, isInventoryAdmin as dynamoAdminCheck } from '../inventory-reset.mjs';
import { dynamoStore } from '../store/dynamo-store.mjs';
import { scanLocation } from '../../src/locations.js';
import { legacyAuditId, scanModes } from '../../src/scan-commands.js';

export const scannerPath = '/api/integrations/home-assistant/scans';
export const allowedOrigins = [
  'https://andrewbreyen.github.io',
  'capacitor://localhost',
  'https://localhost',
  'http://localhost',
];
export function requestOrigin(event) {
  const origin = event.headers?.origin || event.headers?.Origin;
  return allowedOrigins.includes(origin) ? origin : null;
}
export const home = 'HOME#primary';
export const scannerModeKey = { pk: home, sk: 'SETTINGS#SCANNER' };

export const tables = {
  products: process.env.PRODUCTS_TABLE_NAME,
  events: process.env.EVENTS_TABLE_NAME,
  scans: process.env.SCANS_TABLE_NAME,
  settings: process.env.SETTINGS_TABLE_NAME,
};

export const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
const dynamoReset = inventoryReset(db, tables, home, scannerModeKey);

// A process uses one backend. Lambda keeps DynamoDB and the DynamoDB reset;
// the local server swaps in the JSON file driver before it starts to serve.
let backend = dynamoStore(db, tables, home);
let resetBackend = dynamoReset;
let adminCheck = dynamoAdminCheck;
export function setStore(next) { backend = next; }
export function setReset(next) { resetBackend = next; }
export function setAdminCheck(next) { adminCheck = next; }
export const reset = {
  read: (...args) => resetBackend.read(...args),
  beforeWrite: (...args) => resetBackend.beforeWrite(...args),
  advance: (...args) => resetBackend.advance(...args),
};
export const isInventoryAdmin = event => adminCheck(event);
export const store = {
  readOne: (...args) => backend.readOne(...args),
  readMany: (...args) => backend.readMany(...args),
  recentEvents: (...args) => backend.recentEvents(...args),
  write: (...args) => backend.write(...args),
  update: (...args) => backend.update(...args),
};

// The transaction executor the routes write with. When a reset exists, every
// batch carries one check on the reset record, so a write that started before
// the reset cannot land after it. Put the check last so a scan receipt keeps
// the first position for duplicate detection.
export function storeWriter(resetState) {
  const fence = { type: 'check', sk: 'SETTINGS#RESET', if: resetState ? { id: resetState.id, active: false } : { exists: false } };
  return operations => store.write([...operations, fence]);
}

export const json = (statusCode, value) => ({ statusCode, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(value) });
export const clean = value => String(value || '').replace(/\s/g, '');

// Reads go through the storage layer. Both drivers answer the same calls.
export const getItem = (key, options) => store.readOne(key, options);
export const rows = (prefix, consistentRead = true) => store.readMany(prefix, { consistentRead });
export const recentEvents = (limit, since, options) => store.recentEvents(limit, since, options);

const expiredPrompt = prompt => prompt?.expiresAt !== undefined && prompt.expiresAt <= Math.floor(Date.now() / 1000);
export const livePrompt = prompt => (prompt && !expiredPrompt(prompt) ? prompt : null);
export async function expirationRows() {
  return (await rows('EXPIRATION#')).filter(prompt => !expiredPrompt(prompt));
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
