import React, { useEffect, useState } from 'react';
import { api, cloudAuth } from '../services/api.js';
import { apiPath, defaultSpaceId } from '../spaces.js';
import { scanModes } from '../scan-commands.js';
import { pollEvery } from '../app/polling.js';

// The scanner settings, the mode change call, and the settings poll.
export function useScanner({ spaceId = defaultSpaceId, inventoryReady, applyAudit, auditIdRef, readAuditReport, manualBarcodeOpen, scanInput, setError, announce }) {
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
    const { auditMisses, ...settings } = await api(apiPath(spaceId, readAuditReport.current ? '/api/state?scanner=1&audit=1' : '/api/state?scanner=1'));
    if (requestId === scannerRequestId.current && scanModes.includes(settings.mode)) {
      readAuditReport.current = settings.mode === 'audit';
      setScannerSettings(settings);
      // The inventory load can update the audit ID before this answer arrives.
      // Keep the scanner settings, and let applyAudit ignore a stale audit report.
      applyAudit({ auditId: settings.auditId, auditMisses }, expectedAuditId);
    }
  }, [spaceId, applyAudit, auditIdRef, readAuditReport]);

  useEffect(() => {
    // The first state request gets the inventory; this sync starts after it arrives.
    // Local mode reads the saved destination once so Add mode remembers it too.
    if (!inventoryReady) return;
    const sync = () => {
      if (!document.hidden) refreshScanner().catch(() => {});
    };
    sync();
    const interval = cloudAuth ? window.setInterval(sync, pollEvery.scannerSettings) : 0;
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      if (interval) window.clearInterval(interval);
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [inventoryReady, refreshScanner]);

  async function chooseScanMode(mode, location) {
    if (!scannerSettings || scannerWrite.current) return;
    const stopping = mode === 'stop_audit';
    scannerRequestId.current += 1;
    scannerWrite.current = true;
    setSavingScanner(true);
    setError('');
    const expectedAuditId = auditIdRef.current;
    try {
      const saved = await api(apiPath(spaceId, '/api/scans'), {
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
      setScannerSettings({ mode: saved.mode, location: saved.location ?? rememberedLocation });
      if (stopping) announce('Audit stopped. Results cleared.');
      return saved;
    } catch (e) {
      setError(`${stopping ? 'Could not stop the audit.' : 'Could not set the scanner mode.'} ${e.message}`);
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
