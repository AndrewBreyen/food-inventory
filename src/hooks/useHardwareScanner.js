import { useEffect, useRef } from 'react';
import { Capacitor, registerPlugin } from '@capacitor/core';

const HardwareScanner = registerPlugin('HardwareScanner');

// True only inside the Android app, where the native plugin is registered.
export function isAndroidApp(platform, native) {
  return platform === 'android' && native === true;
}

export function barcodeFromScanEvent(event) {
  const barcode = typeof event?.barcode === 'string' ? event.barcode.replace(/\s/g, '') : '';
  return barcode || null;
}

// Sends scans from the built-in hardware scan engine to the same handler as
// the camera scanner. It does nothing in a browser or on iOS.
export function useHardwareScanner({ onScan }) {
  const scanRef = useRef(onScan);
  scanRef.current = onScan;
  useEffect(() => {
    if (!isAndroidApp(Capacitor.getPlatform(), Capacitor.isNativePlatform())) return;
    let active = true;
    let removeListener;
    HardwareScanner.addListener('scan', event => {
      const barcode = barcodeFromScanEvent(event);
      if (active && barcode) scanRef.current?.(barcode);
    }).then(listener => {
      if (active) removeListener = () => listener.remove();
      else listener.remove();
    }).catch(() => {});
    return () => {
      active = false;
      removeListener?.();
    };
  }, []);
}
