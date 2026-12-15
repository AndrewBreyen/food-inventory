import React, { useEffect, useState } from 'react';
import { api, canRetryRequest, cloudAuth, wait } from '../services/api.js';

// The last inventory stays in this browser, so a repeat visit has data to show
// before the first server answer arrives. The mode is part of the key because
// the local file and the shared household hold different data.
const cacheKey = () => `food-inventory:inventory:${cloudAuth ? 'cloud' : 'local'}:v1`;

function readCachedData() {
  try {
    const cached = JSON.parse(window.localStorage.getItem(cacheKey()));
    if (!Array.isArray(cached?.products)) return null;
    return {
      data: {
        products: cached.products,
        events: cached.events || [],
        pendingScans: cached.pendingScans || [],
      },
      savedAt: cached.savedAt || '',
    };
  } catch {
    return null;
  }
}

function cacheInventory(data) {
  try {
    window.localStorage.setItem(cacheKey(), JSON.stringify({
      products: data.products || [], events: data.events || [], pendingScans: data.pendingScans || [],
      savedAt: new Date().toISOString(),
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

const loadError = error => cloudAuth
  ? `Could not load inventory. ${error.message}`
  : 'Could not connect to the inventory server. Start the app server and try again.';

// Loads the inventory, retries a busy server, and follows an inventory reset.
export function useInventory({ applyAudit, auditIdRef }) {
  const [cached] = useState(readCachedData);
  const [prefetch] = useState(() => ({ request: takeInventoryPrefetch() }));
  const [data, setData] = useState(() => cached?.data || { products: [], events: [], pendingScans: [] });
  const [inventoryReady, setInventoryReady] = useState(Boolean(cached?.data));
  const [initialLoadError, setInitialLoadError] = useState('');
  // The time of the saved copy, shown when the server cannot be reached.
  const [staleAt, setStaleAt] = useState('');
  const stateRequestId = React.useRef(0);

  const refresh = React.useCallback(async () => {
    const requestId = ++stateRequestId.current;
    const expectedAuditId = auditIdRef.current;
    for (let attempt = 0; requestId === stateRequestId.current; attempt++) {
      try {
        // The request started at sign-in answers the first load only. Later refreshes ask the server again.
        const early = prefetch.request;
        prefetch.request = null;
        const state = early ? await early : await api('/api/state?recentActivity=1');
        if (requestId === stateRequestId.current) {
          setData(state);
          cacheInventory(state);
          applyAudit(state, expectedAuditId);
          setInventoryReady(true);
          setInitialLoadError('');
          setStaleAt('');
        }
        return;
      } catch (error) {
        if (requestId !== stateRequestId.current) return;
        if (!canRetryRequest(error) || attempt === 2) throw error;
        await wait(750 * 2 ** attempt);
      }
    }
  }, [applyAudit, auditIdRef, prefetch]);

  useEffect(() => {
    refresh().catch(async error => {
      setInitialLoadError(loadError(error));
      // Saved rows stay on screen with a note, so the kitchen is not left empty.
      if (cached?.savedAt) setStaleAt(cached.savedAt);
      else setInventoryReady(false);
      if (!cloudAuth) return;
      const admin = await api('/api/state?inventoryAdmin=1').catch(() => null);
      if (admin?.inventoryReset) setData(current => ({ ...current, inventoryReset: current.inventoryReset || admin.inventoryReset }));
    });
  }, [refresh, cached]);

  // While saved rows are on screen, keep asking, so the note clears when the server returns.
  useEffect(() => {
    if (!staleAt) return;
    const timer = window.setInterval(() => refresh().catch(() => {}), 15_000);
    return () => window.clearInterval(timer);
  }, [staleAt, refresh]);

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

  return { data, setData, inventoryReady, initialLoadError, retryInitialLoad, refresh, cancel, clearCached: clearCachedInventory, staleAt };
}
