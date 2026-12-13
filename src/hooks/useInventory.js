import React, { useEffect, useState } from 'react';
import { api, canRetryRequest, cloudAuth, wait } from '../services/api.js';

// Loads the inventory, retries a busy server, and follows an inventory reset.
export function useInventory({ applyAudit, auditIdRef }) {
  const [data, setData] = useState({ products: [], events: [], pendingScans: [] });
  const [inventoryReady, setInventoryReady] = useState(false);
  const [initialLoadError, setInitialLoadError] = useState('');
  const stateRequestId = React.useRef(0);

  const refresh = React.useCallback(async () => {
    const requestId = ++stateRequestId.current;
    const expectedAuditId = auditIdRef.current;
    for (let attempt = 0; requestId === stateRequestId.current; attempt++) {
      try {
        const state = await api('/api/state?recentActivity=1');
        if (requestId === stateRequestId.current) {
          setData(state);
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
  }, [applyAudit, auditIdRef]);

  const loadError = error => cloudAuth
    ? `Could not load inventory. ${error.message}`
    : 'Could not connect to the inventory server. Start the app server and try again.';

  useEffect(() => {
    refresh().catch(async error => {
      setInitialLoadError(loadError(error));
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

  return { data, setData, inventoryReady, initialLoadError, retryInitialLoad, refresh, cancel };
}
