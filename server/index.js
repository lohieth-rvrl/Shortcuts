import 'dotenv/config';
import express from 'express';
import { MongoClient } from 'mongodb';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { authRouter, requireAuth } from './auth.js';

const rootDir = fileURLToPath(new URL('../', import.meta.url));
const mongoUri = process.env.MONGODB_URI;
const databaseName = process.env.MONGODB_DB || 'shortcuts';
const port = Number(process.env.PORT || 3001);
const STICKY_NOTE_TTL = 24 * 60 * 60 * 1000;

function keepActiveStickyNotes(notes) {
  const now = Date.now();
  return (Array.isArray(notes) ? notes : []).map((note) => {
    const parsedCreatedAt = Date.parse(note.createdAt);
    const createdAt = Number.isFinite(parsedCreatedAt) ? parsedCreatedAt : now;
    const parsedExpiresAt = Date.parse(note.expiresAt);
    const expiresAt = Number.isFinite(parsedExpiresAt) ? parsedExpiresAt : createdAt + STICKY_NOTE_TTL;
    return {
      ...note,
      createdAt: new Date(createdAt).toISOString(),
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }).filter(note => note.autoDelete === false || Date.parse(note.expiresAt) > now);
}

async function startServer() {
  if (!mongoUri) {
    throw new Error('MONGODB_URI is missing. Copy .env.example to .env and configure your MongoDB connection.');
  }

  const client = new MongoClient(mongoUri);
  await client.connect();
  const database = client.db(databaseName);
  const workspaces = database.collection('workspaces');
  const noteDocuments = database.collection('notes');
  const pageDocuments = database.collection('pages');
  await noteDocuments.createIndex({ workspaceId: 1, order: 1 });
  await pageDocuments.createIndex({ workspaceId: 1, order: 1 });
  await pageDocuments.createIndex({ workspaceId: 1, id: 1 });
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '8mb' }));
  app.use('/api/auth', authRouter);
  app.use('/api', requireAuth);

  app.get('/api/state', async (request, response, next) => {
    try {
      const [workspace, storedNotes, storedPages] = await Promise.all([
        workspaces.findOne({ _id: 'default' }, { projection: { _id: 0 } }),
        noteDocuments.find({ workspaceId: 'default' }).sort({ order: 1 }).toArray(),
        pageDocuments.find({ workspaceId: 'default' }).sort({ order: 1 }).toArray(),
      ]);
      const notes = storedNotes.map(({ _id, workspaceId, order, ...note }) => note);
      const pages = storedPages.map(({ _id, workspaceId, order, ...page }) => page);
      const rawStickyNotes = workspace?.stickyNotes || [];
      const stickyNotes = keepActiveStickyNotes(rawStickyNotes);
      if (workspace && JSON.stringify(rawStickyNotes) !== JSON.stringify(stickyNotes)) {
        await workspaces.updateOne({ _id: 'default' }, { $set: { stickyNotes } });
      }
      const state = workspace ? { ...workspace, notes: notes.length ? notes : workspace.notes || [], stickyNotes, pages } : null;
      response.json({ state, isNew: !workspace });
    } catch (error) {
      next(error);
    }
  });

  app.put('/api/state', async (request, response, next) => {
    try {
      const { categories, pinned, settings, notepad, stickyNotes, notes = [], activeNoteId = null, pages, activePageId = null } = request.body || {};
      // `pages` is optional so older clients (or imports without pages) never wipe the Notion-style pages.
      const validPages = pages === undefined || (
        Array.isArray(pages) &&
        pages.every(page => page && typeof page.id === 'string' && typeof page.title === 'string' && Array.isArray(page.blocks))
      );
      if (
        !validPages ||
        (activePageId !== null && typeof activePageId !== 'string') ||
        !Array.isArray(categories) ||
        !Array.isArray(pinned) ||
        !settings || typeof settings !== 'object' || Array.isArray(settings) ||
        typeof notepad !== 'string' ||
        !Array.isArray(stickyNotes) ||
        !Array.isArray(notes) ||
        !notes.every(note => note && typeof note.id === 'string' && typeof note.title === 'string' && typeof note.content === 'string') ||
        (activeNoteId !== null && typeof activeNoteId !== 'string')
      ) {
        response.status(400).json({ error: 'Invalid workspace state.' });
        return;
      }

      await workspaces.replaceOne(
        { _id: 'default' },
        { _id: 'default', categories, pinned, settings, notepad, activeNoteId, activePageId, stickyNotes: keepActiveStickyNotes(stickyNotes) },
        { upsert: true },
      );

      if (Array.isArray(pages)) {
        // Only write pages whose revision or position changed, so typing in a big workspace stays cheap.
        const existing = await pageDocuments.find({ workspaceId: 'default' }, { projection: { id: 1, rev: 1, order: 1 } }).toArray();
        const known = new Map(existing.map(doc => [doc.id, doc]));
        const writes = [];
        pages.forEach((page, order) => {
          const prev = known.get(page.id);
          if (prev && prev.rev === page.rev && prev.order === order && page.rev !== undefined) return;
          writes.push({
            updateOne: {
              filter: { workspaceId: 'default', id: page.id },
              update: { $set: { ...page, workspaceId: 'default', order } },
              upsert: true,
            },
          });
        });
        if (writes.length) await pageDocuments.bulkWrite(writes);
        await pageDocuments.deleteMany({ workspaceId: 'default', id: { $nin: pages.map(page => page.id) } });
      }

      if (notes.length) {
        await noteDocuments.bulkWrite(notes.map((note, order) => ({
          updateOne: {
            filter: { workspaceId: 'default', id: note.id },
            update: { $set: { ...note, workspaceId: 'default', order } },
            upsert: true,
          },
        })));
      }
      await noteDocuments.deleteMany({ workspaceId: 'default', id: { $nin: notes.map(note => note.id) } });
      response.json({ saved: true });
    } catch (error) {
      next(error);
    }
  });

  app.use('/api', (request, response) => {
    response.status(404).json({ error: 'API route not found.' });
  });

  app.use(express.static(path.join(rootDir, 'dist')));
  app.use((request, response, next) => {
    if (request.method !== 'GET') return next();
    response.sendFile(path.join(rootDir, 'dist', 'index.html'), (error) => {
      if (error) next(error);
    });
  });

  app.use((error, request, response, next) => {
    console.error(error);
    if (response.headersSent) return next(error);
    response.status(500).json({ error: 'The server could not complete the request.' });
  });

  app.listen(port, '0.0.0.0', () => {
    console.log(`Shortcuts API listening on port ${port} (${databaseName}).`);
  });
}

startServer().catch((error) => {
  console.error(error.message);
  process.exit(1);
});