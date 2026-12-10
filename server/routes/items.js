// ============================================
// ITEMS ROUTES - Firestore catalog CRUD
// + ISBN autofill
// + Quantity management
// + Smart bulk CSV import
// ============================================
//
// QUANTITY SYSTEM
//
// quantity          = total physical copies
// availableQuantity = copies currently available
//
// Example:
// quantity: 10
// availableQuantity: 9
//
// Means 9 out of 10 copies are available.
//
// CSV behavior:
//
// 1. quantity column exists
//    -> use supplied quantity
//
// 2. quantity column does not exist
//    -> every unique book starts with quantity 1
//
// 3. Duplicate ISBN
//    -> merge into one item
//
// 4. No ISBN, duplicate title
//    -> merge into one item
//
// 5. Duplicate rows with quantities
//    -> quantities are added together
//
// ============================================

const express = require('express');
const crypto = require('crypto');
const { Readable } = require('stream');

const {
  firestore
} = require('../firebase');

const {
  requireAuth
} = require('../middleware/auth');

const {
  allowRoles
} = require('../middleware/rbac');

const multer = require('multer');
const eventHub = require('../utils/eventEmitter');
const { mongoose, getMongoStatus } = require('../mongodb');
const Book = require('../models/Book');
const { escapeCsvField, parseCsvText, groupImportRows } = require('../utils/csvHelper');
const { NOTIFICATION_EVENT_TYPES, enqueueOutboxEvent } = require('../services/notificationOutboxService');

const router = express.Router();

// Point 52 & 58: In-memory Buffer upload for CSV/JSON files
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB max
  fileFilter: (req, file, cb) => {
    if (
      file.mimetype === 'application/json' ||
      file.mimetype === 'text/csv' ||
      file.mimetype === 'text/plain' ||
      file.originalname.endsWith('.json') ||
      file.originalname.endsWith('.csv')
    ) {
      cb(null, true);
    } else {
      cb(new Error('Only .csv and .json files are supported for import'));
    }
  }
});

const ADMIN_ROLES = [
  'admin',
  'lab_manager'
];


// ============================================
// FIRESTORE COLLECTION
// ============================================

const { getRepositoryCollection } = require('../services/unifiedRepository');

const itemsCollection = {
  doc: (id) => getRepositoryCollection('items').doc(id),
  where: (f, op, v) => getRepositoryCollection('items').where(f, op, v),
  orderBy: (f, d) => getRepositoryCollection('items').orderBy(f, d),
  limit: (n) => getRepositoryCollection('items').limit(n),
  get: () => getRepositoryCollection('items').get()
};


// ============================================
// HELPER - NORMALIZE TEXT
// ============================================

function normalizeText(value) {

  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

}


// ============================================
// HELPER - CONVERT QUANTITY
// ============================================

function parseQuantity(value, fallback = 1) {

  if (
    value === undefined ||
    value === null ||
    value === ''
  ) {
    return fallback;
  }

  const number =
    Number(value);

  if (
    !Number.isFinite(number) ||
    number < 0
  ) {
    return fallback;
  }

  return Math.floor(number);

}


// ============================================
// HELPER - GET SAFE QUANTITY
// ============================================

function getItemQuantity(item) {

  const quantity =
    parseQuantity(
      item.quantity,
      1
    );

  const available =
    parseQuantity(
      item.availableQuantity,
      quantity
    );

  return {
    quantity,
    availableQuantity:
      Math.min(
        quantity,
        available
      )
  };

}


// ============================================
// GET ALL ITEMS
// ============================================
//
// GET /api/items
//
// Optional:
// ?type=book
// ?category=Computer Science
// ?status=available
// ?q=algorithm
//
// ============================================

