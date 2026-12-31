import { useEffect, useRef, useState } from 'react';
import { isBackdropClick } from '../../app/dialog-click.js';

function videoConstraints({ deviceId, facingMode }) {
  return deviceId
    ? { deviceId: { exact: deviceId } }
    : { facingMode: { ideal: facingMode || 'environment' } };
}

export function CameraDialog({ onClose, onScan, location, audit, error, title }) {
  const dialog = useRef(null);
  const video = useRef(null);
  const onScanRef = useRef(onScan);
  const activeDeviceId = useRef(undefined);
  const [message, setMessage] = useState('Starting camera…');
  const [camera, setCamera] = useState({ facingMode: 'environment' });
  const continuous = Boolean(audit);
  onScanRef.current = onScan;

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  async function preferMacroZoom(track) {
    if (!track?.getCapabilities || !track.applyConstraints) return;
    const zoom = track.getCapabilities().zoom;
    if (!zoom) return;
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
      || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    // A lens range that starts below 1 is the ultra-wide camera. Move to the
    // main lens so a product held close can focus, and zoom further on iPhone.
    const target = isIOS && zoom.min <= 2 && zoom.max >= 2 ? 2
      : zoom.min < 1 && zoom.max >= 1 ? 1
        : null;
    if (target === null) return;
    await track.applyConstraints({ advanced: [{ zoom: target }] }).catch(() => {});
  }
  async function switchCamera() {
    let devices;
    try {
      devices = (await navigator.mediaDevices?.enumerateDevices?.() || []).filter(device => device.kind === 'videoinput');
    } catch { devices = []; }
    if (devices.length > 1) {
      const current = activeDeviceId.current;
      const index = devices.findIndex(device => device.deviceId === current);
      const next = devices[(index + 1) % devices.length];
      if (next?.deviceId) {
        setCamera(currentCamera => ({ ...currentCamera, deviceId: next.deviceId }));
        return;
      }
    }
    setCamera(currentCamera => ({
      facingMode: currentCamera.facingMode === 'user' ? 'environment' : 'user',
      deviceId: undefined,
    }));
  }
  useEffect(() => {
    // Keep the video element for this effect and its cleanup, so a changed
    // ref cannot stop the wrong stream.
    const element = video.current;
    const constraints = videoConstraints(camera);
    let stream;
    let controls;
    let active = true;
    let timer;
    let previousCode;
    let missedFrames = 0;
    setMessage('Starting camera…');
    function acceptCode(code) {
      if (!active || !code) return;
      missedFrames = 0;
      if (code === previousCode) return;
      previousCode = code;
      if (!continuous) active = false;
      onScanRef.current(code);
    }
    async function startZXing() {
      const { BrowserMultiFormatReader } = await import('@zxing/browser');
      if (!active || !element) return;
      const reader = new BrowserMultiFormatReader();
      controls = await reader.decodeFromConstraints(
        { video: constraints, audio: false },
        element,
        result => {
          if (result) acceptCode(result.getText());
          else if (++missedFrames >= 3) previousCode = undefined;
        },
      );
      if (!active) {
        controls.stop();
        return;
      }
      const zxingTrack = element.srcObject?.getVideoTracks?.()[0];
      activeDeviceId.current = zxingTrack?.getSettings?.()?.deviceId || activeDeviceId.current;
      await preferMacroZoom(zxingTrack);
      setMessage(continuous ? 'Move the barcode out of view between items.' : 'Point the camera at a barcode');
    }
    function cameraErrorMessage(cameraError) {
      if (cameraError?.name === 'NotAllowedError' || cameraError?.name === 'PermissionDeniedError') {
        return 'Allow camera access in your browser or iOS Settings, then try again.';
      }
      if (cameraError?.name === 'NotFoundError') return 'No camera was found. Use the scan field or manual entry instead.';
      return 'Camera access is unavailable. Use an HTTPS page and allow camera access, or use the scan field.';
    }
    (async () => {
      try {
        if (typeof window.BarcodeDetector !== 'function' || !navigator.mediaDevices?.getUserMedia) {
          await startZXing();
          return;
        }
        const detector = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'qr_code'] });
        stream = await navigator.mediaDevices.getUserMedia({ video: constraints, audio: false });
        if (!active || !element) return stream.getTracks().forEach(track => track.stop());
        element.srcObject = stream;
        activeDeviceId.current = stream.getVideoTracks()[0]?.getSettings?.()?.deviceId || activeDeviceId.current;
        await preferMacroZoom(stream.getVideoTracks()[0]);
        await element.play();
        if (!active) return;
        setMessage(continuous ? 'Move the barcode out of view between items.' : 'Point the camera at a barcode');
        async function detect() {
          if (!active) return;
          try {
            if (element.readyState >= 2) {
              const codes = await detector.detect(element);
              if (!active) return;
              const code = codes[0]?.rawValue;
              if (code) {
                acceptCode(code);
              } else if (++missedFrames >= 3) {
                previousCode = undefined;
              }
            }
          } catch { /* Keep scanning while the camera focuses. */ }
          if (active) timer = window.setTimeout(detect, 280);
        }
        detect();
      } catch (cameraError) {
        if (active) setMessage(cameraErrorMessage(cameraError));
      }
    })();
    return () => {
      active = false;
      window.clearTimeout(timer);
      controls?.stop();
      stream?.getTracks().forEach(track => track.stop());
      if (element) element.srcObject = null;
    };
  }, [camera, continuous]);
  return <dialog ref={dialog} className="dialog camera-dialog" aria-labelledby="camera-title" onCancel={event => {
    event.preventDefault();
    onClose();
  }} onClick={event => isBackdropClick(event) && onClose()}>
    <div className="dialog-top"><h2 id="camera-title">{title || (audit ? 'Audit barcodes' : location ? `Scan to ${location}` : 'Scan a barcode')}</h2><div className="camera-actions"><button type="button" className="switch-camera-btn" onClick={switchCamera} aria-label="Switch camera">⇄ Switch camera</button><button type="button" className="close-btn" onClick={onClose} aria-label="Close camera">×</button></div></div>
    <video ref={video} muted playsInline />
    <p className="camera-message">{message}</p>
    {error && <p className="camera-error" role="alert">{error}</p>}
  </dialog>;
}
