import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyChange, conditionExpression, conditionFailed, testCondition, updateExpression,
} from '../server/store/operations.mjs';

const record = { id: 'p1', revision: 'rev-1', count: 2, lastSeenAt: '2026-06-01', location: 'Fridge' };

test('a missing condition always matches', () => {
  assert.equal(testCondition(record, null), true);
  assert.equal(testCondition(undefined, undefined), true);
});

test('a condition checks the fields that are set', () => {
  assert.equal(testCondition(record, { revision: 'rev-1' }), true);
  assert.equal(testCondition(record, { revision: 'rev-2' }), false);
  assert.equal(testCondition(record, { id: 'p1', count: 2, lastSeenAt: '2026-06-01', location: 'Fridge' }), true);
  assert.equal(testCondition(record, { count: 3 }), false);
  assert.equal(testCondition(record, { exists: true }), true);
  assert.equal(testCondition(record, { exists: false }), false);
  assert.equal(testCondition({ ...record, revision: undefined }, { noRevision: true }), true);
  assert.equal(testCondition(record, { noRevision: true }), false);
  assert.equal(testCondition(record, { missing: ['auditId'] }), true);
  assert.equal(testCondition({ ...record, auditId: 'a1' }, { missing: ['auditId'] }), false);
});

test('a missing record only matches the not-exists condition', () => {
  assert.equal(testCondition(undefined, { exists: false }), true);
  assert.equal(testCondition(undefined, { exists: false, id: 'p1' }), false);
  assert.equal(testCondition(undefined, { id: 'p1' }), false);
});

test('a condition becomes one AND expression with its own names and values', () => {
  const { text, names, values } = conditionExpression({ exists: true, revision: 'rev-1', count: 2, location: 'Fridge' });
  assert.equal(text, 'attribute_exists(pk) AND #cRevision = :c0 AND #cCount = :c1 AND #cLocation = :c2');
  assert.deepEqual(names, { '#cRevision': 'revision', '#cCount': 'count', '#cLocation': 'location' });
  assert.deepEqual(values, { ':c0': 'rev-1', ':c1': 2, ':c2': 'Fridge' });
  assert.deepEqual(conditionExpression(null), { text: '', names: {}, values: {} });
});

test('a change becomes SET, ADD and REMOVE sections', () => {
  const { text, names, values } = updateExpression({
    set: { lastSeenAt: 'now', delta: 0 },
    ifNotExists: { id: 'new', requestedAt: 'now' },
    add: { count: 1 },
    remove: ['stopped'],
  });
  assert.equal(text, 'SET #uLastSeenAt = :u0, #uDelta = :u1, #uId = if_not_exists(#uId, :u2), #uRequestedAt = if_not_exists(#uRequestedAt, :u3) ADD #uCount :u4 REMOVE #uStopped');
  assert.equal(names['#uId'], 'id');
  assert.deepEqual(values, { ':u0': 'now', ':u1': 0, ':u2': 'new', ':u3': 'now', ':u4': 1 });
  assert.equal(updateExpression({}).text, '');
});

test('a change is applied to a copy of the record', () => {
  const next = applyChange(record, {
    ifNotExists: { id: 'ignored', firstSeenAt: 'first' },
    set: { lastSeenAt: 'later' },
    add: { count: 3 },
    remove: ['location'],
  });
  assert.deepEqual(next, { id: 'p1', revision: 'rev-1', count: 5, lastSeenAt: 'later', firstSeenAt: 'first' });
  assert.equal(record.lastSeenAt, '2026-06-01');
  assert.deepEqual(applyChange(undefined, { set: { count: 1 } }), { count: 1 });
});

test('a failed condition looks like a lost transaction', () => {
  const error = conditionFailed();
  assert.equal(error.name, 'TransactionCanceledException');
  assert.equal(error.CancellationReasons[0].Code, 'ConditionalCheckFailed');
});
