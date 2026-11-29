export const testScanBarcode = 'PANTRY-TEST-SCAN';
export const testScanResult = { status: 'test_scan', message: 'Scan successful' };
export const scanModes = ['add', 'remove', 'audit', 'expiration'];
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
