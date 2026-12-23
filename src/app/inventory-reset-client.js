import { api, canRetryRequest, cloudAuth, wait } from '../services/api.js';
import { apiPath, defaultSpaceId } from '../spaces.js';
import { inventoryResetBatchSize } from '../scan-commands.js';

// Deletes the inventory in batches until the server says it is done.
// The server can ask for a smaller batch and a pause when it is busy.
// The last argument lets a test pass in a fake server and a fake clock.
export async function clearInventory(request, showProgress, options = {}) {
  const send = options.api ?? api;
  const retryable = options.canRetryRequest ?? canRetryRequest;
  const cloud = options.cloudAuth ?? cloudAuth;
  const pause = options.wait ?? wait;
  const spaceId = options.spaceId ?? defaultSpaceId;
  let batchSize = inventoryResetBatchSize;
  let successfulBatches = 0;
  let removed = 0;
  let retries = 0;
  let cleared;
  while (!cleared) {
    let result;
    try {
      result = await send(apiPath(spaceId, '/api/scans'), {
        method: 'POST', body: JSON.stringify({ ...request, action: 'delete_all_inventory', batchSize }),
      });
      retries = 0;
    } catch (error) {
      if (!cloud || !retryable(error) || retries === 4) throw error;
      showProgress('Reconnecting to confirm the reset…');
      await pause(750 * 2 ** retries++);
      continue;
    }
    if (result.status === 'inventory_deleted') {
      cleared = result;
    } else if (result.status === 'deleting') {
      if (result.batchSize) {
        batchSize = result.batchSize;
        successfulBatches = 0;
      }
      if (result.deleted) {
        removed += result.deleted;
        showProgress(`Clearing ${result.phase}… ${removed} records removed.`);
        if (batchSize < inventoryResetBatchSize && ++successfulBatches >= 4) {
          batchSize += 1;
          successfulBatches = 0;
        }
      }
      if (result.retryAfterMs) await pause(result.retryAfterMs);
    } else {
      throw new Error('The server did not confirm that inventory was cleared.');
    }
  }
  return { cleared, removed };
}
