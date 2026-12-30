// IndexedDB offline storage layer for SidNotes
import { uid } from './utils.js';

const DB_NAME = 'sidnotes_db';
const DB_VERSION = 1;

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('folders')) {
        db.createObjectStore('folders', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('notes')) {
        const notes = db.createObjectStore('notes', { keyPath: 'id' });
        notes.createIndex('folderId', 'folderId', { unique: false });
        notes.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains('pages')) {
        const pages = db.createObjectStore('pages', { keyPath: 'id' });
        pages.createIndex('noteId', 'noteId', { unique: false });
      }
      if (!db.objectStoreNames.contains('assets')) {
        const assets = db.createObjectStore('assets', { keyPath: 'id' });
        assets.createIndex('noteId', 'noteId', { unique: false });
      }
      if (!db.objectStoreNames.contains('prefs')) {
        db.createObjectStore('prefs', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(storeNames, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeNames, mode);
    let result;
    Promise.resolve(fn(transaction))
      .then((res) => { result = res; })
      .catch(reject);
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('Transaction aborted'));
  });
}

// Preferences
export async function getPref(key, fallback = undefined) {
  const db = await openDB();
  const row = await reqToPromise(db.transaction('prefs', 'readonly').objectStore('prefs').get(key));
  return row ? row.value : fallback;
}

export async function setPref(key, value) {
  const db = await openDB();
  return reqToPromise(db.transaction('prefs', 'readwrite').objectStore('prefs').put({ key, value }));
}

export async function getAllPrefs() {
  const db = await openDB();
  const rows = await reqToPromise(db.transaction('prefs', 'readonly').objectStore('prefs').getAll());
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

// Folders
export async function listFolders() {
  const db = await openDB();
  const list = await reqToPromise(db.transaction('folders', 'readonly').objectStore('folders').getAll());
  return list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name));
}

export async function putFolder(folder) {
  const db = await openDB();
  return reqToPromise(db.transaction('folders', 'readwrite').objectStore('folders').put(folder));
}

export async function deleteFolder(folderId) {
  await recordTombstone('folder', folderId);
  return tx(['folders', 'notes'], 'readwrite', async (t) => {
    const fStore = t.objectStore('folders');
    const existing = await reqToPromise(fStore.get(folderId));
    const promotedParent = existing?.parentId || null;
    fStore.delete(folderId);
    // Promote any direct sub-folders up cleanly so nothing is orphaned
    const allFolders = await reqToPromise(fStore.getAll());
    for (const cf of allFolders) {
      if (cf.parentId === folderId) {
        cf.parentId = promotedParent;
        fStore.put(cf);
      }
    }
    const notes = await reqToPromise(t.objectStore('notes').index('folderId').getAll(folderId));
    for (const n of notes) {
      n.folderId = promotedParent;
      n.updatedAt = Date.now();
      t.objectStore('notes').put(n);
    }
  });
}

// Notes
export async function listNotes() {
  const db = await openDB();
  const list = await reqToPromise(db.transaction('notes', 'readonly').objectStore('notes').getAll());
  return list;
}

export async function getNote(noteId) {
  const db = await openDB();
  return reqToPromise(db.transaction('notes', 'readonly').objectStore('notes').get(noteId));
}

export async function putNote(note) {
  const db = await openDB();
  return reqToPromise(db.transaction('notes', 'readwrite').objectStore('notes').put(note));
}

export async function deleteNotePermanent(noteId) {
  await recordTombstone('note', noteId);
  return tx(['notes', 'pages', 'assets'], 'readwrite', async (t) => {
    t.objectStore('notes').delete(noteId);
    const pages = await reqToPromise(t.objectStore('pages').index('noteId').getAll(noteId));
    for (const p of pages) t.objectStore('pages').delete(p.id);
    const assets = await reqToPromise(t.objectStore('assets').index('noteId').getAll(noteId));
    for (const a of assets) t.objectStore('assets').delete(a.id);
  });
}

// Sync tombstones stored in prefs so deletes propagate between PC & tablet
export async function recordTombstone(kind, id) {
  try {
    const list = (await getPref('sync_tombstones', [])) || [];
    const filtered = list.filter((t) => !(t.kind === kind && t.id === id));
    filtered.push({ kind, id, deletedAt: Date.now() });
    // Keep last 500 tombstones
    await setPref('sync_tombstones', filtered.slice(-500));
  } catch {
    // ignore
  }
}

