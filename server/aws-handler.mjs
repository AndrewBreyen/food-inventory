import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import foodFacts from './open-food-facts.cjs';
import { initialStock, locationName, pendingChange, scanLocation, scanLocations, stockChange } from '../src/locations.js';
import { auditFeedLimit, auditScanLifetimeMs, auditScanResult, legacyAuditId, scanModes, testScanBarcode, testScanResult } from '../src/scan-commands.js';
import { expirationQueueOrder, makeExpirationRequest, validExpirationDate } from '../src/expiration.js';
import { inventoryReset, isInventoryAdmin, resetInProgress } from './inventory-reset.mjs';

const { canLookUpBarcode, lookUpBarcode } = foodFacts;

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
const tables = {
  products: process.env.PRODUCTS_TABLE_NAME,
  events: process.env.EVENTS_TABLE_NAME,
  scans: process.env.SCANS_TABLE_NAME,
  settings: process.env.SETTINGS_TABLE_NAME,
};
const tableForKey = key => key.sk.startsWith('PRODUCT#') ? tables.products
  : key.sk.startsWith('EVENT#') ? tables.events
    : key.sk.startsWith('SETTINGS#') ? tables.settings : tables.scans;
const tableForPrefix = prefix => prefix === 'PRODUCT#' ? tables.products
  : prefix === 'EVENT#' ? tables.events
    : prefix.startsWith('SETTINGS#') ? tables.settings : tables.scans;
const home = 'HOME#primary';
const json = (statusCode, value) => ({ statusCode, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(value) });
const clean = value => String(value || '').replace(/\s/g, '');
const scannerPath = '/api/integrations/home-assistant/scans';
const scannerModeKey = { pk: home, sk: 'SETTINGS#SCANNER' };
const reset = inventoryReset(db, tables, home, scannerModeKey);
const scannerModeLabels = new Map([
  ['PANTRY-MODE-ADD', { mode: 'add' }],
  ['PANTRY-MODE-REMOVE', { mode: 'remove' }],
  ['PANTRY-MODE-AUDIT', { mode: 'audit' }],
  ['PANTRY-MODE-EXPIRATION', { mode: 'expiration' }],
  ...scanLocations.map(location => [`PANTRY-MODE-${location.toUpperCase()}`, { mode: 'add', location }]),
]);

async function serveWebsite(path) {
  if (path === '/runtime-config.json') {
    const { WEB_USER_POOL_ID: userPoolId, WEB_USER_POOL_CLIENT_ID: userPoolClientId } = process.env;
    if (userPoolId && userPoolClientId) return json(200, { userPoolId, userPoolClientId });
  }
  const file = ['/', '/dashboard', '/scan', '/items'].includes(path) ? 'index.html' : path.slice(1);
  const contentTypes = {
    html: 'text/html; charset=utf-8',
    json: 'application/json',
    js: 'text/javascript; charset=utf-8',
    css: 'text/css; charset=utf-8',
    svg: 'image/svg+xml',
  };
  const contentType = contentTypes[file.split('.').at(-1)];
  try {
    const body = await readFile(join(__dirname, 'site', file), 'utf8');
    return {
      statusCode: 200,
      headers: {
        'content-type': contentType,
        'cache-control': file.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-store',
        'x-content-type-options': 'nosniff',
      },
      body,
    };
  } catch (error) {
    if (error.code === 'ENOENT') return json(404, { error: 'Not found.' });
    throw error;
  }
}

function authorizedScanner(event) {
  const digest = process.env.SCANNER_TOKEN_SHA256 || '';
  const authorization = event.headers?.authorization || '';
  if (!/^[a-f0-9]{64}$/.test(digest) || !/^Bearer [a-f0-9]{64}$/.test(authorization)) return false;
  const supplied = createHash('sha256').update(authorization.slice(7)).digest();
  return timingSafeEqual(supplied, Buffer.from(digest, 'hex'));
}

function scanReceipt(eventId) {
  return { Put: {
    TableName: tables.scans,
    Item: { pk: home, sk: `SCAN#${eventId}`, expiresAt: Math.floor(Date.now() / 1000) + 7 * 86400 },
    ConditionExpression: 'attribute_not_exists(pk)',
  } };
}

function isDuplicateScan(error, receipt) {
  return receipt && error.name === 'TransactionCanceledException'
    && error.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed';
}

