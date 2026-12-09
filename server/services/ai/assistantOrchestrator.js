// ============================================
// ASSISTANTORCHESTRATOR.JS - ResourceHub AI Orchestration
// Coordinates quota, prompt building, Gemini function calling (max 4 loops),
// controlled single fallback model, and deterministic non-AI degradation.
// ============================================

const {
  getGeminiConfig,
  generateWithGemini,
  classifyProviderError,
  redactSecrets
} = require('./geminiClient');
const {
  checkAndConsumeUserQuota,
  consumeProviderCallBudget,
  isCircuitOpen,
  recordRequestStart,
  recordProviderSuccess,
  recordProviderFailure,
  recordFallbackUse
} = require('./quotaManager');
const { buildSystemInstruction } = require('./promptBuilder');
const { getEffectiveBookingPolicy } = require('../libraryService');
const { FUNCTION_DECLARATIONS } = require('./toolRegistry');
const { executeAssistantTool } = require('./assistantTools');
const {
  createConversation,
  getConversationWithMessages,
  appendMessage
} = require('./conversationService');

const MAX_INPUT_CHARS = 1000;
const MAX_TOOL_ITERATIONS = 4;
const MAX_HISTORY_TURNS = 8;

async function buildDeterministicFallback(userMessage, user, context) {
  const lower = String(userMessage || '').toLowerCase();
  const cards = [];
  const proposals = [];
  let text = '';

  try {
    if (/(occupancy|crowded|seat|kitni|available.*library|library.*available)/i.test(lower)) {
      const occ = await executeAssistantTool('get_library_occupancy', {}, context);
      cards.push(...occ.cards);
      const d = occ.result;
      text = `[Deterministic Fallback — Gemini AI Unavailable]\nLive Library Occupancy (${d.serverTimestamp}): ${d.recordedPhysicalOccupancy}/${d.totalCapacity} recorded inside, ${d.remainingBookableCapacity} bookable places remaining (${d.utilizationBand}).`;
    } else if (/(fine|dues|penalty|jurmana)/i.test(lower)) {
      const fines = await executeAssistantTool('get_my_fines', {}, context);
      text = `[Deterministic Fallback — Gemini AI Unavailable]\nYou currently have ${fines.result.unpaidCount} unpaid fine(s) totaling ₹${fines.result.totalUnpaid}.`;
    } else if (/(due|borrowed|return|last date|meri book)/i.test(lower)) {
      const loans = await executeAssistantTool('get_my_due_dates', {}, context);
      text = `[Deterministic Fallback — Gemini AI Unavailable]\nYou currently have ${loans.result.activeLoans.length} active borrowed book(s). Open your Dashboard or Timeline for full due dates.`;
    } else if (/(waitlist|queue)/i.test(lower)) {
      const wl = await executeAssistantTool('get_my_waitlist', {}, context);
      text = `[Deterministic Fallback — Gemini AI Unavailable]\nLibrary waitlist entries: ${wl.result.libraryWaitlist.length}; resource waitlist entries: ${wl.result.resourceWaitlist.length}.`;
    } else {
      const search = await executeAssistantTool('search_books', { query: userMessage, limit: 5 }, context);
      cards.push(...search.cards);
      text = search.result.count > 0
        ? `[Deterministic Fallback — Gemini AI Unavailable]\nFound ${search.result.count} matching book(s) in the ResourceHub catalog.`
        : `[Deterministic Fallback — Gemini AI Unavailable]\nGemini AI is temporarily unavailable. Use the quick actions below to browse the catalog, check live occupancy, or view your bookings and fines.`;
    }
  } catch {
    text = `[Deterministic Fallback — Gemini AI Unavailable]\nGemini AI is temporarily unavailable. Core ResourceHub pages (/catalog, /library, /timeline, /fines) remain fully operational.`;
  }

  return { text, cards, proposals };
}

