// ============================================
// RECOMMENDATIONSERVICE.JS - Natural-Language Catalog Search
// & Deterministic Personalized Book Recommendations
// ============================================

const { getRepositoryCollection } = require('../unifiedRepository');

const STOP_WORDS = new Set([
  'find', 'show', 'me', 'a', 'an', 'the', 'for', 'about', 'on', 'in', 'of', 'to', 'with',
  'books', 'book', 'learning', 'beginner', 'level', 'mujhe', 'ki', 'ka', 'ke', 'chahiye',
  'recommend', 'please', 'available', 'which', 'are', 'written', 'by', 'is', 'my', 'exam'
]);

const SYNONYMS = {
  dbms: ['database', 'sql', 'relational'],
  ml: ['machine learning', 'ai', 'neural'],
  dsa: ['data structures', 'algorithms'],
  os: ['operating system', 'operating systems'],
  js: ['javascript', 'node', 'react']
};

function tokenizeQuery(raw) {
  const clean = String(raw || '').toLowerCase().replace(/[^a-z0-9\s.-]/g, ' ');
  const rawTokens = clean.split(/\s+/).filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
  const expanded = new Set(rawTokens);
  for (const t of rawTokens) {
    if (SYNONYMS[t]) {
      for (const syn of SYNONYMS[t]) expanded.add(syn);
    }
  }
  return Array.from(expanded).slice(0, 12);
}

function projectBook(item) {
  const available = item.availableQuantity != null
    ? Number(item.availableQuantity)
    : (item.status === 'available' ? Number(item.quantity || 1) : 0);
  return {
    id: item.id,
    title: item.title || 'Untitled',
    author: item.author || 'Unknown Author',
    isbn: item.isbn || null,
    category: item.category || 'General',
    description: String(item.description || '').slice(0, 180),
    imageUrl: item.imageUrl || item.coverUrl || null,
    quantity: Number(item.quantity || 1),
    availableQuantity: Math.max(0, available),
    status: item.status || (available > 0 ? 'available' : 'borrowed'),
    catalogUrl: `/catalog/${item.id}`
  };
}

async function searchCatalogBooks({ query = '', category = null, author = null, availableOnly = false, limit = 8 } = {}) {
  const snap = await getRepositoryCollection('items').get();
  const tokens = tokenizeQuery(query);
  const catFilter = category ? String(category).trim().toLowerCase() : null;
  const authFilter = author ? String(author).trim().toLowerCase() : null;
  const maxResults = Math.min(10, Math.max(1, Number(limit || 8)));

  const scored = [];
  for (const doc of snap.docs) {
    const raw = { id: doc.id, ...doc.data() };
    if (raw.type && raw.type !== 'book') continue;
    const book = projectBook(raw);
    if (availableOnly && book.availableQuantity <= 0) continue;
    if (catFilter && !book.category.toLowerCase().includes(catFilter)) continue;
    if (authFilter && !book.author.toLowerCase().includes(authFilter)) continue;

    let score = 0;
    const hayTitle = book.title.toLowerCase();
    const hayAuth = book.author.toLowerCase();
    const hayCat = book.category.toLowerCase();
    const hayDesc = book.description.toLowerCase();
    const hayIsbn = String(book.isbn || '').toLowerCase();

    if (tokens.length === 0) {
      score = book.availableQuantity > 0 ? 2 : 1;
    } else {
      for (const tok of tokens) {
        if (hayIsbn && hayIsbn === tok) score += 10;
        if (hayTitle.includes(tok)) score += 5;
        if (hayAuth.includes(tok)) score += 4;
        if (hayCat.includes(tok)) score += 3;
        if (hayDesc.includes(tok)) score += 2;
      }
    }

    if (score > 0) {
      if (book.availableQuantity > 0) score += 1;
      scored.push({ ...book, relevanceScore: score });
    }
  }

  scored.sort((a, b) => b.relevanceScore - a.relevanceScore || b.availableQuantity - a.availableQuantity);
  return scored.slice(0, maxResults);
}

async function getPersonalizedBookRecommendations(
  user,
  { query = '', interests = [], personalizationEnabled = true, limit = 6 } = {}
) {
  const maxResults = Math.min(10, Math.max(1, Number(limit || 6)));
  const [itemsSnap, resSnap] = await Promise.all([
    getRepositoryCollection('items').get(),
    personalizationEnabled && user?.id
      ? getRepositoryCollection('reservations').where('userId', '==', user.id).get()
      : Promise.resolve({ docs: [] })
  ]);

  const books = itemsSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((i) => !i.type || i.type === 'book')
    .map(projectBook);

  const bookById = new Map(books.map((b) => [b.id, b]));
  const activeBorrowedIds = new Set();
  const categoryWeights = new Map();
  const authorWeights = new Map();
  let historyCount = 0;

  for (const rDoc of resSnap.docs) {
    const r = rDoc.data();
    if (r.status === 'active') activeBorrowedIds.add(r.itemId);
    const b = bookById.get(r.itemId);
    if (b) {
      historyCount += 1;
      categoryWeights.set(b.category.toLowerCase(), (categoryWeights.get(b.category.toLowerCase()) || 0) + 1);
      authorWeights.set(b.author.toLowerCase(), (authorWeights.get(b.author.toLowerCase()) || 0) + 1);
    }
  }

  const interestTokens = [
    ...tokenizeQuery(query),
    ...(Array.isArray(interests) ? interests.map((x) => String(x).toLowerCase().trim()).filter(Boolean) : [])
  ];

  const ranked = [];
  for (const b of books) {
    if (activeBorrowedIds.has(b.id)) continue;
    let score = b.availableQuantity > 0 ? 2 : 0;
    const reasons = [];

    const catScore = categoryWeights.get(b.category.toLowerCase()) || 0;
    if (catScore > 0) {
      score += catScore * 4;
      reasons.push(`Matches your previous ${b.category} reads`);
    }

    const authScore = authorWeights.get(b.author.toLowerCase()) || 0;
    if (authScore > 0) {
      score += authScore * 3;
      reasons.push(`By ${b.author}, an author you have borrowed`);
    }

    for (const tok of interestTokens) {
      if (
        b.title.toLowerCase().includes(tok) ||
        b.category.toLowerCase().includes(tok) ||
        b.description.toLowerCase().includes(tok)
      ) {
        score += 5;
        reasons.push(`Matches topic "${tok}"`);
        break;
      }
    }

    if (reasons.length === 0 && b.availableQuantity > 0) {
      reasons.push('Available now in the ResourceHub catalog');
    }

    ranked.push({
      ...b,
      score,
      recommendationReason: reasons[0] || 'Catalog pick'
    });
  }

  ranked.sort((a, b) => b.score - a.score || b.availableQuantity - a.availableQuantity);

  return {
    personalizationUsed: Boolean(personalizationEnabled && historyCount > 0),
    coldStart: historyCount === 0,
    historyCount,
    recommendations: ranked.slice(0, maxResults)
  };
}

module.exports = {
  projectBook,
  searchCatalogBooks,
  getPersonalizedBookRecommendations
};
