const { GetCommand, QueryCommand, TransactWriteCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');
const { deleteAllConfirmation, inventoryResetBatchSize } = require('../src/scan-commands.js');
const { scanLocation } = require('../src/locations.js');

const adminGroup = 'inventory-admins';
const recordsToClear = [
  ['PRODUCT#', 'products', 'products'], ['EVENT#', 'stock history', 'events'], ['PENDING#', 'pending scans', 'scans'], ['EXPIRATION#', 'expiration scans', 'scans'],
  ['AUDIT#', 'audit results', 'scans'], ['AUDITSCAN#', 'audit results', 'scans'], ['AUDITMISS#', 'audit results', 'scans'], ['AUDITFEED#', 'audit results', 'scans'],
  ['SCAN#', 'scan replay receipts', 'scans'],
];
const operationId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const leaseMs = 60_000;

function resetInProgress(reset, now = Date.now()) {
  return Boolean(reset?.active && reset.leaseUntil > now);
}

function isInventoryAdmin(event) {
  const groups = event.requestContext?.authorizer?.jwt?.claims?.['cognito:groups'];
  if (Array.isArray(groups)) return groups.includes(adminGroup);
  return typeof groups === 'string' && groups.replace(/^\[|\]$/g, '').split(',')
    .some(group => group.trim().replace(/^"|"$/g, '') === adminGroup);
}

function inventoryReset(db, tables, pk, scannerKey) {
  const Key = { pk, sk: 'SETTINGS#RESET' };
  const resetItem = { TableName: tables.settings, Key };
  const read = async () => (await db.send(new GetCommand({ ...resetItem, ConsistentRead: true }))).Item;

  async function beforeWrite() {
    const reset = await read();
    const now = Date.now();
    if (!reset?.active || resetInProgress(reset, now)) return reset;
    try {
      const { Attributes } = await db.send(new UpdateCommand({
        ...resetItem,
        UpdateExpression: 'SET #active = :inactive, stopped = :running REMOVE leaseUntil',
        ConditionExpression: 'id = :id AND #active = :running AND (attribute_not_exists(leaseUntil) OR leaseUntil <= :now)',
        ExpressionAttributeNames: { '#active': 'active' },
        ExpressionAttributeValues: { ':id': reset.id, ':inactive': false, ':running': true, ':now': now },
        ReturnValues: 'ALL_NEW',
      }));
      return Attributes;
    } catch (error) {
      if (error.name === 'ConditionalCheckFailedException') return read();
      throw error;
    }
  }

  // A writer must use the reset ID it read before touching inventory. This also fences writers
  // that started before a reset and only reach their transaction after deletion finishes.
  function writer(reset) {
    const condition = reset ? {
      ConditionExpression: 'id = :id AND #active = :inactive',
      ExpressionAttributeNames: { '#active': 'active' },
      ExpressionAttributeValues: { ':id': reset.id, ':inactive': false },
    } : { ConditionExpression: 'attribute_not_exists(pk)' };
    return operations => db.send(new TransactWriteCommand({
      TransactItems: [...operations, { ConditionCheck: { ...resetItem, ...condition } }],
    }));
  }

  async function advance(input, json) {
    const { confirmation, id, previousId } = input;
    if (confirmation !== deleteAllConfirmation || typeof id !== 'string' || !operationId.test(id) ||
        (previousId !== null && (typeof previousId !== 'string' || !operationId.test(previousId)))) {
      return json(400, { error: `Type ${deleteAllConfirmation} to confirm.` });
    }
    const limit = Number.isInteger(input.batchSize) ? Math.max(1, Math.min(inventoryResetBatchSize, input.batchSize)) : input.singleItem ? 1 : inventoryResetBatchSize;
    const retry = detail => json(200, { status: 'deleting', ...detail });
    try {
      let reset = await read();
      if (reset?.id !== id) {
        const now = Date.now();
        if (resetInProgress(reset, now) || (reset?.id ?? null) !== previousId) {
          return json(409, { error: 'The inventory reset changed. Reopen Admin and try again.' });
        }
        const { Attributes } = await db.send(new UpdateCommand({
          ...resetItem,
          UpdateExpression: 'SET id = :id, #active = :active, prefixIndex = :zero, step = :zero, leaseUntil = :leaseUntil REMOVE scannerLocation, stopped',
          ConditionExpression: reset ? 'id = :previous AND (#active = :inactive OR attribute_not_exists(leaseUntil) OR leaseUntil <= :now)' : 'attribute_not_exists(pk)',
          ExpressionAttributeNames: { '#active': 'active' },
          ExpressionAttributeValues: {
            ':id': id, ':active': true, ':zero': 0, ':leaseUntil': now + leaseMs,
            ...(reset && { ':previous': reset.id, ':inactive': false, ':now': now }),
          },
          ReturnValues: 'ALL_NEW',
        }));
        reset = Attributes;
      }
      if (!reset.active && !reset.stopped) return completed(reset.id, reset.scannerLocation, json);
      if (!resetInProgress(reset)) {
        return json(409, { error: 'Clearing stopped after inactivity. You can scan again or start a new reset from Admin.' });
      }

      for (let index = reset.prefixIndex; index < recordsToClear.length; index++) {
        const [prefix, phase, tableName] = recordsToClear[index];
        const { Items = [], LastEvaluatedKey } = await db.send(new QueryCommand({
          TableName: tables[tableName], KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
          ExpressionAttributeValues: { ':pk': pk, ':prefix': prefix },
          ProjectionExpression: 'pk, sk', ConsistentRead: true, Limit: limit,
        }));
        if (!Items.length) continue;
        await db.send(new TransactWriteCommand({ TransactItems: [
          { Update: progress(reset, LastEvaluatedKey ? index : index + 1) },
          ...Items.map(Key => ({ Delete: { TableName: tables[tableName], Key } })),
        ] }));
        return retry({ phase, deleted: Items.length });
      }

      const { Item: scanner } = await db.send(new GetCommand({ TableName: tables.settings, Key: scannerKey, ConsistentRead: true }));
      const location = scanLocation(scanner?.location) ?? null;
      await db.send(new TransactWriteCommand({ TransactItems: [
        { Update: progress(reset, recordsToClear.length, location) },
        { Update: {
          TableName: tables.settings, Key: scannerKey, UpdateExpression: 'SET #mode = :add, auditId = :id',
          ExpressionAttributeNames: { '#mode': 'mode' }, ExpressionAttributeValues: { ':add': 'add', ':id': id },
        } },
      ] }));
      return completed(id, location, json);
    } catch (error) {
      const reasons = error.CancellationReasons?.map(reason => reason.Code) || [];
      if (error.name === 'ConditionalCheckFailedException' ||
          reasons.some(code => code === 'ConditionalCheckFailed' || code === 'TransactionConflict')) return retry({ retryAfterMs: 300 });
      if (['ProvisionedThroughputExceededException', 'ThrottlingException'].includes(error.name) ||
          reasons.some(code => code === 'ProvisionedThroughputExceeded' || code === 'ThrottlingError')) {
        return retry({ retryAfterMs: 1000, batchSize: Math.max(1, Math.floor(limit / 2)), singleItem: true });
      }
      throw error;
    }
  }

  function progress({ id, step }, prefixIndex, location) {
    const active = location === undefined;
    const now = Date.now();
    return {
      ...resetItem,
      UpdateExpression: `SET prefixIndex = :prefix, step = :next, #active = :active, ${active ? 'leaseUntil = :leaseUntil' : 'scannerLocation = :location REMOVE leaseUntil'}`,
      ConditionExpression: 'id = :id AND step = :step AND #active = :running AND leaseUntil > :now',
      ExpressionAttributeNames: { '#active': 'active' },
      ExpressionAttributeValues: {
        ':id': id, ':step': step, ':next': step + 1, ':prefix': prefixIndex, ':active': active, ':running': true, ':now': now,
        ...(active ? { ':leaseUntil': now + leaseMs } : { ':location': location }),
      },
    };
  }

  function completed(id, location, json) {
    return json(200, { status: 'inventory_deleted', mode: 'add', location: location ?? undefined, auditId: id });
  }

  return { read, beforeWrite, writer, advance };
}

module.exports = { inventoryReset, isInventoryAdmin, resetInProgress };
