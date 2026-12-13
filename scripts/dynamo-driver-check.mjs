// Runs the real Lambda handler and the DynamoDB driver through add, edit,
// stock, scan, and clear inventory, then deletes the tables it used.
//
//   npm run check:dynamo              four throwaway DynamoDB tables
//   DRY_RUN=1 npm run check:dynamo    the in-memory fake, no AWS calls
//
// The DynamoDB mode needs AWS credentials that can create, read, write, and
// delete the `pantry-driver-check-*` tables. Household data is never touched.
// Set KEEP_TABLES=1 to leave the tables for inspection.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const region = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'us-east-1';
const dryRun = process.env.DRY_RUN === '1';
const keepTables = process.env.KEEP_TABLES === '1' && !dryRun;
const suffix = `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
const names = dryRun
  ? { products: 'Products', events: 'Events', scans: 'Scans', settings: 'Settings' }
  : Object.fromEntries(['products', 'events', 'scans', 'settings'].map(name => [name, `pantry-driver-check-${name}-${suffix}`]));

if (!dryRun && (!process.env.AWS_ACCESS_KEY_ID || !process.env.AWS_SECRET_ACCESS_KEY)) {
  throw new Error('Set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY first, or run with DRY_RUN=1.');
}

const results = [];
let failed = null;
let setup = null;

async function dynamoTables() {
  const { CreateTableCommand, DeleteTableCommand, DescribeTableCommand, DynamoDBClient } = await import('@aws-sdk/client-dynamodb');
  const client = new DynamoDBClient({ region });
  for (const tableName of Object.values(names)) {
    await client.send(new CreateTableCommand({
      TableName: tableName,
      AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }, { AttributeName: 'sk', AttributeType: 'S' }],
      KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }],
      BillingMode: 'PAY_PER_REQUEST',
      Tags: [{ Key: 'App', Value: 'pantry-driver-check' }],
    }));
    for (let attempt = 0; attempt < 60; attempt++) {
      const { Table } = await client.send(new DescribeTableCommand({ TableName: tableName }));
      if (Table.TableStatus === 'ACTIVE') break;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  console.log(`Region ${region}`);
  console.log(`Tables ${Object.values(names).join(', ')}`);
  return {
    cleanup: async () => {
      for (const tableName of Object.values(names)) {
        try {
          await client.send(new DeleteTableCommand({ TableName: tableName }));
        } catch (error) {
          console.error(`Could not delete ${tableName}: ${error.message}`);
        }
      }
    },
  };
}

async function fakeTables() {
  const { DynamoDBDocumentClient } = await import('@aws-sdk/lib-dynamodb');
  const { fakeDb } = await import('../test/fake-dynamodb.js');
  const fake = fakeDb();
  const original = DynamoDBDocumentClient.prototype.send;
  DynamoDBDocumentClient.prototype.send = function sendInFake(command) {
    return fake.send(command);
  };
  console.log('Dry run with the in-memory fake. No AWS call is made.');
  return {
    doc: { send: command => fake.send(command) },
    cleanup: () => { DynamoDBDocumentClient.prototype.send = original; },
  };
}

async function countRows(doc, tableName, prefix) {
  if (!doc) return 0;
  const { QueryCommand } = await import('@aws-sdk/lib-dynamodb');
  const { Count, Items } = await doc.send(new QueryCommand({
    TableName: tableName,
    KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
    ExpressionAttributeValues: { ':pk': 'HOME#primary', ':prefix': prefix },
    Select: 'COUNT',
    ConsistentRead: true,
  }));
  return Count ?? Items?.length ?? 0;
}

function check(name, condition, detail) {
  results.push({ name, ok: Boolean(condition), detail });
  if (!condition) throw new Error(`${name} failed: ${detail}`);
  console.log(`ok  ${name}${detail ? ` — ${detail}` : ''}`);
}

try {
  setup = dryRun ? await fakeTables() : await dynamoTables();
  const doc = setup.doc;

  Object.assign(process.env, {
    PRODUCTS_TABLE_NAME: names.products,
    EVENTS_TABLE_NAME: names.events,
    SCANS_TABLE_NAME: names.scans,
    SETTINGS_TABLE_NAME: names.settings,
  });
  const { handler } = await import('../server/aws-handler.mjs');

  const request = async (method, path, { body, query, admin = false } = {}) => {
    const response = await handler({
      rawPath: path,
      queryStringParameters: query,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: {},
      requestContext: {
        http: { method },
        ...(admin && { authorizer: { jwt: { claims: { 'cognito:groups': ['inventory-admins'] } } } }),
      },
    });
    return { status: response.statusCode, body: response.body ? JSON.parse(response.body) : null };
  };
  const state = async () => (await request('GET', '/api/state')).body;

  const barcode = '0000000000017';
  const added = await request('POST', '/api/products', {
    body: { barcode, name: 'Driver Check Cereal', brand: 'Test', quantity: 2, location: 'Cabinets', unit: 'item' },
  });
  check('add product', added.status === 201 && added.body.product.quantity === 2, `status ${added.status}, quantity ${added.body?.product?.quantity}`);

  let snapshot = await state();
  check('product is in the table', snapshot.products.length === 1 && snapshot.products[0].name === 'Driver Check Cereal',
    `${snapshot.products.length} products, ${await countRows(doc, names.products, 'PRODUCT#')} product rows`);

  const edited = await request('POST', '/api/products', {
    body: { productId: barcode, barcode, name: 'Driver Check Cereal v2', brand: 'Test', quantity: 2, location: 'Cabinets', unit: 'item' },
  });
  snapshot = await state();
  check('edit product', edited.status === 200 && snapshot.products[0].name === 'Driver Check Cereal v2', `status ${edited.status}, name ${snapshot.products[0]?.name}`);

  const addedStock = await request('POST', '/api/stock', { body: { productId: barcode, delta: 3 } });
  check('add stock', addedStock.status === 200 && addedStock.body.product.quantity === 5, `quantity ${addedStock.body?.product?.quantity}`);

  const removedStock = await request('POST', '/api/stock', { body: { productId: barcode, delta: -2 } });
  check('remove stock', removedStock.status === 200 && removedStock.body.product.quantity === 3, `quantity ${removedStock.body?.product?.quantity}`);

  const emptied = await request('POST', '/api/stock', { body: { productId: barcode, delta: -3 } });
  snapshot = await state();
  check('remove the last stock', emptied.status === 200 && emptied.body.status === 'removed' && snapshot.products.length === 0,
    `status ${emptied.body?.status}, ${snapshot.products.length} products left`);

  const scanBarcode = '0000000000024';
  await request('POST', '/api/products', {
    body: { barcode: scanBarcode, name: 'Driver Check Oats', quantity: 1, location: 'Cabinets', unit: 'item' },
  });
  const scanned = await request('POST', '/api/scans', {
    body: { barcode: scanBarcode, action: 'add', location: 'Fridge', quantity: 2 },
  });
  snapshot = await state();
  const scannedProduct = snapshot.products.find(product => product.barcode === scanBarcode);
  check('scan adds stock', scanned.status === 200 && scannedProduct?.quantity === 3,
    `status ${scanned.status}, quantity ${scannedProduct?.quantity}, ${await countRows(doc, names.events, 'EVENT#')} history rows`);

  const resetId = randomUUID();
  let cleared = false;
  let batches = 0;
  for (let attempt = 0; attempt < 60 && !cleared; attempt++) {
    const step = await request('POST', '/api/scans', {
      admin: true,
      body: { action: 'delete_all_inventory', confirmation: 'DELETE ALL', id: resetId, previousId: null, batchSize: 1 },
    });
    assert.equal(step.status, 200, `clear inventory returned ${step.status}: ${JSON.stringify(step.body)}`);
    batches++;
    cleared = step.body.status === 'inventory_deleted';
  }
  snapshot = await state();
  const resetState = (await request('GET', '/api/state', { query: { inventoryAdmin: '1' }, admin: true })).body;
  check('clear inventory', cleared && snapshot.products.length === 0 && snapshot.pendingScans.length === 0,
    `${batches} batches, ${snapshot.products.length} products, ${resetState.inventoryReset?.id === resetId ? 'reset id matches' : 'reset id differs'}`);
  check('tables are empty after the clear',
    await countRows(doc, names.products, 'PRODUCT#') === 0 && await countRows(doc, names.events, 'EVENT#') === 0,
    'no product or history rows left');
} catch (error) {
  failed = error;
  console.error(`FAIL ${error.message}`);
} finally {
  if (keepTables) console.log(`Kept tables: ${Object.values(names).join(', ')}`);
  else await setup?.cleanup?.();
}

console.log(`${dryRun ? 'Dry run' : 'DynamoDB check'}: ${results.filter(result => result.ok).length}/${results.length} checks passed`);
if (failed) process.exitCode = 1;
