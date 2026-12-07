import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { API } from '../services/api.js';
import { useToast } from '../context/ToastContext.jsx';
import Badge from '../components/common/Badge.jsx';

export default function AssistantPage() {
  const { success, error } = useToast();
  const navigate = useNavigate();

  const [status, setStatus] = useState(null);
  const [suggestions, setSuggestions] = useState([]);
  const [conversations, setConversations] = useState([]);
  const [activeConvId, setActiveConvId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [personalizationEnabled, setPersonalizationEnabled] = useState(
    () => localStorage.getItem('rh_ai_personalize') !== 'false'
  );
  const [confirmingId, setConfirmingId] = useState('');
  const [listening, setListening] = useState(false);
  const [speakingId, setSpeakingId] = useState(null);

  const SpeechRecognition =
    typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
  const supportsSpeechInput = Boolean(SpeechRecognition);
  const supportsTts = typeof window !== 'undefined' && 'speechSynthesis' in window;

  const bottomRef = useRef(null);

  const loadInitial = useCallback(async () => {
    try {
      const [stRes, sugRes, convRes] = await Promise.all([
        API.get('/api/assistant/status').catch(() => null),
        API.get('/api/assistant/suggestions').catch(() => ({ suggestions: [] })),
        API.get('/api/assistant/conversations').catch(() => ({ conversations: [] }))
      ]);
      if (stRes) setStatus(stRes);
      setSuggestions(sugRes?.suggestions || []);
      setConversations(convRes?.conversations || []);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    loadInitial();
  }, [loadInitial]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  const loadConversation = async (convId) => {
    try {
      const res = await API.get(`/api/assistant/conversations/${convId}`);
      setActiveConvId(convId);
      setMessages(res?.messages || []);
    } catch (err) {
      error(err?.message || 'Failed to load conversation');
    }
  };

  const handleNewConversation = () => {
    setActiveConvId(null);
    setMessages([]);
  };

  const handleDeleteConversation = async (convId, e) => {
    e.stopPropagation();
    try {
      await API.delete(`/api/assistant/conversations/${convId}`);
      setConversations((prev) => prev.filter((c) => c.id !== convId));
      if (activeConvId === convId) {
        setActiveConvId(null);
        setMessages([]);
      }
      success('Conversation deleted');
    } catch (err) {
      error(err?.message || 'Failed to delete conversation');
    }
  };

  const handleSend = async (overrideText = null) => {
    const text = String(overrideText !== null ? overrideText : input).trim();
    if (!text || sending) return;

    if (overrideText === null) setInput('');
    const tempUserMsg = {
      id: `temp_${Date.now()}`,
      role: 'user',
      content: text,
      createdAt: new Date().toISOString()
    };
    setMessages((prev) => [...prev, tempUserMsg]);
    setSending(true);

    try {
      const res = await API.post('/api/assistant/chat', {
        conversationId: activeConvId,
        message: text,
        personalizationEnabled
      });
      if (res?.conversationId) setActiveConvId(res.conversationId);
      if (res?.message) {
        setMessages((prev) => [...prev, res.message]);
      }
      loadInitial();
    } catch (err) {
      error(err?.message || 'Failed to reach ResourceHub AI');
      setMessages((prev) => [
        ...prev,
        {
          id: `err_${Date.now()}`,
          role: 'assistant',
          content: err?.message || 'ResourceHub AI could not process your request right now.',
          mode: 'DETERMINISTIC_FALLBACK',
          createdAt: new Date().toISOString()
        }
      ]);
    } finally {
      setSending(false);
    }
  };

  const updateProposalInMessages = (updatedProp) => {
    setMessages((prev) =>
      prev.map((m) => ({
        ...m,
        proposals: (m.proposals || []).map((p) => (p.id === updatedProp.id ? updatedProp : p))
      }))
    );
  };

  const handleConfirmProposal = async (proposalId) => {
    setConfirmingId(proposalId);
    try {
      const res = await API.post(`/api/assistant/actions/${proposalId}/confirm`);
      if (res?.proposal) {
        updateProposalInMessages(res.proposal);
        success('Action confirmed and executed!');
      }
    } catch (err) {
      error(err?.message || 'Failed to execute action');
    } finally {
      setConfirmingId('');
    }
  };

  const handleCancelProposal = async (proposalId) => {
    setConfirmingId(proposalId);
    try {
      const res = await API.post(`/api/assistant/actions/${proposalId}/cancel`);
      if (res?.proposal) {
        updateProposalInMessages(res.proposal);
        success('Proposal cancelled.');
      }
    } catch (err) {
      error(err?.message || 'Failed to cancel proposal');
    } finally {
      setConfirmingId('');
    }
  };

  const handleCopy = (text) => {
    navigator.clipboard?.writeText(String(text || '')).then(() => success('Copied to clipboard'));
  };

  const handleVoiceInput = () => {
    if (!SpeechRecognition || listening) return;
    try {
      const rec = new SpeechRecognition();
      rec.lang = 'en-IN';
      rec.interimResults = false;
      setListening(true);
      rec.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript || '';
        if (transcript) setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
      };
      rec.onerror = () => setListening(false);
      rec.onend = () => setListening(false);
      rec.start();
    } catch {
      setListening(false);
    }
  };

  const handleSpeak = (msg) => {
    if (!supportsTts) return;
    if (speakingId === msg.id) {
      window.speechSynthesis.cancel();
      setSpeakingId(null);
      return;
    }
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(msg.content);
    u.onend = () => setSpeakingId(null);
    u.onerror = () => setSpeakingId(null);
    setSpeakingId(msg.id);
    window.speechSynthesis.speak(u);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-4 gap-6 h-[calc(100vh-8rem)] min-h-[540px]">
      {/* Conversations Sidebar */}
      <div className="lg:col-span-1 bg-white dark:bg-slate-900 rounded-3xl border border-slate-100 dark:border-slate-800 p-4 flex flex-col gap-3 overflow-hidden">
        <button
          type="button"
          onClick={handleNewConversation}
          className="w-full py-2.5 px-4 rounded-2xl bg-gradient-to-r from-[#4648d4] to-[#8127cf] text-white text-xs font-bold shadow"
        >
          + New Conversation
        </button>

        <label className="flex items-center justify-between px-2 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 text-[11px] font-semibold text-slate-600 dark:text-slate-300 cursor-pointer">
          <span>Personalize from history</span>
          <input
            type="checkbox"
            checked={personalizationEnabled}
            onChange={(e) => setPersonalizationEnabled(e.target.checked)}
            className="rounded text-indigo-600"
          />
        </label>

        <div className="flex-1 overflow-y-auto space-y-1.5 pr-1">
          {conversations.length === 0 ? (
            <p className="text-xs text-slate-400 text-center py-6">No saved conversations yet.</p>
          ) : (
            conversations.map((c) => (
              <div
                key={c.id}
                onClick={() => loadConversation(c.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => e.key === 'Enter' && loadConversation(c.id)}
                className={`group flex items-center justify-between gap-2 px-3 py-2.5 rounded-2xl text-xs cursor-pointer transition-colors ${
                  activeConvId === c.id
                    ? 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 font-bold'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-800/60 text-slate-700 dark:text-slate-300'
                }`}
              >
                <span className="truncate">{c.title || 'Conversation'}</span>
                <button
                  type="button"
                  onClick={(e) => handleDeleteConversation(c.id, e)}
                  title="Delete conversation"
                  className="opacity-60 hover:opacity-100 text-rose-500 font-bold px-1"
                >
                  ×
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Main Chat Panel */}
      <div className="lg:col-span-3 bg-white dark:bg-slate-900 rounded-3xl border border-slate-100 dark:border-slate-800 flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-[#4648d4] to-[#8127cf] flex items-center justify-center text-white text-lg shadow">
              ✨
            </div>
            <div>
              <h1 className="text-base font-bold text-slate-900 dark:text-slate-100">
                ResourceHub AI
              </h1>
              <p className="text-[11px] text-slate-500">
                Powered by Google Gemini ({status?.primaryModel || 'gemini-3.5-flash-lite'}) • English, Hindi &amp; Hinglish
              </p>
            </div>
          </div>
          <Badge
            variant={
              status?.status === 'AVAILABLE'
                ? 'success'
                : status?.status === 'NOT_VERIFIED'
                  ? 'primary'
                  : 'warning'
            }
          >
            {status?.statusLabel || 'Provider Unavailable'}
          </Badge>
        </div>
        <div className="px-6 py-1.5 bg-slate-50 dark:bg-slate-800/40 border-b border-slate-100 dark:border-slate-800 text-[10px] text-slate-500">
          Privacy notice: Necessary chat messages and bounded catalog/account tool outputs may be processed by Google Gemini.
        </div>

        {/* Messages */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {messages.length === 0 ? (
            <div className="space-y-4 py-6">
              <p className="text-sm text-slate-600 dark:text-slate-300 text-center">
                Ask about books, live library occupancy, quiet hours, your due dates, fines, or prepare a reservation.
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                {suggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => handleSend(s)}
                    className="px-3.5 py-2 rounded-2xl bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m) => (
              <div
                key={m.id}
                className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[85%] rounded-3xl px-4 py-3 text-sm whitespace-pre-wrap leading-relaxed ${
                    m.role === 'user'
                      ? 'bg-gradient-to-r from-[#4648d4] to-[#8127cf] text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100'
                  }`}
                >
                  {m.mode === 'DETERMINISTIC_FALLBACK' && (
                    <div className="mb-1.5">
                      <Badge variant="warning">Deterministic Fallback</Badge>
                    </div>
                  )}
                  <p>{m.content}</p>

                  {m.role === 'assistant' && (
                    <div className="flex items-center gap-3 mt-2 pt-1.5 border-t border-black/5 dark:border-white/5 text-[10px] text-slate-400">
                      <button type="button" onClick={() => handleCopy(m.content)} className="hover:underline">
                        Copy
                      </button>
                      {supportsTts && (
                        <button type="button" onClick={() => handleSpeak(m)} className="hover:underline">
                          {speakingId === m.id ? '⏹ Stop' : '🔊 Read Aloud'}
                        </button>
                      )}
                      {m.model && <span>Model: {m.model}</span>}
                    </div>
                  )}
                </div>

                {/* Structured Tool Cards */}
                {Array.isArray(m.cards) && m.cards.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-2.5 w-full max-w-[85%]">
                    {m.cards.map((card, idx) => {
                      if (card.type === 'book') {
                        const b = card.data;
                        return (
                          <div
                            key={`${b.id}_${idx}`}
                            className="p-3.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-sm space-y-1.5"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <p className="text-xs font-bold text-slate-900 dark:text-slate-100 line-clamp-1">
                                {b.title}
                              </p>
                              <Badge variant={b.availableQuantity > 0 ? 'success' : 'danger'}>
                                {b.availableQuantity > 0 ? `${b.availableQuantity} avail` : 'Out'}
                              </Badge>
                            </div>
                            <p className="text-[11px] text-slate-500">
                              {b.author} • {b.category}
                            </p>
                            {b.recommendationReason && (
                              <p className="text-[10px] text-indigo-600 dark:text-indigo-400">{b.recommendationReason}</p>
                            )}
                            <button
                              type="button"
                              onClick={() => navigate(b.catalogUrl || `/catalog/${b.id}`)}
                              className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
                            >
                              View in Catalog →
                            </button>
                          </div>
                        );
                      }
                      if (card.type === 'library_occupancy') {
                        const occ = card.data;
                        return (
                          <div
                            key={`occ_${idx}`}
                            className="p-3.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-sm space-y-1"
                          >
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-bold">Live Library Occupancy</span>
                              <Badge variant="primary">{occ.utilizationBand}</Badge>
                            </div>
                            <p className="text-sm font-black text-indigo-600">
                              {occ.recordedPhysicalOccupancy} / {occ.totalCapacity} recorded inside
                            </p>
                            <p className="text-[11px] text-slate-500">
                              {occ.remainingBookableCapacity} bookable now • {occ.reservedNotArrived} pending arrival
                            </p>
                          </div>
                        );
                      }
                      if (card.type === 'equipment') {
                        const eq = card.data;
                        return (
                          <div
                            key={`${eq.id}_${idx}`}
                            className="p-3.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-sm space-y-1"
                          >
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-bold">{eq.title}</span>
                              <Badge variant={eq.isMaintenance ? 'danger' : 'success'}>{eq.status}</Badge>
                            </div>
                            <button
                              type="button"
                              onClick={() => navigate(eq.catalogUrl || `/catalog/${eq.id}`)}
                              className="text-[11px] font-bold text-indigo-600 hover:underline"
                            >
                              View Equipment →
                            </button>
                          </div>
                        );
                      }
                      return null;
                    })}
                  </div>
                )}

                {/* Action Confirmation Proposals */}
                {Array.isArray(m.proposals) && m.proposals.length > 0 && (
                  <div className="space-y-2 mt-2.5 w-full max-w-[85%]">
                    {m.proposals.map((prop) => (
                      <div
                        key={prop.id}
                        className="p-4 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-slate-900 dark:text-slate-100">{prop.title}</span>
                          <Badge
                            variant={
                              prop.status === 'CONFIRMED'
                                ? 'success'
                                : prop.status === 'CANCELLED' || prop.status === 'FAILED'
                                  ? 'danger'
                                  : 'warning'
                            }
                          >
                            {prop.status}
                          </Badge>
                        </div>
                        <p className="text-xs text-slate-600 dark:text-slate-300">{prop.summary}</p>
                        {prop.status === 'PENDING' && (
                          <div className="flex gap-2 pt-1">
                            <button
                              type="button"
                              disabled={confirmingId === prop.id}
                              onClick={() => handleConfirmProposal(prop.id)}
                              className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold disabled:opacity-50"
                            >
                              {confirmingId === prop.id ? 'Executing...' : '✓ Confirm Action'}
                            </button>
                            <button
                              type="button"
                              disabled={confirmingId === prop.id}
                              onClick={() => handleCancelProposal(prop.id)}
                              className="px-3.5 py-1.5 rounded-xl bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold"
                            >
                              Cancel
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))
          )}

          {sending && (
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <span className="w-2 h-2 rounded-full bg-indigo-600 animate-ping" />
              <span>Consulting ResourceHub tools &amp; Gemini...</span>
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        {/* Input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSend();
          }}
          className="p-4 border-t border-slate-100 dark:border-slate-800 flex items-end gap-2"
        >
          <textarea
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            maxLength={1000}
            placeholder="Ask in English, Hindi, or Hinglish... (Shift+Enter for new line)"
            className="flex-1 px-4 py-3 rounded-2xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
          {supportsSpeechInput && (
            <button
              type="button"
              onClick={handleVoiceInput}
              title="Browser speech input (uses browser speech service)"
              aria-label="Speech input"
              className={`px-3.5 py-3 rounded-2xl text-xs font-bold border ${
                listening
                  ? 'bg-rose-600 text-white border-rose-600'
                  : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
              }`}
            >
              {listening ? '🎙️ Listening...' : '🎙️'}
            </button>
          )}
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="px-5 py-3 rounded-2xl bg-gradient-to-r from-[#4648d4] to-[#8127cf] text-white text-xs font-bold shadow disabled:opacity-50"
          >
            Send
          </button>
        </form>
      </div>
    </div>
  );
}