export async function getTombstones() {
  return (await getPref('sync_tombstones', [])) || [];
}

// Pages
export function createPageData(noteId, opts = {}) {
  const infinite = !!opts.infinite;
  const orientation = opts.orientation === 'landscape' ? 'landscape' : 'portrait';
  const defaultW = infinite ? 3600 : (orientation === 'landscape' ? 1200 : 900);
  const defaultH = infinite ? 2800 : (orientation === 'landscape' ? 900 : 1200);
  return {
    id: opts.id || uid('pg'),
    noteId,
    infinite,
    orientation,
    width: opts.width || defaultW,
    height: opts.height || defaultH,
    template: opts.template || (infinite ? 'dotted' : 'lined'),
    templateOptions: opts.templateOptions || null,
    paperColor: opts.paperColor || '#FFFFFF',
    pdfBgId: opts.pdfBgId || null,
    strokes: opts.strokes || [],
    shapes: opts.shapes || [],
    items: opts.items || [],
    updatedAt: Date.now()
  };
}

export async function getPagesForNote(noteId, pageOrder = null) {
  const db = await openDB();
  const pages = await reqToPromise(db.transaction('pages', 'readonly').objectStore('pages').index('noteId').getAll(noteId));
  if (Array.isArray(pageOrder) && pageOrder.length) {
    const map = new Map(pages.map((p) => [p.id, p]));
    const ordered = pageOrder.map((id) => map.get(id)).filter(Boolean);
    for (const p of pages) if (!pageOrder.includes(p.id)) ordered.push(p);
    return ordered;
  }
  return pages;
}

export async function putPage(page) {
  const db = await openDB();
  page.updatedAt = Date.now();
  return reqToPromise(db.transaction('pages', 'readwrite').objectStore('pages').put(page));
}

export async function deletePage(pageId) {
  const db = await openDB();
  return reqToPromise(db.transaction('pages', 'readwrite').objectStore('pages').delete(pageId));
}

// Assets (images, PDF background PNGs, audio memos)
export async function getAssetsForNote(noteId) {
  const db = await openDB();
  return reqToPromise(db.transaction('assets', 'readonly').objectStore('assets').index('noteId').getAll(noteId));
}

export async function getAsset(assetId) {
  if (!assetId) return null;
  const db = await openDB();
  return reqToPromise(db.transaction('assets', 'readonly').objectStore('assets').get(assetId));
}

export async function putAsset(asset) {
  const db = await openDB();
  return reqToPromise(db.transaction('assets', 'readwrite').objectStore('assets').put(asset));
}

export async function deleteAsset(assetId) {
  const db = await openDB();
  return reqToPromise(db.transaction('assets', 'readwrite').objectStore('assets').delete(assetId));
}

// Dump / Restore helpers
export async function getAllRaw() {
  const db = await openDB();
  const [folders, notes, pages, assets, prefs] = await Promise.all([
    reqToPromise(db.transaction('folders', 'readonly').objectStore('folders').getAll()),
    reqToPromise(db.transaction('notes', 'readonly').objectStore('notes').getAll()),
    reqToPromise(db.transaction('pages', 'readonly').objectStore('pages').getAll()),
    reqToPromise(db.transaction('assets', 'readonly').objectStore('assets').getAll()),
    reqToPromise(db.transaction('prefs', 'readonly').objectStore('prefs').getAll())
  ]);
  return { folders, notes, pages, assets, prefs };
}

export async function getStorageEstimate() {
  if (navigator.storage && navigator.storage.estimate) {
    try {
      return await navigator.storage.estimate();
    } catch {
      return null;
    }
  }
  return null;
}

