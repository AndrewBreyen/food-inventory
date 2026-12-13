import { useEffect, useState } from 'react';
import { api, cloudAuth } from '../services/api.js';

// Polls the audit feed while the scanner is in audit mode.
export function useAuditFeed({ auditing, applyAudit, auditIdRef }) {
  const [error, setError] = useState(false);

  useEffect(() => {
    // Audit mode needs the scanner settings, which arrive with the first state.
    if (!auditing) return;
    let active = true;
    let timer;
    async function poll() {
      if (!document.hidden) {
        try {
          const expectedAuditId = auditIdRef.current;
          const feed = await api('/api/state?auditFeed=1');
          if (active && feed.auditScans) {
            // The scanner settings poll confirms a new audit before its feed can replace the current one.
            if (!cloudAuth || feed.auditId === expectedAuditId) applyAudit(feed, expectedAuditId);
            setError(false);
          }
        } catch {
          if (active) setError(true);
        }
      }
      if (active && cloudAuth) timer = window.setTimeout(poll, 1250);
    }
    poll();
    return () => { active = false; window.clearTimeout(timer); };
  }, [auditing, applyAudit, auditIdRef]);

  return { error, clearError: () => setError(false) };
}
