const { createHash, randomUUID, timingSafeEqual } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');
const { canLookUpBarcode, lookUpBarcode } = require('./open-food-facts.cjs');

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
const table = process.env.TABLE_NAME;
const home = 'HOME#primary';
const json = (statusCode, value) => ({ statusCode, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(value) });
const clean = value => String(value || '').replace(/\s/g, '');
const scannerPath = '/api/integrations/home-assistant/scans';
const scannerModeKey = { pk: home, sk: 'SETTINGS#SCANNER' };
const scannerModeLabels = new Map([
  ['PANTRY-MODE-ADD', 'add'],
  ['PANTRY-MODE-REMOVE', 'remove'],
]);

async function serveWebsite(path) {
  if (path === '/runtime-config.json') {
    const { WEB_USER_POOL_ID: userPoolId, WEB_USER_POOL_CLIENT_ID: userPoolClientId } = process.env;
    if (userPoolId && userPoolClientId) return json(200, { userPoolId, userPoolClientId });
  }
  const file = path === '/' ? 'index.html' : path.slice(1);
  const contentTypes = {
    html: 'text/html; charset=utf-8',
    json: 'application/json',
    js: 'text/javascript; charset=utf-8',
    css: 'text/css; charset=utf-8',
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
    TableName: table,
    Item: { pk: home, sk: `SCAN#${eventId}`, expiresAt: Math.floor(Date.now() / 1000) + 7 * 86400 },
    ConditionExpression: 'attribute_not_exists(pk)',
  } };
}

function isDuplicateScan(error, receipt) {
  return receipt && error.name === 'TransactionCanceledException'
    && error.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed';
}