async function runAssistantChat(
  user,
  { conversationId = null, message, personalizationEnabled = true, nowMs = Date.now() } = {}
) {
  const cleanMsg = String(message || '').trim();
  if (!cleanMsg) {
    const err = new Error('Message cannot be empty.');
    err.statusCode = 400;
    throw err;
  }
  if (cleanMsg.length > MAX_INPUT_CHARS) {
    const err = new Error(`Message exceeds maximum length of ${MAX_INPUT_CHARS} characters.`);
    err.statusCode = 400;
    throw err;
  }

  recordRequestStart();
  checkAndConsumeUserQuota(user.id, nowMs);

  let convId = conversationId;
  let historyMessages = [];
  if (convId) {
    const existing = await getConversationWithMessages(convId, user.id, MAX_HISTORY_TURNS);
    historyMessages = existing.messages || [];
  } else {
    const created = await createConversation(user, { title: cleanMsg.slice(0, 50) });
    convId = created.id;
  }

  await appendMessage({
    conversationId: convId,
    userId: user.id,
    role: 'user',
    content: cleanMsg
  });

  const cfg = getGeminiConfig();
  const toolContext = { user, conversationId: convId, personalizationEnabled, nowMs };

  if (!cfg.isConfigured || isCircuitOpen(nowMs)) {
    const fb = await buildDeterministicFallback(cleanMsg, user, toolContext);
    const assistantMsg = await appendMessage({
      conversationId: convId,
      userId: user.id,
      role: 'assistant',
      content: fb.text,
      cards: fb.cards,
      proposals: fb.proposals,
      model: 'deterministic-fallback',
      mode: 'DETERMINISTIC_FALLBACK'
    });
    return { conversationId: convId, message: assistantMsg, isAiGenerated: false };
  }

  const contents = historyMessages.slice(-MAX_HISTORY_TURNS).map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: String(m.content || '').slice(0, 1500) }]
  }));
  contents.push({ role: 'user', parts: [{ text: cleanMsg }] });

  const effectivePolicy = await getEffectiveBookingPolicy(user).catch(() => null);
  const systemInstruction = buildSystemInstruction(user, { nowMs, policy: effectivePolicy });
  const collectedCards = [];
  const collectedProposals = [];

  let activeModel = cfg.primaryModel;
  let usedFallbackModel = false;
  const startedMs = Date.now();

  try {
    let finalResponse = null;
    let totalTokens = 0;

    for (let step = 0; step < MAX_TOOL_ITERATIONS; step++) {
      let genRes = null;
      try {
        consumeProviderCallBudget(Date.now());
        genRes = await generateWithGemini({
          model: activeModel,
          contents,
          systemInstruction,
          functionDeclarations: FUNCTION_DECLARATIONS
        });
      } catch (providerErr) {
        const info = classifyProviderError(providerErr);
        if (!usedFallbackModel && info.retryable && cfg.fallbackModel && cfg.fallbackModel !== activeModel) {
          usedFallbackModel = true;
          activeModel = cfg.fallbackModel;
          recordFallbackUse();
          consumeProviderCallBudget(Date.now());
          genRes = await generateWithGemini({
            model: activeModel,
            contents,
            systemInstruction,
            functionDeclarations: FUNCTION_DECLARATIONS
          });
        } else {
          throw providerErr;
        }
      }

      if (genRes.usageMetadata?.totalTokenCount) {
        totalTokens += Number(genRes.usageMetadata.totalTokenCount);
      }

      const calls = genRes.functionCalls || [];
      if (calls.length === 0) {
        finalResponse = genRes;
        break;
      }

      // Append model's function call turn, preserving candidates[0].content.parts (including thoughtSignature for Gemini 3.x)
      const modelContent = genRes.candidates?.[0]?.content;
      if (modelContent?.parts?.length) {
        contents.push({
          role: modelContent.role || 'model',
          parts: modelContent.parts
        });
      } else {
        contents.push({
          role: 'model',
          parts: calls.map((c) => ({ functionCall: { name: c.name, args: c.args || {} } }))
        });
      }

      // Execute each allowlisted tool under trusted user context
      const responseParts = [];
      for (const call of calls.slice(0, 5)) {
        try {
          const exec = await executeAssistantTool(call.name, call.args || {}, toolContext);
          collectedCards.push(...exec.cards);
          collectedProposals.push(...exec.proposals);
          responseParts.push({
            functionResponse: { name: call.name, response: { output: exec.result } }
          });
        } catch (toolErr) {
          responseParts.push({
            functionResponse: {
              name: call.name,
              response: { error: redactSecrets(toolErr.message || 'Tool execution failed') }
            }
          });
        }
      }

      contents.push({ role: 'user', parts: responseParts });
      finalResponse = genRes;
    }

    let replyText = String(finalResponse?.text || '').trim();
    if (!replyText) {
      // One final text synthesis pass without tools if loop ended on function calls
      consumeProviderCallBudget(Date.now());
      const synth = await generateWithGemini({
        model: activeModel,
        contents,
        systemInstruction,
        functionDeclarations: []
      });
      replyText = String(synth.text || '').trim() || 'Here are the results from ResourceHub.';
    }

    recordProviderSuccess({ latencyMs: Date.now() - startedMs, tokens: totalTokens });

    const assistantMsg = await appendMessage({
      conversationId: convId,
      userId: user.id,
      role: 'assistant',
      content: redactSecrets(replyText),
      cards: collectedCards.slice(0, 12),
      proposals: collectedProposals.slice(0, 4),
      model: activeModel,
      mode: 'GEMINI'
    });

    return { conversationId: convId, message: assistantMsg, isAiGenerated: true };
  } catch (err) {
    const info = classifyProviderError(err);
    recordProviderFailure(info.category, nowMs);

    const fb = await buildDeterministicFallback(cleanMsg, user, toolContext);
    const assistantMsg = await appendMessage({
      conversationId: convId,
      userId: user.id,
      role: 'assistant',
      content: fb.text,
      cards: fb.cards.length ? fb.cards : collectedCards.slice(0, 10),
      proposals: fb.proposals.length ? fb.proposals : collectedProposals.slice(0, 4),
      model: 'deterministic-fallback',
      mode: 'DETERMINISTIC_FALLBACK',
      error: info.category
    });

    return {
      conversationId: convId,
      message: assistantMsg,
      isAiGenerated: false,
      providerErrorCategory: info.category
    };
  }
}

module.exports = {
  MAX_INPUT_CHARS,
  MAX_TOOL_ITERATIONS,
  runAssistantChat
};
