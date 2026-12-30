// Library View — Folders, Tags, Search, Sort, Grid/List, Context Menus & Quick Create
import { el, uid, formatRelativeDate, showToast, deepClone } from '../utils.js';
import { icon } from '../icons.js';
import { store } from '../state.js';
import {
  listFolders,
  listNotes,
  putFolder,
  deleteFolder,
  putNote,
  getPagesForNote,
  putPage,
  getAssetsForNote,
  putAsset,
  deleteNotePermanent,
  createPageData
} from '../db.js';
import { generateThumbnailDataUrl } from '../canvas/renderer.js';
import { importDocumentsAsNewNote, openImportDocumentModal } from '../import/docImporter.js';
import { exportSingleNoteBackup, importBackupFile } from '../export/exporter.js';
import {
  confirmDialog,
  openFolderModal,
  openModal,
  openNewNoteModal,
  openPopover,
  closePopover,
  openSettingsModal,
  openExportModal,
  openShortcutsModal
} from './modals.js';
import { renderCoverElement, openCoverDesignerModal } from './covers.js';
import { syncManager, openSyncAndAppsModal } from '../sync/syncManager.js';

export class LibraryView {
  constructor(mountEl, { onOpenNote }) {
    this.mountEl = mountEl;
    this.onOpenNote = onOpenNote;
    this.renderShell();
  }

  async refresh() {
    const [folders, notes] = await Promise.all([listFolders(), listNotes()]);
    store.folders = folders;
    store.notes = notes;
    // Generate missing thumbnails lazily (e.g. seeded welcome note)
    for (const n of notes) {
      if (!n.thumbnail && n.pageOrder?.length && !n.trashed) {
        getPagesForNote(n.id, n.pageOrder).then(async (pages) => {
          if (!pages[0]) return;
          const thumb = await generateThumbnailDataUrl(pages[0]);
          if (thumb) {
            n.thumbnail = thumb;
            await putNote(n);
            this.renderNotes();
          }
        });
      }
    }
    this.renderSidebar();
    this.renderNotes();
  }

  renderShell() {
    this.mountEl.innerHTML = '';

    this.backdropEl = el('div', {
      class: `lib-sidebar-backdrop ${store.sidebarCollapsed ? 'hidden' : ''}`,
      onclick: () => this.toggleSidebar(true)
    });

    this.sidebarEl = el('aside', {
      class: `lib-sidebar ${store.sidebarCollapsed ? 'collapsed' : ''}`
    });

    this.searchInput = el('input', {
      class: 'lib-search-input',
      type: 'search',
      placeholder: 'Search notes, tags, or text...',
      value: store.searchQuery,
      oninput: (e) => {
        store.searchQuery = e.target.value;
        this.searchClearBtn.classList.toggle('hidden', !store.searchQuery);
        this.renderNotes();
      }
    });

    this.searchClearBtn = el('button', {
      class: `lib-search-clear ${store.searchQuery ? '' : 'hidden'}`,
      title: 'Clear search',
      onclick: () => {
        store.searchQuery = '';
        this.searchInput.value = '';
        this.searchClearBtn.classList.add('hidden');
        this.renderNotes();
      }
    }, icon('x', 14));

    this.themeBtn = el('button', {
      class: 'icon-btn',
      title: 'Toggle light/dark theme',
      onclick: async () => {
        await store.setTheme(store.theme === 'dark' ? 'light' : 'dark');
        this.updateThemeIcon();
      }
    });
    this.updateThemeIcon();

    this.syncPill = el('button', {
      class: 'sync-pill',
      title: 'Sync PC & Tablet / Download APK & EXE',
      onclick: () => openSyncAndAppsModal()
    }, [
      el('span', { class: 'sync-dot' }),
      this.syncLabel = el('span', { text: 'Sync & Apps' })
    ]);
    syncManager.onChange((st) => this.updateSyncPill(st));
    this.updateSyncPill({ status: syncManager.status, enabled: syncManager.config.enabled });

    this.contentEl = el('div', { class: 'lib-content' });

    const topbar = el('header', { class: 'lib-topbar' }, [
      el('button', {
        class: 'icon-btn',
        title: 'Toggle sidebar',
        onclick: () => this.toggleSidebar()
      }, icon('menu', 20)),
      el('div', { class: 'lib-search-wrap' }, [
        el('span', { class: 'lib-search-icon' }, icon('search', 17)),
        this.searchInput,
        this.searchClearBtn
      ]),
      el('div', { class: 'lib-topbar-spacer' }),
      el('div', { class: 'lib-topbar-actions' }, [
        this.syncPill,
        el('button', {
          class: 'btn btn-secondary btn-sm',
          title: 'Quick Capture note into Inbox (Ctrl+N)',
          onclick: () => this.quickCaptureNote()
        }, [icon('bolt', 15), el('span', { text: 'Quick Note' })]),
        el('button', {
          class: 'btn btn-secondary btn-sm',
          title: 'Import PDF, Word (.docx), Text, Markdown, CSV, HTML, Images, or Backup',
          onclick: () => this.promptImportDocument()
        }, [icon('import', 16), el('span', { text: 'Import' })]),
        el('button', {
          class: 'icon-btn',
          title: 'Keyboard shortcuts (?)',
          onclick: () => openShortcutsModal()
        }, icon('keyboard', 18)),
        this.themeBtn,
        el('button', {
          class: 'icon-btn',
          title: 'Settings & backup',
          onclick: () => openSettingsModal({
            onBackupImported: async (file) => {
              await importBackupFile(file);
              await this.refresh();
              syncManager.schedulePush();
            }
          })
        }, icon('settings', 19))
      ])
    ]);

    const main = el('main', { class: 'lib-main' }, [topbar, this.contentEl]);

    const fabGroup = el('div', { class: 'lib-fab-group' }, [
      el('button', {
        class: 'fab-secondary',
        title: 'Import document (PDF, DOCX, TXT, MD, CSV, HTML, Images)',
        onclick: () => this.promptImportDocument()
      }, icon('import', 20)),
      el('button', {
        class: 'fab-primary',
        onclick: () => this.promptNewNote()
      }, [icon('plus', 20), 'New Note'])
    ]);

    this.mountEl.append(this.backdropEl, this.sidebarEl, main, fabGroup);
    this.bindDropImport();
    this.bindLibraryShortcuts();
  }

