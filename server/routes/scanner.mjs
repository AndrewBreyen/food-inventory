import { randomUUID } from 'node:crypto';
import { scanLocation, scanLocations } from '../../src/locations.js';
import { legacyAuditId } from '../../src/scan-commands.js';
import { currentScannerMode, json, scannerModeKey, store } from './shared.mjs';
import { commitScan, isConditionalFailure } from './transactions.mjs';

export const scannerModeLabels = new Map([
  ['PANTRY-MODE-ADD', { mode: 'add' }],
  ['PANTRY-MODE-REMOVE', { mode: 'remove' }],
  ['PANTRY-MODE-AUDIT', { mode: 'audit' }],
  ['PANTRY-MODE-EXPIRATION', { mode: 'expiration' }],
  ...scanLocations.map(location => [`PANTRY-MODE-${location.toUpperCase()}`, { mode: 'add', location }]),
]);

export function setScannerMode(write, { mode, location }, receipt) {
  const change = { type: 'update', sk: scannerModeKey.sk, set: location ? { mode, location } : { mode } };
  return commitScan(write, receipt, async () => {
    const settings = location ? { mode, location } : await currentScannerMode();
    return { status: 'mode_changed', ...settings };
  }, change);
}

export async function stopAudit(expectedAuditId) {
  if (typeof expectedAuditId !== 'string') return json(400, { error: 'The current audit ID is required.' });
  const auditId = randomUUID();
  const legacy = expectedAuditId === legacyAuditId;
  try {
    const saved = await store.update(scannerModeKey, {
      set: { mode: 'add', auditId },
      if: { mode: 'audit', ...(legacy ? { missing: ['auditId'] } : { auditId: expectedAuditId }) },
    });
    return json(200, { status: 'audit_stopped', mode: 'add', location: scanLocation(saved.location), auditId, auditMisses: [], auditScans: [] });
  } catch (error) {
    if (isConditionalFailure(error)) {
      return json(409, { error: 'This audit has already ended or the scanner mode changed.' });
    }
    throw error;
  }
}