async function rows(prefix) {
  const Items = [];
  let ExclusiveStartKey;
  do {
    const page = await db.send(new QueryCommand({ TableName: table, KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)', ExpressionAttributeValues: { ':pk': home, ':prefix': prefix }, ExclusiveStartKey }));
    Items.push(...(page.Items || []));
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return Items;
}
const productRow = item => { const { pk, sk, kind, ...product } = item; return product; };
const eventRow = item => { const { pk, sk, kind, ...event } = item; return event; };
const pendingRow = item => { const { pk, sk, kind, ...pending } = item; return pending; };
const getItem = async key => (await db.send(new GetCommand({ TableName: table, Key: key, ConsistentRead: true }))).Item;

async function currentScannerMode() {
  const setting = await getItem(scannerModeKey);
  return setting?.mode === 'remove' ? 'remove' : 'add';
}

async function commitScan(receipt, result, ...operations) {
  if (receipt) operations.unshift(receipt);
  try {
    await db.send(new TransactWriteCommand({ TransactItems: operations }));
  } catch (error) {
    if (isDuplicateScan(error, receipt)) return json(200, { status: 'duplicate' });
    throw error;
  }
  return json(200, result);
}

function pendingCondition(key, pending) {
  const item = { TableName: table, Key: key };
  if (!pending) return { ...item, ConditionExpression: 'attribute_not_exists(pk)' };
  return {
    ...item,
    ConditionExpression: 'id = :id AND #count = :count AND lastSeenAt = :lastSeenAt',
    ExpressionAttributeNames: { '#count': 'count' },
    ExpressionAttributeValues: { ':id': pending.id, ':count': pending.count, ':lastSeenAt': pending.lastSeenAt },
  };
}

function deletePending(key, pending) {
  return { Delete: pendingCondition(key, pending) };
}

async function removePendingScan(barcode, amount, source, now, receipt) {
  const productKey = { pk: home, sk: `PRODUCT#${barcode}` };
  const key = { pk: home, sk: `PENDING#${barcode}` };
  const productAbsent = { ConditionCheck: { TableName: table, Key: productKey, ConditionExpression: 'attribute_not_exists(pk)' } };

  for (let attempt = 0; attempt < 3; attempt++) {
    const pending = await getItem(key);
    const remaining = Math.max(0, (pending?.delta ?? pending?.count ?? 0) - 1);
    const condition = pendingCondition(key, pending);
    let change = { ConditionCheck: condition };
    if (pending && remaining === 0) {
      change = { Delete: condition };
    } else if (pending) {
      change = { Update: {
        ...condition,
        UpdateExpression: 'SET #count = :newCount, delta = :remaining, lastSeenAt = :now',
        ExpressionAttributeValues: {
          ...condition.ExpressionAttributeValues,
          ':newCount': Math.max(remaining, pending.count - 1),
          ':remaining': remaining,
          ':now': now,
        },
      } };
    }

    const result = pending ? { status: 'pending_removed', remaining } : { status: 'nothing_to_remove' };
    try {
      return await commitScan(receipt, result, productAbsent, change);
    } catch (error) {
      if (error.name !== 'TransactionCanceledException' || !error.CancellationReasons?.some(
        reason => reason.Code === 'ConditionalCheckFailed' || reason.Code === 'TransactionConflict',
      )) throw error;
      const product = await getItem(productKey);
      if (product) return applyStock(product, -amount, source, now, receipt);
    }
  }
  return json(409, { error: 'This pending scan changed during removal. Try the scan again.' });
}

async function resolvePendingProduct(pending, source) {
  const { barcode, pk, sk, id } = pending;
  if (!canLookUpBarcode(barcode)) return;
  const key = { pk, sk };
  const productKey = { pk, sk: `PRODUCT#${barcode}` };
  try {
    if (!pending.productDetails) {
      const now = Date.now();
      await db.send(new UpdateCommand({
        TableName: table,
        Key: key,
        UpdateExpression: 'SET lookupAfter = :later',
        ConditionExpression: 'id = :id AND attribute_not_exists(productDetails) AND (attribute_not_exists(lookupAfter) OR lookupAfter <= :now)',
        ExpressionAttributeValues: { ':id': id, ':now': now, ':later': now + 15 * 60 * 1000 },
      }));
      const details = await lookUpBarcode(barcode);
      if (!details) return;

      const updated = await db.send(new UpdateCommand({
        TableName: table,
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
      const quantity = Math.max(0, Number(pending.delta ?? pending.count));
      const product = {
        id: barcode, barcode, name: details.name, brand: details.brand, category: details.category || 'Other',
        location: 'Pantry', unit: 'item', quantity, createdAt: at, updatedAt: at, catalogCode: details.code,
      };
      const event = { id: randomUUID(), productId: barcode, barcode, productName: product.name, delta: quantity, source, at };
      const operations = [
        { Put: { TableName: table, Item: { ...productKey, kind: 'product', ...product }, ConditionExpression: 'attribute_not_exists(pk)' } },
        deletePending(key, pending),
      ];
      if (quantity > 0) {
        operations.push({ Put: { TableName: table, Item: { pk: home, sk: `EVENT#${at}#${event.id}`, kind: 'event', ...event } } });
      }
      try {
        await db.send(new TransactWriteCommand({ TransactItems: operations }));
        return { product, event: quantity > 0 ? event : undefined, status: 'recorded' };
      } catch (error) {
        if (error.name !== 'TransactionCanceledException' || error.CancellationReasons?.[1]?.Code !== 'ConditionalCheckFailed') throw error;
        pending = await getItem(key);
      }
    }
  } catch (error) {
    if (error.name !== 'ConditionalCheckFailedException' && error.CancellationReasons?.[0]?.Code !== 'ConditionalCheckFailed') {
      console.warn('Pending product lookup failed', { name: error.name, message: error.message });
    }
  }
}

exports.handler = async event => {
  if (event.type === 'REQUEST') {
    return { isAuthorized: event.routeKey === `POST ${scannerPath}` && authorizedScanner(event) };
  }
  try {
    const method = event.requestContext?.http?.method || 'GET';
    const path = event.rawPath || '';
    if (method === 'GET' && (path === '/' || path === '/runtime-config.json' || /^\/assets\/[A-Za-z0-9_.-]+\.(js|css)$/.test(path))) {
      return await serveWebsite(path);
    }
    const scannerRequest = method === 'POST' && path === scannerPath;
    if (scannerRequest && !authorizedScanner(event)) return json(401, { error: 'Unauthorized.' });
    const input = event.body ? JSON.parse(event.body) : {};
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
      const [products, events, pendingScans, scannerMode] = await Promise.all([rows('PRODUCT#'), rows('EVENT#'), rows('PENDING#'), currentScannerMode()]);
      return json(200, { products: products.map(productRow).sort((a,b) => b.createdAt.localeCompare(a.createdAt)), events: events.map(eventRow).sort((a,b) => b.at.localeCompare(a.at)), pendingScans: pendingScans.map(pendingRow).sort((a,b) => b.lastSeenAt.localeCompare(a.lastSeenAt)), scannerMode });
    }
    if (method === 'POST' && path === '/api/products') {
      const barcode = clean(input.barcode);
      if (!input.name?.trim()) return json(400, { error: 'Product name is required.' });
      const now = new Date().toISOString();
      const id = barcode || randomUUID();
      const key = { pk: home, sk: `PRODUCT#${id}` };
      const pendingKey = { pk: home, sk: `PENDING#${barcode}` };
      const [old, pending] = barcode ? await Promise.all([getItem(key), getItem(pendingKey)]) : [];
      const details = {
        name: input.name.trim(), brand: (input.brand || '').trim(), category: input.category || old?.category || 'Other',
        location: input.location || old?.location || 'Pantry', unit: input.unit || old?.unit || 'item', updatedAt: now,
      };
      if (old) {
        const fields = Object.entries(details);
        const result = await db.send(new UpdateCommand({
          TableName: table, Key: key,
          UpdateExpression: `SET ${fields.map(([field]) => `#${field} = :${field}`).join(', ')}`,
          ConditionExpression: 'attribute_exists(pk)',
          ExpressionAttributeNames: Object.fromEntries(fields.map(([field]) => [`#${field}`, field])),
          ExpressionAttributeValues: Object.fromEntries(fields.map(([field, value]) => [`:${field}`, value])),
          ReturnValues: 'ALL_NEW',
        }));
        return json(201, { product: productRow(result.Attributes) });
      }
      const unseenDelta = Number.isFinite(input.pendingDelta)
        ? (pending?.delta ?? pending?.count ?? 0) - input.pendingDelta
        : 0;
      const product = { id, barcode, ...details, quantity: Math.max(0, Number(input.quantity || 0) + unseenDelta), createdAt: now };
      const operations = [{ Put: { TableName: table, Item: { ...key, kind: 'product', ...product }, ConditionExpression: 'attribute_not_exists(pk)' } }];
      if (barcode) operations.push(deletePending(pendingKey, pending));
      if (product.quantity > 0) {
        const eventId = randomUUID();
        operations.push({ Put: { TableName: table, Item: { pk: home, sk: `EVENT#${now}#${eventId}`, kind: 'event', id: eventId, productId: id, barcode, productName: product.name, delta: product.quantity, source: 'setup', at: now } } });
      }
      try { await db.send(new TransactWriteCommand({ TransactItems: operations })); }
      catch (error) {
        if (error.name === 'TransactionCanceledException') return json(409, { error: 'Inventory changed while saving. Refresh and try again.' });
        throw error;
      }
      return json(201, { product });
    }
    if (scannerRequest || (method === 'POST' && path === '/api/scans')) {
      if (scannerRequest && (typeof input.barcode !== 'string' || !/^[A-Z0-9]{26}$/.test(input.eventId || ''))) {
        return json(400, { error: 'A barcode string and Home Assistant event ID are required.' });
      }
      const barcode = scannerRequest ? input.barcode.trim() : clean(input.barcode);
      if (!barcode) return json(400, { error: 'Barcode is required.' });
      if (scannerRequest && Buffer.byteLength(barcode) > 1000) return json(400, { error: 'Barcode is too long.' });
      const receipt = scannerRequest ? scanReceipt(input.eventId) : null;
      const labelMode = scannerModeLabels.get(barcode);
      if (labelMode) {
        if (!scannerRequest) return json(400, { error: 'Use the Eyoyo to scan a mode label.' });
        return await commitScan(receipt, { status: 'mode_changed', mode: labelMode }, { Update: {
          TableName: table, Key: scannerModeKey,
          UpdateExpression: 'SET #mode = :mode',
          ExpressionAttributeNames: { '#mode': 'mode' },
          ExpressionAttributeValues: { ':mode': labelMode },
        } });
      }
      const productKey = { pk: home, sk: `PRODUCT#${barcode}` };
      const [initialProduct, mode] = await Promise.all([
        getItem(productKey), scannerRequest ? currentScannerMode() : input.action,
      ]);
      let product = initialProduct;
      const now = new Date().toISOString();
      const source = scannerRequest ? 'scanner' : input.source || 'scanner';
      const removing = mode === 'remove';
      const amount = scannerRequest ? 1 : Math.max(1, Number(input.quantity || 1));
      if (removing && !product) {
        return await removePendingScan(barcode, amount, source, now, receipt);
      }
      if (!product) {
        const key = { pk: home, sk: `PENDING#${barcode}` };
        const update = { TableName: table, Key: key, UpdateExpression: 'SET id = if_not_exists(id, :id), barcode = if_not_exists(barcode, :barcode), firstSeenAt = if_not_exists(firstSeenAt, :now), lastSeenAt = :now, #kind = :kind ADD #count :one, delta :one', ExpressionAttributeNames: { '#kind': 'kind', '#count': 'count' }, ExpressionAttributeValues: { ':id': randomUUID(), ':barcode': barcode, ':now': now, ':kind': 'pending', ':one': 1 } };
        const operations = [
          { ConditionCheck: { TableName: table, Key: productKey, ConditionExpression: 'attribute_not_exists(pk)' } },
          { Update: update },
        ];
        if (receipt) operations.unshift(receipt);
        try {
          await db.send(new TransactWriteCommand({ TransactItems: operations }));
        } catch (error) {
          if (isDuplicateScan(error, receipt)) return json(200, { status: 'duplicate' });
          const productIndex = receipt ? 1 : 0;
          if (error.name !== 'TransactionCanceledException' || error.CancellationReasons?.[productIndex]?.Code !== 'ConditionalCheckFailed') throw error;
          product = await getItem(productKey);
          if (!product) throw error;
        }
        if (!product) {
          const pending = await getItem(key);
          const resolved = pending && await resolvePendingProduct(pending, source);
          if (resolved) return json(200, resolved);
          const saved = await getItem(productKey);
          if (saved) return json(200, { status: 'recorded', product: productRow(saved) });
          if (!pending) return json(409, { error: 'This pending scan changed. Refresh and try again.' });
          return json(200, { status: 'needs_product', pending: pendingRow(pending) });
        }
      }
      return await applyStock(product, removing ? -amount : amount, source, now, receipt);
    }
    if (method === 'POST' && path === '/api/stock') {
      const products = await rows('PRODUCT#');
      const product = products.find(item => item.id === input.productId);
      if (!product) return json(404, { error: 'Product not found.' });
      return applyStock(product, Math.trunc(Number(input.delta)), 'app', new Date().toISOString());
    }
    return json(404, { error: 'Not found.' });
  } catch (error) {
    console.error('Inventory request failed', { name: error.name, message: error.message });
    return json(400, { error: 'Request failed. Please try again.' });
  }
};

async function applyStock(item, requestedDelta, source, now, receipt = null) {
  const quantity = Math.max(0, Number(item.quantity || 0) + requestedDelta);
  const delta = quantity - Number(item.quantity || 0);
  if (receipt && delta === 0) return commitScan(receipt, { status: 'nothing_to_remove' });
  const product = { ...productRow(item), quantity, updatedAt: now };
  const event = { id: randomUUID(), productId: product.id, barcode: product.barcode, productName: product.name, delta, source, at: now };
  const operations = [{ Update: { TableName: table, Key: { pk: home, sk: item.sk }, UpdateExpression: 'SET quantity = :quantity, updatedAt = :updatedAt', ConditionExpression: 'quantity = :before', ExpressionAttributeValues: { ':quantity': quantity, ':updatedAt': now, ':before': Number(item.quantity || 0) } } }, { Put: { TableName: table, Item: { pk: home, sk: `EVENT#${now}#${event.id}`, kind: 'event', ...event } } }];
  if (receipt) operations.unshift(receipt);
  try { await db.send(new TransactWriteCommand({ TransactItems: operations })); }
  catch (error) {
    if (isDuplicateScan(error, receipt)) return json(200, { status: 'duplicate' });
    if (error.name === 'TransactionCanceledException') return json(409, { error: 'Stock changed on another device. Refresh and try again.' });
    throw error;
  }
  return json(200, { product, event, status: 'recorded' });
}
