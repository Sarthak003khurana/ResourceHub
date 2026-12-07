// ============================================
// CAMERASCANNER.JSX - Local @zxing/browser Camera QR/Barcode Scanner
// Processes video frames locally in the browser without storing images.
// ============================================

import React, { useEffect, useRef, useState } from 'react';
import { BrowserMultiFormatReader } from '@zxing/browser';

export default function CameraScanner({ active = true, onScan, cooldownMs = 2500 }) {
  const videoRef = useRef(null);
  const controlsRef = useRef(null);
  const lastScanRef = useRef({ text: '', time: 0 });

  const [devices, setDevices] = useState([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [camError, setCamError] = useState(null);
  const [starting, setStarting] = useState(false);

  const stopCamera = () => {
    try {
      if (controlsRef.current && typeof controlsRef.current.stop === 'function') {
        controlsRef.current.stop();
      }
    } catch {
      // Ignore cleanup errors
    }
    controlsRef.current = null;

    if (videoRef.current && videoRef.current.srcObject) {
      const stream = videoRef.current.srcObject;
      if (typeof stream.getTracks === 'function') {
        stream.getTracks().forEach((track) => track.stop());
      }
      videoRef.current.srcObject = null;
    }
  };

  useEffect(() => {
    let mounted = true;
    if (!active) {
      stopCamera();
      return;
    }

    if (typeof window !== 'undefined' && !window.isSecureContext) {
      setCamError('Camera access requires HTTPS or localhost secure context.');
      return;
    }

    if (!navigator?.mediaDevices?.getUserMedia) {
      setCamError('Camera API is not supported in this browser. Use USB scanner or manual entry.');
      return;
    }

    async function initDevicesAndStart() {
      setStarting(true);
      setCamError(null);
      try {
        const videoDevices = await BrowserMultiFormatReader.listVideoInputDevices();
        if (!mounted) return;
        setDevices(videoDevices || []);

        const preferred =
          selectedDeviceId ||
          videoDevices.find((d) => /back|rear|environment/i.test(d.label))?.deviceId ||
          videoDevices[0]?.deviceId ||
          undefined;

        const reader = new BrowserMultiFormatReader();
        const controls = await reader.decodeFromVideoDevice(
          preferred,
          videoRef.current,
          (result) => {
            if (!result || !mounted) return;
            const text = result.getText();
            const now = Date.now();
            if (
              text &&
              (text !== lastScanRef.current.text || now - lastScanRef.current.time > cooldownMs)
            ) {
              lastScanRef.current = { text, time: now };
              onScan?.(text);
            }
          }
        );

        if (!mounted) {
          controls?.stop?.();
          return;
        }
        controlsRef.current = controls;
      } catch (err) {
        if (!mounted) return;
        const msg = err?.name === 'NotAllowedError'
          ? 'Camera permission denied. Allow camera access or use USB scanner / manual entry.'
          : (err?.message || 'Unable to access camera.');
        setCamError(msg);
      } finally {
        if (mounted) setStarting(false);
      }
    }

    initDevicesAndStart();

    return () => {
      mounted = false;
      stopCamera();
    };
  }, [active, selectedDeviceId, cooldownMs, onScan]);

  return (
    <div className="space-y-3">
      {devices.length > 1 && (
        <div>
          <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
            Select Camera
          </label>
          <select
            value={selectedDeviceId}
            onChange={(e) => setSelectedDeviceId(e.target.value)}
            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
          >
            <option value="">Default / Rear Camera</option>
            {devices.map((d, idx) => (
              <option key={d.deviceId || idx} value={d.deviceId}>
                {d.label || `Camera ${idx + 1}`}
              </option>
            ))}
          </select>
        </div>
      )}

      {camError ? (
        <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-300">
          📷 {camError}
        </div>
      ) : (
        <div className="relative rounded-2xl overflow-hidden bg-slate-950 border border-slate-800 aspect-video max-h-72 flex items-center justify-center">
          <video ref={videoRef} className="w-full h-full object-cover" muted playsInline />
          {starting && (
            <div className="absolute inset-0 bg-slate-950/70 flex items-center justify-center text-xs text-white font-semibold">
              Starting camera...
            </div>
          )}
        </div>
      )}
    </div>
  );
}