router.get(
  '/',
  requireAuth,
  async (req, res) => {

    try {

      const {
        type,
        category,
        status,
        q
      } = req.query;


      // ----------------------------------------
      // Get all items from MongoDB (books) and/or Firestore (equipment/fallback)
      // ----------------------------------------
      let rawDocs = [];

      if (mongoose.connection.readyState === 1) {
        let mongoFilter = {};
        if (type && type !== 'all') {
          mongoFilter.type = type;
        }

        const books = await Book.find(mongoFilter).lean();
        const formattedBooks = books.map(b => {
          const { _id, ...rest } = b;
          return { id: b.id, ...rest };
        });

        if (type === 'equipment') {
          const equipSnap = await itemsCollection.where('type', '==', 'equipment').get();
          rawDocs = equipSnap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        } else if (type === 'book') {
          rawDocs = formattedBooks;
        } else {
          try {
            const equipSnap = await itemsCollection.where('type', '==', 'equipment').get();
            const equip = equipSnap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
            rawDocs = [...formattedBooks, ...equip];
          } catch {
            rawDocs = formattedBooks;
          }
        }
      } else {
        const snapshot = await itemsCollection.get();
        rawDocs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      }

      let items = rawDocs.map(doc => {
        const { quantity, availableQuantity } = getItemQuantity(doc);
        return {
          ...doc,
          quantity,
          availableQuantity
        };
      });


      // ----------------------------------------
      // Filter by type
      // ----------------------------------------

      if (type) {

        items =
          items.filter(
            item =>
              item.type === type
          );

      }


      // ----------------------------------------
      // Filter by category
      // ----------------------------------------

      if (category) {

        items =
          items.filter(
            item =>
              item.category === category
          );

      }


      // ----------------------------------------
      // Filter by status
      // ----------------------------------------

      if (status) {

        items =
          items.filter(
            item =>
              item.status === status
          );

      }


      // ----------------------------------------
      // Search
      // ----------------------------------------

      if (q) {

        const query =
          q.toLowerCase();


        items =
          items.filter(
            item =>

              (item.title || '')
                .toLowerCase()
                .includes(query)

              ||

              (item.author || '')
                .toLowerCase()
                .includes(query)

              ||

              (item.category || '')
                .toLowerCase()
                .includes(query)

              ||

              (item.isbn || '')
                .toLowerCase()
                .includes(query)

          );

      }


      return res.json(items);

    }

    catch (error) {

      console.error(
        'Get items error:',
        error
      );


      return res.status(500).json({
        message:
          'Failed to retrieve items'
      });

    }

  }
);


// ============================================
// EXPORT CATALOG CSV (STREAMING)
// Covers Syllabus:
// - Point 34 & Lab 9: Node.js Streams & stream.Readable
// - Point 35: HTTP Response Headers & Streaming Data
// ============================================

router.get(
  '/export/csv',
  requireAuth,
  async (req, res) => {
    try {
      let items = [];
      if (mongoose.connection.readyState === 1) {
        const books = await Book.find().lean();
        const formattedBooks = books.map(b => {
          const { _id, ...rest } = b;
          return { id: b.id, ...rest };
        });
        try {
          const equipSnap = await itemsCollection.where('type', '==', 'equipment').get();
          const equip = equipSnap.docs.map(d => ({ id: d.id, ...d.data() }));
          items = [...formattedBooks, ...equip];
        } catch {
          items = formattedBooks;
        }
      } else {
        const snapshot = await itemsCollection.get();
        items = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      }

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="resourcehub-catalog.csv"');
      res.setHeader('Cache-Control', 'no-cache');

      const headers = [
        'id',
        'title',
        'type',
        'category',
        'status',
        'location',
        'quantity',
        'availableQuantity',
        'finePerDay',
        'isbn',
        'author',
        'conditionRating'
      ];

      // Create readable stream for streaming response
      const csvStream = new Readable({
        read() {}
      });

      csvStream.pipe(res);

      // Header row
      csvStream.push(headers.join(',') + '\r\n');

      // Item data rows
      for (const item of items) {
        const row = [
          escapeCsvField(item.id),
          escapeCsvField(item.title),
          escapeCsvField(item.type),
          escapeCsvField(item.category),
          escapeCsvField(item.status),
          escapeCsvField(item.location),
          escapeCsvField(item.quantity ?? 1),
          escapeCsvField(item.availableQuantity ?? item.quantity ?? 1),
          escapeCsvField(item.finePerDay || (item.type === 'equipment' ? 10 : 3)),
          escapeCsvField(item.isbn || ''),
          escapeCsvField(item.author || ''),
          escapeCsvField(item.conditionRating || 10)
        ];
        csvStream.push(row.join(',') + '\r\n');
      }

      // Signal stream completion
      csvStream.push(null);

      eventHub.emit('audit:log', {
        action: 'CATALOG_EXPORT_CSV_STREAMED',
        userId: req.user.id,
        details: { count: items.length }
      });
    } catch (err) {
      console.error('CSV stream export error:', err);
      if (!res.headersSent) {
        return res.status(500).json({ message: 'Failed to stream catalog export' });
      }
      res.end();
    }
  }
);


