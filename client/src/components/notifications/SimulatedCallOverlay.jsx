import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useNotifications } from '../../context/NotificationContext.jsx';

export default function SimulatedCallOverlay() {
  const { pendingCall, respondToCall } = useNotifications();
  const navigate = useNavigate();
  const [speaking, setSpeaking] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const audioCtxRef = useRef(null);
  const ringIntervalRef = useRef(null);

  const ensureAudioContext = async () => {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      audioCtxRef.current = new AudioCtx();
    }
    const ctx = audioCtxRef.current;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // Autoplay restriction still active until user gesture
      }
    }
    const running = ctx.state === 'running';
    setAudioUnlocked(running);
    if (!running) {
      setAudioBlocked(true);
    }
    return ctx;
  };

  useEffect(() => {
    const unlockOnGesture = () => {
      ensureAudioContext().catch(() => {});
    };
    window.addEventListener('pointerdown', unlockOnGesture, { passive: true });
    window.addEventListener('keydown', unlockOnGesture, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlockOnGesture);
      window.removeEventListener('keydown', unlockOnGesture);
    };
  }, []);

  const stopAudio = () => {
    try {
      if (ringIntervalRef.current) {
        clearInterval(ringIntervalRef.current);
        ringIntervalRef.current = null;
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    } catch {
      // Ignore cleanup errors
    }
    setSpeaking(false);
  };

  const playRingChime = async () => {
    try {
      const ctx = await ensureAudioContext();
      if (!ctx || ctx.state !== 'running') {
        setAudioBlocked(true);
        return false;
      }
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.setValueAtTime(659.25, now + 0.16);
      osc.frequency.setValueAtTime(783.99, now + 0.34);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.65);
      setAudioBlocked(false);
      return true;
    } catch {
      setAudioBlocked(true);
      return false;
    }
  };

  const playVoicePrompt = async () => {
    if (!pendingCall) return;
    stopAudio();
    try {
      await playRingChime();
      ringIntervalRef.current = setInterval(() => {
        playRingChime().catch(() => {});
      }, 2500);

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

          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={playVoicePrompt}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 border border-slate-700"
            >
              {speaking ? '🔊 Speaking...' : audioBlocked ? '▶️ Enable Audio Alerts & Play' : '🔊 Replay Voice'}
            </button>
            <span className="text-[11px] text-slate-400">
              {audioBlocked ? 'Autoplay paused — click to enable audio' : audioUnlocked ? '🔔 Ringtone active' : ''}
            </span>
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
