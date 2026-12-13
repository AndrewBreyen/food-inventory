import { useCallback, useRef, useState } from 'react';
import { legacyAuditId } from '../scan-commands.js';
import { emptyAudit, mergeAuditReport } from '../app/audit-report.js';

// The audit report and its id. The merge rules live in app/audit-report.js.
export function useAudit() {
  const [audit, setAudit] = useState(emptyAudit);
  const auditIdRef = useRef(legacyAuditId);
  const readAuditReport = useRef(false);

  const applyAudit = useCallback((snapshot, expectedAuditId) => {
    if (expectedAuditId !== auditIdRef.current) return;
    const auditId = snapshot.auditId || expectedAuditId;
    auditIdRef.current = auditId;
    setAudit(current => mergeAuditReport(current, snapshot, auditId));
  }, []);

  return { audit, auditIdRef, readAuditReport, applyAudit };
}
