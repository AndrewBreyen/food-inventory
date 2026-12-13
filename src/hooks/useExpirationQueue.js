import { useCallback, useEffect, useRef, useState } from 'react';
import { api, canRetryRequest, cloudAuth } from '../services/api.js';
import { expirationQueueOrder } from '../expiration.js';

// The expiration scan queue, its poll, and the ids the app has already handled.
export function useExpirationQueue({ enabled, openExpirationRequest }) {
  const [requests, setRequests] = useState([]);
  const [error, setError] = useState(false);
  const revision = useRef(0);
  const resolvedIds = useRef(new Set());
  const scanVersions = useRef(new Map());
  const initialized = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let timer;
    let nextPoll = 3000;
    async function poll() {
      if (!document.hidden) {
        const startedAt = revision.current;
        try {
          const { expirationRequests } = await api('/api/state?expirationQueue=1');
          if (!Array.isArray(expirationRequests)) throw new Error('Expiration queue is unavailable.');
          if (active && startedAt === revision.current) {
            const visible = expirationRequests.filter(request => !resolvedIds.current.has(request.id));
            const fresh = initialized.current
              ? visible.filter(request => request.lastScannedAt && scanVersions.current.get(request.id) !== request.lastScannedAt)
                .sort((a, b) => b.lastScannedAt.localeCompare(a.lastScannedAt))[0]
              : null;
            scanVersions.current = new Map(visible.map(request => [request.id, request.lastScannedAt]));
            initialized.current = true;
            setRequests(visible);
            if (fresh) openExpirationRequest(fresh);
            setError(false);
          }
          nextPoll = 3000;
        } catch (failure) {
          if (canRetryRequest(failure)) nextPoll = Math.min(nextPoll * 2, 15_000);
          if (active) setError(true);
        }
      }
      if (active && cloudAuth) timer = window.setTimeout(poll, nextPoll);
    }
    poll();
    return () => { active = false; window.clearTimeout(timer); };
  }, [enabled, openExpirationRequest]);

  // A scan answered with a prompt adds or updates that prompt right away.
  const remember = useCallback(request => {
    revision.current += 1;
    setRequests(current => [...current.filter(item => item.id !== request.id), request].sort(expirationQueueOrder));
    scanVersions.current.set(request.id, request.lastScannedAt);
  }, []);

  const forget = useCallback(id => {
    revision.current += 1;
    resolvedIds.current.add(id);
    if (resolvedIds.current.size > 200) resolvedIds.current.delete(resolvedIds.current.values().next().value);
    setRequests(current => current.filter(item => item.id !== id));
  }, []);

  const reset = useCallback(() => {
    revision.current += 1;
    setRequests([]);
    resolvedIds.current = new Set();
    scanVersions.current = new Map();
    initialized.current = false;
    setError(false);
  }, []);

  return { requests, error, remember, forget, reset, hasResolved: id => resolvedIds.current.has(id) };
}
