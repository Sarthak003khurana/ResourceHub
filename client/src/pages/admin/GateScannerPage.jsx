// ============================================
// GATESCANNERPAGE.JSX - Stage 2B Librarian Gate Access Scanner
// Supports Entrance/Exit modes, Camera QR/Barcode, USB Wedge,
// RFID Reader / Simulator, and Manual Booking Lookup.
// ============================================

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import { API } from '../../services/api.js';
import { useToast } from '../../context/ToastContext.jsx';
import CameraScanner from '../../components/common/CameraScanner.jsx';
import Badge from '../../components/common/Badge.jsx';

function playBeep(isSuccess) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = isSuccess ? 'sine' : 'sawtooth';
    osc.frequency.setValueAtTime(isSuccess ? 880 : 220, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (isSuccess ? 0.14 : 0.28));
  } catch {
    // Ignore audio context restrictions
  }
}

export default function GateScannerPage() {
  const { error } = useToast();
  const [direction, setDirection] = useState('ENTRY'); // 'ENTRY' | 'EXIT'
  const [inputMode, setInputMode] = useState('CAMERA'); // 'CAMERA' | 'USB' | 'RFID' | 'MANUAL'
  const [gateId, setGateId] = useState('MAIN_GATE');
  const [soundEnabled, setSoundEnabled] = useState(true);

  const [manualInput, setManualInput] = useState('');
  const [rfidInput, setRfidInput] = useState('');
  const [usbInput, setUsbInput] = useState('');
  const [processing, setProcessing] = useState(false);
  const [scanResult, setScanResult] = useState(null);
  const [occupancy, setOccupancy] = useState(null);
  const [simulatorAllowed, setSimulatorAllowed] = useState(false);

  const usbRef = useRef(null);

  const fetchOccupancy = useCallback(async () => {
    try {
      const res = await API.get('/api/library/occupancy');
      setOccupancy(res);
      setSimulatorAllowed(Boolean(res.rfidSimulatorAllowed));
    } catch {
      // Non-blocking
    }
  }, []);

  useEffect(() => {
    fetchOccupancy();
  }, [fetchOccupancy]);

  useEffect(() => {
    if (inputMode === 'USB' && usbRef.current) {
      usbRef.current.focus();
    }
  }, [inputMode]);

  const executeScan = useCallback(async ({ method, credential, bookingId }) => {
    if (processing) return;
    setProcessing(true);
    try {
      const endpoint =
        direction === 'ENTRY'
          ? '/api/library/access/check-in'
          : '/api/library/access/check-out';

      const res = await API.post(endpoint, {
        method,
        credential,
        bookingId,
        gateId
      });

      setScanResult({
        ok: true,
        direction,
        method,
        message: res.message,
        booking: res.booking,
        currentInsideCount: res.currentInsideCount,
        actualDurationMinutes: res.actualDurationMinutes,
        timestamp: new Date().toISOString()
      });

      if (soundEnabled) playBeep(true);
      fetchOccupancy();
    } catch (err) {
      const msg = err.message || 'Verification rejected';
      setScanResult({
        ok: false,
        direction,
        method,
        message: msg,
        code: err.data?.code || 'REJECTED',
        timestamp: new Date().toISOString()
      });
      if (soundEnabled) playBeep(false);
    } finally {
      setProcessing(false);
    }
  }, [direction, gateId, processing, soundEnabled, fetchOccupancy]);

  const handleCameraDetect = useCallback((rawText) => {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) return;
    const detectedMethod = trimmed.startsWith('RH2.') ? 'QR' : 'BARCODE';
    executeScan({ method: detectedMethod, credential: trimmed });
  }, [executeScan]);

  const handleUsbSubmit = (e) => {
    e.preventDefault();
    const val = usbInput.trim();
    if (!val) return;
    const detectedMethod = val.startsWith('RH2.') ? 'QR' : 'BARCODE';
    setUsbInput('');
    executeScan({ method: detectedMethod, credential: val });
  };

  const handleRfidSubmit = (e, useSimulator = false) => {
    e.preventDefault();
    const val = rfidInput.trim();
    if (!val) {
      error('Enter or scan an RFID card UID');
      return;
    }
    setRfidInput('');
    executeScan({ method: useSimulator ? 'RFID_SIMULATOR' : 'RFID', credential: val });
  };

  const handleManualSubmit = (e) => {
    e.preventDefault();
    const val = manualInput.trim();
    if (!val) return;
    executeScan({ method: 'MANUAL', bookingId: val });
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-slate-100 tracking-tight">
            Library Gate Access Scanner
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
            Verify QR passes, Code 128 barcodes, RFID student cards, or authorized manual booking IDs.
          </p>
        </div>

        <div className="flex items-center gap-3">
          {occupancy && (
            <div className="px-4 py-2 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-bold">
              Inside: <span className="text-indigo-600 dark:text-indigo-400">{occupancy.currentInsideCount}</span> / {occupancy.totalCapacity}
            </div>
          )}
          <Link
            to="/admin/library"
            className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-200"
          >
            ← Library Control
          </Link>
        </div>
      </div>

      {/* Mode & Gate Controls */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 border border-slate-100 dark:border-slate-800 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex gap-2 bg-slate-100 dark:bg-slate-800 p-1 rounded-2xl w-fit">
          <button
            type="button"
            onClick={() => { setDirection('ENTRY'); setScanResult(null); }}
            className={`px-5 py-2.5 rounded-xl text-xs font-bold transition-all ${
              direction === 'ENTRY'
                ? 'bg-emerald-600 text-white shadow-md'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            🟢 Entrance Mode (Check-In)
          </button>
          <button
            type="button"
            onClick={() => { setDirection('EXIT'); setScanResult(null); }}
            className={`px-5 py-2.5 rounded-xl text-xs font-bold transition-all ${
              direction === 'EXIT'
                ? 'bg-indigo-600 text-white shadow-md'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            🔵 Exit Mode (Check-Out)
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <input
            type="text"
            value={gateId}
            onChange={(e) => setGateId(e.target.value)}
            aria-label="Gate Identifier"
            placeholder="Gate ID"
            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono"
          />
          <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={soundEnabled}
              onChange={(e) => setSoundEnabled(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600"
            />
            Audio Tone
          </label>
        </div>
      </div>

      {/* Scanner Input Tabs + Result Panel */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 shadow-sm space-y-5">
          <div className="flex flex-wrap gap-2">
            {[
              { id: 'CAMERA', label: '📷 Camera (QR/Barcode)' },
              { id: 'USB', label: '🔫 USB Scanner' },
              { id: 'RFID', label: '💳 RFID Reader' },
              { id: 'MANUAL', label: '⌨️ Manual ID' }
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setInputMode(tab.id)}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-all ${
                  inputMode === tab.id
                    ? 'bg-indigo-600 text-white border-indigo-600'
                    : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {inputMode === 'CAMERA' && (
            <CameraScanner active={inputMode === 'CAMERA'} onScan={handleCameraDetect} />
          )}

          {inputMode === 'USB' && (
            <form onSubmit={handleUsbSubmit} className="space-y-3">
              <p className="text-xs text-slate-500">
                Focus the field below and scan with any USB keyboard-wedge QR or Code 128 barcode scanner.
              </p>
              <input
                ref={usbRef}
                type="text"
                value={usbInput}
                onChange={(e) => setUsbInput(e.target.value)}
                placeholder="Waiting for USB scanner input..."
                className="w-full px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm font-mono"
              />
              <button
                type="submit"
                disabled={processing || !usbInput.trim()}
                className="px-5 py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-bold disabled:opacity-50"
              >
                {processing ? 'Verifying...' : `Verify ${direction}`}
              </button>
            </form>
          )}

          {inputMode === 'RFID' && (
            <form onSubmit={(e) => handleRfidSubmit(e, false)} className="space-y-4">
              <p className="text-xs text-slate-500">
                Tap an RFID card on a connected keyboard-wedge reader, or use the explicitly labeled development simulator below.
              </p>
              <input
                type="text"
                value={rfidInput}
                onChange={(e) => setRfidInput(e.target.value)}
                placeholder="Scan or enter RFID UID (e.g. A1B2C3D4)"
                className="w-full px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm font-mono uppercase"
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  disabled={processing}
                  className="px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-bold disabled:opacity-50"
                >
                  Verify Hardware RFID Scan
                </button>
                {simulatorAllowed && (
                  <button
                    type="button"
                    disabled={processing}
                    onClick={(e) => handleRfidSubmit(e, true)}
                    className="px-4 py-2.5 rounded-xl bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/40 text-xs font-bold disabled:opacity-50"
                  >
                    🧪 Simulate RFID Tap (Dev/Demo)
                  </button>
                )}
              </div>
            </form>
          )}

          {inputMode === 'MANUAL' && (
            <form onSubmit={handleManualSubmit} className="space-y-3">
              <p className="text-xs text-slate-500">
                Authorized fallback: enter the exact Library Booking UUID to record {direction.toLowerCase()}.
              </p>
              <input
                type="text"
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                placeholder="Booking UUID..."
                className="w-full px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm font-mono"
              />
              <button
                type="submit"
                disabled={processing || !manualInput.trim()}
                className="px-5 py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-bold disabled:opacity-50"
              >
                {processing ? 'Processing...' : `Record Manual ${direction}`}
              </button>
            </form>
          )}
        </div>

        {/* Verification Result Banner */}
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 shadow-sm flex flex-col justify-between">
          {!scanResult ? (
            <div className="py-16 text-center space-y-2">
              <div className="text-4xl">🛂</div>
              <p className="text-sm font-bold text-slate-700 dark:text-slate-300">
                Ready for {direction === 'ENTRY' ? 'Entrance' : 'Exit'} Verification
              </p>
              <p className="text-xs text-slate-500">
                Scan a pass or tap an RFID card. Results only confirm after backend transaction approval.
              </p>
            </div>
          ) : scanResult.ok ? (
            <div className="p-6 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border-2 border-emerald-500 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                  ✓ {scanResult.direction === 'ENTRY' ? 'Access Granted' : 'Exit Verified'}
                </span>
                <Badge variant="success">{scanResult.booking?.status}</Badge>
              </div>
              <h3 className="text-xl font-black text-slate-900 dark:text-slate-100">
                {scanResult.booking?.userName}
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-300">
                {scanResult.booking?.userEmail} • Ref: <span className="font-mono">LIB-{scanResult.booking?.id?.slice(0, 8).toUpperCase()}</span>
              </p>
              <p className="text-xs text-emerald-800 dark:text-emerald-200 font-medium">
                {scanResult.message}
              </p>
              <div className="text-xs text-slate-600 dark:text-slate-300 space-y-1 pt-2 border-t border-emerald-500/20">
                <p><strong>Method:</strong> {scanResult.method}</p>
                <p><strong>Current Inside Occupancy:</strong> {scanResult.currentInsideCount}</p>
                {scanResult.actualDurationMinutes !== undefined && (
                  <p><strong>Visit Duration:</strong> {scanResult.actualDurationMinutes} min</p>
                )}
              </div>
            </div>
          ) : (
            <div className="p-6 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border-2 border-rose-500 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black uppercase tracking-wider text-rose-700 dark:text-rose-300">
                  ✕ Verification Rejected
                </span>
                <Badge variant="danger">{scanResult.code || 'DENIED'}</Badge>
              </div>
              <p className="text-sm font-bold text-rose-900 dark:text-rose-100">
                {scanResult.message}
              </p>
              <p className="text-[11px] text-rose-700 dark:text-rose-300">
                Direction: {scanResult.direction} • Method: {scanResult.method}
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
