import { GetCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { conditionExpression, updateExpression } from './operations.mjs';

// One record lives in one table, so the sort key prefix picks the table.
const tableFor = (tables, sk) => sk.startsWith('PRODUCT#') ? tables.products
  : sk.startsWith('EVENT#') ? tables.events
    : sk.startsWith('SETTINGS#') ? tables.settings : tables.scans;

// The storage layer that the routes call. This driver turns the shared
// operations into DynamoDB commands; the JSON driver applies the same
// operations to one file.
export function dynamoStore(client, tables, home) {
  const transactionItem = (operation, condition) => {
    const TableName = tableFor(tables, operation.sk);
    const Key = { pk: home, sk: operation.sk };
    const ConditionExpression = condition.text || undefined;
    const names = Object.keys(condition.names).length ? condition.names : undefined;
    const values = Object.keys(condition.values).length ? condition.values : undefined;
    if (operation.type === 'check') {
      return { ConditionCheck: { TableName, Key, ConditionExpression, ExpressionAttributeNames: names, ExpressionAttributeValues: values } };
    }
    if (operation.type === 'delete') {
      return { Delete: { TableName, Key, ConditionExpression, ExpressionAttributeNames: names, ExpressionAttributeValues: values } };
    }
    if (operation.type === 'put') {
      return { Put: { TableName, Item: { pk: home, sk: operation.sk, ...operation.item }, ConditionExpression, ExpressionAttributeNames: names, ExpressionAttributeValues: values } };
    }
    if (operation.type === 'update') {
      const update = updateExpression(operation);
      return { Update: {
        TableName, Key,
        UpdateExpression: update.text,
        ConditionExpression,
        ExpressionAttributeNames: { ...names, ...update.names },
        ExpressionAttributeValues: { ...values, ...update.values },
      } };
    }
    throw new Error(`Unknown store operation: ${operation.type}`);
  };

  const readOne = async ({ pk, sk }, { consistentRead = true } = {}) =>
    (await client.send(new GetCommand({ TableName: tableFor(tables, sk), Key: { pk, sk }, ConsistentRead: consistentRead }))).Item;

  async function readMany(prefix, { consistentRead = true } = {}) {
    const Items = [];
    let ExclusiveStartKey;
    do {
      const page = await client.send(new QueryCommand({
        TableName: tableFor(tables, prefix),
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

  // Newest first. The window starts 20 seconds before the cursor because a scan
  // gets its timestamp before its write lands.
  async function recentEvents(limit, since, { source } = {}) {
    const cursor = Date.parse(since);
    const start = Number.isFinite(cursor) ? new Date(Math.max(0, Math.min(cursor, Date.now()) - 20_000)).toISOString() : null;
    const query = {
      TableName: tables.events,
      KeyConditionExpression: start ? 'pk = :pk AND sk BETWEEN :start AND :end' : 'pk = :pk AND begins_with(sk, :prefix)',
      ExpressionAttributeValues: start ? { ':pk': home, ':start': `EVENT#${start}#`, ':end': 'EVENT$' } : { ':pk': home, ':prefix': 'EVENT#' },
      ConsistentRead: false,
      ScanIndexForward: false,
    };
    if (!source) {
      const { Items = [] } = await client.send(new QueryCommand({ ...query, Limit: limit }));
      return Items;
    }
    // Filter in the driver, after reading, so busy app events cannot fill the
    // query limit and hide scanner events. Keep paging until enough are found.
    const Items = [];
    let ExclusiveStartKey;
    do {
      const page = await client.send(new QueryCommand({ ...query, ExclusiveStartKey }));
      for (const item of page.Items || []) {
        if (item.source !== source) continue;
        Items.push(item);
        if (Items.length >= limit) return Items;
      }
      ExclusiveStartKey = page.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return Items;
  }

  // The whole batch, or nothing.
  const write = async operations => client.send(new TransactWriteCommand({
    TransactItems: operations.map(operation => transactionItem(operation, conditionExpression(operation.if))),
  }));

  // One record, updated in place. Returns the new record.
  async function update({ sk }, change) {
    const condition = conditionExpression(change.if);
    const expression = updateExpression(change);
    const { Attributes } = await client.send(new UpdateCommand({
      TableName: tableFor(tables, sk),
      Key: { pk: home, sk },
      UpdateExpression: expression.text,
      ConditionExpression: condition.text || undefined,
      ExpressionAttributeNames: { ...condition.names, ...expression.names },
      ExpressionAttributeValues: { ...condition.values, ...expression.values },
      ReturnValues: 'ALL_NEW',
    }));
    return Attributes;
  }

  return { readOne, readMany, recentEvents, write, update };
}