// ============================================
// BARCODE / ISBN / INVENTORY CODE LOOKUP
// ============================================
router.get(
  '/barcode/:code',
  requireAuth,
  async (req, res) => {
    try {
      const rawCode = String(req.params.code || '').trim();
      if (!rawCode) {
        return res.status(400).json({ message: 'Barcode value is required' });
      }
      const cleanCode = rawCode.replace(/[-\s]+/g, '').toLowerCase();

      let allItems = [];
      if (mongoose.connection.readyState === 1) {
        const books = await Book.find().lean();
        const formattedBooks = books.map((b) => {
          const { _id, ...rest } = b;
          return { id: b.id, ...rest };
        });
        try {
          const equipSnap = await itemsCollection.where('type', '==', 'equipment').get();
          const equip = equipSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
          allItems = [...formattedBooks, ...equip];
        } catch {
          allItems = formattedBooks;
        }
      } else {
        const snapshot = await itemsCollection.get();
        allItems = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
      }

      const matches = [];
      let matchType = null;

      for (const item of allItems) {
        if (item.id === rawCode) {
          matches.push(item);
          matchType = 'INVENTORY_ID';
          continue;
        }
        if (Array.isArray(item.copyBarcodes) && item.copyBarcodes.includes(rawCode)) {
          matches.push(item);
          matchType = 'COPY_BARCODE';
          continue;
        }
        if (item.isbn) {
          const normIsbn = String(item.isbn).replace(/[-\s]+/g, '').toLowerCase();
          if (normIsbn === cleanCode) {
            matches.push(item);
            if (!matchType) matchType = 'ISBN_EDITION';
          }
        }
      }

      if (matches.length === 0) {
        return res.status(404).json({
          message: `No catalog item matched barcode "${rawCode}"`,
          code: rawCode
        });
      }

      return res.json({
        code: rawCode,
        matchType,
        isEditionLevelMatch: matchType === 'ISBN_EDITION',
        matches
      });
    } catch (error) {
      console.error('Barcode lookup error:', error);
      return res.status(500).json({ message: 'Failed to look up barcode' });
    }
  }
);

// ============================================
// GET SINGLE ITEM
// ============================================
//
// GET /api/items/:id
//
// ============================================

router.get(
  '/:id',
  requireAuth,
  async (req, res) => {

    try {
      let item = null;

      if (mongoose.connection.readyState === 1) {
        const book = await Book.findOne({ id: req.params.id }).lean();
        if (book) {
          const { _id, ...rest } = book;
          item = { id: book.id, ...rest };
        }
      }

      if (!item) {
        const itemSnapshot = await itemsCollection.doc(req.params.id).get();
        if (itemSnapshot.exists) {
          item = { id: itemSnapshot.id, ...itemSnapshot.data() };
        }
      }

      if (!item) {
        return res.status(404).json({
          message: 'Item not found'
        });
      }


      const {
        quantity,
        availableQuantity
      } =
        getItemQuantity(item);


      return res.json({

        ...item,

        quantity,

        availableQuantity

      });

    }

    catch (error) {

      console.error(
        'Get item error:',
        error
      );


      return res.status(500).json({
        message:
          'Failed to retrieve item'
      });

    }

  }
);


// ============================================
// ISBN LOOKUP
// ============================================
//
// GET /api/items/lookup/isbn/:isbn
//
// Admin + Lab Manager only
//
// ============================================

