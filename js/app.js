// SidNotes App Bootstrapper
import { openDB, seedIfEmpty } from './db.js';
import { store } from './state.js';
import { LibraryView } from './ui/library.js';
import { EditorView } from './ui/editor.js';
import { syncManager } from './sync/syncManager.js';
import { closePopover, closeTopModal } from './ui/modals.js';
import { showToast } from './utils.js';

const libraryEl = document.getElementById('library-view');
const editorEl = document.getElementById('editor-view');

const isAndroidShell = Boolean(window.SidNotesAndroid);
let libraryView;
let editorView;
let isClosingEditor = false;
let lastExitBackAt = 0;

function ensureHistoryGuard() {
  if (isAndroidShell || !window.history?.pushState) return;
  if (history.state?.sidnotes !== 'guard') {
    history.pushState({ sidnotes: 'guard' }, '');
  }
}

function handleBackAction() {
  const popoverRoot = document.getElementById('popover-root');
  if (popoverRoot && popoverRoot.children.length > 0) {
    closePopover();
    return true;
  }

  if (closeTopModal()) {
    return true;
  }

  if (store.currentNoteId && editorView) {
    if (isClosingEditor) return true;
    if (editorView.isFullscreen) {
      editorView.setFullscreen(false);
      return true;
    }
    if (window.innerWidth <= 720 && editorView.drawerOpen) {
      editorView.setDrawerOpen(false);
      return true;
    }
    isClosingEditor = true;
    editorView.closeAndReturn().finally(() => {
      isClosingEditor = false;
    });
    return true;
  }

  if (libraryView) {
    if (window.innerWidth <= 820 && !store.sidebarCollapsed) {
      libraryView.toggleSidebar(true);
      return true;
    }
    if (libraryView.bulkMode) {
      libraryView.bulkMode = false;
      libraryView.selectedNoteIds.clear();
      libraryView.renderNotes();
      return true;
    }
    if (store.searchQuery) {
      store.searchQuery = '';
      if (libraryView.searchInput) libraryView.searchInput.value = '';
      libraryView.searchClearBtn?.classList.add('hidden');
      libraryView.renderNotes();
      return true;
    }
    if (store.activeFilter?.type === 'folder') {
      const curFolder = store.folders.find((f) => f.id === store.activeFilter.id);
      const parentId = curFolder?.parentId && curFolder.parentId !== curFolder.id && store.folders.some((f) => f.id === curFolder.parentId)
        ? curFolder.parentId
        : null;
      if (parentId) libraryView.setFilter('folder', parentId);
      else libraryView.setFilter('all', null);
      return true;
    }
    if (store.activeFilter?.type && store.activeFilter.type !== 'all') {
      libraryView.setFilter('all', null);
      return true;
    }
  }

  return false;
}

window.__sidNotesHandleBack = handleBackAction;

function setupBackNavigation() {
  if (isAndroidShell || !window.history?.pushState || !window.history?.replaceState) return;
  history.replaceState({ sidnotes: 'root' }, '');
  history.pushState({ sidnotes: 'guard' }, '');

  window.addEventListener('popstate', () => {
    if (handleBackAction()) {
      lastExitBackAt = 0;
      ensureHistoryGuard();
      return;
    }
    const now = Date.now();
    if (now - lastExitBackAt < 2000) {
      history.back();
      return;
    }
    lastExitBackAt = now;
    showToast('Swipe back again to exit', 'info', 2000);
    ensureHistoryGuard();
  });
}

async function openNote(noteId) {
  store.currentNoteId = noteId;
  lastExitBackAt = 0;
  ensureHistoryGuard();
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

    setupBackNavigation();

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

