import { useCallback, useRef } from 'react';
import { api, cloudAuth } from '../services/api.js';
import { scanOutcome } from '../app/scan-outcome.js';
import { scanModeCommand } from '../scan-commands.js';
import { scanFeedback } from '../feedback.js';

// Sends one scan and acts on the answer. Scans run one at a time, in order.
export function useScanAction({ refresh, applyAudit, auditIdRef, remember, hasResolved, openExpirationRequest, announce, setError, setDialog, onScanFailed, onModeCommand }) {
  const scanQueue = useRef(Promise.resolve());

  const scan = useCallback((code, mode, location, askExpiration = false) => {
    const clean = String(code || '').replace(/\s/g, '');
    if (!clean) return;
    // A mode QR code changes the scanner mode instead of adding stock.
    const command = scanModeCommand(clean);
    if (command) {
      scanQueue.current = scanQueue.current.then(async () => {
        try {
          await onModeCommand?.(command);
        } catch (e) {
          scanFeedback(false);
          setError(`Scan ${clean}: ${e.message}`);
        }
      });
      return;
    }
    const auditId = mode === 'audit' ? auditIdRef.current : undefined;
    scanQueue.current = scanQueue.current.then(async () => {
      if (auditId && auditId !== auditIdRef.current) return;
      try {
        const result = await api('/api/scans', {
          method: 'POST',
          body: JSON.stringify({
            barcode: clean, action: mode, location: location || undefined, source: 'app', auditId,
            ...(mode === 'add' && askExpiration && { askExpiration: true }),
          }),
        });
        if (auditId && auditId !== auditIdRef.current) return;
        scanFeedback(true);
        onScanFailed?.(null);
        const outcome = scanOutcome(result, { barcode: clean, location, mode, cloudAuth });
        if (outcome.prompt && !hasResolved(outcome.prompt.id)) {
          remember(outcome.prompt);
          if (mode === 'expiration' || outcome.prompt.afterAdd) openExpirationRequest(outcome.prompt);
        }
        if (outcome.auditScan) applyAudit({ auditScans: [outcome.auditScan] }, auditId);
        if (outcome.refresh) await refresh();
        if (outcome.dialog) setDialog(outcome.dialog);
        if (outcome.toast) announce(outcome.toast);
      } catch (e) {
        if (!auditId || auditId === auditIdRef.current) {
          scanFeedback(false);
          setError(`Scan ${clean}: ${e.message}`);
          onScanFailed?.({ barcode: clean, mode, location, askExpiration });
        }
      }
    });
  }, [refresh, applyAudit, auditIdRef, remember, hasResolved, openExpirationRequest, announce, setError, setDialog, onScanFailed, onModeCommand]);

  return { scan, scanQueue };
}
