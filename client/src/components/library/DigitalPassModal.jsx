// ============================================
// DIGITALPASSMODAL.JSX - Stage 2B Student Digital Access Pass
// Renders real scannable QR code (qrcode) & Code 128 barcode (jsbarcode).
// ============================================

import React, { useState, useEffect, useRef, useCallback } from 'react';
import QRCode from 'qrcode';
import JsBarcode from 'jsbarcode';
import Modal from '../common/Modal.jsx';
import Badge from '../common/Badge.jsx';
import LoadingSpinner from '../common/LoadingSpinner.jsx';
import { API } from '../../services/api.js';
import { useToast } from '../../context/ToastContext.jsx';

function formatIST(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short'
  });
}

export default function DigitalPassModal({ isOpen, onClose, bookingId }) {
  const { success, error } = useToast();
  const [pass, setPass] = useState(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [mode, setMode] = useState('qr'); // 'qr' | 'barcode'
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [nowTickMs, setNowTickMs] = useState(Date.now());
  const barcodeSvgRef = useRef(null);

  const loadPass = useCallback(async (forceRefresh = false) => {
    if (!bookingId) return;
    try {
      if (forceRefresh) setRefreshing(true);
      else setLoading(true);

      const res = forceRefresh
        ? await API.post(`/api/library/bookings/${bookingId}/pass/refresh`, {})
        : await API.get(`/api/library/bookings/${bookingId}/pass`);

      setPass(res.pass);
      if (res?.pass?.serverNowMs) {
        setServerOffsetMs(Number(res.pass.serverNowMs) - Date.now());
        setNowTickMs(Date.now());
      }
      if (forceRefresh) {
        success('Digital pass credential rotated!');
      }
    } catch (err) {
      error(err.message || 'Could not load digital access pass');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [bookingId, error, success]);

  useEffect(() => {
    if (isOpen && bookingId) {
      setMode('qr');
      loadPass(false);
    } else {
      setPass(null);
      setQrDataUrl('');
    }
  }, [isOpen, bookingId, loadPass]);

  // Render QR code image via qrcode library
  useEffect(() => {
    let active = true;
    if (pass?.qr?.token && mode === 'qr') {
      QRCode.toDataURL(pass.qr.token, {
        width: 260,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: { dark: '#0f172a', light: '#ffffff' }
      })
        .then((url) => {
          if (active) setQrDataUrl(url);
        })
        .catch(() => {
          if (active) setQrDataUrl('');
        });
    }
    return () => { active = false; };
  }, [pass, mode]);

  useEffect(() => {
    if (!isOpen || !pass?.entryDeadlineAt) return undefined;
    const id = setInterval(() => setNowTickMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isOpen, pass?.entryDeadlineAt]);

  // Render Code 128 barcode via jsbarcode library
  useEffect(() => {
    if (pass?.barcode?.code && mode === 'barcode' && barcodeSvgRef.current) {
      try {
        JsBarcode(barcodeSvgRef.current, pass.barcode.code, {
          format: 'CODE128',
          lineColor: '#0f172a',
          background: '#ffffff',
          width: 2,
          height: 75,
          displayValue: true,
          fontSize: 14,
          margin: 10
        });
      } catch {
        // Ignore render error
      }
    }
  }, [pass, mode]);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Digital Library Access Pass" maxWidth="max-w-lg">
      {loading ? (
        <LoadingSpinner text="Generating secure digital pass..." />
      ) : !pass ? (
        <p className="text-xs text-slate-500">Pass unavailable.</p>
      ) : (
        <div className="space-y-4">
          {/* Pass Header Card */}
          <div className="p-4 rounded-2xl bg-gradient-to-br from-indigo-900 via-indigo-800 to-purple-900 text-white space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-mono uppercase tracking-widest text-indigo-200">
                {pass.bookingReference}
              </span>
              <Badge variant={pass.passValid ? 'success' : 'default'}>
                {pass.status}
              </Badge>
            </div>
            <h4 className="text-lg font-extrabold">{pass.studentDisplayName}</h4>
            <p className="text-xs text-indigo-200">{pass.libraryName}</p>
            <div className="grid grid-cols-2 gap-2 pt-2 text-[11px] border-t border-white/15">
              <div>
                <span className="text-indigo-300 block">Date</span>
                <span className="font-semibold">{pass.date}</span>
              </div>
              <div>
                <span className="text-indigo-300 block">Session Window</span>
                <span className="font-semibold">
                  {new Date(pass.startTime).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })} – {new Date(pass.endTime).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })} IST
                </span>
              </div>
              {pass.entryDeadlineAt && (
                <div>
                  <span className="text-indigo-300 block">Entry Deadline</span>
                  <span className="font-semibold">
                    {new Date(pass.entryDeadlineAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit' })} IST
                  </span>
                </div>
              )}
              {pass.status === 'RESERVED' && pass.entryDeadlineAt && (() => {
                const remSec = Math.max(0, Math.floor((new Date(pass.entryDeadlineAt).getTime() - (nowTickMs + serverOffsetMs)) / 1000));
                const mins = Math.floor(remSec / 60);
                const secs = remSec % 60;
                return (
                  <div>
                    <span className="text-indigo-300 block">Remaining to Scan QR</span>
                    <span className={`font-bold ${remSec <= 15 ? 'text-amber-300' : 'text-emerald-300'}`}>
                      {remSec > 0 ? `${mins}m ${String(secs).padStart(2, '0')}s` : 'Window Expired'}
                    </span>
                  </div>
                );
              })()}
            </div>
          </div>

          {pass.passValid && (
            <div className="px-3.5 py-2 rounded-xl bg-indigo-50/80 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-900/50 text-[11px] text-indigo-800 dark:text-indigo-200 font-medium">
              {pass.purpose === 'ENTRY'
                ? 'Scan this QR code at the Gate Scanner before the entry deadline to activate your session.'
                : 'Scan this Exit QR code in Exit Mode at the Gate Scanner when leaving the library.'}
            </div>
          )}

          {/* Active QR / Barcode Display */}
          {pass.passValid ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex gap-1.5 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
                  <button
                    type="button"
                    onClick={() => setMode('qr')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                      mode === 'qr'
                        ? 'bg-white dark:bg-slate-700 text-indigo-600 dark:text-indigo-300 shadow-sm'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    QR Pass ({pass.purpose})
                  </button>
                  <button
                    type="button"
                    onClick={() => setMode('barcode')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                      mode === 'barcode'
                        ? 'bg-white dark:bg-slate-700 text-indigo-600 dark:text-indigo-300 shadow-sm'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Code 128 Barcode
                  </button>
                </div>

                <button
                  type="button"
                  disabled={refreshing}
                  onClick={() => loadPass(true)}
                  className="px-3 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-300 text-xs font-bold hover:bg-indigo-100 disabled:opacity-50"
                >
                  {refreshing ? 'Refreshing...' : '↻ Refresh Pass'}
                </button>
              </div>

              <div className="flex flex-col items-center justify-center p-5 rounded-2xl bg-white border border-slate-200 shadow-inner">
                {mode === 'qr' ? (
                  qrDataUrl ? (
                    <>
                      <img src={qrDataUrl} alt="Library Access QR Code" className="w-56 h-56 object-contain" />
                      <p className="text-[11px] text-slate-500 mt-2 text-center">
                        Purpose: <strong className="text-slate-800">{pass.purpose}</strong> • Short-lived token expires {formatIST(pass.qr?.expiresAt)}
                      </p>
                    </>
                  ) : (
                    <p className="text-xs text-slate-500 py-10">Rendering QR code...</p>
                  )
                ) : (
                  <>
                    <svg ref={barcodeSvgRef} className="max-w-full" />
                    <p className="text-[11px] text-slate-500 mt-2 text-center">
                      {pass.barcode?.policyNote}
                    </p>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs space-y-1.5">
              <p className="font-bold text-slate-800 dark:text-slate-200">
                Visit Summary ({pass.status})
              </p>
              <p className="text-slate-600 dark:text-slate-400">Checked In: {formatIST(pass.checkInAt)}</p>
              <p className="text-slate-600 dark:text-slate-400">Checked Out: {formatIST(pass.checkOutAt)}</p>
            </div>
          )}

          {/* Check-In / Check-Out Timestamps & Instructions */}
          <div className="p-3.5 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-100 dark:border-indigo-900 text-[11px] text-indigo-900 dark:text-indigo-200 space-y-1.5">
            {pass.checkInAt && (
              <p><strong>Verified Entry:</strong> {formatIST(pass.checkInAt)}</p>
            )}
            {pass.checkOutAt && (
              <p><strong>Verified Exit:</strong> {formatIST(pass.checkOutAt)}</p>
            )}
            <p><strong>Entrance:</strong> {pass.instructions?.entrance}</p>
            <p><strong>Exit:</strong> {pass.instructions?.exit}</p>
          </div>
        </div>
      )}
    </Modal>
  );
}
