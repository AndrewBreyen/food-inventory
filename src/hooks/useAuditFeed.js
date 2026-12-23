import { useEffect, useState } from 'react';
import { api, cloudAuth } from '../services/api.js';
import { apiPath, defaultSpaceId } from '../spaces.js';

// Polls the audit feed while the scanner is in audit mode.
export function useAuditFeed({ spaceId = defaultSpaceId, auditing, applyAudit, auditIdRef }) {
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
          const feed = await api(apiPath(spaceId, '/api/state?auditFeed=1'));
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
  }, [spaceId, auditing, applyAudit, auditIdRef]);

  return { error, clearError: () => setError(false) };
}
