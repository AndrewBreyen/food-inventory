import { writeFile, rename } from 'node:fs/promises';
import { readFile } from 'node:fs/promises';
import { applyChange, conditionFailed, testCondition } from './operations.mjs';
import { recordsToState, stateToRecords } from './records.mjs';

// One file holds every record. Reads rebuild the record map from the file, and
// writes apply the whole batch or nothing, then save the file in one rename.
export function jsonStore(filePath) {
  async function records() {
    try {
      return stateToRecords(JSON.parse(await readFile(filePath, 'utf8')));
    } catch {
      return new Map();
    }
  }

  async function save(records) {
    const nextFile = `${filePath}.tmp`;
    await writeFile(nextFile, JSON.stringify(recordsToState(records), null, 2));
    await rename(nextFile, filePath);
  }

  async function readOne({ sk }) {
    return (await records()).get(sk);
  }

  // A file read is always current, so consistentRead is accepted and ignored.
  async function readMany(prefix) {
    return [...(await records())]
      .filter(([sk]) => sk.startsWith(prefix))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, item]) => item);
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
    const next = new Map(await records());
    for (const operation of operations) {
      const current = next.get(operation.sk);
      if (!testCondition(current, operation.if)) throw conditionFailed();
      if (operation.type === 'check') continue;
      if (operation.type === 'delete') {
        next.delete(operation.sk);
      } else if (operation.type === 'put') {
        next.set(operation.sk, { ...operation.item, pk: 'HOME#primary', sk: operation.sk });
      } else if (operation.type === 'update') {
        next.set(operation.sk, { ...applyChange(current, operation), pk: 'HOME#primary', sk: operation.sk });
      } else {
        throw new Error(`Unknown store operation: ${operation.type}`);
      }
    }
    await save(next);
  }

  // One record, updated in place. Used where the caller needs the new record back.
  async function update({ sk }, change) {
    const next = new Map(await records());
    const current = next.get(sk);
    if (!testCondition(current, change.if)) throw conditionFailed();
    const saved = { ...applyChange(current, change), pk: 'HOME#primary', sk };
    next.set(sk, saved);
    await save(next);
    return saved;
  }

  return { readOne, readMany, recentEvents, write, update };
}
