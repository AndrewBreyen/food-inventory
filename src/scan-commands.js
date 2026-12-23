import { spaces } from './spaces.js';

export const testScanBarcode = 'PANTRY-TEST-SCAN';
export const testScanResult = { status: 'test_scan', message: 'Scan successful' };
export const scannerModeOptions = [
  { id: 'add', label: 'Add', buttonLabel: '＋ Add', submitLabel: 'Add item' },
  { id: 'remove', label: 'Remove', buttonLabel: '− Remove', submitLabel: 'Remove item' },
  { id: 'audit', label: 'Audit', buttonLabel: 'Audit', submitLabel: 'Check barcode' },
  { id: 'waste', label: 'Waste', buttonLabel: 'Waste', submitLabel: 'Waste item' },
];
export const scanModes = scannerModeOptions.map(option => option.id);
const modeCommands = {
  ADD: { mode: 'add' },
  REMOVE: { mode: 'remove' },
  AUDIT: { mode: 'audit' },
  WASTE: { mode: 'waste', needsWaste: true },
};

export function scanModeCommand(code, space = spaces.food) {
  const key = String(code || '').replace(/\s/g, '').toUpperCase();
  if (!key.startsWith('PANTRY-MODE-')) return null;
  const suffix = key.slice('PANTRY-MODE-'.length);
  const command = modeCommands[suffix];
  if (command) return command.needsWaste && !space.features.waste ? null : { mode: command.mode };
  const location = space.locations.find(item => item.toUpperCase() === suffix);
  return location ? { mode: 'add', location } : null;
}
const modeNames = Object.fromEntries(scannerModeOptions.map(option => [option.id, option.label]));

export async function applyScannerModeCommand(command, { chooseScanMode, announce }) {
  const saved = await chooseScanMode(command.mode, command.location);
  if (!saved) return;
  const label = saved.mode === 'add' && saved.location ? `Add to ${saved.location}` : modeNames[saved.mode] || saved.mode;
  announce(`Scanner mode: ${label}`);
}
export const deleteAllConfirmation = 'DELETE ALL';
export const inventoryResetBatchSize = 8;
export const auditFeedLimit = 20;
export const auditScanLifetimeMs = 24 * 60 * 60 * 1000;
export const legacyAuditId = 'legacy';

export function auditScanResult(id, at, barcode, product) {
  const auditScan = { id, at, barcode, matched: Boolean(product), ...(product && { productName: product.name }) };
  return product
    ? { status: 'audit_matched', barcode, productName: product.name, auditScan }
    : { status: 'audit_unmatched', barcode, auditScan };
}
