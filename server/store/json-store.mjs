import { writeFile, rename, readFile } from 'node:fs/promises';
import { resolveSpace, spaces } from '../../src/spaces.js';
import { applyChange, conditionFailed, testCondition } from './operations.mjs';
import { recordsToState, stateToRecords } from './records.mjs';

const foodPk = spaces.food.pk;
const keyFor = (pk, sk) => `${pk}\u0000${sk}`;
const writeQueues = new Map();

// Food and Home use separate store objects for the same file. Run each
// load-change-save step in order so one space cannot overwrite the other.
function serializeWrite(filePath, task) {
  const previous = writeQueues.get(filePath) || Promise.resolve();
  const current = previous.catch(() => {}).then(task);
  writeQueues.set(filePath, current);
  return current.finally(() => {
    if (writeQueues.get(filePath) === current) writeQueues.delete(filePath);
  });
}

function loadRecords(parsed) {
  const records = new Map();
  if (!parsed || typeof parsed !== 'object') return records;
  const addState = (state, pk) => {
    for (const [sk, item] of stateToRecords(state, pk)) records.set(keyFor(pk, sk), item);
  };
  // Top-level fields stay the Food state, so older data files keep working.
  addState(parsed, foodPk);
  for (const [id, state] of Object.entries(parsed.spaces || {})) {
    const space = resolveSpace(id);
    if (space && space.pk !== foodPk) addState(state, space.pk);
  }
  return records;
}

function recordsToFile(records) {
  const group = pk => new Map([...records.values()].filter(item => item.pk === pk).map(item => [item.sk, item]));
  const output = recordsToState(group(foodPk));
  const extra = {};
  for (const space of Object.values(spaces)) {
    if (space.pk === foodPk) continue;
    const spaceRecords = group(space.pk);
    if (spaceRecords.size) extra[space.id] = recordsToState(spaceRecords);
  }
  return Object.keys(extra).length ? { ...output, spaces: extra } : output;
}

// One file holds every record. Each store instance is bound to one space, so
// reads and writes stay inside that space while the file keeps both spaces.
export function jsonStore(filePath, pk = foodPk) {
  async function records() {
    try {
      return loadRecords(JSON.parse(await readFile(filePath, 'utf8')));
    } catch {
      return new Map();
    }
  }

  async function save(records) {
    const nextFile = `${filePath}.tmp`;
    await writeFile(nextFile, JSON.stringify(recordsToFile(records), null, 2));
    await rename(nextFile, filePath);
  }

  async function readOne({ sk }) {
    return (await records()).get(keyFor(pk, sk));
  }

  // A file read is always current, so consistentRead is accepted and ignored.
  async function readMany(prefix) {
    return [...(await records()).values()]
      .filter(item => item.pk === pk && item.sk.startsWith(prefix))
      .sort((a, b) => a.sk.localeCompare(b.sk));
  }

  // Newest first, with the same 20 second overlap window as the DynamoDB driver.
  async function recentEvents(limit, since, { source } = {}) {
    const cursor = Date.parse(since);
    const start = Number.isFinite(cursor) ? new Date(Math.max(0, Math.min(cursor, Date.now()) - 20_000)).toISOString() : null;
    return (await readMany('EVENT#'))
      .filter(event => !start || event.at >= start)
      .filter(event => !source || event.source === source)
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, limit);
  }

  // Each operation is put, update, delete or check. Any failed condition stops
  // the whole batch and leaves the file as it was.
  async function write(operations) {
    return serializeWrite(filePath, async () => {
      const next = new Map(await records());
      for (const operation of operations) {
        const key = keyFor(pk, operation.sk);
        const current = next.get(key);
        if (!testCondition(current, operation.if)) throw conditionFailed();
        if (operation.type === 'check') continue;
        if (operation.type === 'delete') {
          next.delete(key);
        } else if (operation.type === 'put') {
          next.set(key, { ...operation.item, pk, sk: operation.sk });
        } else if (operation.type === 'update') {
          next.set(key, { ...applyChange(current, operation), pk, sk: operation.sk });
        } else {
          throw new Error(`Unknown store operation: ${operation.type}`);
        }
      }
      await save(next);
    });
  }

  // One record, updated in place. Used where the caller needs the new record back.
  async function update({ sk }, change) {
    return serializeWrite(filePath, async () => {
      const next = new Map(await records());
      const key = keyFor(pk, sk);
      const current = next.get(key);
      if (!testCondition(current, change.if)) throw conditionFailed();
      const saved = { ...applyChange(current, change), pk, sk };
      next.set(key, saved);
      await save(next);
      return saved;
    });
  }

  return { readOne, readMany, recentEvents, write, update };
}
