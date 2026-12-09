// ============================================
// CAMERASCANNER.JSX - Local @zxing/browser Camera QR/Barcode Scanner
// Processes video frames locally in the browser without storing images.
// ============================================

import React, { useEffect, useRef, useState } from 'react';
import { BrowserMultiFormatReader } from '@zxing/browser';
import { BarcodeFormat, DecodeHintType } from '@zxing/library';

export default function CameraScanner({ active = true, onScan, cooldownMs = 2500 }) {
  const videoRef = useRef(null);
  const controlsRef = useRef(null);
  const lastScanRef = useRef({ text: '', time: 0 });
  const onScanRef = useRef(onScan);
  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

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

        // Restrict to QR + standard 1D library barcodes so MicroQR/exotic readers don't flood the console
        const hints = new Map();
        hints.set(DecodeHintType.POSSIBLE_FORMATS, [
          BarcodeFormat.QR_CODE,
          BarcodeFormat.CODE_128,
          BarcodeFormat.CODE_39,
          BarcodeFormat.EAN_13,
          BarcodeFormat.EAN_8,
          BarcodeFormat.UPC_A
        ]);
        const reader = new BrowserMultiFormatReader(hints, {
          delayBetweenScanAttempts: 250,
          delayBetweenScanSuccess: cooldownMs
        });
        const controls = await reader.decodeFromVideoDevice(
          preferred,
          videoRef.current,
          (result, err) => {
            if (!mounted) return;
            if (err) {
              const errName = String(err?.name || '');
              const isExpectedFrameMiss =
                errName === 'NotFoundException' ||
                errName === 'ChecksumException' ||
                errName === 'FormatException' ||
                /NotFoundException|ChecksumException|FormatException|No MultiFormat Readers/i.test(err?.message || '');
              if (!isExpectedFrameMiss) {
                console.warn('Camera scanner frame warning:', err?.message || err);
              }
            }
            if (!result) return;
            const text = result.getText();
            const now = Date.now();
            if (
              text &&
              (text !== lastScanRef.current.text || now - lastScanRef.current.time > cooldownMs)
            ) {
              lastScanRef.current = { text, time: now };
              onScanRef.current?.(text);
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
  }, [active, selectedDeviceId, cooldownMs]);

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
