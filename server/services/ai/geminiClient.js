// ============================================
// GEMINICLIENT.JS - Official @google/genai Wrapper
// Primary: gemini-3.5-flash-lite | Fallback: gemini-3.5-flash
// Never logs or returns API keys; supports test adapter injection.
// ============================================

const { GoogleGenAI, Type } = require('@google/genai');

const DEFAULT_PRIMARY_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_FALLBACK_MODEL = 'gemini-3.5-flash';
const DEFAULT_TIMEOUT_MS = 18000;

let customAdapter = null;
let cachedSdkClient = null;
let cachedKeyHash = null;

function redactSecrets(text) {
  let s = String(text || '');
  const key = process.env.GEMINI_API_KEY;
  if (key && key.length > 8) {
    s = s.split(key).join('[REDACTED_KEY]');
  }
  return s.replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_KEY]');
}

function getGeminiConfig() {
  const provider = String(process.env.AI_PROVIDER || 'gemini').toLowerCase();
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  const primaryModel = String(process.env.GEMINI_MODEL || DEFAULT_PRIMARY_MODEL).trim();
  const fallbackModel = String(process.env.GEMINI_FALLBACK_MODEL || DEFAULT_FALLBACK_MODEL).trim();
  return {
    provider,
    isConfigured: Boolean(customAdapter) || (provider === 'gemini' && apiKey.length > 10),
    primaryModel,
    fallbackModel
  };
}

function getSdkClient() {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  if (!cachedSdkClient || cachedKeyHash !== apiKey.slice(-6)) {
    cachedSdkClient = new GoogleGenAI({ apiKey });
    cachedKeyHash = apiKey.slice(-6);
  }
  return cachedSdkClient;
}

function setGeminiAdapter(adapterFn) {
  customAdapter = adapterFn;
}

function resetGeminiAdapter() {
  customAdapter = null;
}

function classifyProviderError(err) {
  const status = err?.status || err?.statusCode || err?.code;
  const msg = redactSecrets(err?.message || 'Unknown Gemini error');
  if (status === 429 || /429|quota|rate limit|resource_exhausted/i.test(msg)) {
    return { category: 'RATE_LIMITED', statusCode: 429, retryable: false, message: msg };
  }
  if (status === 401 || status === 403 || /api key|permission|unauthenticated/i.test(msg)) {
    return { category: 'AUTH_ERROR', statusCode: 503, retryable: false, message: 'Gemini API authentication unavailable.' };
  }
  if (status === 404 || /not_found|unsupported|no longer available/i.test(msg)) {
    return { category: 'MODEL_UNAVAILABLE', statusCode: 503, retryable: true, message: msg };
  }
  if (/timeout|aborted|ETIMEDOUT|ECONNRESET/i.test(msg)) {
    return { category: 'TIMEOUT', statusCode: 504, retryable: true, message: 'Gemini request timed out.' };
  }
  return { category: 'PROVIDER_ERROR', statusCode: 503, retryable: true, message: msg };
}

async function withTimeout(promise, timeoutMs = DEFAULT_TIMEOUT_MS) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`Gemini request timed out after ${timeoutMs}ms`);
      err.status = 504;
      reject(err);
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function generateWithGemini({
  contents,
  systemInstruction,
  functionDeclarations = [],
  model = null,
  maxOutputTokens = 1024,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  responseMimeType = null
}) {
  const cfg = getGeminiConfig();
  const targetModel = model || cfg.primaryModel;

  if (customAdapter) {
    return withTimeout(
      customAdapter({
        model: targetModel,
        contents,
        systemInstruction,
        functionDeclarations,
        maxOutputTokens,
        responseMimeType
      }),
      timeoutMs
    );
  }

  if (!cfg.isConfigured) {
    const err = new Error('Gemini API key is not configured.');
    err.status = 503;
    throw err;
  }

  const client = getSdkClient();
  const config = {
    systemInstruction,
    maxOutputTokens,
    temperature: 0.3
  };
  if (responseMimeType) {
    config.responseMimeType = responseMimeType;
  }
  if (functionDeclarations.length > 0) {
    config.tools = [{ functionDeclarations }];
  }

  const response = await withTimeout(
    client.models.generateContent({
      model: targetModel,
      contents,
      config
    }),
    timeoutMs
  );

  return {
    model: targetModel,
    text: response.text || '',
    functionCalls: Array.isArray(response.functionCalls) ? response.functionCalls : [],
    candidates: response.candidates || [],
    usageMetadata: response.usageMetadata || null
  };
}

module.exports = {
  Type,
  DEFAULT_PRIMARY_MODEL,
  DEFAULT_FALLBACK_MODEL,
  redactSecrets,
  getGeminiConfig,
  setGeminiAdapter,
  resetGeminiAdapter,
  classifyProviderError,
  generateWithGemini
};
