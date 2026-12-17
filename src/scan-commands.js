export const testScanBarcode = 'PANTRY-TEST-SCAN';
export const testScanResult = { status: 'test_scan', message: 'Scan successful' };
export const scanModes = ['add', 'remove', 'audit', 'expiration'];
const modeCommands = {
  'PANTRY-MODE-ADD': { mode: 'add' },
  'PANTRY-MODE-REMOVE': { mode: 'remove' },
  'PANTRY-MODE-AUDIT': { mode: 'audit' },
  'PANTRY-MODE-EXPIRATION': { mode: 'expiration' },
  'PANTRY-MODE-FRIDGE': { mode: 'add', location: 'Fridge' },
  'PANTRY-MODE-FREEZER': { mode: 'add', location: 'Freezer' },
  'PANTRY-MODE-CABINETS': { mode: 'add', location: 'Cabinets' },
};
export function scanModeCommand(code) {
  return modeCommands[String(code || '').replace(/\s/g, '').toUpperCase()] || null;
}
const modeNames = { remove: 'Remove', audit: 'Audit', expiration: 'Expiration' };

export function scannerModeAnnouncement(saved) {
  if (!saved) return '';
  const label = saved.mode === 'add'
    ? saved.location ? `Add to ${saved.location}` : 'Add'
    : modeNames[saved.mode] || saved.mode;
  return `Scanner mode: ${label}`;
}

export async function applyScannerModeCommand(command, { chooseScanMode, announce }) {
  const saved = await chooseScanMode(command.mode, command.location);
  const message = scannerModeAnnouncement(saved);
  if (message) announce(message);
  return saved;
}

export function chooseScannerModeFromDialog({ mode, location, chooseScanMode, closeDialog }) {
  closeDialog();
  chooseScanMode(mode, location);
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
