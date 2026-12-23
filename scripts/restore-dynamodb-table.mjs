// Roll back from the one-table layout into the four old inventory tables.
//
//   INVENTORY_TABLE_NAME=... PRODUCTS_TABLE_NAME=... EVENTS_TABLE_NAME=... \
//   SCANS_TABLE_NAME=... SETTINGS_TABLE_NAME=... npm run restore:dynamo -- --replace
//
// The four old tables must be empty unless --replace is passed. With --replace,
// the old tables are synchronized to match the source before the switch back.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { assertTableNames, formatKinds, scanAll, syncTables, validateItems } from './dynamo-copy.mjs';

export const rollbackSettingNames = [
  'PRODUCTS_TABLE_NAME', 'EVENTS_TABLE_NAME', 'SCANS_TABLE_NAME', 'SETTINGS_TABLE_NAME', 'INVENTORY_TABLE_NAME',
];

export function rollbackTables(env = process.env) {
  const [products, events, scans, settings, source] = assertTableNames(
    rollbackSettingNames.map(name => env[name]),
    rollbackSettingNames,
  );
  return { source, targets: { products, events, scans, settings } };
}

export function rollbackTarget(item) {
  if (item.sk.startsWith('PRODUCT#')) return 'products';
  if (item.sk.startsWith('EVENT#')) return 'events';
  if (item.sk.startsWith('SETTINGS#')) return 'settings';
  return 'scans';
}

export async function restoreFourTables({ client, env = process.env, replace = false, wait, log = console.log }) {
  const { source, targets } = rollbackTables(env);
  const items = await scanAll(client, source);
  if (!items.length) throw new Error(`The source table ${source} is empty; refusing to change the four old tables.`);
  validateItems(items);
  const groups = { products: [], events: [], scans: [], settings: [] };
  for (const item of items) groups[rollbackTarget(item)].push(item);
  const results = await syncTables({
    client,
    targets: Object.entries(targets).map(([kind, tableName]) => ({ tableName, items: groups[kind] })),
    replace,
    wait,
  });
  const summary = results.map(({ tableName, written, removed, fingerprint: digest }) =>
    `${tableName}: ${written} verified (sha256 ${digest.slice(0, 12)}), ${removed} removed`).join('; ');
  log(`Restored ${items.length} records from ${source} (${formatKinds(items)}). ${summary}.`);
  return { items, results };
}

function readOptions(argv) {
  const unknown = argv.filter(flag => flag !== '--replace');
  if (unknown.length) throw new Error(`Unknown option: ${unknown[0]}. Use --replace to replace records in the old tables.`);
  return { replace: argv.includes('--replace') };
}

async function main() {
  const { replace } = readOptions(process.argv.slice(2));
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
  await restoreFourTables({ client, replace });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
