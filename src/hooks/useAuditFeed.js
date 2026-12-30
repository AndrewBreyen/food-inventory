import { useEffect, useState } from 'react';
import { api, cloudAuth } from '../services/api.js';
import { apiPath, defaultSpaceId } from '../spaces.js';
import { auditFeedDelay } from '../app/polling.js';

// Polls the audit feed while the scanner is in audit mode.
export function useAuditFeed({ spaceId = defaultSpaceId, auditing, applyAudit, auditIdRef }) {
  const [error, setError] = useState(false);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    // Audit mode needs the scanner settings, which arrive with the first state.
    if (!auditing) return;
    setPaused(false);
    let active = true;
    let timer;
    let busy = false;
    let stopped = false;
    let lastActivity = Date.now();
    const seen = new Set();
    async function poll() {
      if (!active || busy) return;
      window.clearTimeout(timer);
      timer = undefined;
      busy = true;
      try {
        if (!document.hidden) {
          try {
            const expectedAuditId = auditIdRef.current;
            const feed = await api(apiPath(spaceId, '/api/state?auditFeed=1'));
            if (active && feed.auditScans) {
              // The scanner settings poll confirms a new audit before its feed can replace the current one.
              if (!cloudAuth || feed.auditId === expectedAuditId) {
                applyAudit(feed, expectedAuditId);
                setError(false);
                const fresh = feed.auditScans.some(scan => scan?.id && !seen.has(scan.id));
                for (const scan of feed.auditScans) if (scan?.id) seen.add(scan.id);
                if (seen.size > 200) for (const id of [...seen].slice(0, seen.size - 200)) seen.delete(id);
                if (fresh) lastActivity = Date.now();
              }
            }
          } catch {
            if (active) setError(true);
          }
        }
      } finally {
        busy = false;
      }
      if (!active || !cloudAuth) return;
      const delay = auditFeedDelay(Date.now() - lastActivity);
      if (!delay) {
        stopped = true;
        setPaused(true);
        return;
      }
      timer = window.setTimeout(poll, delay);
    }
    function wake(event) {
      const returning = event?.type === 'focus' || event?.type === 'visibilitychange';
      if (!active || !cloudAuth || document.hidden || (!stopped && !returning)) return;
      window.clearTimeout(timer);
      timer = undefined;
      stopped = false;
      lastActivity = Date.now();
      setPaused(false);
      if (!busy) poll();
    }
    poll();
    if (cloudAuth) {
      window.addEventListener('focus', wake);
      window.addEventListener('pointerdown', wake);
      window.addEventListener('keydown', wake);
      document.addEventListener('visibilitychange', wake);
    }
    return () => {
      active = false;
      window.clearTimeout(timer);
      if (cloudAuth) {
        window.removeEventListener('focus', wake);
        window.removeEventListener('pointerdown', wake);
        window.removeEventListener('keydown', wake);
        document.removeEventListener('visibilitychange', wake);
      }
    };
  }, [spaceId, auditing, applyAudit, auditIdRef]);

  return { error, paused, clearError: () => setError(false) };
}
