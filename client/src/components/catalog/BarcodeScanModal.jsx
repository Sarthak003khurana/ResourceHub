// ============================================
// BARCODESCANMODAL.JSX - Stage 2B Book Barcode / ISBN Lookup Modal
// ============================================

import React, { useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import Modal from '../common/Modal.jsx';
import CameraScanner from '../common/CameraScanner.jsx';
import Badge from '../common/Badge.jsx';
import { API } from '../../services/api.js';
import { useToast } from '../../context/ToastContext.jsx';

export default function BarcodeScanModal({ isOpen, onClose, onBorrowSuccess }) {
  const { success, error } = useToast();
  const navigate = useNavigate();

  const [codeInput, setCodeInput] = useState('');
  const [useCamera, setUseCamera] = useState(false);
  const [loading, setLoading] = useState(false);
  const [lookupResult, setLookupResult] = useState(null);
  const [borrowingId, setBorrowingId] = useState(null);

  const performLookup = useCallback(async (rawCode) => {
    const clean = String(rawCode || '').trim();
    if (!clean) return;
    setLoading(true);
    setLookupResult(null);
    try {
      const res = await API.get(`/api/items/barcode/${encodeURIComponent(clean)}`);
      setLookupResult(res);
      setUseCamera(false);
    } catch (err) {
      error(err.message || `No item matched barcode "${clean}"`);
    } finally {
      setLoading(false);
    }
  }, [error]);

  const handleBorrow = async (itemId) => {
    setBorrowingId(itemId);
    try {
      await API.post('/api/reservations', { itemId });
      success('Book borrowed successfully (14-day loan)!');
      onBorrowSuccess?.();
      onClose();
    } catch (err) {
      error(err.message || 'Could not borrow book');
    } finally {
      setBorrowingId(null);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Scan Book Barcode / ISBN" maxWidth="max-w-xl">
      <div className="space-y-4">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setUseCamera((v) => !v)}
            className="px-3.5 py-2 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-300 text-xs font-bold"
          >
            {useCamera ? 'Hide Camera' : '📷 Use Camera Scanner'}
          </button>
        </div>

        {useCamera && (
          <CameraScanner active={isOpen && useCamera} onScan={performLookup} />
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            performLookup(codeInput);
          }}
          className="flex gap-2"
        >
          <input
            type="text"
            value={codeInput}
            onChange={(e) => setCodeInput(e.target.value)}
            placeholder="Scan or enter ISBN / Item ID / Copy Barcode..."
            className="flex-1 px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono"
          />
          <button
            type="submit"
            disabled={loading || !codeInput.trim()}
            className="px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-bold disabled:opacity-50"
          >
            {loading ? 'Looking up...' : 'Lookup'}
          </button>
        </form>

        {lookupResult?.matches?.length > 0 && (
          <div className="space-y-3 pt-2">
            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span>Match Type: <strong>{lookupResult.matchType}</strong></span>
              {lookupResult.isEditionLevelMatch && (
                <span>ISBN matches edition (shared copy pool)</span>
              )}
            </div>

            {lookupResult.matches.map((item) => (
              <div
                key={item.id}
                className="p-4 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div>
                  <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100">{item.title}</h4>
                  <p className="text-xs text-slate-500">
                    {item.author || item.category} {item.isbn ? `• ISBN ${item.isbn}` : ''}
                  </p>
                  <div className="mt-1">
                    <Badge variant={(item.availableQuantity ?? 1) > 0 ? 'success' : 'danger'}>
                      {item.type === 'book'
                        ? `${item.availableQuantity ?? 1} / ${item.quantity ?? 1} available`
                        : item.status}
                    </Badge>
                  </div>
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      navigate(`/catalog/${item.id}`);
                    }}
                    className="px-3 py-2 rounded-xl bg-slate-200 dark:bg-slate-700 text-xs font-semibold"
                  >
                    Details
                  </button>
                  {item.type === 'book' && (item.availableQuantity ?? 1) > 0 && (
                    <button
                      type="button"
                      disabled={borrowingId === item.id}
                      onClick={() => handleBorrow(item.id)}
                      className="px-3 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold disabled:opacity-50"
                    >
                      {borrowingId === item.id ? 'Borrowing...' : 'Issue Book'}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
