const { GetCommand, QueryCommand, TransactWriteCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');
const { deleteAllConfirmation } = require('../src/scan-commands.js');
const { scanLocation } = require('../src/locations.js');

const adminGroup = 'inventory-admins';
const prefixes = ['PRODUCT#', 'EVENT#', 'PENDING#', 'EXPIRATION#', 'AUDIT#', 'AUDITSCAN#', 'AUDITMISS#', 'AUDITFEED#'];
const operationId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function isInventoryAdmin(event) {
  const groups = event.requestContext?.authorizer?.jwt?.claims?.['cognito:groups'];
  if (Array.isArray(groups)) return groups.includes(adminGroup);
  return typeof groups === 'string' && groups.replace(/^\[|\]$/g, '').split(',')
    .some(group => group.trim().replace(/^"|"$/g, '') === adminGroup);
}

function inventoryReset(db, table, pk, scannerKey) {
  const Key = { pk, sk: 'SETTINGS#RESET' };
  const resetItem = { TableName: table, Key };
  const read = async () => (await db.send(new GetCommand({ ...resetItem, ConsistentRead: true }))).Item;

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
    const retry = (delay = 0) => json(200, { status: 'deleting', retryAfterMs: delay });
    try {
      let reset = await read();
      if (reset?.id !== id) {
        if (reset?.active || (reset?.id ?? null) !== previousId) {
          return json(409, { error: 'The inventory reset changed. Reopen Admin and try again.' });
        }
        const { Attributes } = await db.send(new UpdateCommand({
          ...resetItem,
          UpdateExpression: 'SET id = :id, #active = :active, prefixIndex = :zero, step = :zero',
          ConditionExpression: reset ? 'id = :previous AND #active = :inactive' : 'attribute_not_exists(pk)',
          ExpressionAttributeNames: { '#active': 'active' },
          ExpressionAttributeValues: {
            ':id': id, ':active': true, ':zero': 0, ...(reset && { ':previous': reset.id, ':inactive': false }),
          },
          ReturnValues: 'ALL_NEW',
        }));
        reset = Attributes;
      }
      if (!reset.active) return completed(reset.id, json);

      const limit = input.singleItem ? 1 : 8;
      for (let index = reset.prefixIndex; index < prefixes.length; index++) {
        const { Items = [], LastEvaluatedKey } = await db.send(new QueryCommand({
          TableName: table, KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
          ExpressionAttributeValues: { ':pk': pk, ':prefix': prefixes[index] },
          ProjectionExpression: 'pk, sk', ConsistentRead: true, Limit: limit,
        }));
        if (!Items.length) continue;
        await db.send(new TransactWriteCommand({ TransactItems: [
          { Update: progress(reset, LastEvaluatedKey ? index : index + 1, true) },
          ...Items.map(Key => ({ Delete: { TableName: table, Key } })),
        ] }));
        return retry();
      }

      await db.send(new TransactWriteCommand({ TransactItems: [
        { Update: progress(reset, prefixes.length, false) },
        { Update: {
          TableName: table, Key: scannerKey, UpdateExpression: 'SET #mode = :add, auditId = :id',
          ExpressionAttributeNames: { '#mode': 'mode' }, ExpressionAttributeValues: { ':add': 'add', ':id': id },
        } },
      ] }));
      return completed(id, json);
    } catch (error) {
      const reasons = error.CancellationReasons?.map(reason => reason.Code) || [];
      if (error.name === 'ConditionalCheckFailedException' ||
          reasons.some(code => code === 'ConditionalCheckFailed' || code === 'TransactionConflict')) return retry(300);
      if (['ProvisionedThroughputExceededException', 'ThrottlingException'].includes(error.name) ||
          reasons.some(code => code === 'ProvisionedThroughputExceeded' || code === 'ThrottlingError')) {
        return json(200, { status: 'deleting', retryAfterMs: 1000, singleItem: true });
      }
      throw error;
    }
  }

  function progress({ id, step }, prefixIndex, active) {
    return {
      ...resetItem,
      UpdateExpression: 'SET prefixIndex = :prefix, step = :next, #active = :active',
      ConditionExpression: 'id = :id AND step = :step AND #active = :running',
      ExpressionAttributeNames: { '#active': 'active' },
      ExpressionAttributeValues: {
        ':id': id, ':step': step, ':next': step + 1, ':prefix': prefixIndex, ':active': active, ':running': true,
      },
    };
  }

  async function completed(id, json) {
    const { Item } = await db.send(new GetCommand({ TableName: table, Key: scannerKey, ConsistentRead: true }));
    return json(200, { status: 'inventory_deleted', mode: 'add', location: scanLocation(Item?.location), auditId: id });
  }

  return { read, writer, advance };
}

module.exports = { inventoryReset, isInventoryAdmin };
