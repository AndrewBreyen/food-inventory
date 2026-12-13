import { json } from './shared.mjs';

// A conditional write failed because another writer got there first.
export const isConditionalFailure = error =>
  error.name === 'ConditionalCheckFailedException' || error.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed';

// A transaction lost a race, so the caller can read again and retry.
export const canRetryTransaction = error =>
  error.name === 'TransactionCanceledException' && error.CancellationReasons?.some(
    reason => reason.Code === 'ConditionalCheckFailed' || reason.Code === 'TransactionConflict',
  );

// The one-week record that makes a repeated scanner event a duplicate.
export function scanReceipt(eventId) {
  return {
    type: 'put',
    sk: `SCAN#${eventId}`,
    item: { expiresAt: Math.floor(Date.now() / 1000) + 7 * 86400 },
    if: { exists: false },
  };
}

export function isDuplicateScan(error, receipt) {
  return receipt && error.name === 'TransactionCanceledException'
    && error.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed';
}

// Writes the scan and its receipt together. A repeated scanner event is a duplicate.
export async function commitScan(write, receipt, result, ...operations) {
  if (receipt) operations.unshift(receipt);
  try {
    await write(operations);
  } catch (error) {
    if (isDuplicateScan(error, receipt)) return json(200, { status: 'duplicate' });
    throw error;
  }
  return json(200, typeof result === 'function' ? await result() : result);
}
