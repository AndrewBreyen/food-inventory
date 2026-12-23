import { createHash } from 'node:crypto';
import { BatchWriteCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';

const batchLimit = 25;
const defaultWait = ms => new Promise(resolve => setTimeout(resolve, ms));

export function assertTableNames(names, settingNames) {
  if (names.some(name => typeof name !== 'string' || !name.trim())) {
    throw new Error(`Set ${settingNames.join(', ')}.`);
  }
  const trimmed = names.map(name => name.trim());
  if (new Set(trimmed).size !== trimmed.length) {
    throw new Error('The table names must all be different.');
  }
  return trimmed;
}

export function itemKey({ pk, sk }) {
  return `${pk}\u0000${sk}`;
}

export function validateItems(items) {
  const keys = new Set();
  for (const item of items) {
    if (typeof item?.pk !== 'string' || !item.pk || typeof item?.sk !== 'string' || !item.sk) {
      throw new Error('Every record needs a text pk and sk.');
    }
    const key = itemKey(item);
    if (keys.has(key)) throw new Error(`Duplicate record key in the copy: ${item.pk} / ${item.sk}.`);
    keys.add(key);
  }
  return items;
}

export function recordKinds(items) {
  const counts = {};
  for (const { sk } of items) {
    const hash = sk.indexOf('#');
    const kind = `${hash === -1 ? sk : sk.slice(0, hash)}#`;
    counts[kind] = (counts[kind] || 0) + 1;
  }
  return counts;
}

export function formatKinds(items) {
  const entries = Object.entries(recordKinds(items)).sort(([a], [b]) => a.localeCompare(b));
  return entries.length ? entries.map(([kind, count]) => `${kind}=${count}`).join(', ') : 'none';
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.keys(value).filter(key => value[key] !== undefined).sort();
    return `{${entries.map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function fingerprint(items) {
  const rows = items.map(canonical).sort();
  return createHash('sha256').update(rows.join('\n')).digest('hex');
}

export function sameItems(expected, actual) {
  if (expected.length !== actual.length) return false;
  const wanted = new Map(expected.map(item => [itemKey(item), canonical(item)]));
  return actual.every(item => wanted.get(itemKey(item)) === canonical(item));
}

export async function scanAll(client, tableName) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const page = await client.send(new ScanCommand({ TableName: tableName, ConsistentRead: true, ExclusiveStartKey }));
    items.push(...(page.Items || []));
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

async function sendBatches(client, tableName, requests, wait) {
  for (let offset = 0; offset < requests.length; offset += batchLimit) {
    let requestItems = { [tableName]: requests.slice(offset, offset + batchLimit) };
    while (Object.keys(requestItems).length) {
      const result = await client.send(new BatchWriteCommand({ RequestItems: requestItems }));
      const pending = result?.UnprocessedItems?.[tableName] || [];
      if (!pending.length) break;
      requestItems = { [tableName]: pending };
      await wait(250);
    }
  }
}

export async function putItems(client, tableName, items, wait = defaultWait) {
  await sendBatches(client, tableName, items.map(Item => ({ PutRequest: { Item } })), wait);
}

export async function deleteItems(client, tableName, keys, wait = defaultWait) {
  await sendBatches(client, tableName, keys.map(Key => ({ DeleteRequest: { Key } })), wait);
}

// Write every source record, then remove target records that are not in the
// source. Without replace, an empty target is required. With replace, old
// records stay in place until their replacements have been written.
export async function syncTables({ client, targets, replace = false, wait = defaultWait }) {
  for (const target of targets) validateItems(target.items);
  if (!replace) {
    for (const { tableName } of targets) {
      const existing = await scanAll(client, tableName);
      if (existing.length) {
        throw new Error(`Destination table ${tableName} is not empty. Pass --replace to replace its records.`);
      }
    }
  }
  const results = [];
  for (const { tableName, items } of targets) {
    await putItems(client, tableName, items, wait);
    let removed = 0;
    if (replace) {
      const wanted = new Set(items.map(itemKey));
      const current = await scanAll(client, tableName);
      const stale = current.filter(item => !wanted.has(itemKey(item)));
      await deleteItems(client, tableName, stale.map(({ pk, sk }) => ({ pk, sk })), wait);
      removed = stale.length;
    }
    const copied = await scanAll(client, tableName);
    if (!sameItems(items, copied)) {
      throw new Error(`Verification failed for ${tableName}: the copied records do not match the source (${items.length} expected, ${copied.length} found).`);
    }
    results.push({ tableName, written: items.length, removed, fingerprint: fingerprint(items) });
  }
  return results;
}
