// Copy the four old inventory tables into the one-table layout.
//
//   PRODUCTS_TABLE_NAME=... EVENTS_TABLE_NAME=... SCANS_TABLE_NAME=... SETTINGS_TABLE_NAME=... \
//   INVENTORY_TABLE_NAME=... npm run migrate:dynamo
//
// The destination must be empty. For the final copy, pause writes and add
// --replace so records that are no longer in the old tables are removed.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { assertTableNames, formatKinds, scanAll, syncTables, validateItems } from './dynamo-copy.mjs';

export const migrationSettingNames = [
  'PRODUCTS_TABLE_NAME', 'EVENTS_TABLE_NAME', 'SCANS_TABLE_NAME', 'SETTINGS_TABLE_NAME', 'INVENTORY_TABLE_NAME',
];

export function migrationTables(env = process.env) {
  const [products, events, scans, settings, target] = assertTableNames(
    migrationSettingNames.map(name => env[name]),
    migrationSettingNames,
  );
  return { sources: { products, events, scans, settings }, target };
}

export async function copyToSingleTable({ client, env = process.env, replace = false, wait, log = console.log }) {
  const { sources, target } = migrationTables(env);
  const items = [];
  for (const tableName of Object.values(sources)) items.push(...await scanAll(client, tableName));
  if (!items.length) throw new Error('The four source tables are empty; refusing to change the destination table.');
  validateItems(items);
  const [result] = await syncTables({ client, targets: [{ tableName: target, items }], replace, wait });
  log(`Copied and verified ${result.written} records in ${target} (${formatKinds(items)}, sha256 ${result.fingerprint.slice(0, 12)}). Removed ${result.removed} stale records.`);
  return { ...result, items };
}

function readOptions(argv) {
  const unknown = argv.filter(flag => flag !== '--replace');
  if (unknown.length) throw new Error(`Unknown option: ${unknown[0]}. Use --replace to replace records in the destination table.`);
  return { replace: argv.includes('--replace') };
}

async function main() {
  const { replace } = readOptions(process.argv.slice(2));
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
  await copyToSingleTable({ client, replace });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
