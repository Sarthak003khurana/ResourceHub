import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useNotifications } from '../../context/NotificationContext.jsx';

export default function SimulatedCallOverlay() {
  const { pendingCall, respondToCall } = useNotifications();
  const navigate = useNavigate();
  const [speaking, setSpeaking] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const audioCtxRef = useRef(null);

  const stopAudio = () => {
    try {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    } catch {
      // Ignore cleanup errors
    }
    setSpeaking(false);
  };

  const playVoicePrompt = () => {
    if (!pendingCall) return;
    stopAudio();
    try {
      // Gentle simulated ringtone chime using Web Audio API
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        audioCtxRef.current = ctx;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(523.25, ctx.currentTime);
        osc.frequency.setValueAtTime(659.25, ctx.currentTime + 0.18);
        gain.gain.setValueAtTime(0.06, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.5);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.5);
      }

      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        const text =
          pendingCall.eventType === 'LIBRARY_OVERSTAY_DETECTED' || /overstay|expired/i.test(pendingCall.title || '')
            ? 'Your ResourceHub library session has expired. Please extend your session or check out of the library.'
            : (pendingCall.message || 'Your ResourceHub library session has expired. Please extend your session or check out of the library.');
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.rate = 1.0;
        utterance.pitch = 1.0;
        utterance.onstart = () => {
          setSpeaking(true);
          setAudioBlocked(false);
        };
        utterance.onend = () => setSpeaking(false);
        utterance.onerror = () => {
          setSpeaking(false);
          setAudioBlocked(true);
        };
        window.speechSynthesis.speak(utterance);
      } else {
        setAudioBlocked(true);
      }
    } catch {
      setAudioBlocked(true);
      setSpeaking(false);
    }
  };

  useEffect(() => {
    if (!pendingCall) {
      stopAudio();
      return undefined;
    }
    playVoicePrompt();
    return () => stopAudio();
  }, [pendingCall?.id]);

  if (!pendingCall) return null;

  const handleAction = async (action, redirectTo = null) => {
    setSubmitting(true);
    stopAudio();
    try {
      await respondToCall(pendingCall.id, action);
      if (redirectTo) {
        navigate(redirectTo);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sim-call-title"
    >
      <div className="w-full max-w-md rounded-3xl bg-[#110d1b]/90 backdrop-blur-xl text-white border border-rose-500/40 shadow-2xl overflow-hidden">
        {/* Top Banner */}
        <div className="bg-gradient-to-r from-rose-600 to-amber-600 px-6 py-4 flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/30 text-[11px] font-bold tracking-wider uppercase">
            <span className="w-2 h-2 rounded-full bg-white animate-ping" />
            SIMULATED CALL
          </span>
          <span className="text-xs font-medium text-white/90">Web Speech TTS</span>
        </div>

        <div className="p-6 space-y-5 text-center">
          <div className="w-16 h-16 mx-auto rounded-full bg-rose-500/20 border border-rose-400/40 flex items-center justify-center text-3xl animate-pulse">
            📞
          </div>

          <div>
            <p className="text-xs uppercase tracking-widest text-rose-300 font-semibold">
              ResourceHub Library Desk
            </p>
            <h2 id="sim-call-title" className="text-xl font-bold mt-1">
              {pendingCall.title?.replace(/^SIMULATED CALL:\s*/i, '') || 'Library Overstay Alert'}
            </h2>
            <p className="text-sm text-slate-300 mt-2 leading-relaxed">
              {pendingCall.message}
            </p>
          </div>

          <div className="flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={playVoicePrompt}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 border border-slate-700"
            >
              {speaking ? '🔊 Speaking...' : audioBlocked ? '▶️ Play Voice Alert' : '🔊 Replay Voice'}
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => handleAction('ACK')}
              className="px-3 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-colors disabled:opacity-50"
            >
              ✓ Acknowledge
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => handleAction('EXTEND_REQUEST', pendingCall.actionUrl || '/library')}
              className="px-3 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-colors disabled:opacity-50"
            >
              ⏱ Extend Session
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => handleAction('ACK', '/library')}
              className="px-3 py-2.5 rounded-2xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold transition-colors disabled:opacity-50"
            >
              🎫 View Checkout Pass
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => handleAction('SILENCE')}
              className="px-3 py-2.5 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold transition-colors disabled:opacity-50"
            >
              🔕 Silence
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
