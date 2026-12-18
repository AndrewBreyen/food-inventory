import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { CognitoJwtVerifier } from 'aws-jwt-verify';
import { fakeDb } from './fake-dynamodb.js';

process.env.PRODUCTS_TABLE_NAME = 'Products';
process.env.EVENTS_TABLE_NAME = 'Events';
process.env.SCANS_TABLE_NAME = 'Scans';
process.env.SETTINGS_TABLE_NAME = 'Settings';
process.env.COGNITO_USER_POOL_ID = 'us-east-1_test';
process.env.COGNITO_CLIENT_ID = 'web-client';
process.env.COGNITO_PAGES_CLIENT_ID = 'pages-client';
const scannerToken = 'a'.repeat(64);
process.env.SCANNER_TOKEN_SHA256 = createHash('sha256').update(scannerToken).digest('hex');

const { createHandler, verifyIdToken } = await import('../server/lambda-entry.mjs');

const scannerPath = '/api/integrations/home-assistant/scans';
const event = (method, rawPath, authorization, extra = {}) => ({
  rawPath,
  headers: authorization ? { authorization } : {},
  ...(method === 'POST' && { body: JSON.stringify({ barcode: 'PANTRY-TEST-SCAN', eventId: '01M8G1EF6TPQT2351TT9YEWDA1' }) }),
  requestContext: { http: { method } },
  ...extra,
});
const okVerify = claims => async () => claims;
const adminClaims = { sub: 'user-1', 'cognito:groups': ['inventory-admins'] };

test('one Cognito verifier serves each user pool and client set', async t => {
  const created = [];
  t.mock.method(CognitoJwtVerifier, 'create', options => {
    created.push(options);
    return { verify: async token => { if (token === 'good') return { sub: 'user-1' }; throw new Error('bad token'); } };
  });

  assert.deepEqual(await verifyIdToken('good'), { sub: 'user-1' });
  assert.deepEqual(created, [{ userPoolId: 'us-east-1_test', tokenUse: 'id', clientId: ['web-client', 'pages-client'] }]);

  await verifyIdToken('good');
  assert.equal(created.length, 1);

  process.env.COGNITO_PAGES_CLIENT_ID = '';
  await verifyIdToken('good');
  assert.deepEqual(created.at(-1).clientId, ['web-client']);
  process.env.COGNITO_PAGES_CLIENT_ID = 'pages-client';

  await assert.rejects(verifyIdToken('bad'), /bad token/);

  delete process.env.COGNITO_USER_POOL_ID;
  await assert.rejects(verifyIdToken('good'), /Cognito settings are missing/);
  process.env.COGNITO_USER_POOL_ID = 'us-east-1_test';

  delete process.env.COGNITO_CLIENT_ID;
  delete process.env.COGNITO_PAGES_CLIENT_ID;
  await assert.rejects(verifyIdToken('good'), /Cognito settings are missing/);
  process.env.COGNITO_CLIENT_ID = 'web-client';
  process.env.COGNITO_PAGES_CLIENT_ID = 'pages-client';
});

test('the entry answers health and preflight without a token', async () => {
  const handler = createHandler(okVerify(adminClaims));

  const health = await handler(event('GET', '/api/health'));
  assert.equal(health.statusCode, 200);
  assert.deepEqual(JSON.parse(health.body), { ok: true });

  const options = await handler({ ...event('OPTIONS', '/api/state'), headers: { origin: 'https://andrewbreyen.github.io' } });
  assert.equal(options.statusCode, 204);
  assert.equal(options.headers['access-control-allow-origin'], 'https://andrewbreyen.github.io');
  assert.equal(options.headers.vary, 'Origin');
  assert.equal(options.body, '');

  const mobile = await handler({ ...event('OPTIONS', '/api/state'), headers: { origin: 'capacitor://localhost' } });
  assert.equal(mobile.headers['access-control-allow-origin'], 'capacitor://localhost');

  const blocked = await handler({ ...event('OPTIONS', '/api/state'), headers: { origin: 'https://example.com' } });
  assert.equal(blocked.headers['access-control-allow-origin'], undefined);
});

test('the entry refuses a missing, malformed, or rejected token', async () => {
  const handler = createHandler(okVerify(adminClaims));
  const refused = async response => {
    assert.equal(response.statusCode, 401);
    assert.deepEqual(JSON.parse(response.body), { error: 'Sign in again to continue.' });
  };

  await refused(await handler(event('GET', '/api/state')));
  await refused(await handler(event('GET', '/api/state', 'Basic abc')));
  await refused(await handler({ ...event('GET', '/api/state', 'Bearer abc'), headers: {} }));

  const rejected = createHandler(async () => { throw new Error('expired'); });
  await refused(await rejected(event('GET', '/api/state', 'Bearer abc')));

  const empty = createHandler(async () => undefined);
  await refused(await empty(event('GET', '/api/state', 'Bearer abc')));
});

test('a valid token reaches the routes with its claims', async t => {
  const db = fakeDb({ 'SETTINGS#RESET': { pk: 'HOME#primary', sk: 'SETTINGS#RESET', id: 'reset-1', active: true, leaseUntil: Date.now() + 60_000 } });
  db.install(t);
  const handler = createHandler(okVerify(adminClaims));

  const admin = await handler({ ...event('GET', '/api/state', 'Bearer abc'), queryStringParameters: { inventoryAdmin: '1' } });
  assert.equal(admin.statusCode, 200);
  assert.deepEqual(JSON.parse(admin.body), { inventoryReset: { id: 'reset-1', active: true } });

  const lowerCase = await handler({ ...event('GET', '/api/state', 'bearer abc'), queryStringParameters: { inventoryAdmin: '1' } });
  assert.deepEqual(JSON.parse(lowerCase.body), { inventoryReset: { id: 'reset-1', active: true } });

  const member = createHandler(okVerify({ sub: 'user-2' }));
  const plain = await member({ ...event('GET', '/api/state', 'Bearer abc'), queryStringParameters: { inventoryAdmin: '1' } });
  assert.deepEqual(JSON.parse(plain.body), {});
});

test('a scanner request uses its own token, not Cognito', async t => {
  const db = fakeDb({ 'SETTINGS#SCANNER': { pk: 'HOME#primary', sk: 'SETTINGS#SCANNER', mode: 'add', location: 'Fridge', auditId: 'legacy' } });
  db.install(t);
  const handler = createHandler(okVerify(adminClaims));

  const scan = await handler(event('POST', scannerPath, `Bearer ${scannerToken}`));
  assert.equal(scan.statusCode, 200);
  assert.deepEqual(JSON.parse(scan.body), { status: 'test_scan', message: 'Scan successful' });

  const wrong = await handler(event('POST', scannerPath, `Bearer ${'b'.repeat(64)}`));
  assert.equal(wrong.statusCode, 401);
  assert.deepEqual(JSON.parse(wrong.body), { error: 'Unauthorized.' });

  const none = await handler({ ...event('POST', scannerPath), headers: {} });
  assert.equal(none.statusCode, 401);
});
