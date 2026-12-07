import React, { useCallback, useEffect, useState } from 'react';
import { API } from '../../services/api.js';
import { useToast } from '../../context/ToastContext.jsx';
import Badge from '../../components/common/Badge.jsx';
import CameraScanner from '../../components/common/CameraScanner.jsx';
import Modal from '../../components/common/Modal.jsx';

export default function AdminCirculationPage() {
  const { success, error } = useToast();
  const [tab, setTab] = useState('issue'); // 'issue' | 'return'
  const [patronQuery, setPatronQuery] = useState('');
  const [patronData, setPatronData] = useState(null);
  const [bookCode, setBookCode] = useState('');
  const [bookLookup, setBookLookup] = useState(null);
  const [newCopyBarcode, setNewCopyBarcode] = useState('');
  const [conditionRating, setConditionRating] = useState(5);
  const [recent, setRecent] = useState([]);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadRecent = useCallback(async () => {
    try {
      const res = await API.get('/api/circulation/recent');
      setRecent(res?.records || []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadRecent();
  }, [loadRecent]);

  const handleLookupPatron = async (e) => {
    if (e) e.preventDefault();
    if (!patronQuery.trim()) return;
    setBusy(true);
    try {
      const res = await API.get('/api/circulation/patron', { params: { q: patronQuery.trim() } });
      setPatronData(res);
    } catch (err) {
      setPatronData(null);
      error(err?.message || 'Patron not found');
    } finally {
      setBusy(false);
    }
  };

  const handleLookupBook = async (overrideCode = null) => {
    const code = String(overrideCode !== null ? overrideCode : bookCode).trim();
    if (!code) return;
    setBusy(true);
    try {
      const res = await API.get('/api/circulation/lookup', { params: { code } });
      setBookLookup(res);
    } catch (err) {
      setBookLookup(null);
      error(err?.message || 'Book or copy barcode not found');
    } finally {
      setBusy(false);
    }
  };

  const handleRegisterCopy = async (e) => {
    e.preventDefault();
    if (!bookLookup?.book?.id || !newCopyBarcode.trim()) return;
    setBusy(true);
    try {
      await API.post('/api/circulation/copies', {
        itemId: bookLookup.book.id,
        barcode: newCopyBarcode.trim()
      });
      success(`Copy barcode "${newCopyBarcode.trim()}" registered!`);
      setNewCopyBarcode('');
      handleLookupBook(bookCode);
    } catch (err) {
      error(err?.message || 'Failed to register physical copy');
    } finally {
      setBusy(false);
    }
  };

  const handleIssueBook = async () => {
    if (!patronData?.patron?.id || !bookLookup?.book?.id) return;
    setBusy(true);
    try {
      const res = await API.post('/api/circulation/issue', {
        itemId: bookLookup.book.id,
        copyBarcode: bookLookup.copy?.barcode || null,
        patronId: patronData.patron.id,
        dueDays: 14
      });
      success(`Issued "${bookLookup.book.title}" — Due ${new Date(res.reservation.dueDate).toLocaleDateString()}`);
      await Promise.all([handleLookupPatron(), handleLookupBook(bookCode), loadRecent()]);
    } catch (err) {
      error(err?.message || 'Failed to issue book');
    } finally {
      setBusy(false);
    }
  };

  const handleReturnBook = async (reservationId = null) => {
    setBusy(true);
    try {
      const res = await API.post('/api/circulation/return', {
        reservationId,
        copyBarcode: bookLookup?.copy?.barcode || null,
        code: !reservationId && bookCode ? bookCode.trim() : null,
        patronId: patronData?.patron?.id || null,
        conditionRating: Number(conditionRating)
      });
      success(
        res.totalFine > 0
          ? `Returned "${res.item.title}" with ₹${res.totalFine} fine assessed.`
          : `Returned "${res.item.title}" cleanly.`
      );
      if (patronQuery.trim()) handleLookupPatron();
      if (bookCode.trim()) handleLookupBook(bookCode);
      loadRecent();
    } catch (err) {
      error(err?.message || 'Failed to return book');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">
            Staff Book Circulation Desk
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Issue and return physical books using ISBNs, registered copy barcodes, webcam/USB scanners, and RFID/email patron lookup.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setTab('issue')}
            className={`px-4 py-2 rounded-xl text-xs font-bold ${
              tab === 'issue' ? 'bg-indigo-600 text-white' : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800'
            }`}
          >
            Issue Book
          </button>
          <button
            type="button"
            onClick={() => setTab('return')}
            className={`px-4 py-2 rounded-xl text-xs font-bold ${
              tab === 'return' ? 'bg-indigo-600 text-white' : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800'
            }`}
          >
            Return Book
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Patron Lookup */}
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 space-y-4">
          <h2 className="text-base font-bold">1. Identify Patron</h2>
          <form onSubmit={handleLookupPatron} className="flex gap-2">
            <input
              type="text"
              value={patronQuery}
              onChange={(e) => setPatronQuery(e.target.value)}
              placeholder="Patron email, user ID, or RFID UID..."
              className="flex-1 px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm"
            />
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-bold"
            >
              Lookup
            </button>
          </form>

          {patronData && (
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-bold">{patronData.patron.name}</p>
                  <p className="text-xs text-slate-500">{patronData.patron.email}</p>
                </div>
                <Badge variant="primary">Reliability {patronData.patron.reliabilityScore}</Badge>
              </div>
              {patronData.activeBookLoans.length > 0 && (
                <div className="space-y-1.5 pt-2 border-t border-slate-200 dark:border-slate-700">
                  <p className="text-[11px] font-bold text-slate-500">Active Book Loans ({patronData.activeBookLoans.length})</p>
                  {patronData.activeBookLoans.map((loan) => (
                    <div key={loan.id} className="flex items-center justify-between text-xs bg-white dark:bg-slate-900 p-2.5 rounded-xl">
                      <div>
                        <p className="font-semibold">{loan.itemTitle}</p>
                        <p className="text-[10px] text-slate-400">
                          Due: {new Date(loan.dueDate).toLocaleDateString()} {loan.copyBarcode ? `• Copy ${loan.copyBarcode}` : ''}
                        </p>
                      </div>
                      {tab === 'return' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleReturnBook(loan.id)}
                          className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-bold"
                        >
                          Return
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Book Barcode / ISBN Lookup */}
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 space-y-4">
          <h2 className="text-base font-bold">2. Scan Copy Barcode or ISBN</h2>
          <div className="flex gap-2">
            <input
              type="text"
              value={bookCode}
              onChange={(e) => setBookCode(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleLookupBook()}
              placeholder="Scan or enter copy barcode / ISBN..."
              className="flex-1 px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm"
            />
            <button
              type="button"
              onClick={() => setScannerOpen(true)}
              className="px-3.5 py-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-300 text-xs font-bold"
            >
              📷 Scan
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => handleLookupBook()}
              className="px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-bold"
            >
              Find
            </button>
          </div>

          {bookLookup && (
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-bold">{bookLookup.book.title}</p>
                  <p className="text-xs text-slate-500">
                    {bookLookup.book.author} • ISBN: {bookLookup.book.isbn || 'N/A'}
                  </p>
                </div>
                <Badge variant={bookLookup.matchType === 'COPY_BARCODE' ? 'success' : 'warning'}>
                  {bookLookup.matchType === 'COPY_BARCODE' ? 'Physical Copy' : 'Edition Match'}
                </Badge>
              </div>
              <p className="text-xs">
                Available copies: <strong>{bookLookup.book.availableQuantity ?? 0}</strong> / {bookLookup.book.quantity ?? 1}
              </p>

              {tab === 'issue' ? (
                <button
                  type="button"
                  disabled={busy || !patronData?.patron?.id || (bookLookup.book.availableQuantity ?? 0) <= 0}
                  onClick={handleIssueBook}
                  className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold disabled:opacity-50"
                >
                  Issue Book to {patronData?.patron?.name || 'Selected Patron'} (14 Days)
                </button>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center gap-3 text-xs">
                    <label className="font-semibold">Return Condition (1–5):</label>
                    <select
                      value={conditionRating}
                      onChange={(e) => setConditionRating(e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                    >
                      {[5, 4, 3, 2, 1].map((r) => (
                        <option key={r} value={r}>{r} / 5</option>
                      ))}
                    </select>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleReturnBook(bookLookup.copy?.activeReservationId || null)}
                    className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold disabled:opacity-50"
                  >
                    Complete Book Return &amp; Assess Fines
                  </button>
                </div>
              )}

              {/* Register unique physical copy */}
              <form onSubmit={handleRegisterCopy} className="pt-2 border-t border-slate-200 dark:border-slate-700 flex gap-2">
                <input
                  type="text"
                  value={newCopyBarcode}
                  onChange={(e) => setNewCopyBarcode(e.target.value)}
                  placeholder="Register new unique copy barcode..."
                  className="flex-1 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs"
                />
                <button
                  type="submit"
                  disabled={busy || !newCopyBarcode.trim()}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 text-white text-xs font-bold disabled:opacity-50"
                >
                  + Copy
                </button>
              </form>
            </div>
          )}
        </div>
      </div>

      {/* Recent Circulation */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-100 dark:border-slate-800 space-y-3">
        <h2 className="text-base font-bold">Recent Book Circulation</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-100 dark:border-slate-800 text-slate-500">
                <th className="py-2 pr-3">Book</th>
                <th className="py-2 pr-3">Patron</th>
                <th className="py-2 pr-3">Copy Barcode</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2">Due / Returned</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {recent.map((r) => (
                <tr key={r.id}>
                  <td className="py-2 pr-3 font-semibold">{r.itemTitle}</td>
                  <td className="py-2 pr-3">{r.userName || r.userId}</td>
                  <td className="py-2 pr-3 font-mono text-[11px]">{r.copyBarcode || 'Edition'}</td>
                  <td className="py-2 pr-3">
                    <Badge variant={r.status === 'active' ? 'primary' : 'success'}>{r.status}</Badge>
                  </td>
                  <td className="py-2 text-slate-500">
                    {r.returnedAt
                      ? `Returned ${new Date(r.returnedAt).toLocaleDateString()}`
                      : `Due ${new Date(r.dueDate).toLocaleDateString()}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <Modal isOpen={scannerOpen} onClose={() => setScannerOpen(false)} title="Scan Book Barcode or ISBN">
        <CameraScanner
          active={scannerOpen}
          onScan={(code) => {
            setScannerOpen(false);
            setBookCode(code);
            handleLookupBook(code);
          }}
        />
      </Modal>
    </div>
  );
}
