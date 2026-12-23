import { useRef } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  BarcodeScanner, BarcodeFormat, GoogleBarcodeScannerModuleInstallState,
} from '@capacitor-mlkit/barcode-scanning';

// The same formats the web camera dialog looks for.
export const nativeCameraFormats = [
  BarcodeFormat.UpcA, BarcodeFormat.UpcE, BarcodeFormat.Ean13, BarcodeFormat.Ean8,
  BarcodeFormat.Code128, BarcodeFormat.QrCode,
];

// True only inside the installed iOS and Android apps. Browsers keep the web dialog.
export function usesNativeCamera(platform = Capacitor.getPlatform(), native = Capacitor.isNativePlatform()) {
  return native === true && (platform === 'ios' || platform === 'android');
}

export function isCameraScanCanceled(error) {
  return /scan cancel/i.test(error?.message || '');
}

// The Google code scanner is missing on some Android phones. Use the web dialog there.
export function shouldUseWebCamera(error) {
  return /google barcode scanner module|not available|not supported|not implemented/i.test(error?.message || '');
}

export function nativeCameraErrorMessage(error) {
  const message = error?.message || '';
  if (/permission|denied|access/i.test(message)) return 'Allow camera access in your device settings, then try again.';
  if (/no capture device|no camera/i.test(message)) return 'No camera was found. Use the scan field or manual entry instead.';
  return 'The camera could not open. Try again, or use the scan field.';
}

function isMissingScannerModule(error) {
  return /google barcode scanner module/i.test(error?.message || '');
}

// On Android, the first scan may need Google Play services to download the
// barcode scanner module. Wait for the download, then scan again.
async function installBarcodeModule() {
  let listener;
  let timer;
  try {
    const finished = new Promise(resolve => {
      timer = setTimeout(() => resolve(false), 60_000);
      BarcodeScanner.addListener('googleBarcodeScannerModuleInstallProgress', event => {
        if (event.state === GoogleBarcodeScannerModuleInstallState.Completed) resolve(true);
        if (event.state === GoogleBarcodeScannerModuleInstallState.Failed
          || event.state === GoogleBarcodeScannerModuleInstallState.Canceled) resolve(false);
      }).then(handle => { listener = handle; });
    });
    await BarcodeScanner.installGoogleBarcodeScannerModule();
    return await finished;
  } catch (error) {
    return /already installed/i.test(error?.message || '');
  } finally {
    clearTimeout(timer);
    await listener?.remove?.();
  }
}

async function scanWithModule() {
  const options = { formats: nativeCameraFormats, autoZoom: true };
  try {
    return await BarcodeScanner.scan(options);
  } catch (failure) {
    if (!isMissingScannerModule(failure)) throw failure;
    if (!(await installBarcodeModule())) throw failure;
    return await BarcodeScanner.scan(options);
  }
}

// Opens the native barcode scanner in the installed apps and sends each barcode
// to onScan. In Audit mode it opens again after each scan until the user closes it.
export function useCameraScanner({ onScan, continuous, openWebCamera, setError }) {
  const busy = useRef(false);
  const scanRef = useRef(onScan);
  scanRef.current = onScan;
  const continuousRef = useRef(continuous);
  continuousRef.current = continuous;

  async function openCamera() {
    if (!usesNativeCamera()) {
      openWebCamera();
      return;
    }
    if (busy.current) return;
    busy.current = true;
    setError('');
    try {
      do {
        let result;
        try {
          result = await scanWithModule();
        } catch (failure) {
          if (isCameraScanCanceled(failure)) return;
          if (shouldUseWebCamera(failure)) {
            openWebCamera();
            return;
          }
          setError(nativeCameraErrorMessage(failure));
          return;
        }
        const code = result?.barcodes?.[0]?.rawValue;
        if (!code) return;
        scanRef.current(code);
      } while (continuousRef.current);
    } finally {
      busy.current = false;
    }
  }

  return { openCamera };
}
