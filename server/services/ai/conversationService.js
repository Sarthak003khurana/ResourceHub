// ============================================
// CONVERSATIONSERVICE.JS - Persistent AI Conversation History
// Enforces strict user ownership and bounded context windows.
// ============================================

const crypto = require('crypto');
const { getRepositoryCollection } = require('../unifiedRepository');

const CONVERSATIONS_COL = 'assistant_conversations';
const MESSAGES_COL = 'assistant_messages';

function makeHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

async function createConversation(user, { title = 'New Conversation' } = {}) {
  const nowIso = new Date().toISOString();
  const id = `conv_${crypto.randomUUID()}`;
  const doc = {
    id,
    userId: user.id,
    title: String(title || 'New Conversation').trim().slice(0, 80) || 'New Conversation',
    messageCount: 0,
    lastMessageAt: nowIso,
    createdAt: nowIso,
    updatedAt: nowIso
  };
  await getRepositoryCollection(CONVERSATIONS_COL).doc(id).set(doc);
  return doc;
}

async function listUserConversations(userId, limit = 25) {
  const snap = await getRepositoryCollection(CONVERSATIONS_COL).where('userId', '==', userId).get();
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime())
    .slice(0, Math.min(50, Number(limit || 25)));
}

async function getConversationWithMessages(conversationId, userId, messageLimit = 40) {
  const convRef = getRepositoryCollection(CONVERSATIONS_COL).doc(conversationId);
  const convDoc = await convRef.get();
  if (!convDoc.exists) throw makeHttpError(404, 'Conversation not found.');
  const conv = { id: convDoc.id, ...convDoc.data() };
  if (conv.userId !== userId) throw makeHttpError(403, 'You do not have access to this conversation.');

  const msgSnap = await getRepositoryCollection(MESSAGES_COL).where('conversationId', '==', conversationId).get();
  const messages = msgSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime())
    .slice(-Math.min(100, Number(messageLimit || 40)));

  return { conversation: conv, messages };
}

async function renameConversation(conversationId, userId, title) {
  const cleanTitle = String(title || '').trim().slice(0, 80);
  if (!cleanTitle) throw makeHttpError(400, 'Conversation title is required.');
  const { conversation } = await getConversationWithMessages(conversationId, userId, 1);
  const patch = { title: cleanTitle, updatedAt: new Date().toISOString() };
  await getRepositoryCollection(CONVERSATIONS_COL).doc(conversationId).update(patch);
  return { ...conversation, ...patch };
}

async function deleteConversation(conversationId, userId) {
  await getConversationWithMessages(conversationId, userId, 1);
  const msgSnap = await getRepositoryCollection(MESSAGES_COL).where('conversationId', '==', conversationId).get();
  for (const d of msgSnap.docs) {
    await getRepositoryCollection(MESSAGES_COL).doc(d.id).delete();
  }
  await getRepositoryCollection(CONVERSATIONS_COL).doc(conversationId).delete();
  return { deleted: true, id: conversationId };
}

function sanitizeFirestoreValue(val) {
  if (val === undefined) return null;
  if (val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(sanitizeFirestoreValue);
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (v !== undefined) out[k] = sanitizeFirestoreValue(v);
  }
  return out;
}

async function appendMessage({
  conversationId,
  userId,
  role,
  content,
  cards = [],
  proposals = [],
  model = null,
  mode = 'GEMINI',
  error = null
}) {
  const nowIso = new Date().toISOString();
  const id = `msg_${crypto.randomUUID()}`;
  const msg = {
    id,
    conversationId,
    userId,
    role,
    content: String(content || '').slice(0, 8000),
    cards: sanitizeFirestoreValue(cards),
    proposals: sanitizeFirestoreValue(proposals),
    model,
    mode,
    error,
    createdAt: nowIso
  };
  await getRepositoryCollection(MESSAGES_COL).doc(id).set(msg);

  const convRef = getRepositoryCollection(CONVERSATIONS_COL).doc(conversationId);
  const convDoc = await convRef.get();
  if (convDoc.exists) {
    const prev = convDoc.data();
    const nextTitle =
      prev.title === 'New Conversation' && role === 'user'
        ? String(content || '').trim().slice(0, 50) || 'New Conversation'
        : prev.title;
    await convRef.update({
      title: nextTitle,
      messageCount: Number(prev.messageCount || 0) + 1,
      lastMessageAt: nowIso,
      updatedAt: nowIso
    });
  }

  return msg;
}

module.exports = {
  CONVERSATIONS_COL,
  MESSAGES_COL,
  createConversation,
  listUserConversations,
  getConversationWithMessages,
  renameConversation,
  deleteConversation,
  appendMessage
};