// Seed starter folders & a welcoming example note on first launch
export async function seedIfEmpty() {
  const seeded = await getPref('seeded_v1', false);
  if (seeded) return;

  const existingNotes = await listNotes();
  if (existingNotes.length > 0) {
    await setPref('seeded_v1', true);
    return;
  }

  const now = Date.now();
  const folders = [
    { id: uid('fld'), name: 'Personal', color: '#3B6EF5', order: 0, createdAt: now },
    { id: uid('fld'), name: 'Study', color: '#8B5CF6', order: 1, createdAt: now },
    { id: uid('fld'), name: 'Work', color: '#0D9488', order: 2, createdAt: now }
  ];
  for (const f of folders) await putFolder(f);

  const noteId = uid('note');
  const page = createPageData(noteId, {
    template: 'dotted',
    paperColor: '#FFFFFF',
    items: [
      {
        id: uid('it'),
        type: 'text',
        x: 72,
        y: 66,
        w: 756,
        h: 72,
        text: 'Welcome to SidNotes ✨',
        fontFamily: 'sans',
        fontSize: 38,
        color: '#1E293B',
        bold: true,
        italic: false,
        underline: false,
        bgColor: 'transparent',
        align: 'left'
      },
      {
        id: uid('it'),
        type: 'text',
        x: 72,
        y: 146,
        w: 756,
        h: 190,
        text: 'Your offline tablet notebook for smooth stylus writing, diagrams, rich notes, and PDF markup.\n\n• S Pen / stylus writes — finger pans & pinch-zooms (toggle Palm Rejection anytime)\n• Double-tap the active tool to switch pen styles, sizes & favorite colors\n• Use the Lasso tool to circle, move, resize, or recolor anything on the page\n• Import PDFs to highlight, annotate, and insert blank/template pages anywhere\n• Record voice memos right inside any note — everything saves offline on this device',
        fontFamily: 'sans',
        fontSize: 19,
        color: '#334155',
        bold: false,
        italic: false,
        underline: false,
        bgColor: 'rgba(241, 245, 249, 0.72)',
        align: 'left'
      }
    ],
    shapes: [
      {
        id: uid('sh'),
        shape: 'roundRect',
        x1: 72,
        y1: 380,
        x2: 430,
        y2: 520,
        color: '#3B6EF5',
        size: 3,
        fill: 'rgba(59, 110, 245, 0.08)',
        opacity: 1
      },
      {
        id: uid('sh'),
        shape: 'arrow',
        x1: 446,
        y1: 450,
        x2: 534,
        y2: 450,
        color: '#0D9488',
        size: 3.5,
        fill: 'none',
        opacity: 1
      },
      {
        id: uid('sh'),
        shape: 'roundRect',
        x1: 550,
        y1: 380,
        x2: 828,
        y2: 520,
        color: '#0D9488',
        size: 3,
        fill: 'rgba(13, 148, 136, 0.08)',
        opacity: 1
      }
    ]
  });

  // Add subtle handwritten-style sample strokes in the boxes
  const makeWave = (x0, y0, width, color, size) => {
    const points = [];
    for (let i = 0; i <= 26; i++) {
      const t = i / 26;
      const x = x0 + t * width;
      const y = y0 + Math.sin(t * Math.PI * 5) * 9 * (1 - Math.abs(t - 0.5) * 0.4);
      const p = 0.25 + 0.6 * Math.sin(t * Math.PI);
      points.push({ x, y, p });
    }
    return { id: uid('st'), tool: 'pen', style: 'fountain', color, size, opacity: 1, points };
  };

  page.strokes.push(makeWave(108, 452, 286, '#3B6EF5', 5));
  page.strokes.push({
    id: uid('st'),
    tool: 'highlighter',
    style: 'chisel',
    color: '#FDE047',
    size: 26,
    opacity: 0.42,
    points: [
      { x: 590, y: 450, p: 0.5 },
      { x: 785, y: 450, p: 0.5 }
    ]
  });
  page.strokes.push(makeWave(592, 452, 192, '#0F766E', 4.5));

  page.items.push({
    id: uid('it'),
    type: 'text',
    x: 72,
    y: 560,
    w: 756,
    h: 52,
    text: 'Try sketching below with your stylus, or tap + in the library to start a new notebook!',
    fontFamily: 'hand',
    fontSize: 22,
    color: '#475569',
    bold: false,
    italic: false,
    underline: false,
    bgColor: 'transparent',
    align: 'center'
  });

  const note = {
    id: noteId,
    title: 'Welcome to SidNotes',
    folderId: folders[0].id,
    tags: ['guide', 'tips'],
    pinned: true,
    trashed: false,
    trashedAt: null,
    hasPdf: false,
    audioCount: 0,
    pageOrder: [page.id],
    thumbnail: null,
    defaultTemplate: 'dotted',
    defaultPaperColor: '#FFFFFF',
    createdAt: now,
    updatedAt: now,
    searchText: 'welcome to sidnotes guide tips stylus pdf templates audio'
  };

  await putNote(note);
  await putPage(page);
  await setPref('seeded_v1', true);
}