router.get(
  '/lookup/isbn/:isbn',
  requireAuth,
  allowRoles(...ADMIN_ROLES),
  async (req, res) => {

    const {
      isbn
    } = req.params;


    try {

      const response =
        await fetch(
          `https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`
        );


      if (
        !response.ok
      ) {

        throw new Error(
          'Open Library request failed'
        );

      }


      const data =
        await response.json();


      const book =
        data[
          `ISBN:${isbn}`
        ];


      if (!book) {

        return res.status(404).json({
          message:
            'No book found for this ISBN'
        });

      }


      return res.json({

        title:
          book.title,

        author:
          (book.authors || [])
            .map(
              author =>
                author.name
            )
            .join(', '),

        coverUrl:
          book.cover
            ? book.cover.medium
            : null,

        isbn

      });

    }

    catch (error) {

      console.error(
        'ISBN lookup error:',
        error
      );


      return res.status(502).json({
        message:
          'Could not reach Open Library. Enter details manually.'
      });

    }

  }
);


// ============================================
// CREATE ITEM
// ============================================
//
// POST /api/items
//
// Admin + Lab Manager only
//
// ============================================

router.post(
  '/',
  requireAuth,
  allowRoles(...ADMIN_ROLES),
  async (req, res) => {

    try {

      const {
        title,
        type,
        category,
        location,
        finePerDay,
        isbn,
        author,
        coverUrl,
        quantity
      } = req.body;


      // ----------------------------------------
      // Validate required fields
      // ----------------------------------------

      if (
        !title ||
        !type ||
        !category
      ) {

        return res.status(400).json({
          message:
            'title, type, and category are required'
        });

      }


      // ----------------------------------------
      // Quantity
      // ----------------------------------------

      const totalQuantity =
        parseQuantity(
          quantity,
          1
        );


      if (
        totalQuantity < 1
      ) {

        return res.status(400).json({
          message:
            'Quantity must be at least 1'
        });

      }


      // ----------------------------------------
      // Create item
      // ----------------------------------------

      const item = {

        id:
          crypto.randomUUID(),

        title:
          String(title).trim(),

        type,

        category:
          String(category).trim(),

        status:
          'available',

        location:
          location ||
          'Unassigned',

        finePerDay:
          Number(finePerDay) ||
          (
            type === 'book'
              ? 3
              : 10
          ),

        isbn:
          isbn ||
          null,

        author:
          author ||
          null,

        coverUrl:
          coverUrl ||
          null,

        // --------------------------------------
        // QUANTITY
        // --------------------------------------

        quantity:
          totalQuantity,

        availableQuantity:
          totalQuantity,

        conditionRating:
          10,

        createdAt:
          new Date().toISOString()

      };


      // ----------------------------------------
      // Store in MongoDB (books) or Firestore (equipment / fallback)
      // ----------------------------------------

      if (item.type === 'book' && mongoose.connection.readyState === 1) {
        await Book.create(item);
      } else {
        await itemsCollection
          .doc(item.id)
          .set(item);
      }


      console.log(
        `✓ Item created: ${item.title} (${totalQuantity} copies)`
      );


      return res.status(201).json(item);

    }

    catch (error) {

      console.error(
        'Create item error:',
        error
      );


      return res.status(500).json({
        message:
          'Failed to create item'
      });

    }

  }
);


// ============================================
// UPDATE ITEM
// ============================================
//
// PUT /api/items/:id
//
// Admin + Lab Manager only
//
// Quantity behavior:
//
// Existing:
// total = 10
// available = 7
// borrowed = 3
//
// Manager changes total to 15:
//
// total = 15
// available = 12
//
// The 3 borrowed copies remain borrowed.
//
// ============================================

