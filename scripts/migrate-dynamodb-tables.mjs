import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { BatchWriteCommand, DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';

const source = process.env.SOURCE_TABLE_NAME;
const targets = {
  products: process.env.PRODUCTS_TABLE_NAME,
  events: process.env.EVENTS_TABLE_NAME,
  scans: process.env.SCANS_TABLE_NAME,
  settings: process.env.SETTINGS_TABLE_NAME,
};
if (!source || Object.values(targets).some(name => !name)) {
  throw new Error('Set SOURCE_TABLE_NAME and all four destination table names.');
}
if (new Set([source, ...Object.values(targets)]).size !== 5) {
  throw new Error('The source and destination tables must all be different.');
}

const client = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
const destinationFor = item => item.sk.startsWith('PRODUCT#') ? targets.products
  : item.sk.startsWith('EVENT#') ? targets.events
    : item.sk.startsWith('SETTINGS#') ? targets.settings : targets.scans;
const counts = Object.fromEntries(Object.keys(targets).map(key => [key, 0]));

async function writeBatch(tableName, items) {
  for (let offset = 0; offset < items.length; offset += 25) {
    let requestItems = { [tableName]: items.slice(offset, offset + 25).map(Item => ({ PutRequest: { Item } })) };
    while (Object.keys(requestItems).length) {
      const result = await client.send(new BatchWriteCommand({ RequestItems: requestItems }));
      requestItems = Object.fromEntries(Object.entries(result.UnprocessedItems || {}).filter(([, requests]) => requests.length));
      if (Object.keys(requestItems).length) await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
}

let ExclusiveStartKey;
do {
  const page = await client.send(new ScanCommand({ TableName: source, ExclusiveStartKey }));
  const grouped = new Map(Object.values(targets).map(tableName => [tableName, []]));
  for (const item of page.Items || []) {
    if (item.pk !== 'HOME#primary' || typeof item.sk !== 'string') continue;
    grouped.get(destinationFor(item)).push(item);
  }
  for (const [tableName, items] of grouped) {
    await writeBatch(tableName, items);
    const key = Object.keys(targets).find(name => targets[name] === tableName);
    counts[key] += items.length;
  }
  ExclusiveStartKey = page.LastEvaluatedKey;
} while (ExclusiveStartKey);

console.log(`Copied records: ${Object.entries(counts).map(([name, count]) => `${name}=${count}`).join(', ')}`);
