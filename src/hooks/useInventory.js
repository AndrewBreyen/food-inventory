import React, { useEffect, useState } from 'react';
import { api, canRetryRequest, cloudAuth, wait } from '../services/api.js';

// The last inventory stays in this browser, so a repeat visit has data to show
// before the first server answer arrives. The mode is part of the key because
// the local file and the shared household hold different data.
const cacheKey = () => `food-inventory:inventory:${cloudAuth ? 'cloud' : 'local'}:v1`;

function readCachedData() {
  try {
    const cached = JSON.parse(window.localStorage.getItem(cacheKey()));
    return Array.isArray(cached?.products) ? cached : null;
  } catch {
    return null;
  }
}

function cacheInventory(data) {
  try {
    window.localStorage.setItem(cacheKey(), JSON.stringify({
      products: data.products || [], events: data.events || [], pendingScans: data.pendingScans || [],
    }));
  } catch { /* A full storage area only costs the shortcut, not the load. */ }
}

export function clearCachedInventory() {
  try { window.localStorage.removeItem(cacheKey()); } catch { /* Nothing to clear. */ }
}

// The sign-in gate starts the first inventory request as soon as the session is
// known, so it runs while the app renders. The hook below reuses that request
// instead of making a second one.
let prefetched = null;
let prefetchedAt = 0;

export function startInventoryPrefetch() {
  if (prefetched) return;
  prefetchedAt = Date.now();
  prefetched = api('/api/state?recentActivity=1');
  prefetched.catch(() => {}); // The inventory hook reports a failed load.
}

// Hands the started request over once. An old one is dropped, so the hook asks again.
export function takeInventoryPrefetch() {
  const request = prefetched && Date.now() - prefetchedAt < 30_000 ? prefetched : null;
  prefetched = null;
  return request;
}

// Loads the inventory, retries a busy server, and follows an inventory reset.
export function useInventory({ applyAudit, auditIdRef }) {
  const [cachedData] = useState(readCachedData);
  const [prefetchedRequest] = useState(takeInventoryPrefetch);
  const [data, setData] = useState(() => cachedData || { products: [], events: [], pendingScans: [] });
  const [inventoryReady, setInventoryReady] = useState(Boolean(cachedData));
  const [initialLoadError, setInitialLoadError] = useState('');
  const stateRequestId = React.useRef(0);

  const refresh = React.useCallback(async () => {
    const requestId = ++stateRequestId.current;
    const expectedAuditId = auditIdRef.current;
    for (let attempt = 0; requestId === stateRequestId.current; attempt++) {
      try {
        const state = attempt === 0 && prefetchedRequest
          ? await prefetchedRequest
          : await api('/api/state?recentActivity=1');
        if (requestId === stateRequestId.current) {
          setData(state);
          cacheInventory(state);
          applyAudit(state, expectedAuditId);
          setInventoryReady(true);
          setInitialLoadError('');
        }
        return;
      } catch (error) {
        if (requestId !== stateRequestId.current) return;
        if (!canRetryRequest(error) || attempt === 2) throw error;
        await wait(750 * 2 ** attempt);
      }
    }
  }, [applyAudit, auditIdRef, prefetchedRequest]);

  const loadError = error => cloudAuth
    ? `Could not load inventory. ${error.message}`
    : 'Could not connect to the inventory server. Start the app server and try again.';

  useEffect(() => {
    refresh().catch(async error => {
      setInitialLoadError(loadError(error));
      // Old cached rows wait behind the retry screen, so they are not shown as current.
      setInventoryReady(false);
      if (!cloudAuth) return;
      const admin = await api('/api/state?inventoryAdmin=1').catch(() => null);
      if (admin?.inventoryReset) setData(current => ({ ...current, inventoryReset: current.inventoryReset || admin.inventoryReset }));
    });
  }, [refresh]);

  useEffect(() => {
    if (!data.inventoryResetInProgress) return;
    const timer = window.setInterval(() => refresh().catch(() => {}), 5000);
    return () => window.clearInterval(timer);
  }, [data.inventoryResetInProgress, refresh]);

  function retryInitialLoad() {
    setInitialLoadError('');
    refresh().catch(error => setInitialLoadError(loadError(error)));
  }

  // Drops any answer that is still on its way, so it cannot undo a reset.
  function cancel() {
    stateRequestId.current += 1;
  }

  return { data, setData, inventoryReady, initialLoadError, retryInitialLoad, refresh, cancel, clearCached: clearCachedInventory };
}
