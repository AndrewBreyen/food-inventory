import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, timingSafeEqual } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { inventoryReset, isInventoryAdmin as dynamoAdminCheck } from '../inventory-reset.mjs';
import { dynamoStore } from '../store/dynamo-store.mjs';
import { resolveTable } from '../store/table-names.mjs';
import { scanLocation } from '../../src/locations.js';
import { defaultSpaceId, resolveSpace, spaces } from '../../src/spaces.js';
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

export const tableName = resolveTable();
export const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });

// Each space has its own storage and reset objects, all inside the one table.
// The request context picks the objects, so concurrent Lambda calls stay apart.
const dynamoContexts = new Map();
const overrides = new Map();

function dynamoContext(spaceId) {
  if (!dynamoContexts.has(spaceId)) {
    const space = resolveSpace(spaceId) || spaces.food;
    dynamoContexts.set(spaceId, {
      space,
      store: dynamoStore(db, tableName, space.pk),
      reset: inventoryReset(db, tableName, space.pk, { pk: space.pk, sk: 'SETTINGS#SCANNER' }, space),
    });
  }
  return dynamoContexts.get(spaceId);
}

function contextFor(spaceId) {
  return overrides.get(spaceId) || dynamoContext(spaceId);
}

const requestContext = new AsyncLocalStorage();
let adminCheck = dynamoAdminCheck;

// The local server swaps its file-backed stores in for each space.
export function setStore(next, spaceId = defaultSpaceId) {
  overrides.set(spaceId, { ...contextFor(spaceId), store: next });
}
export function setReset(next, spaceId = defaultSpaceId) {
  overrides.set(spaceId, { ...contextFor(spaceId), reset: next });
}
export function setAdminCheck(next) { adminCheck = next; }

export function runWithSpace(spaceId, fn) {
  return requestContext.run(contextFor(resolveSpace(spaceId) ? spaceId : defaultSpaceId), fn);
}
export function currentContext() {
  return requestContext.getStore() || contextFor(defaultSpaceId);
}
export function currentSpace() {
  return currentContext().space;
}

export const reset = {
  read: (...args) => currentContext().reset.read(...args),
  beforeWrite: (...args) => currentContext().reset.beforeWrite(...args),
  advance: (...args) => currentContext().reset.advance(...args),
};
export const isInventoryAdmin = event => adminCheck(event);
export const store = {
  readOne: (...args) => currentContext().store.readOne(...args),
  readMany: (...args) => currentContext().store.readMany(...args),
  recentEvents: (...args) => currentContext().store.recentEvents(...args),
  write: (...args) => currentContext().store.write(...args),
  update: (...args) => currentContext().store.update(...args),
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
export const labelRow = item => { const { pk, sk, kind, ...label } = item; return label; };

export async function currentScannerMode(consistentRead = true) {
  const space = currentSpace();
  const setting = await getItem(scannerModeKey, consistentRead);
  const mode = scanModes.includes(setting?.mode) && (space.features.waste || setting?.mode !== 'waste')
    ? setting.mode : 'add';
  return {
    mode,
    location: scanLocation(setting?.location, space),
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
