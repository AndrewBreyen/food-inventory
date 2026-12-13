import { randomUUID } from 'node:crypto';
import { deleteAllConfirmation } from '../../src/scan-commands.js';

const prefixes = ['PRODUCT#', 'EVENT#', 'PENDING#', 'EXPIRATION#', 'SCAN#', 'AUDIT#', 'AUDITSCAN#', 'AUDITMISS#', 'AUDITFEED#'];

// The local file needs no lease or batches: one write clears everything and
// starts a new audit, so the client gets the same answer in one call.
export function jsonReset(store) {
  return {
    read: async () => null,
    beforeWrite: async () => null,
    advance: async (input, json) => {
      if (input.confirmation !== deleteAllConfirmation) {
        return json(400, { error: `Type ${deleteAllConfirmation} to confirm.` });
      }
      const auditId = randomUUID();
      const operations = [];
      for (const prefix of prefixes) {
        for (const item of await store.readMany(prefix)) {
          operations.push({ type: 'delete', sk: item.sk });
        }
      }
      // The new audit starts on add and keeps the destination the scanner used.
      const settings = await store.readOne({ sk: 'SETTINGS#SCANNER' });
      const location = settings?.location;
      operations.push({ type: 'put', sk: 'SETTINGS#SCANNER', item: { mode: 'add', auditId, ...(location ? { location } : {}) } });
      await store.write(operations);
      return json(200, { status: 'inventory_deleted', mode: 'add', location, auditId });
    },
  };
}
