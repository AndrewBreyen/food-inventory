import React, { useEffect, useState } from 'react';
import { api, cloudAuth } from '../services/api.js';
import { scanModes } from '../scan-commands.js';

// The Eyoyo scanner settings, the mode change call, and the settings poll.
export function useScanner({ inventoryReady, applyAudit, auditIdRef, readAuditReport, manualBarcodeOpen, scanInput, setError, announce }) {
  const [scannerSettings, setScannerSettings] = useState(() => cloudAuth ? null : { mode: 'add' });
  const [savingScanner, setSavingScanner] = useState(false);
  const scannerRequestId = React.useRef(0);
  const scannerWrite = React.useRef(false);
  const action = scannerSettings?.mode || 'add';
  const rememberedLocation = scannerSettings?.location;

  const refreshScanner = React.useCallback(async () => {
    if (scannerWrite.current) return;
    const requestId = ++scannerRequestId.current;
    const expectedAuditId = auditIdRef.current;
    const { auditMisses, ...settings } = await api(readAuditReport.current ? '/api/state?scanner=1&audit=1' : '/api/state?scanner=1');
    if (requestId === scannerRequestId.current && expectedAuditId === auditIdRef.current && scanModes.includes(settings.mode)) {
      readAuditReport.current = settings.mode === 'audit';
      setScannerSettings(settings);
      applyAudit({ auditId: settings.auditId, auditMisses }, expectedAuditId);
    }
  }, [applyAudit, auditIdRef, readAuditReport]);

  useEffect(() => {
    // The first state request gets the inventory; these polls start after it arrives.
    if (!cloudAuth || !inventoryReady) return;
    const sync = () => {
      if (!document.hidden) refreshScanner().catch(() => {});
    };
    sync();
    const interval = window.setInterval(sync, 4000);
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [inventoryReady, refreshScanner]);

  async function chooseScanMode(mode, location) {
    if (!scannerSettings || scannerWrite.current) return;
    const stopping = mode === 'stop_audit';
    if (!cloudAuth && !stopping) {
      setScannerSettings({ mode, location: location || rememberedLocation });
      if (manualBarcodeOpen) scanInput.current?.focus();
      return;
    }
    scannerRequestId.current += 1;
    scannerWrite.current = true;
    setSavingScanner(true);
    setError('');
    const expectedAuditId = auditIdRef.current;
    try {
      const saved = await api('/api/scans', {
        method: 'POST',
        body: JSON.stringify(stopping
          ? { action: 'stop_audit', auditId: expectedAuditId }
          : { action: 'set_scanner_mode', mode, location }),
      });
      if (saved.status !== (stopping ? 'audit_stopped' : 'mode_changed')) {
        throw new Error('The server did not confirm the change.');
      }
      applyAudit(saved, expectedAuditId);
      if (action === 'audit' || saved.mode === 'audit') readAuditReport.current = true;
      setScannerSettings({ mode: saved.mode, location: cloudAuth ? saved.location : rememberedLocation });
      if (stopping) announce('Audit stopped. Results cleared.');
    } catch (e) {
      setError(`${stopping ? 'Could not stop the audit.' : 'Could not set Eyoyo mode.'} ${e.message}`);
    } finally {
      scannerWrite.current = false;
      setSavingScanner(false);
      if (manualBarcodeOpen) requestAnimationFrame(() => scanInput.current?.focus());
    }
  }

  // Drops any settings answer that is still on its way, so it cannot undo a reset.
  function cancel() {
    scannerRequestId.current += 1;
  }

  return {
    scannerSettings, setScannerSettings, savingScanner, refreshScanner, chooseScanMode,
    cancel, action, rememberedLocation,
  };
}