router.put(
  '/:id',
  requireAuth,
  allowRoles(...ADMIN_ROLES),
  async (req, res) => {

    try {
      let existingItem = null;
      let isMongoBook = false;

      if (mongoose.connection.readyState === 1) {
        const mongoBook = await Book.findOne({ id: req.params.id }).lean();
        if (mongoBook) {
          const { _id, ...rest } = mongoBook;
          existingItem = { id: mongoBook.id, ...rest };
          isMongoBook = true;
        }
      }

      const itemRef = itemsCollection.doc(req.params.id);

      if (!existingItem) {
        const itemSnapshot = await itemRef.get();
        if (itemSnapshot.exists) {
          existingItem = itemSnapshot.data();
        }
      }

      if (!existingItem) {
        return res.status(404).json({
          message: 'Item not found'
        });
      }


      // ----------------------------------------
      // Prevent changing ID
      // ----------------------------------------

      const allowedUpdateFields = [
        'title',
        'category',
        'status',
        'location',
        'finePerDay',
        'isbn',
        'author',
        'coverUrl',
        'conditionRating'
      ];
      const updates = {};
      for (const field of allowedUpdateFields) {
        if (req.body[field] !== undefined) {
          updates[field] = req.body[field];
        }
      }


      // ========================================
      // QUANTITY CALCULATION
      // ========================================

      const oldTotal =
        parseQuantity(
          existingItem.quantity,
          1
        );


      const oldAvailable =
        Math.min(

          oldTotal,

          parseQuantity(
            existingItem.availableQuantity,
            oldTotal
          )

        );


      // ----------------------------------------
      // Determine new total
      // ----------------------------------------

      let newTotal;


      if (
        quantity !== undefined &&
        quantity !== null &&
        quantity !== ''
      ) {

        newTotal =
          parseQuantity(
            quantity,
            oldTotal
          );

      }

      else {

        newTotal =
          oldTotal;

      }


      if (
        newTotal < 1
      ) {

        return res.status(400).json({
          message:
            'Quantity must be at least 1'
        });

      }


      // ----------------------------------------
      // Calculate currently borrowed copies
      // ----------------------------------------

      const borrowedCopies =
        Math.max(
          0,
          oldTotal -
          oldAvailable
        );


      // ----------------------------------------
      // New available quantity
      // ----------------------------------------

      let newAvailable =
        newTotal -
        borrowedCopies;


      // ----------------------------------------
      // Prevent invalid quantity
      // ----------------------------------------

      if (
        newAvailable < 0
      ) {

        return res.status(400).json({
          message:
            `Cannot reduce total quantity below ${borrowedCopies} currently borrowed copies`
        });

      }


      newAvailable =
        Math.min(
          newTotal,
          newAvailable
        );


      // ----------------------------------------
      // Determine status
      // ----------------------------------------

      let newStatus =
        updates.status ||
        existingItem.status;


      if (
        existingItem.type === 'book'
      ) {

        if (
          newAvailable > 0
        ) {

          newStatus =
            updates.status === 'maintenance'
              ? 'maintenance'
              : 'available';

        }

        else {

          newStatus =
            'borrowed';

        }

      }


      // ========================================
      // BUILD UPDATED ITEM
      // ========================================

      const updatedItem = {

        ...existingItem,

        ...updates,

        id:
          existingItem.id,

        quantity:
          newTotal,

        availableQuantity:
          newAvailable,

        status:
          newStatus,

        updatedAt:
          new Date().toISOString()

      };


      // ----------------------------------------
      // Keep fine at ₹3/day for books
      // when no fine is supplied.
      // ----------------------------------------

      if (
        updatedItem.type === 'book'
      ) {

        if (
          updatedItem.finePerDay ===
            undefined ||
          updatedItem.finePerDay ===
            null ||
          updatedItem.finePerDay === ''
        ) {

          updatedItem.finePerDay =
            3;

        }

      }


      // ----------------------------------------
      // Store updated item
      // ----------------------------------------

      if (isMongoBook && mongoose.connection.readyState === 1) {
        await Book.findOneAndUpdate({ id: req.params.id }, updatedItem, { new: true });
      } else {
        await itemRef.set(
          updatedItem
        );
      }


      if (updatedItem.status === 'maintenance' && existingItem.status !== 'maintenance') {
        try {
          const activeResSnap = await firestore
            .collection('reservations')
            .where('itemId', '==', existingItem.id)
            .where('status', '==', 'active')
            .get();
          for (const resDoc of activeResSnap.docs) {
            const resData = resDoc.data();
            if (resData?.userId) {
              await enqueueOutboxEvent(null, {
                eventType: NOTIFICATION_EVENT_TYPES.EQUIPMENT_MAINTENANCE_DISRUPTION,
                recipientUserId: resData.userId,
                reservationId: resDoc.id,
                resourceId: existingItem.id,
                deduplicationKey: `${existingItem.id}_${resDoc.id}_maint_${Date.now()}`,
                payload: {
                  itemTitle: updatedItem.title || existingItem.title,
                  itemType: updatedItem.type || existingItem.type,
                  startDate: resData.startDate,
                  endDate: resData.endDate
                }
              });
            }
          }
        } catch (notifErr) {
          console.warn('Maintenance disruption notification skipped:', notifErr.message);
        }
      }

      console.log(
        `✓ Item updated: ${updatedItem.title}`
      );


      return res.json(
        updatedItem
      );

    }

    catch (error) {

      console.error(
        'Update item error:',
        error
      );


      return res.status(500).json({
        message:
          'Failed to update item'
      });

    }

  }
);


