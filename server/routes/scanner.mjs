import { randomUUID } from 'node:crypto';
import { scanLocation } from '../../src/locations.js';
import { legacyAuditId } from '../../src/scan-commands.js';
import { currentScannerMode, currentSpace, json, scannerModeKey, store } from './shared.mjs';
import { commitScan, isConditionalFailure } from './transactions.mjs';

const modeLabels = {
  ADD: { mode: 'add' },
  REMOVE: { mode: 'remove' },
  AUDIT: { mode: 'audit' },
  WASTE: { mode: 'waste' },
};

export function scannerModeLabel(barcode) {
  const code = String(barcode || '').replace(/\s/g, '').toUpperCase();
  if (!code.startsWith('PANTRY-MODE-')) return null;
  const key = code.slice('PANTRY-MODE-'.length);
  if (modeLabels[key]) return modeLabels[key];
  const location = currentSpace().locations.find(item => item.toUpperCase() === key);
  return location ? { mode: 'add', location } : null;
}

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
    return json(200, { status: 'audit_stopped', mode: 'add', location: scanLocation(saved.location, currentSpace()), auditId, auditMisses: [], auditScans: [] });
  } catch (error) {
    if (isConditionalFailure(error)) {
      return json(409, { error: 'This audit has already ended or the scanner mode changed.' });
    }
    throw error;
  }
}
