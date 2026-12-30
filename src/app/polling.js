// Background refresh delays in milliseconds. Idle clients ask the server less often.
export const pollEvery = {
  inventory: 20_000,
  scannerSettings: 15_000,
  scannerEvents: 2500,
  scannerEventsIdleMax: 10_000,
  auditFeed: 1250,
  auditFeedIdle: 5000,
  auditFeedIdleAfter: 15_000,
  auditFeedStopAfter: 60_000,
};

// Scanner event checks run fast after a change and slow down while idle.
export function nextScannerEventsDelay(current, changed) {
  if (changed) return pollEvery.scannerEvents;
  return Math.min(current * 2, pollEvery.scannerEventsIdleMax);
}

// The audit feed slows after a quiet spell. A delay of 0 stops the check.
export function auditFeedDelay(idleFor) {
  if (idleFor >= pollEvery.auditFeedStopAfter) return 0;
  if (idleFor >= pollEvery.auditFeedIdleAfter) return pollEvery.auditFeedIdle;
  return pollEvery.auditFeed;
}
