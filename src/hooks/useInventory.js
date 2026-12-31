import React, { useEffect, useState } from 'react';
import { api, canRetryRequest, cloudAuth, wait } from '../services/api.js';
import { apiPath, defaultSpaceId, spaceList } from '../spaces.js';
import { nextStateRequest } from '../app/state-request.js';
import { pollEvery } from '../app/polling.js';

// The last inventory stays in this browser, so a repeat visit has data to show
// before the first server answer arrives. The mode and space are part of the
// key so local, shared, Food, and Home data never mix.
const cacheKey = spaceId => `food-inventory:inventory:${cloudAuth ? 'cloud' : 'local'}:${spaceId}:v1`;

function readCachedData(spaceId) {
  try {
    const cached = JSON.parse(window.localStorage.getItem(cacheKey(spaceId)));
    if (!Array.isArray(cached?.products)) return null;
    return {
      data: {
        products: cached.products,
        events: cached.events || [],
        pendingScans: cached.pendingScans || [],
        labels: cached.labels || [],
      },
      savedAt: cached.savedAt || '',
    };
  } catch {
    return null;
  }
}

function cacheInventory(data, spaceId) {
  try {
    window.localStorage.setItem(cacheKey(spaceId), JSON.stringify({
      products: data.products || [], events: data.events || [], pendingScans: data.pendingScans || [], labels: data.labels || [],
      savedAt: new Date().toISOString(),
    }));
  } catch { /* A full storage area only costs the shortcut, not the load. */ }
}

export function clearCachedInventory(spaceId) {
  try {
    if (spaceId) window.localStorage.removeItem(cacheKey(spaceId));
    else for (const space of spaceList) window.localStorage.removeItem(cacheKey(space.id));
  } catch { /* Nothing to clear. */ }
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

// Drops the shared prefetch, so a new session asks for fresh data.
export function resetInventoryPrefetch() {
  prefetched = null;
  prefetchedAt = 0;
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

// Loads the inventory for one space, retries a busy server, and follows a reset.
export function useInventory({ spaceId = defaultSpaceId, applyAudit, auditIdRef }) {
  const [cached] = useState(() => readCachedData(spaceId));
  const [prefetch] = useState(() => ({ request: spaceId === defaultSpaceId ? takeInventoryPrefetch() : null }));
  const [data, setData] = useState(() => cached?.data || { products: [], events: [], pendingScans: [] });
  const [inventoryReady, setInventoryReady] = useState(Boolean(cached?.data));
  const [initialLoadError, setInitialLoadError] = useState('');
  // The time of the saved copy, shown when the server cannot be reached.
  const [staleAt, setStaleAt] = useState('');
  const [offline, setOffline] = useState(false);
  const [version, setVersion] = useState(0);
  const stateRequestId = React.useRef(0);
  const statePath = apiPath(spaceId, '/api/state?recentActivity=1');

  const refresh = React.useCallback(async ({ retry = true } = {}) => {
    const requestId = ++stateRequestId.current;
    const expectedAuditId = auditIdRef.current;
    for (let attempt = 0; requestId === stateRequestId.current; attempt++) {
      try {
        const state = await nextStateRequest(prefetch, () => api(statePath));
        if (requestId === stateRequestId.current) {
          setData(state);
          cacheInventory(state, spaceId);
          applyAudit(state, expectedAuditId);
          setInventoryReady(true);
          setInitialLoadError('');
          setStaleAt('');
          setOffline(false);
          setVersion(current => current + 1);
        }
        return;
      } catch (error) {
        if (requestId !== stateRequestId.current) return;
        if (!canRetryRequest(error) || !retry || attempt === 2) {
          if (error.status !== 401) setOffline(true);
          throw error;
        }
        await wait(750 * 2 ** attempt);
      }
    }
  }, [applyAudit, auditIdRef, prefetch, spaceId, statePath]);

  useEffect(() => {
    refresh().catch(async error => {
      setInitialLoadError(loadError(error));
      // Saved rows stay on screen with a note, so the kitchen is not left empty.
      if (cached?.savedAt) setStaleAt(cached.savedAt);
      else setInventoryReady(false);
      if (!cloudAuth) return;
      const admin = await api(apiPath(spaceId, '/api/state?inventoryAdmin=1')).catch(() => null);
      if (admin?.inventoryReset) setData(current => ({ ...current, inventoryReset: current.inventoryReset || admin.inventoryReset }));
    });
  }, [refresh, cached, spaceId]);

  // Refresh when another device edits the shared inventory, and when this tab returns.
  useEffect(() => {
    if (!inventoryReady || staleAt) return;
    let refreshing = false;
    const refreshIfVisible = () => {
      if (document.hidden || refreshing) return;
      refreshing = true;
      refresh({ retry: false }).catch(() => {}).finally(() => { refreshing = false; });
    };
    const timer = window.setInterval(refreshIfVisible, pollEvery.inventory);
    window.addEventListener('focus', refreshIfVisible);
    document.addEventListener('visibilitychange', refreshIfVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshIfVisible);
      document.removeEventListener('visibilitychange', refreshIfVisible);
    };
  }, [inventoryReady, staleAt, refresh]);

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

  return {
    data, setData, inventoryReady, initialLoadError, retryInitialLoad, refresh, cancel,
    clearCached: () => clearCachedInventory(spaceId), staleAt, offline, version,
  };
}
