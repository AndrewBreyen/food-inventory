import { useEffect, useRef } from 'react';
import { api, canRetryRequest, cloudAuth } from '../services/api.js';
import { apiPath, defaultSpaceId } from '../spaces.js';
import { nextScannerEventsDelay, pollEvery } from '../app/polling.js';

// Shows a small popup when the physical scanner changed stock elsewhere.
export function useScannerEvents({ spaceId = defaultSpaceId, inventoryReady, refresh, setError, setScannerPopup, onWasteChange }) {
  const scannerEventIds = useRef(new Set());
  const scannerEventsReady = useRef(false);

  useEffect(() => {
    if (!cloudAuth || !inventoryReady) return;
    let active = true;
    let timer;
    let since;
    let nextPoll = pollEvery.scannerEvents;
    async function pollScannerEvents() {
      if (!document.hidden) {
        try {
          const path = since ? `/api/state?scannerEvents=1&since=${encodeURIComponent(since)}` : '/api/state?scannerEvents=1';
          const { events, nextSince } = await api(apiPath(spaceId, path));
          if (active && Array.isArray(events)) {
            since = nextSince || since;
            const seen = scannerEventIds.current;
            const changed = scannerEventsReady.current
              ? events.filter(event => !seen.has(event.id) && Number(event.delta) !== 0)
              : [];
            for (const event of [...events].reverse()) seen.add(event.id);
            scannerEventIds.current = seen.size > 200 ? new Set([...seen].slice(-200)) : seen;
            scannerEventsReady.current = true;
            setError(current => current.startsWith('Could not check scanner activity.') ? '' : current);
            if (changed.length) {
              if (changed.length === 1) {
                const latest = changed[0];
                const quantity = Math.abs(Number(latest.delta));
                setScannerPopup({
                  id: latest.id,
                  action: latest.delta > 0 ? 'Added' : latest.wasteReason ? 'Wasted' : 'Removed',
                  name: latest.productName,
                  quantity,
                  location: latest.location,
                  reason: latest.wasteReason || null,
                });
              } else {
                setScannerPopup({
                  id: `summary:${changed[0].id}:${changed.length}`,
                  summary: true,
                  count: changed.length,
                });
              }
              refresh().catch(failure => setError(`Could not refresh inventory after scanner update. ${failure.message}`));
              if (changed.some(event => event.wasteReason)) onWasteChange?.();
            }
            nextPoll = nextScannerEventsDelay(nextPoll, changed.length > 0);
          }
        } catch (failure) {
          if (canRetryRequest(failure)) nextPoll = nextScannerEventsDelay(nextPoll, false);
          else if (active) setError(`Could not check scanner activity. ${failure.message}`);
        }
      }
      if (active) timer = window.setTimeout(pollScannerEvents, nextPoll);
    }
    pollScannerEvents();
    return () => { active = false; window.clearTimeout(timer); };
  }, [spaceId, inventoryReady, refresh, setError, setScannerPopup, onWasteChange]);
}