// ============================================
// DELETE ITEM
// ============================================
//
// DELETE /api/items/:id
//
// ============================================

router.delete(
  '/:id',
  requireAuth,
  allowRoles(...ADMIN_ROLES),
  async (req, res) => {

    try {

      let found = false;

      if (mongoose.connection.readyState === 1) {
        const deleted = await Book.findOneAndDelete({ id: req.params.id });
        if (deleted) {
          found = true;
        }
      }

      if (!found) {
        const itemRef = itemsCollection.doc(req.params.id);
        const itemSnapshot = await itemRef.get();
        if (itemSnapshot.exists) {
          await itemRef.delete();
          found = true;
        }
      }

      if (!found) {
        return res.status(404).json({
          message: 'Item not found'
        });
      }


      console.log(
        `✓ Item deleted: ${req.params.id}`
      );


      return res.status(204).end();

    }

    catch (error) {

      console.error(
        'Delete item error:',
        error
      );


      return res.status(500).json({
        message:
          'Failed to delete item'
      });

    }

  }
);


// ============================================
// BULK IMPORT
// ============================================
//
// POST /api/items/bulk-import
//
// Smart quantity handling.
//
// ============================================

async function commitImportedItems(created) {
  const mongoStatus = getMongoStatus();
  if (mongoStatus.isConfigured && !mongoStatus.isConnected) {
    const err = new Error('MongoDB Atlas is configured but currently unavailable. Import aborted to prevent split inventory.');
    err.statusCode = 503;
    throw err;
  }

  const FIRESTORE_BATCH_LIMIT = 450;

  async function commitFirestoreInChunks(docs) {
    const { getActiveDb } = require('../services/databaseRouter');
    const { getRepositoryCollection } = require('../services/unifiedRepository');
    if (getActiveDb() === 'mongodb') {
      const repoItems = getRepositoryCollection('items', { forceDb: 'mongodb' });
      for (const item of docs) {
        await repoItems.doc(item.id).set(item);
      }
      return;
    }
    for (let i = 0; i < docs.length; i += FIRESTORE_BATCH_LIMIT) {
      const chunk = docs.slice(i, i + FIRESTORE_BATCH_LIMIT);
      const batch = firestore.batch();
      for (const item of chunk) {
        batch.set(itemsCollection.doc(item.id), item);
      }
      await batch.commit();
    }
  }

  if (mongoStatus.isConnected) {
    const mongoOps = [];
    const firestoreDocs = [];

    for (const it of created) {
      if (it.type === 'book') {
        mongoOps.push({
          updateOne: {
            filter: { id: it.id },
            update: { $setOnInsert: it },
            upsert: true
          }
        });
      } else {
        firestoreDocs.push(it);
      }
    }

    if (mongoOps.length > 0) {
      await Book.bulkWrite(mongoOps, { ordered: false });
    }
    if (firestoreDocs.length > 0) {
      await commitFirestoreInChunks(firestoreDocs);
    }
  } else {
    await commitFirestoreInChunks(created);
  }
}

