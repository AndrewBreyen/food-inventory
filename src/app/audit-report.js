import { auditFeedLimit, auditScanLifetimeMs, legacyAuditId } from '../scan-commands.js';

export const emptyAudit = { auditId: legacyAuditId, auditScans: [], auditMisses: [] };

// Adds the new scans to the report, drops old ones, and keeps the newest first.
// A new audit id starts a fresh report. The same object comes back when nothing changed.
export function mergeAuditReport(current, snapshot, auditId, now = Date.now()) {
  const sameAudit = current.auditId === auditId;
  let auditScans = sameAudit ? current.auditScans : [];
  const auditMisses = snapshot.auditMisses ?? (sameAudit ? current.auditMisses : []);
  if (snapshot.auditScans) {
    const cutoff = now - auditScanLifetimeMs;
    const recent = auditScans.filter(scan => Date.parse(scan.at) > cutoff);
    const seen = new Set(recent.map(scan => scan.id));
    const added = snapshot.auditScans.filter(scan => !seen.has(scan.id));
    if (added.length || recent.length !== auditScans.length) {
      auditScans = [...added, ...recent]
        .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
        .slice(0, auditFeedLimit);
    }
  }
  if (sameAudit && auditScans === current.auditScans && auditMisses === current.auditMisses) return current;
  return { auditId, auditScans, auditMisses };
}