  bindLibraryShortcuts() {
    if (this._kbBound) return;
    this._kbBound = true;
    window.addEventListener('keydown', (e) => {
      if (store.currentNoteId) return; // handled by Editor
      const inEditable = e.target.closest('input, textarea, [contenteditable="true"]');
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        this.quickCaptureNote();
      } else if (!inEditable && e.key === '?') {
        openShortcutsModal();
      }
    });
  }

  async quickCaptureNote() {
    let inbox = store.folders.find((f) => (f.name || '').toLowerCase() === 'inbox');
    if (!inbox) {
      inbox = { id: uid('fld'), name: 'Inbox', color: '#3B6EF5', order: 0, createdAt: Date.now() };
      await putFolder(inbox);
      store.folders.unshift(inbox);
    }
    const preset = store.defaultNotePreset || { template: 'lined', paperColor: '#FFFFFF', orientation: 'portrait' };
    const noteId = uid('note');
    const page = createPageData(noteId, {
      template: preset.template || 'lined',
      paperColor: preset.paperColor || '#FFFFFF',
      orientation: preset.orientation || 'portrait'
    });
    const thumb = await generateThumbnailDataUrl(page);
    const now = Date.now();
    const title = `Quick Note ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    const note = {
      id: noteId,
      title,
      folderId: inbox.id,
      mode: 'pages',
      defaultOrientation: preset.orientation || 'portrait',
      tags: ['quick'],
      pinned: false,
      trashed: false,
      trashedAt: null,
      hasPdf: false,
      audioCount: 0,
      pageOrder: [page.id],
      thumbnail: thumb,
      defaultTemplate: preset.template || 'lined',
      defaultPaperColor: preset.paperColor || '#FFFFFF',
      createdAt: now,
      updatedAt: now,
      searchText: `${title.toLowerCase()} quick inbox`
    };
    await putNote(note);
    await putPage(page);
    syncManager.schedulePush();
    await this.refresh();
    this.onOpenNote(noteId);
    showToast('Quick note created in Inbox', 'success', 1400);
  }

  bindDropImport() {
    if (this._dropBound) return;
    this._dropBound = true;
    this.mountEl.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      this.mountEl.classList.add('drag-import-over');
    });
    this.mountEl.addEventListener('dragleave', (e) => {
      if (e.target === this.mountEl || !this.mountEl.contains(e.relatedTarget)) {
        this.mountEl.classList.remove('drag-import-over');
      }
    });
    this.mountEl.addEventListener('drop', async (e) => {
      this.mountEl.classList.remove('drag-import-over');
      const files = e.dataTransfer?.files ? [...e.dataTransfer.files] : [];
      if (!files.length) return;
      e.preventDefault();
      await this.handleImportedFiles(files);
    });
  }

  updateThemeIcon() {
    this.themeBtn.innerHTML = '';
    this.themeBtn.appendChild(icon(store.theme === 'dark' ? 'sun' : 'moon', 19));
  }

  updateSyncPill(st) {
    if (!this.syncPill) return;
    this.syncPill.className = `sync-pill ${st.status || ''}`;
    const map = {
      disabled: 'Sync & Apps',
      idle: 'Sync Ready',
      syncing: 'Syncing...',
      synced: 'Synced',
      offline: 'Offline',
      error: 'Sync Error'
    };
    this.syncLabel.textContent = map[st.status] || 'Sync & Apps';
  }

  toggleSidebar(forceCollapsed) {
    const next = forceCollapsed !== undefined ? forceCollapsed : !store.sidebarCollapsed;
    store.sidebarCollapsed = next;
    this.sidebarEl.classList.toggle('collapsed', next);
    this.backdropEl.classList.toggle('hidden', next);
  }

  setFilter(type, id = null) {
    store.activeFilter = { type, id };
    if (window.innerWidth <= 820) this.toggleSidebar(true);
    this.renderSidebar();
    this.renderNotes();
  }

  renderSidebar() {
    this.sidebarEl.innerHTML = '';
    const activeNotes = store.notes.filter((n) => !n.trashed);
    const trashCount = store.notes.filter((n) => n.trashed).length;
    const pinnedCount = activeNotes.filter((n) => n.pinned).length;
    const pdfCount = activeNotes.filter((n) => n.hasPdf).length;
    const audioCount = activeNotes.filter((n) => (n.audioCount || 0) > 0).length;

    const tagCounts = new Map();
    for (const n of activeNotes) {
      for (const t of n.tags || []) {
        tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
      }
    }
    const tags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1]);

    const brand = el('div', { class: 'lib-brand' }, [
      el('div', { class: 'lib-brand-left' }, [
        el('img', { class: 'lib-brand-logo', src: './assets/icon.svg', alt: 'SidNotes' }),
        el('span', { class: 'lib-brand-name', text: 'SidNotes' })
      ]),
      el('button', {
        class: 'icon-btn sm',
        title: 'Quick new note',
        onclick: () => this.promptNewNote()
      }, icon('plus', 18))
    ]);

    const navItem = (type, id, label, ic, count, extra = null) => {
      const isActive = store.activeFilter.type === type && (store.activeFilter.id ?? null) === (id ?? null);
      return el('button', {
        class: `nav-item ${isActive ? 'active' : ''}`,
        onclick: () => this.setFilter(type, id)
      }, [
        typeof ic === 'string' ? icon(ic, 18) : ic,
        el('span', { class: 'nav-item-label', text: label }),
        extra,
        count !== null ? el('span', { class: `nav-item-count ${extra ? 'has-actions' : ''}`, text: String(count) }) : null
      ]);
    };

    const viewsSection = el('div', { class: 'nav-section' }, [
      navItem('all', null, 'All Notes', 'notes', activeNotes.length),
      navItem('pinned', null, 'Pinned', 'pin', pinnedCount),
      navItem('pdf', null, 'PDF Notes', 'pdf', pdfCount),
      navItem('audio', null, 'Voice Notes', 'mic', audioCount),
      navItem('trash', null, 'Trash', 'trash', trashCount)
    ]);

    const folderItems = store.folders.map((f) => {
      const cnt = activeNotes.filter((n) => n.folderId === f.id).length;
      const dot = el('span', { class: 'folder-dot', style: { background: f.color || '#3B6EF5' } });
      const acts = el('div', { class: 'nav-folder-actions' }, [
        el('span', {
          class: 'icon-btn sm',
          style: { width: '24px', height: '24px' },
          title: 'Edit folder',
          onclick: (e) => {
            e.stopPropagation();
            openFolderModal({
              existing: f,
              onSave: async ({ name, color }) => {
                f.name = name;
                f.color = color;
                await putFolder(f);
                await this.refresh();
              }
            });
          }
        }, icon('edit', 13)),
        el('span', {
          class: 'icon-btn sm danger',
          style: { width: '24px', height: '24px' },
          title: 'Delete folder',
          onclick: async (e) => {
            e.stopPropagation();
            const ok = await confirmDialog({
              title: 'Delete Folder?',
              message: `Notes inside "${f.name}" will remain safe in All Notes.`,
              confirmLabel: 'Delete',
              danger: true
            });
            if (!ok) return;
            await deleteFolder(f.id);
            if (store.activeFilter.type === 'folder' && store.activeFilter.id === f.id) {
              store.activeFilter = { type: 'all', id: null };
            }
            await this.refresh();
          }
        }, icon('trash', 13))
      ]);
      return navItem('folder', f.id, f.name, dot, cnt, acts);
    });

    const foldersSection = el('div', { class: 'nav-section' }, [
      el('div', { class: 'nav-section-header' }, [
        el('span', { text: 'Folders' }),
        el('button', {
          class: 'icon-btn sm',
          style: { width: '24px', height: '24px' },
          title: 'New folder',
          onclick: () => openFolderModal({
            onSave: async ({ name, color }) => {
              await putFolder({ id: uid('fld'), name, color, order: store.folders.length, createdAt: Date.now() });
              await this.refresh();
            }
          })
        }, icon('folderPlus', 15))
      ]),
      ...folderItems,
      !folderItems.length ? el('div', { style: { padding: '6px 10px', fontSize: '12px', color: 'var(--text-3)' }, text: 'No folders yet' }) : null
    ]);

    const tagsSection = tags.length ? el('div', { class: 'nav-section' }, [
      el('div', { class: 'nav-section-header' }, [el('span', { text: 'Tags' })]),
      el('div', { class: 'lib-tag-list' }, tags.map(([tag, cnt]) => el('button', {
        class: `chip ${store.activeFilter.type === 'tag' && store.activeFilter.id === tag ? 'active' : ''}`,
        onclick: () => this.setFilter('tag', tag)
      }, [`#${tag}`, el('span', { style: { opacity: '0.6', fontSize: '11px' }, text: cnt })])))
    ]) : null;

    const scroll = el('div', { class: 'lib-sidebar-scroll' }, [viewsSection, foldersSection, tagsSection]);

    const footer = el('div', { class: 'lib-sidebar-footer' }, [
      el('button', {
        class: 'btn btn-secondary btn-sm',
        style: { flex: '1' },
        onclick: () => openSettingsModal({
          onBackupImported: async (file) => {
            await importBackupFile(file);
            await this.refresh();
          }
        })
      }, [icon('settings', 15), 'Settings & Backup'])
    ]);

    this.sidebarEl.append(brand, scroll, footer);
  }

  getFilteredNotes() {
    const { type, id } = store.activeFilter;
    let list = store.notes.filter((n) => (type === 'trash' ? !!n.trashed : !n.trashed));

    if (type === 'pinned') list = list.filter((n) => n.pinned);
    else if (type === 'pdf') list = list.filter((n) => n.hasPdf);
    else if (type === 'audio') list = list.filter((n) => (n.audioCount || 0) > 0);
    else if (type === 'folder') list = list.filter((n) => n.folderId === id);
    else if (type === 'tag') list = list.filter((n) => (n.tags || []).includes(id));

    const q = store.searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter((n) => {
        const fldName = store.folders.find((f) => f.id === n.folderId)?.name || '';
        const hay = `${n.title || ''} ${fldName} ${(n.tags || []).join(' ')} ${n.ocrText || ''} ${n.searchText || ''}`.toLowerCase();
        return hay.includes(q);
      });
    }

    list.sort((a, b) => {
      if (type !== 'trash' && Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      if (store.sortBy === 'title') return (a.title || '').localeCompare(b.title || '');
      if (store.sortBy === 'createdAt') return (b.createdAt || 0) - (a.createdAt || 0);
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
    return list;
  }

  getHeading() {
    const { type, id } = store.activeFilter;
    if (type === 'pinned') return 'Pinned Notes';
    if (type === 'pdf') return 'PDF Notes';
    if (type === 'audio') return 'Voice Notes';
    if (type === 'trash') return 'Trash';
    if (type === 'folder') return store.folders.find((f) => f.id === id)?.name || 'Folder';
    if (type === 'tag') return `#${id}`;
    return 'All Notes';
  }

  renderNotes() {
    this.contentEl.innerHTML = '';
    const notes = this.getFilteredNotes();

    const sortSel = el('select', {
      class: 'select-pill',
      onchange: (e) => {
        store.updatePref('sortBy', e.target.value);
        this.renderNotes();
      }
    }, [
      el('option', { value: 'updatedAt', text: 'Last Edited', selected: store.sortBy === 'updatedAt' }),
      el('option', { value: 'createdAt', text: 'Date Created', selected: store.sortBy === 'createdAt' }),
      el('option', { value: 'title', text: 'Title A–Z', selected: store.sortBy === 'title' })
    ]);

    const viewToggle = el('div', { class: 'view-toggle' }, [
      el('button', {
        class: store.viewMode === 'grid' ? 'active' : '',
        title: 'Grid view',
        onclick: () => { store.updatePref('viewMode', 'grid'); this.renderNotes(); }
      }, icon('grid', 16)),
      el('button', {
        class: store.viewMode === 'list' ? 'active' : '',
        title: 'List view',
        onclick: () => { store.updatePref('viewMode', 'list'); this.renderNotes(); }
      }, icon('list', 16))
    ]);

    const headerRow = el('div', { class: 'lib-header-row' }, [
      el('div', { class: 'lib-title-group' }, [
        el('h1', { class: 'lib-title', text: this.getHeading() }),
        el('span', { class: 'lib-subtitle', text: `${notes.length} note${notes.length === 1 ? '' : 's'}${store.searchQuery ? ` matching "${store.searchQuery}"` : ''}` })
      ]),
      el('div', { class: 'lib-controls' }, [
        el('button', {
          class: 'btn btn-secondary btn-sm',
          title: 'Create a new folder to organize notes',
          onclick: () => openFolderModal({
            onSave: async ({ name, color }) => {
              await putFolder({ id: uid('fld'), name, color, order: store.folders.length, createdAt: Date.now() });
              syncManager.schedulePush();
              await this.refresh();
              showToast(`Folder "${name}" created`, 'success');
            }
          })
        }, [icon('folderPlus', 16), 'New Folder']),
        sortSel,
        viewToggle
      ])
    ]);
    this.contentEl.appendChild(headerRow);

    // Subtle non-intrusive backup reminder when user has 3+ notes and no backup in 14+ days
    const backupOverdue = store.notes.filter((n) => !n.trashed).length >= 3 && (!store.lastBackupAt || Date.now() - store.lastBackupAt > 14 * 86400000);
    if (backupOverdue && store.activeFilter.type !== 'trash') {
      this.contentEl.appendChild(el('div', { class: 'backup-reminder-bar' }, [
        el('span', { text: store.lastBackupAt ? 'It has been over 2 weeks since your last backup.' : 'Tip: Export a full backup to protect all your offline notes.' }),
        el('button', {
          class: 'btn btn-secondary btn-sm',
          text: 'Backup Now',
          onclick: () => openSettingsModal({
            onBackupImported: async (file) => {
              await importBackupFile(file);
              await this.refresh();
            }
          })
        })
      ]));
    }

    // Always-visible Folder Strip for effortless note organization on tablet & PC
    if (store.activeFilter.type !== 'trash') {
      const activeNotes = store.notes.filter((n) => !n.trashed);
      const strip = el('div', { class: 'lib-folder-strip' }, [
        el('button', {
          class: `folder-pill ${store.activeFilter.type === 'all' ? 'active' : ''}`,
          onclick: () => this.setFilter('all', null)
        }, [icon('notes', 14), 'All', el('span', { class: 'folder-pill-cnt', text: String(activeNotes.length) })]),
        ...store.folders.map((f) => {
          const cnt = activeNotes.filter((n) => n.folderId === f.id).length;
          const isAct = store.activeFilter.type === 'folder' && store.activeFilter.id === f.id;
          return el('button', {
            class: `folder-pill ${isAct ? 'active' : ''}`,
            onclick: () => this.setFilter('folder', f.id)
          }, [
            el('span', { class: 'folder-dot', style: { background: f.color || '#3B6EF5' } }),
            f.name,
            el('span', { class: 'folder-pill-cnt', text: String(cnt) })
          ]);
        }),
        el('button', {
          class: 'folder-pill add-btn',
          onclick: () => openFolderModal({
            onSave: async ({ name, color }) => {
              await putFolder({ id: uid('fld'), name, color, order: store.folders.length, createdAt: Date.now() });
              syncManager.schedulePush();
              await this.refresh();
              showToast(`Folder "${name}" created`, 'success');
            }
          })
        }, [icon('folderPlus', 14), 'Add Folder'])
      ]);
      this.contentEl.appendChild(strip);
    }

    if (store.activeFilter.type === 'trash' && notes.length > 0) {
      this.contentEl.appendChild(el('div', { class: 'trash-banner' }, [
        el('span', { text: 'Items in Trash can be restored or permanently deleted.' }),
        el('button', {
          class: 'btn btn-danger btn-sm',
          onclick: async () => {
            const ok = await confirmDialog({
              title: 'Empty Trash?',
              message: `Permanently delete ${notes.length} note${notes.length === 1 ? '' : 's'}? This cannot be undone.`,
              confirmLabel: 'Empty Trash',
              danger: true
            });
            if (!ok) return;
            for (const n of notes) await deleteNotePermanent(n.id);
            showToast('Trash emptied', 'info');
            await this.refresh();
          }
        }, 'Empty Trash')
      ]));
    }

    if (!notes.length) {
      this.contentEl.appendChild(el('div', { class: 'empty-state' }, [
        el('div', { class: 'empty-icon' }, icon(store.activeFilter.type === 'trash' ? 'trash' : 'notes', 30)),
        el('h2', { class: 'empty-title', text: store.searchQuery ? 'No matching notes' : store.activeFilter.type === 'trash' ? 'Trash is empty' : 'Start your first note' }),
        el('p', {
          class: 'empty-desc',
          text: store.searchQuery ? 'Try a different keyword or clear the search filter.' : store.activeFilter.type === 'trash' ? 'Deleted notes appear here before being permanently removed.' : 'Create a blank, lined, grid, dotted, or Cornell notebook — or import a PDF to annotate.'
        }),
        store.activeFilter.type !== 'trash' && !store.searchQuery ? el('div', { style: { display: 'flex', gap: '10px', marginTop: '6px' } }, [
          el('button', { class: 'btn btn-primary', onclick: () => this.promptNewNote() }, [icon('plus', 17), 'New Notebook']),
          el('button', { class: 'btn btn-secondary', onclick: () => this.promptImportDocument() }, [icon('import', 17), 'Import Document'])
        ]) : null
      ]));
      return;
    }

    if (store.viewMode === 'list') {
      const listEl = el('div', { class: 'notes-list' });
      for (const n of notes) listEl.appendChild(this.buildNoteRow(n));
      this.contentEl.appendChild(listEl);
    } else {
      const gridEl = el('div', { class: 'notes-grid' });
      for (const n of notes) gridEl.appendChild(this.buildNoteCard(n));
      this.contentEl.appendChild(gridEl);
    }
  }

  buildNoteCard(n) {
    const folder = store.folders.find((f) => f.id === n.folderId);
    const menuBtn = el('button', {
      class: 'note-card-menu-btn',
      title: 'Note actions',
      onclick: (e) => {
        e.stopPropagation();
        this.openNoteMenu(menuBtn, n);
      }
    }, icon('more', 16));

    const badges = el('div', { class: 'note-badges' }, [
      n.pinned ? el('span', { class: 'note-badge pin' }, icon('pin', 11)) : null,
      n.mode === 'infinite' ? el('span', { class: 'note-badge inf', text: '∞' }) : null,
      n.hasPdf ? el('span', { class: 'note-badge pdf', text: 'PDF' }) : null,
      (n.audioCount || 0) > 0 ? el('span', { class: 'note-badge audio' }, icon('mic', 11)) : null
    ]);

    const thumbContent = n.cover && n.cover.enabled !== false
      ? renderCoverElement(n.cover, n.title)
      : n.thumbnail
        ? el('img', { src: n.thumbnail, alt: n.title, loading: 'lazy' })
        : el('div', { class: 'note-thumb-placeholder' }, icon('notes', 34));

    return el('div', {
      class: 'note-card',
      onclick: () => {
        if (n.trashed) this.openNoteMenu(menuBtn, n);
        else this.onOpenNote(n.id);
      }
    }, [
      el('div', { class: 'note-thumb' }, [
        thumbContent,
        badges,
        menuBtn
      ]),
      el('div', { class: 'note-card-body' }, [
        el('div', { class: 'note-card-title', text: n.title || 'Untitled Note' }),
        el('div', { class: 'note-card-meta' }, [
          el('span', { text: `${n.mode === 'infinite' ? 'Infinite' : `${n.pageOrder?.length || 1} pg`} · ${formatRelativeDate(n.updatedAt)}` }),
          folder ? el('span', { class: 'folder-dot', style: { background: folder.color }, title: folder.name }) : null
        ]),
        n.tags?.length ? el('div', { class: 'note-card-tags' }, n.tags.slice(0, 3).map((t) => el('span', { class: 'mini-tag', text: `#${t}` }))) : null
      ])
    ]);
  }

  buildNoteRow(n) {
    const folder = store.folders.find((f) => f.id === n.folderId);
    const menuBtn = el('button', {
      class: 'icon-btn sm',
      title: 'Note actions',
      onclick: (e) => {
        e.stopPropagation();
        this.openNoteMenu(menuBtn, n);
      }
    }, icon('more', 17));

    return el('div', {
      class: 'note-row',
      onclick: () => {
        if (n.trashed) this.openNoteMenu(menuBtn, n);
        else this.onOpenNote(n.id);
      }
    }, [
      el('div', { class: 'note-row-thumb' }, n.thumbnail ? el('img', { src: n.thumbnail, alt: '' }) : null),
      el('div', { class: 'note-row-info' }, [
        el('div', { class: 'note-row-title' }, [
          n.pinned ? icon('pin', 14) : null,
          el('span', { text: n.title || 'Untitled Note' }),
          n.hasPdf ? el('span', { class: 'note-badge pdf', style: { height: '18px' }, text: 'PDF' }) : null
        ]),
        el('div', { class: 'note-row-sub' }, [
          el('span', { text: `${n.pageOrder?.length || 1} page${(n.pageOrder?.length || 1) === 1 ? '' : 's'}` }),
          el('span', { text: formatRelativeDate(n.updatedAt) }),
          folder ? el('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } }, [
            el('span', { class: 'folder-dot', style: { background: folder.color, width: '8px', height: '8px' } }),
            folder.name
          ]) : null,
          ...(n.tags || []).slice(0, 3).map((t) => el('span', { class: 'mini-tag', text: `#${t}` }))
        ])
      ]),
      menuBtn
    ]);
  }

  openNoteMenu(anchor, n) {
    const items = [];
    if (n.trashed) {
      items.push(
        el('button', {
          class: 'menu-item',
          onclick: async () => {
            closePopover();
            n.trashed = false;
            n.trashedAt = null;
            await putNote(n);
            showToast('Note restored', 'success');
            await this.refresh();
          }
        }, [icon('restore', 16), 'Restore Note']),
        el('button', {
          class: 'menu-item danger',
          onclick: async () => {
            closePopover();
            const ok = await confirmDialog({
              title: 'Delete Permanently?',
              message: `"${n.title}" and all its pages/audio will be removed forever.`,
              confirmLabel: 'Delete Forever',
              danger: true
            });
            if (!ok) return;
            await deleteNotePermanent(n.id);
            await this.refresh();
          }
        }, [icon('trash', 16), 'Delete Permanently'])
      );
    } else {
      items.push(
        el('button', {
          class: 'menu-item',
          onclick: async () => {
            closePopover();
            n.pinned = !n.pinned;
            n.updatedAt = Date.now();
            await putNote(n);
            syncManager.schedulePush();
            await this.refresh();
          }
        }, [icon('pin', 16), n.pinned ? 'Unpin Note' : 'Pin Note']),
        el('button', {
          class: 'menu-item',
          onclick: () => {
            closePopover();
            openCoverDesignerModal({
              noteTitle: n.title,
              currentCover: n.cover || null,
              onApply: async (cover) => {
                n.cover = cover;
                n.updatedAt = Date.now();
                await putNote(n);
                syncManager.schedulePush();
                await this.refresh();
                showToast(cover ? 'Cover updated' : 'Using page thumbnail', 'success');
              }
            });
          }
        }, [icon('book', 16), 'Customize Cover']),
        el('button', {
          class: 'menu-item',
          onclick: async () => {
            closePopover();
            await this.duplicateNote(n);
          }
        }, [icon('copy', 16), 'Duplicate']),
        el('button', {
          class: 'menu-item',
          onclick: () => {
            closePopover();
            this.promptMoveFolder(n);
          }
        }, [icon('folder', 16), 'Move to Folder']),
        el('button', {
          class: 'menu-item',
          onclick: async () => {
            closePopover();
            const pages = await getPagesForNote(n.id, n.pageOrder);
            openExportModal({ note: n, pages, currentIndex: 0 });
          }
        }, [icon('export', 16), 'Export Note...']),
        el('div', { class: 'menu-sep' }),
        el('button', {
          class: 'menu-item danger',
          onclick: async () => {
            closePopover();
            n.trashed = true;
            n.trashedAt = Date.now();
            await putNote(n);
            showToast('Moved to Trash', 'info');
            await this.refresh();
          }
        }, [icon('trash', 16), 'Move to Trash'])
      );
    }
    openPopover(anchor, el('div', { class: 'menu-list' }, items), { align: 'right' });
  }

  promptMoveFolder(n) {
    let m;
    const list = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } }, [
      el('button', {
        class: `menu-item ${!n.folderId ? 'active' : ''}`,
        onclick: async () => { n.folderId = null; await putNote(n); await this.refresh(); m?.close(); }
      }, [icon('notes', 16), 'No Folder (All Notes)']),
      ...store.folders.map((f) => el('button', {
        class: 'menu-item',
        onclick: async () => { n.folderId = f.id; await putNote(n); await this.refresh(); m?.close(); }
      }, [el('span', { class: 'folder-dot', style: { background: f.color } }), f.name]))
    ]);
    m = openModal({ title: 'Move to Folder', size: 'narrow', body: list });
  }

  async duplicateNote(src) {
    const newId = uid('note');
    const pages = await getPagesForNote(src.id, src.pageOrder);
    const assets = await getAssetsForNote(src.id);
    const assetMap = new Map();
    for (const a of assets) {
      const aid = uid(a.kind === 'audio' ? 'aud' : a.kind === 'pdfbg' ? 'pdfbg' : 'img');
      assetMap.set(a.id, aid);
      await putAsset({ ...a, id: aid, noteId: newId, createdAt: Date.now() });
    }
    const pageOrder = [];
    for (const p of pages) {
      const clone = deepClone(p);
      clone.id = uid('pg');
      clone.noteId = newId;
      if (clone.pdfBgId && assetMap.has(clone.pdfBgId)) clone.pdfBgId = assetMap.get(clone.pdfBgId);
      for (const it of clone.items || []) {
        if (it.assetId && assetMap.has(it.assetId)) it.assetId = assetMap.get(it.assetId);
      }
      await putPage(clone);
      pageOrder.push(clone.id);
    }
    const now = Date.now();
    await putNote({
      ...deepClone(src),
      id: newId,
      title: `${src.title} (Copy)`,
      pinned: false,
      pageOrder,
      createdAt: now,
      updatedAt: now
    });
    showToast('Note duplicated', 'success');
    await this.refresh();
  }

  promptNewNote() {
    const defaultFolder = store.activeFilter.type === 'folder' ? store.activeFilter.id : null;
    openNewNoteModal({
      defaultFolderId: defaultFolder,
      onCreate: async ({ title, folderId, template, paperColor, infinite, orientation, cover }) => {
        const noteId = uid('note');
        const page = createPageData(noteId, { template, paperColor, infinite: !!infinite, orientation: orientation || 'portrait' });
        const thumb = infinite ? null : await generateThumbnailDataUrl(page);
        const now = Date.now();
        const note = {
          id: noteId,
          title,
          folderId,
          mode: infinite ? 'infinite' : 'pages',
          defaultOrientation: orientation || 'portrait',
          cover: cover || null,
          tags: infinite ? ['infinite'] : [],
          pinned: false,
          trashed: false,
          trashedAt: null,
          hasPdf: false,
          audioCount: 0,
          pageOrder: [page.id],
          thumbnail: thumb,
          defaultTemplate: template,
          defaultPaperColor: paperColor,
          createdAt: now,
          updatedAt: now,
          searchText: title.toLowerCase()
        };
        await putNote(note);
        await putPage(page);
        syncManager.schedulePush();
        await this.refresh();
        this.onOpenNote(noteId);
      }
    });
  }

  promptImportDocument() {
    openImportDocumentModal({
      title: 'Import Document into SidNotes',
      subtitle: 'Turn PDF, Word (.docx), Text/Markdown, CSV/TSV, HTML, Images, or a Backup into a notebook.',
      includeBackup: true,
      onFiles: (files) => this.handleImportedFiles(files)
    });
  }

  async handleImportedFiles(files) {
    const defaultFolder = store.activeFilter.type === 'folder' ? store.activeFilter.id : null;
    const res = await importDocumentsAsNewNote(files, defaultFolder);
    if (!res) return;
    syncManager.schedulePush();
    await this.refresh();
    if (!res.restoredBackup && res.id) {
      this.onOpenNote(res.id);
    }
  }
}
