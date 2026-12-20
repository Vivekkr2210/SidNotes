// SidNotes App Bootstrapper
import { openDB, seedIfEmpty } from './db.js';
import { store } from './state.js';
import { LibraryView } from './ui/library.js';
import { EditorView } from './ui/editor.js';
import { syncManager } from './sync/syncManager.js';
import { showToast } from './utils.js';

const libraryEl = document.getElementById('library-view');
const editorEl = document.getElementById('editor-view');

let libraryView;
let editorView;

async function openNote(noteId) {
  store.currentNoteId = noteId;
  libraryEl.classList.add('hidden');
  editorEl.classList.remove('hidden');
  await editorView.open(noteId);
}

async function openLibrary() {
  store.currentNoteId = null;
  editorEl.classList.add('hidden');
  libraryEl.classList.remove('hidden');
  await libraryView.refresh();
}

async function registerServiceWorker() {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    try {
      await navigator.serviceWorker.register('./sw.js');
    } catch {
      // Service worker optional during non-secure LAN testing
    }
  }
}

async function boot() {
  try {
    await openDB();
    await seedIfEmpty();
    await store.loadPrefs();

    libraryView = new LibraryView(libraryEl, { onOpenNote: openNote });
    editorView = new EditorView(editorEl, { onBack: openLibrary });

    store.on('theme', () => {
      libraryView?.updateThemeIcon();
    });

    await libraryView.refresh();
    syncManager.init({
      onDataUpdated: async () => {
        if (!store.currentNoteId) {
          await libraryView.refresh();
        }
      }
    });
    registerServiceWorker();
  } catch (err) {
    console.error('SidNotes boot failed:', err);
    showToast('Failed to initialize offline database: ' + err.message, 'error', 6000);
  }
}

boot();

