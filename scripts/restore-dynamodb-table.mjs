import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { BatchWriteCommand, DynamoDBDocumentClient, QueryCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';

if (!process.argv.includes('--replace-old-household-data')) {
  throw new Error('Refusing to replace the old household records. Pass --replace-old-household-data to continue.');
}

const oldTable = process.env.OLD_TABLE_NAME;
const sourceTables = [
  process.env.PRODUCTS_TABLE_NAME,
  process.env.EVENTS_TABLE_NAME,
  process.env.SCANS_TABLE_NAME,
  process.env.SETTINGS_TABLE_NAME,
];
if (!oldTable || sourceTables.some(name => !name)) {
  throw new Error('Set OLD_TABLE_NAME and all four source table names.');
}
if (new Set([oldTable, ...sourceTables]).size !== 5) {
  throw new Error('The old table and source tables must all be different.');
}

const household = 'HOME#primary';
const client = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });

async function scanHousehold(tableName) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const page = await client.send(new ScanCommand({
      TableName: tableName,
      FilterExpression: 'pk = :pk',
      ExpressionAttributeValues: { ':pk': household },
      ExclusiveStartKey,
    }));
    items.push(...(page.Items || []));
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

async function writeRequests(tableName, requests) {
  for (let offset = 0; offset < requests.length; offset += 25) {
    let requestItems = { [tableName]: requests.slice(offset, offset + 25) };
    while (Object.keys(requestItems).length) {
      const result = await client.send(new BatchWriteCommand({ RequestItems: requestItems }));
      requestItems = Object.fromEntries(Object.entries(result.UnprocessedItems || {}).filter(([, pending]) => pending.length));
      if (Object.keys(requestItems).length) await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
}

const copiedItems = [];
for (const tableName of sourceTables) copiedItems.push(...await scanHousehold(tableName));
if (!copiedItems.length) throw new Error('All four source tables are empty; refusing to clear the old table.');

const oldItems = [];
let ExclusiveStartKey;
do {
  const page = await client.send(new QueryCommand({
    TableName: oldTable,
    KeyConditionExpression: 'pk = :pk',
    ExpressionAttributeValues: { ':pk': household },
    ProjectionExpression: 'pk, sk',
    ExclusiveStartKey,
  }));
  oldItems.push(...(page.Items || []));
  ExclusiveStartKey = page.LastEvaluatedKey;
} while (ExclusiveStartKey);

await writeRequests(oldTable, oldItems.map(Key => ({ DeleteRequest: { Key } })));
await writeRequests(oldTable, copiedItems.map(Item => ({ PutRequest: { Item } })));
console.log(`Restored ${copiedItems.length} records to ${oldTable}; replaced ${oldItems.length} existing household records.`);