function buildImportItemsFromGrouped(grouped) {
  const created = [];
  for (const row of grouped.values()) {
    const totalQuantity = Math.max(1, parseQuantity(row.quantity, 1));
    created.push({
      id: crypto.randomUUID(),
      title: String(row.title).trim(),
      type: row.type || 'book',
      category: row.category || 'General',
      status: 'available',
      location: row.location || 'Unassigned',
      finePerDay: Number(row.finePerDay) || (row.type === 'equipment' ? 10 : 3),
      isbn: row.isbn || null,
      author: row.author || null,
      coverUrl: row.coverUrl || null,
      quantity: totalQuantity,
      availableQuantity: totalQuantity,
      conditionRating: 10,
      createdAt: new Date().toISOString()
    });
  }
  return created;
}

router.post(
  '/bulk-import',
  requireAuth,
  allowRoles(...ADMIN_ROLES),
  async (req, res) => {

    try {

      const rows =
        req.body.items;


      if (
        !Array.isArray(rows)
      ) {

        return res.status(400).json({
          message:
            'items must be an array'
        });

      }


      if (
        rows.length === 0
      ) {

        return res.status(400).json({
          message:
            'No items supplied for import'
        });

      }


      const { grouped, errors } = groupImportRows(rows);
      const created = buildImportItemsFromGrouped(grouped);

      if (created.length === 0) {
        return res.status(400).json({
          message: 'No valid items found to import',
          errors
        });
      }

      await commitImportedItems(created);

      console.log(
        `✓ Bulk imported ${created.length} unique items`
      );


      return res.status(201).json({

        importedCount:
          created.length,

        skippedCount:
          errors.length,

        errors,

        items:
          created

      });

    }

    catch (error) {

      console.error(
        'Bulk import error:',
        error
      );


      return res.status(error.statusCode || 500).json({
        message:
          error.message || 'Failed to import items'
      });

    }

  }
);


// ============================================
// BULK IMPORT VIA FILE UPLOAD
// Syllabus:
// - Point 52: Buffers and Streams (decoding uploaded file Buffer)
// - Point 58: File Uploads via Multer + Validation
// ============================================

router.post(
  '/bulk-import-file',
  requireAuth,
  allowRoles(...ADMIN_ROLES),
  upload.single('file'),
  async (req, res) => {
    try {
      if (!req.file || !req.file.buffer) {
        return res.status(400).json({ message: 'No file uploaded' });
      }

      const fileContent = req.file.buffer.toString('utf-8');

      let rows = [];
      if (req.file.originalname.endsWith('.json') || req.file.mimetype === 'application/json') {
        try {
          rows = JSON.parse(fileContent);
        } catch {
          return res.status(400).json({ message: 'Invalid JSON file format' });
        }
      } else {
        rows = parseCsvText(fileContent);
      }

      if (!Array.isArray(rows) || rows.length === 0) {
        return res.status(400).json({ message: 'File contains no valid item rows' });
      }

      const { grouped, errors } = groupImportRows(rows);
      const created = buildImportItemsFromGrouped(grouped);

      if (created.length === 0) {
        return res.status(400).json({
          message: 'File contains no valid items with required fields',
          errors
        });
      }

      await commitImportedItems(created);

      eventHub.emit('audit:log', {
        action: 'ITEMS_BULK_IMPORTED_FILE',
        userId: req.user.id,
        details: { count: created.length, skipped: errors.length, filename: req.file.originalname }
      });

      return res.status(201).json({
        importedCount: created.length,
        skippedCount: errors.length,
        errors,
        items: created
      });
    } catch (err) {
      console.error('File bulk import error:', err);
      return res.status(err.statusCode || 500).json({ message: err.message || 'File import failed' });
    }
  }
);


// ============================================
// ADMIN MIGRATION TRIGGER (PROTECTED)
// Allows admin to run or verify Firestore -> MongoDB migration
// ============================================

router.post(
  '/migration/run',
  requireAuth,
  allowRoles(...ADMIN_ROLES),
  async (req, res) => {
    try {
      const { execute } = req.body || {};
      const { runMigration } = require('../migrate-books-to-mongo');
      const report = await runMigration({ isExecute: Boolean(execute) });
      return res.json(report);
    } catch (err) {
      return res.status(500).json({
        message: 'Migration execution error',
        error: err.message
      });
    }
  }
);


// ============================================
// EXPORT ROUTER
// ============================================

module.exports = router;