async function rows(prefix, consistentRead = true) {
  const Items = [];
  let ExclusiveStartKey;
  do {
    const page = await db.send(new QueryCommand({ TableName: tableForPrefix(prefix), KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)', ExpressionAttributeValues: { ':pk': home, ':prefix': prefix }, ConsistentRead: consistentRead, ExclusiveStartKey }));
    Items.push(...(page.Items || []));
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return Items;
}

async function recentEvents(limit, since) {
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
const productRow = item => { const { pk, sk, kind, revision, ...product } = item; return product; };
const eventRow = item => { const { pk, sk, kind, ...event } = item; return event; };
const pendingRow = item => { const { pk, sk, kind, revision, ...pending } = item; return pending; };
const getItem = async (key, consistentRead = true) => (await db.send(new GetCommand({ TableName: tableForKey(key), Key: key, ConsistentRead: consistentRead }))).Item;

async function currentScannerMode(consistentRead = true) {
  const setting = await getItem(scannerModeKey, consistentRead);
  const mode = setting?.mode;
  return {
    mode: scanModes.includes(mode) ? mode : 'add',
    location: scanLocation(setting?.location),
    auditId: setting?.auditId || legacyAuditId,
  };
}

function canRetryTransaction(error) {
  return error.name === 'TransactionCanceledException' && error.CancellationReasons?.some(
    reason => reason.Code === 'ConditionalCheckFailed' || reason.Code === 'TransactionConflict',
  );
}

async function commitScan(write, receipt, result, ...operations) {
  if (receipt) operations.unshift(receipt);
  try {
    await write(operations);
  } catch (error) {
    if (isDuplicateScan(error, receipt)) return json(200, { status: 'duplicate' });
    throw error;
  }
  return json(200, typeof result === 'function' ? await result() : result);
}

function setScannerMode(write, { mode, location }, receipt) {
  const update = {
    TableName: tables.settings, Key: scannerModeKey,
    UpdateExpression: location ? 'SET #mode = :mode, #location = :location' : 'SET #mode = :mode',
    ExpressionAttributeNames: location ? { '#mode': 'mode', '#location': 'location' } : { '#mode': 'mode' },
    ExpressionAttributeValues: location ? { ':mode': mode, ':location': location } : { ':mode': mode },
  };
  return commitScan(write, receipt, async () => {
    const settings = location ? { mode, location } : await currentScannerMode();
    return { status: 'mode_changed', ...settings };
  }, { Update: update });
}

async function stopAudit(expectedAuditId) {
  if (typeof expectedAuditId !== 'string') return json(400, { error: 'The current audit ID is required.' });
  const auditId = randomUUID();
  const legacy = expectedAuditId === legacyAuditId;
  try {
    const { Attributes } = await db.send(new UpdateCommand({
      TableName: tables.settings, Key: scannerModeKey,
      UpdateExpression: 'SET #mode = :add, auditId = :next',
      ConditionExpression: `#mode = :audit AND ${legacy ? 'attribute_not_exists(auditId)' : 'auditId = :previous'}`,
      ExpressionAttributeNames: { '#mode': 'mode' },
      ExpressionAttributeValues: { ':add': 'add', ':audit': 'audit', ':next': auditId, ...(!legacy && { ':previous': expectedAuditId }) },
      ReturnValues: 'ALL_NEW',
    }));
    return json(200, { status: 'audit_stopped', mode: 'add', location: scanLocation(Attributes.location), auditId, auditMisses: [], auditScans: [] });
  } catch (error) {
    if (error.name === 'ConditionalCheckFailedException') {
      return json(409, { error: 'This audit has already ended or the scanner mode changed.' });
    }
    throw error;
  }
}

const expirationKey = barcode => ({ pk: home, sk: `EXPIRATION#${barcode}` });

function deleteExpirationRequest(barcode, requestId) {
  return { Delete: {
    TableName: tables.scans, Key: expirationKey(barcode),
    ConditionExpression: 'id = :id',
    ExpressionAttributeValues: { ':id': requestId },
  } };
}

function expirationPrompt(product, barcode, at, afterAdd = false) {
  const request = makeExpirationRequest(randomUUID(), barcode, product, at, afterAdd);
  return { Update: {
    TableName: tables.scans, Key: expirationKey(barcode),
    UpdateExpression: `SET id = if_not_exists(id, :id), barcode = :barcode, requestedAt = if_not_exists(requestedAt, :at), lastScannedAt = :at, productName = :productName, expirationDate = :date, afterAdd = ${afterAdd ? ':afterAdd' : 'if_not_exists(afterAdd, :afterAdd)'}`,
    ExpressionAttributeValues: {
      ':id': request.id, ':barcode': barcode, ':at': at,
      ':productName': request.productName, ':date': request.expirationDate, ':afterAdd': afterAdd,
    },
  } };
}

async function queueExpirationRequest(write, product, barcode, at, receipt) {
  return commitScan(write, receipt, async () => {
    const queued = receipt ? null : await getItem(expirationKey(barcode));
    return { status: 'expiration_requested', request: queued ? pendingRow(queued) : null };
  }, expirationPrompt(product, barcode, at));
}

async function resolveExpirationRequest(write, input, savedProduct, productDetails) {
  const barcode = clean(input.barcode);
  const { requestId, expirationDate } = input;
  const saving = input.action === 'save_expiration';
  if (!barcode || Buffer.byteLength(barcode) > 1000 || typeof requestId !== 'string' || !requestId) {
    return json(400, { error: 'An expiration scan is required.' });
  }
  if (saving && !validExpirationDate(expirationDate)) return json(400, { error: 'Enter a valid expiration date.' });

  const operations = [deleteExpirationRequest(barcode, requestId)];
  if (saving) {
    const fields = { expirationDate };
    if (productDetails) Object.assign(fields, productDetails, { revision: randomUUID() });
    operations.push({ Update: {
      TableName: tables.products, Key: { pk: home, sk: `PRODUCT#${barcode}` },
      ConditionExpression: 'attribute_exists(pk)',
      UpdateExpression: `SET ${Object.keys(fields).map(field => `#${field} = :${field}`).join(', ')}`,
      ExpressionAttributeNames: Object.fromEntries(Object.keys(fields).map(field => [`#${field}`, field])),
      ExpressionAttributeValues: Object.fromEntries(Object.entries(fields).map(([field, value]) => [`:${field}`, value])),
    } });
  }
  try {
    if (savedProduct) {
      await write(operations);
      return json(201, { product: { ...productRow(savedProduct), ...(saving && { ...productDetails, expirationDate }) } });
    }
    return await commitScan(write, null, { status: saving ? 'expiration_saved' : 'expiration_skipped' }, ...operations);
  } catch (error) {
    if (canRetryTransaction(error)) {
      return json(409, { error: 'The scan was already handled or the product is unavailable. Scan it again if needed.' });
    }
    throw error;
  }
}

function pendingCondition(key, pending) {
  const item = { TableName: tableForKey(key), Key: key };
  if (!pending) return { ...item, ConditionExpression: 'attribute_not_exists(pk)' };
  if (pending.revision) {
    return { ...item, ConditionExpression: 'revision = :previousRevision', ExpressionAttributeValues: { ':previousRevision': pending.revision } };
  }
  return {
    ...item,
    ConditionExpression: 'attribute_not_exists(revision) AND id = :id AND #count = :count AND lastSeenAt = :lastSeenAt',
    ExpressionAttributeNames: { '#count': 'count' },
    ExpressionAttributeValues: { ':id': pending.id, ':count': pending.count, ':lastSeenAt': pending.lastSeenAt },
  };
}

function deletePending(key, pending) {
  return { Delete: pendingCondition(key, pending) };
}

function stockEvent(product, location, delta, source, at) {
  return { id: randomUUID(), productId: product.id, barcode: product.barcode, productName: product.name, location, delta, source, at };
}

function writeEvent(event) {
  return { Put: { TableName: tables.events, Item: { pk: home, sk: `EVENT#${event.at}#${event.id}`, kind: 'event', ...event } } };
}

function initialEvents(product, source, now) {
  return Object.entries(product.stockByLocation)
    .filter(([, quantity]) => quantity > 0)
    .map(([location, quantity]) => stockEvent(product, location, quantity, source, now));
}

const auditMissPrefix = auditId => auditId === legacyAuditId ? 'AUDIT#' : `AUDITMISS#${auditId}#`;
const auditFeedPrefix = auditId => auditId === legacyAuditId ? 'AUDITSCAN#' : `AUDITFEED#${auditId}#`;

async function auditMisses(auditId) {
  const misses = await rows(auditMissPrefix(auditId));
  return misses.map(({ barcode, count, lastSeenAt }) => ({ barcode, count, lastSeenAt }))
    .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
}

async function recentAuditScans(auditId) {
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

async function auditScan(write, productKey, product, barcode, now, receipt, auditId) {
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

async function applyPendingScan(write, productKey, barcode, amount, source, now, receipt, location) {
  const key = { pk: home, sk: `PENDING#${barcode}` };
  const productAbsent = { ConditionCheck: { TableName: tables.products, Key: productKey, ConditionExpression: 'attribute_not_exists(pk)' } };
  const removing = amount < 0;

  for (let attempt = 0; attempt < 5; attempt++) {
    const pending = await getItem(key);
    const next = pendingChange(pending, removing ? -1 : 1, location);
    const condition = pendingCondition(key, pending);
    let change = { ConditionCheck: condition };
    if (!removing || next.delta > 0) {
      change = { Update: {
        ...condition,
        UpdateExpression: 'SET id = if_not_exists(id, :newId), barcode = if_not_exists(barcode, :barcode), firstSeenAt = if_not_exists(firstSeenAt, :now), lastSeenAt = :now, #kind = :kind, #count = :newCount, delta = :remaining, stockByLocation = :stock, revision = :revision',
        ExpressionAttributeNames: { ...condition.ExpressionAttributeNames, '#count': 'count', '#kind': 'kind' },
        ExpressionAttributeValues: {
          ...condition.ExpressionAttributeValues,
          ':newId': randomUUID(),
          ':barcode': barcode,
          ':newCount': next.count,
          ':remaining': next.delta,
          ':stock': next.stockByLocation,
          ':revision': randomUUID(),
          ':kind': 'pending',
          ':now': now,
        },
      } };
    } else if (pending) {
      change = { Delete: condition };
    }

    const operations = [productAbsent, change];
    if (removing && pending && next.delta === 0 && Buffer.byteLength(barcode) <= 1000) {
      const prompt = await getItem(expirationKey(barcode));
      if (prompt?.afterAdd) operations.push(deleteExpirationRequest(barcode, prompt.id));
    }
    if (receipt) operations.unshift(receipt);
    try {
      await write(operations);
    } catch (error) {
      if (isDuplicateScan(error, receipt)) return json(200, { status: 'duplicate' });
      if (!canRetryTransaction(error)) throw error;
      const product = await getItem(productKey);
      if (product) return applyStock(write, product, amount, source, now, receipt, location);
      continue;
    }
    if (removing) {
      return json(200, pending ? { status: 'pending_removed', remaining: next.delta } : { status: 'nothing_to_remove' });
    }
    const saved = await getItem(key);
    const resolved = saved && await resolvePendingProduct(write, saved, source);
    if (resolved) return json(200, {
      ...resolved,
      ...(resolved.status === 'needs_product' && { pending: pendingRow(saved) }),
    });
    const product = await getItem(productKey);
    if (product) return json(200, { status: 'recorded', product: productRow(product) });
    if (saved) return json(200, { status: 'needs_product', pending: pendingRow(saved) });
    break;
  }
  return json(409, { error: 'This pending scan changed. Refresh and try again.' });
}

async function resolvePendingProduct(write, pending, source) {
  const { barcode, pk, sk, id } = pending;
  if (!canLookUpBarcode(barcode)) return { status: 'needs_product', barcode, lookupStatus: 'not_attempted' };
  const key = { pk, sk };
  const productKey = { pk, sk: `PRODUCT#${barcode}` };
  try {
    if (!pending.productDetails) {
      const now = Date.now();
      try {
        await db.send(new UpdateCommand({
          TableName: tables.scans,
          Key: key,
          UpdateExpression: 'SET lookupAfter = :later',
          ConditionExpression: 'id = :id AND attribute_not_exists(productDetails) AND (attribute_not_exists(lookupAfter) OR lookupAfter <= :now)',
          ExpressionAttributeValues: { ':id': id, ':now': now, ':later': now + 15 * 60 * 1000 },
        }));
      } catch (error) {
        if (error.name === 'ConditionalCheckFailedException') {
          return { status: 'needs_product', barcode, lookupStatus: 'deferred' };
        }
        throw error;
      }
      let details;
      try { details = await lookUpBarcode(barcode); }
      catch { return { status: 'needs_product', barcode, lookupStatus: 'unavailable' }; }
      if (!details) return { status: 'needs_product', barcode, lookupStatus: 'not_found' };

      const updated = await db.send(new UpdateCommand({
        TableName: tables.scans,
        Key: key,
        UpdateExpression: 'SET productDetails = :details',
        ConditionExpression: 'id = :id AND attribute_not_exists(productDetails)',
        ExpressionAttributeValues: { ':id': id, ':details': details },
        ReturnValues: 'ALL_NEW',
      }));
      pending = updated.Attributes;
    }
    for (let attempt = 0; pending?.id === id && attempt < 3; attempt++) {
      const details = pending.productDetails;
      const at = new Date().toISOString();
      const stock = initialStock(pending, 'Pantry', pending.delta ?? pending.count);
      const product = {
        id: barcode, barcode, name: details.name, brand: details.brand, category: details.category || 'Other',
        ...stock, unit: 'item', createdAt: at, updatedAt: at, catalogCode: details.code,
      };
      const events = initialEvents(product, source, at);
      const operations = [
        { Put: { TableName: tables.products, Item: { ...productKey, kind: 'product', ...product }, ConditionExpression: 'attribute_not_exists(pk)' } },
        deletePending(key, pending),
        ...events.map(writeEvent),
      ];
      const prompt = await getItem(expirationKey(barcode));
      if (prompt) operations.push({ Update: {
        TableName: tables.scans, Key: expirationKey(barcode),
        UpdateExpression: 'SET productName = :name', ConditionExpression: 'id = :id',
        ExpressionAttributeValues: { ':name': product.name, ':id': prompt.id },
      } });
      try {
        await write(operations);
        return { product, event: events.length === 1 ? events[0] : undefined, status: 'recorded' };
      } catch (error) {
        if (!canRetryTransaction(error)) throw error;
        if (error.CancellationReasons[0]?.Code === 'ConditionalCheckFailed') return;
        pending = await getItem(key);
      }
    }
  } catch (error) {
    if (error.name !== 'ConditionalCheckFailedException' && error.CancellationReasons?.[0]?.Code !== 'ConditionalCheckFailed') {
      console.warn('Pending product lookup failed', { name: error.name, message: error.message });
    }
    return { status: 'needs_product', barcode, lookupStatus: 'unavailable' };
  }
}

export const handler = async event => {
  if (event.type === 'REQUEST') {
    return { isAuthorized: event.routeKey === `POST ${scannerPath}` && authorizedScanner(event) };
  }
  try {
    const method = event.requestContext?.http?.method || 'GET';
    const path = event.rawPath || '';
    if (method === 'GET' && (['/', '/dashboard', '/scan', '/items', '/runtime-config.json'].includes(path) || /^\/assets\/[A-Za-z0-9_.-]+\.(js|css|svg)$/.test(path))) {
      return await serveWebsite(path);
    }
    const scannerRequest = method === 'POST' && path === scannerPath;
    if (scannerRequest && !authorizedScanner(event)) return json(401, { error: 'Unauthorized.' });
    const input = event.body ? JSON.parse(event.body) : {};
    if (method === 'POST' && path === '/api/scans' && input.action === 'delete_all_inventory') {
      if (!isInventoryAdmin(event)) return json(403, { error: 'An inventory admin must confirm this action.' });
      try { return await reset.advance(input, json); }
      catch (error) {
        console.error('Inventory reset failed', { name: error.name, message: error.message });
        return json(503, { error: 'Inventory clearing could not continue. Try again or reopen Admin.' });
      }
    }
    if (method === 'GET' && path.startsWith('/api/products/lookup/')) {
      const barcode = path.slice('/api/products/lookup/'.length);
      if (!canLookUpBarcode(barcode)) return json(200, { details: null });
      try {
        return json(200, { details: await lookUpBarcode(barcode) });
      } catch {
        return json(503, { error: 'Open Food Facts is unavailable right now.' });
      }
    }
    if (method === 'GET' && path === '/api/health') return json(200, { ok: true });
    if (method === 'GET' && path === '/api/state') {
      if (event.queryStringParameters?.inventoryAdmin === '1') {
        if (!isInventoryAdmin(event)) return json(200, {});
        const state = await reset.read();
        return json(200, { inventoryReset: { id: state?.id ?? null, active: resetInProgress(state) } });
      }
      if (event.queryStringParameters?.expirationQueue === '1') {
        const requests = await rows('EXPIRATION#', false);
        return json(200, { expirationRequests: requests.map(pendingRow).sort(expirationQueueOrder) });
      }
      if (event.queryStringParameters?.auditFeed === '1') {
        const { auditId } = await currentScannerMode(false);
        return json(200, { auditId, auditScans: await recentAuditScans(auditId) });
      }
      if (event.queryStringParameters?.scannerEvents === '1') {
        // Overlap polls because a scan's timestamp is assigned before its write reaches DynamoDB.
        const nextSince = new Date().toISOString();
        const events = await recentEvents(50, event.queryStringParameters.since);
        return json(200, { events: events.map(eventRow).filter(item => item.source === 'scanner'), nextSince });
      }
      if (event.queryStringParameters?.scanner === '1') {
        const scanner = await currentScannerMode(false);
        if (scanner.mode === 'audit' || event.queryStringParameters.audit === '1') {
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
        rows('PRODUCT#'), event.queryStringParameters?.recentActivity === '1' ? recentEvents(5) : rows('EVENT#', false),
        rows('PENDING#'), auditMisses(scanner.auditId),
      ]);
      return json(200, {
        products: products.map(productRow).sort((a,b) => b.createdAt.localeCompare(a.createdAt)),
        events: events.map(eventRow).sort((a,b) => b.at.localeCompare(a.at)),
        pendingScans: pendingScans.map(pendingRow).sort((a,b) => b.lastSeenAt.localeCompare(a.lastSeenAt)),
        auditId: scanner.auditId, auditMisses: auditMissList,
        scannerMode: scanner.mode, scannerLocation: scanner.location,
        ...admin,
      });
    }
    const writesInventory = method === 'POST' && (scannerRequest || ['/api/products', '/api/scans', '/api/stock'].includes(path));
    const resetState = writesInventory ? await reset.beforeWrite() : null;
    if (resetState?.active) return json(409, { error: 'Inventory is being cleared. Wait for the reset to finish before trying again.' });
    const write = writesInventory && reset.writer(resetState);
    if (method === 'POST' && path === '/api/products') {
      const barcode = clean(input.barcode);
      const { expirationRequestId, expirationDate } = input;
      const fromExpiration = expirationRequestId !== undefined;
      if (!input.name?.trim()) return json(400, { error: 'Product name is required.' });
      if (fromExpiration && (!barcode || Buffer.byteLength(barcode) > 1000 || typeof expirationRequestId !== 'string' || !expirationRequestId)) {
        return json(400, { error: 'An expiration scan is required.' });
      }
      if (expirationDate !== undefined && !validExpirationDate(expirationDate)) return json(400, { error: 'Enter a valid expiration date.' });
      const requestedQuantity = Math.max(0, Number(input.quantity || 0));
      if (!Number.isFinite(requestedQuantity)) return json(400, { error: 'Enter a valid quantity.' });
      const now = new Date().toISOString();
      const id = barcode || input.productId || randomUUID();
      const key = { pk: home, sk: `PRODUCT#${id}` };
      const pendingKey = { pk: home, sk: `PENDING#${barcode}` };
      const [old, foundPending, prompt] = barcode ? await Promise.all([
        getItem(key), getItem(pendingKey), fromExpiration ? getItem(expirationKey(barcode)) : null,
      ]) : input.productId ? [await getItem(key), null, null] : [];
      const pending = fromExpiration && !prompt?.afterAdd ? null : foundPending;
      if (input.productId && (!old || old.id !== input.productId)) return json(404, { error: 'This food no longer exists. Refresh and try again.' });
      if (fromExpiration && prompt?.id !== expirationRequestId) return json(409, { error: 'This expiration prompt has already been handled.' });
      if (fromExpiration && !prompt.afterAdd && !expirationDate) return json(400, { error: 'Enter a valid expiration date.' });
      const details = {
        name: input.name.trim(), brand: (input.brand || '').trim(), category: input.category || old?.category || 'Other',
        location: locationName(input.location || old?.location) || 'Cabinets', unit: input.unit || old?.unit || 'item', updatedAt: now,
      };
      if (old) {
        if (fromExpiration) return resolveExpirationRequest(write, {
          action: expirationDate ? 'save_expiration' : 'skip_expiration', barcode, requestId: expirationRequestId, expirationDate,
        }, old, expirationDate ? {
          name: details.name, brand: details.brand, category: details.category,
          unit: details.unit, updatedAt: now,
        } : null);
        if (input.productId) {
          const fields = {
            name: details.name, brand: details.brand, category: details.category, unit: details.unit,
            updatedAt: now, revision: randomUUID(),
          };
          if (expirationDate !== undefined) fields.expirationDate = expirationDate;
          const stockByLocation = { ...(old.stockByLocation || { [locationName(old.location) || 'Cabinets']: Number(old.quantity || 0) }) };
          const requestedSource = input.moveStockFrom || old.location;
          const source = Object.hasOwn(stockByLocation, requestedSource)
            ? requestedSource
            : Object.keys(stockByLocation).find(name => locationName(name) === locationName(requestedSource)) || Object.keys(stockByLocation)[0] || locationName(requestedSource) || 'Cabinets';
          const primarySource = Object.hasOwn(stockByLocation, old.location)
            ? old.location
            : Object.keys(stockByLocation).find(name => locationName(name) === locationName(old.location)) || old.location;
          const target = details.location;
          const operations = [];
          if (target !== source) {
            const moving = Number(stockByLocation[source] || 0);
            if (moving > 0) {
              delete stockByLocation[source];
              stockByLocation[target] = Number(stockByLocation[target] || 0) + moving;
            }
            const quantity = Object.values(stockByLocation).reduce((sum, value) => sum + Number(value || 0), 0);
            fields.stockByLocation = stockByLocation;
            fields.quantity = quantity;
            if (moving > 0) {
              if (source === primarySource) fields.location = target;
              const movedProduct = { ...productRow(old), ...fields, id: old.id, barcode: old.barcode };
              operations.push(writeEvent(stockEvent(movedProduct, source, -moving, 'app', now)));
              operations.push(writeEvent(stockEvent(movedProduct, target, moving, 'app', now)));
            }
          }
          const names = Object.fromEntries(Object.keys(fields).map(field => [`#${field}`, field]));
          const values = Object.fromEntries(Object.entries(fields).map(([field, value]) => [`:${field}`, value]));
          const revisionCondition = old.revision ? 'revision = :savedRevision' : 'attribute_not_exists(revision)';
          if (old.revision) values[':savedRevision'] = old.revision;
          operations.unshift({ Update: {
            TableName: tables.products, Key: key,
            UpdateExpression: `SET ${Object.keys(fields).map(field => `#${field} = :${field}`).join(', ')}`,
            ConditionExpression: `id = :productId AND ${revisionCondition}`,
            ExpressionAttributeNames: names,
            ExpressionAttributeValues: { ...values, ':productId': input.productId },
          } });
          try { await write(operations); }
          catch (error) {
            if (error.name === 'TransactionCanceledException') return json(409, { error: 'This food changed on another device. Refresh and try again.' });
            throw error;
          }
          return json(200, { product: productRow({ ...old, ...fields }) });
        }
        const fields = Object.entries(details);
        const result = await db.send(new UpdateCommand({
          TableName: tables.products, Key: key,
          UpdateExpression: `SET ${fields.map(([field]) => `#${field} = :${field}`).join(', ')}`,
          ConditionExpression: 'createdAt = :createdAt',
          ExpressionAttributeNames: Object.fromEntries(fields.map(([field]) => [`#${field}`, field])),
          ExpressionAttributeValues: { ...Object.fromEntries(fields.map(([field, value]) => [`:${field}`, value])), ':createdAt': old.createdAt },
          ReturnValues: 'ALL_NEW',
        }));
        return json(201, { product: productRow(result.Attributes) });
      }
      const startingQuantity = fromExpiration && prompt?.afterAdd && input.pendingDelta === undefined
        ? Math.max(requestedQuantity, pending?.delta ?? pending?.count ?? 0) : requestedQuantity;
      const product = {
        id, barcode, ...details, ...initialStock(pending, details.location, startingQuantity, input.pendingDelta), createdAt: now,
        ...(fromExpiration && expirationDate && { expirationDate }),
      };
      const operations = [{ Put: { TableName: tables.products, Item: { ...key, kind: 'product', ...product }, ConditionExpression: 'attribute_not_exists(pk)' } }];
      if (pending) operations.push(deletePending(pendingKey, pending));
      if (fromExpiration) operations.push(deleteExpirationRequest(barcode, expirationRequestId));
      operations.push(...initialEvents(product, 'setup', now).map(writeEvent));
      try { await write(operations); }
      catch (error) {
        if (error.name === 'TransactionCanceledException') return json(409, { error: 'Inventory changed while saving. Refresh and try again.' });
        throw error;
      }
      return json(201, { product });
    }
    if (scannerRequest || (method === 'POST' && path === '/api/scans')) {
      if (!scannerRequest && input.action === 'clear_pending_scans') {
        const pending = await rows('PENDING#');
        let deleted = 0;
        for (const item of pending) {
          const revisionCondition = item.revision ? 'revision = :revision' : 'lastSeenAt = :lastSeenAt';
          const values = item.revision ? { ':revision': item.revision } : { ':lastSeenAt': item.lastSeenAt };
          try {
            await write([{ Delete: {
              TableName: tables.scans,
              Key: { pk: item.pk, sk: item.sk },
              ConditionExpression: revisionCondition,
              ExpressionAttributeValues: values,
            } }]);
            deleted++;
          } catch (error) {
            if (error.name !== 'TransactionCanceledException' || error.CancellationReasons?.[0]?.Code !== 'ConditionalCheckFailed') throw error;
          }
        }
        return json(200, { status: 'pending_scans_cleared', deleted });
      }
      if (!scannerRequest && (input.action === 'save_expiration' || input.action === 'skip_expiration')) {
        return await resolveExpirationRequest(write, input);
      }
      if (!scannerRequest && input.action === 'stop_audit') return await stopAudit(input.auditId);
      if (!scannerRequest && input.action === 'set_scanner_mode') {
        const { mode } = input;
        const location = scanLocation(input.location);
        if (!scanModes.includes(mode)) return json(400, { error: 'Choose Add, Remove, Audit, or Expiration.' });
        if (input.location != null && (!location || mode !== 'add')) {
          return json(400, { error: 'Choose Fridge, Freezer, or Cabinets for Add mode.' });
        }
        return await setScannerMode(write, { mode, location });
      }
      if (scannerRequest && (typeof input.barcode !== 'string' || !/^[A-Z0-9]{26}$/.test(input.eventId || ''))) {
        return json(400, { error: 'A barcode string and Home Assistant event ID are required.' });
      }
      const barcode = scannerRequest ? input.barcode.trim() : clean(input.barcode);
      if (!barcode) return json(400, { error: 'Barcode is required.' });
      if (scannerRequest && Buffer.byteLength(barcode) > 1000) return json(400, { error: 'Barcode is too long.' });
      const receipt = scannerRequest ? scanReceipt(input.eventId) : null;
      if (barcode === testScanBarcode) {
        return receipt ? await commitScan(write, receipt, testScanResult) : json(200, testScanResult);
      }
      const label = scannerModeLabels.get(barcode);
      if (label) {
        if (!scannerRequest) return json(400, { error: 'Use the Eyoyo to scan a mode label.' });
        return await setScannerMode(write, label, receipt);
      }
      const productKey = { pk: home, sk: `PRODUCT#${barcode}` };
      const [product, settings] = await Promise.all([
        getItem(productKey), scannerRequest || input.action === 'audit' ? currentScannerMode() : null,
      ]);
      const scanner = scannerRequest ? settings : { mode: input.action, location: scanLocation(input.location) };
      const now = new Date().toISOString();
      const source = scannerRequest ? 'scanner' : input.source || 'scanner';
      if (scanner.mode === 'expiration') {
        if (Buffer.byteLength(barcode) > 1000) return json(400, { error: 'Barcode is too long.' });
        return await queueExpirationRequest(write, product, barcode, now, receipt);
      }
      if (scanner.mode === 'audit') {
        if (input.auditId != null && input.auditId !== settings.auditId) {
          return json(409, { error: 'This audit has already ended.' });
        }
        return await auditScan(write, productKey, product, barcode, now, receipt, settings.auditId);
      }
      const removing = scanner.mode === 'remove';
      const location = removing ? undefined : scanner.location;
      if (scannerRequest && !removing && !location) {
        return await commitScan(write, receipt, { status: 'needs_location', message: 'Choose Fridge, Freezer, or Cabinets before scanning items.' });
      }
      if (!scannerRequest && !removing && input.location != null && !location) return json(400, { error: 'Choose Fridge, Freezer, or Cabinets.' });
      const amount = scannerRequest ? 1 : Math.max(1, Number(input.quantity || 1));
      if (!Number.isFinite(amount)) return json(400, { error: 'Enter a valid scan quantity.' });
      const change = removing ? -amount : amount;
      if (!product) return await applyPendingScan(write, productKey, barcode, change, source, now, receipt, location);
      return await applyStock(write, product, change, source, now, receipt, location);
    }
    if (method === 'POST' && path === '/api/stock') {
      // Products are keyed by their ID, so one GetItem replaces a read of every product.
      const productId = typeof input.productId === 'string' ? input.productId : '';
      const item = productId ? await getItem({ pk: home, sk: `PRODUCT#${productId}` }) : null;
      if (!item || item.id !== productId) return json(404, { error: 'Product not found.' });
      const delta = Math.trunc(Number(input.delta));
      if (!Number.isFinite(delta)) return json(400, { error: 'Enter a valid quantity.' });
      return await applyStock(write, item, delta, 'app', new Date().toISOString(), null, locationName(input.location));
    }
    return json(404, { error: 'Not found.' });
  } catch (error) {
    console.error('Inventory request failed', { name: error.name, message: error.message });
    if (['ProvisionedThroughputExceededException', 'ThrottlingException', 'RequestLimitExceeded'].includes(error.name) ||
        error.CancellationReasons?.some(reason => ['ProvisionedThroughputExceeded', 'ThrottlingError'].includes(reason.Code))) {
      return json(503, { error: 'Inventory is busy. Try again in a moment.' });
    }
    return json(400, { error: 'Request failed. Please try again.' });
  }
};

async function applyStock(write, item, requestedDelta, source, now, receipt, requestedLocation) {
  const key = { pk: home, sk: item.sk };
  for (let attempt = 0; attempt < 5 && item; attempt++) {
    const { delta, location, quantity, stockByLocation } = stockChange(item, requestedDelta, requestedLocation);
    if (receipt && delta === 0) return commitScan(write, receipt, { status: 'nothing_to_remove' });
    const product = { ...productRow(item), quantity, stockByLocation, updatedAt: now };
    const event = stockEvent(product, location, delta, source, now);
    const previousRevision = item.revision ? 'revision = :previousRevision' : 'attribute_not_exists(revision)';
    const previousLocation = item.location === undefined ? 'attribute_not_exists(#location)' : '#location = :savedLocation';
    const condition = `attribute_exists(pk) AND ${previousRevision} AND ${previousLocation}`;
    const names = { '#location': 'location' };
    const values = {
      ...(item.revision ? { ':previousRevision': item.revision } : {}),
      ...(item.location === undefined ? {} : { ':savedLocation': item.location }),
    };
    const stockOperation = quantity === 0
      ? { Delete: { TableName: tables.products, Key: key, ConditionExpression: condition, ExpressionAttributeNames: names, ExpressionAttributeValues: values } }
      : { Update: {
        TableName: tables.products, Key: key,
        UpdateExpression: 'SET quantity = :quantity, stockByLocation = :stock, updatedAt = :updatedAt, revision = :revision',
        ConditionExpression: condition,
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: { ...values, ':quantity': quantity, ':stock': stockByLocation, ':updatedAt': now, ':revision': randomUUID() },
      } };
    const operations = [stockOperation, writeEvent(event)];
    if (quantity === 0 && product.barcode) operations.push({ Delete: { TableName: tables.scans, Key: expirationKey(product.barcode) } });
    try {
      return await commitScan(write, receipt, { product, event, status: quantity === 0 ? 'removed' : 'recorded' }, ...operations);
    } catch (error) {
      if (!canRetryTransaction(error)) throw error;
      item = await getItem(key);
    }
  }
  return json(409, { error: 'Stock changed on another device. Refresh and try again.' });
}
