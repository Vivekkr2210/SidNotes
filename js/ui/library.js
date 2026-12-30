// Library View — Folders, Tags, Search, Sort, Grid/List, Context Menus & Quick Create
import { el, uid, formatRelativeDate, showToast, deepClone } from '../utils.js';
import { icon } from '../icons.js';
import { store, getFolderChildren, getFolderDescendantIds, getFolderPath, getIndentedFolders } from '../state.js';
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
  openShortcutsModal,
  openStudyStatusModal,
  isNoteDueForReview,
  getStudyStatusMeta
} from './modals.js';
import { renderCoverElement, openCoverDesignerModal } from './covers.js';
import { syncManager, openSyncAndAppsModal } from '../sync/syncManager.js';

export class LibraryView {
  constructor(mountEl, { onOpenNote }) {
    this.mountEl = mountEl;
    this.onOpenNote = onOpenNote;
    this.bulkMode = false;
    this.selectedNoteIds = new Set();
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
    const prevScroll = this.sidebarEl.querySelector('.lib-sidebar-scroll')?.scrollTop || 0;
    this.sidebarEl.innerHTML = '';
    const activeNotes = store.notes.filter((n) => !n.trashed);
    const trashCount = store.notes.filter((n) => n.trashed).length;
    const pinnedCount = activeNotes.filter((n) => n.pinned).length;
    const dueCount = activeNotes.filter((n) => isNoteDueForReview(n)).length;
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
      navItem('dashboard', null, 'Dashboard', 'grid', null),
      navItem('all', null, 'All Notes', 'notes', activeNotes.length),
      navItem('pinned', null, 'Pinned', 'pin', pinnedCount),
      (() => {
        const row = navItem('review', null, 'Due for Review', 'history', dueCount);
        const cntEl = row.querySelector('.nav-item-count');
        if (cntEl && dueCount > 0) cntEl.classList.add('due');
        return row;
      })(),
      navItem('pdf', null, 'PDF Notes', 'pdf', pdfCount),
      navItem('audio', null, 'Voice Notes', 'mic', audioCount),
      navItem('trash', null, 'Trash', 'trash', trashCount)
    ]);

    // Recursive nested folder tree with expand/collapse + quick "+ sub-folder"
    const folderNodes = [];
    const countSubtreeNotes = (folderId) => {
      const ids = getFolderDescendantIds(store.folders, folderId);
      return activeNotes.filter((n) => ids.has(n.folderId)).length;
    };
    const appendFolderTree = (parentId, depth = 0) => {
      const kids = getFolderChildren(store.folders, parentId);
      for (const f of kids) {
        const subKids = getFolderChildren(store.folders, f.id);
        const hasKids = subKids.length > 0;
        const isCollapsed = store.collapsedFolders.has(f.id);
        const cnt = countSubtreeNotes(f.id);
        const dot = el('span', { class: 'folder-dot', style: { background: f.color || '#3B6EF5' } });
        const leadIcon = hasKids
          ? el('span', { class: 'nav-folder-lead' }, [
              el('span', {
                class: `nav-folder-toggle ${isCollapsed ? 'collapsed' : ''}`,
                title: isCollapsed ? 'Expand sub-folders' : 'Collapse sub-folders',
                onclick: (e) => {
                  e.stopPropagation();
                  if (store.collapsedFolders.has(f.id)) store.collapsedFolders.delete(f.id);
                  else store.collapsedFolders.add(f.id);
                  this.renderSidebar();
                }
              }, icon('chevronDown', 13)),
              dot
            ])
          : el('span', { class: 'nav-folder-lead' }, [
              el('span', { class: 'nav-folder-toggle-spacer' }),
              dot
            ]);

        const acts = el('div', { class: 'nav-folder-actions' }, [
          el('span', {
            class: 'icon-btn sm',
            style: { width: '22px', height: '22px' },
            title: `Add sub-folder inside "${f.name}"`,
            onclick: (e) => {
              e.stopPropagation();
              openFolderModal({
                defaultParentId: f.id,
                onSave: async ({ name, color, parentId: pid, isSubject }) => {
                  store.collapsedFolders.delete(f.id);
                  await putFolder({ id: uid('fld'), name, color, parentId: pid || null, isSubject: !!isSubject, order: store.folders.length, createdAt: Date.now() });
                  syncManager.schedulePush();
                  await this.refresh();
                  showToast(`Sub-folder "${name}" created`, 'success');
                }
              });
            }
          }, icon('plus', 12)),
          el('span', {
            class: 'icon-btn sm',
            style: { width: '22px', height: '22px' },
            title: 'Edit folder',
            onclick: (e) => {
              e.stopPropagation();
              openFolderModal({
                existing: f,
                onSave: async ({ name, color, parentId: pid, isSubject }) => {
                  f.name = name;
                  f.color = color;
                  f.parentId = pid || null;
                  f.isSubject = !!isSubject;
                  await putFolder(f);
                  syncManager.schedulePush();
                  await this.refresh();
                }
              });
            }
          }, icon('edit', 12)),
          el('span', {
            class: 'icon-btn sm danger',
            style: { width: '22px', height: '22px' },
            title: 'Delete folder',
            onclick: async (e) => {
              e.stopPropagation();
              const ok = await confirmDialog({
                title: 'Delete Folder?',
                message: `Notes and sub-folders inside "${f.name}" will move safely up one level.`,
                confirmLabel: 'Delete',
                danger: true
              });
              if (!ok) return;
              await deleteFolder(f.id);
              if (store.activeFilter.type === 'folder' && store.activeFilter.id === f.id) {
                store.activeFilter = { type: 'all', id: null };
              }
              syncManager.schedulePush();
              await this.refresh();
            }
          }, icon('trash', 12))
        ]);
        const row = navItem('folder', f.id, f.name, leadIcon, cnt, acts);
        if (depth > 0) row.style.paddingLeft = `${10 + depth * 14}px`;
        folderNodes.push(row);
        if (hasKids && !isCollapsed) appendFolderTree(f.id, depth + 1);
      }
    };
    appendFolderTree(null, 0);

    const foldersSection = el('div', { class: 'nav-section' }, [
      el('div', { class: 'nav-section-header' }, [
        el('span', { text: 'Folders' }),
        el('button', {
          class: 'icon-btn sm',
          style: { width: '24px', height: '24px' },
          title: 'New folder',
          onclick: () => openFolderModal({
            onSave: async ({ name, color, parentId, isSubject }) => {
              await putFolder({ id: uid('fld'), name, color, parentId: parentId || null, isSubject: !!isSubject, order: store.folders.length, createdAt: Date.now() });
              syncManager.schedulePush();
              await this.refresh();
            }
          })
        }, icon('folderPlus', 15))
      ]),
      ...folderNodes,
      !folderNodes.length ? el('div', { style: { padding: '6px 10px', fontSize: '12px', color: 'var(--text-3)' }, text: 'No folders yet' }) : null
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
    if (prevScroll > 0) {
      scroll.scrollTop = prevScroll;
      requestAnimationFrame(() => { scroll.scrollTop = prevScroll; });
    }
  }

  getFilteredNotes() {
    const { type, id } = store.activeFilter;
    let list = store.notes.filter((n) => (type === 'trash' ? !!n.trashed : !n.trashed));

    if (type === 'pinned') list = list.filter((n) => n.pinned);
    else if (type === 'review') list = list.filter((n) => isNoteDueForReview(n));
    else if (type === 'pdf') list = list.filter((n) => n.hasPdf);
    else if (type === 'audio') list = list.filter((n) => (n.audioCount || 0) > 0);
    else if (type === 'folder') {
      const ids = getFolderDescendantIds(store.folders, id);
      list = list.filter((n) => ids.has(n.folderId));
    }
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
    if (type === 'dashboard') return 'Study Dashboard';
    if (type === 'pinned') return 'Pinned Notes';
    if (type === 'review') return 'Due for Review';
    if (type === 'pdf') return 'PDF Notes';
    if (type === 'audio') return 'Voice Notes';
    if (type === 'trash') return 'Trash';
    if (type === 'folder') return store.folders.find((f) => f.id === id)?.name || 'Folder';
    if (type === 'tag') return `#${id}`;
    return 'All Notes';
  }

  renderDashboard() {
    const activeNotes = store.notes.filter((n) => !n.trashed);
    const dueNotes = activeNotes.filter((n) => isNoteDueForReview(n)).sort((a, b) => (a.reviewDate || '').localeCompare(b.reviewDate || ''));
    const masteredCount = activeNotes.filter((n) => n.studyStatus === 'mastered').length;
    const recentNotes = [...activeNotes].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 4);
    const topFolders = getFolderChildren(store.folders, null);
    const masteryPct = activeNotes.length ? Math.round((masteredCount / activeNotes.length) * 100) : 0;

    const header = el('div', { class: 'lib-header-row' }, [
      el('div', { class: 'lib-title-group' }, [
        el('h1', { class: 'lib-title', text: 'Study Dashboard' }),
        el('span', { class: 'lib-subtitle', text: 'Your subjects, revisions, bookmarks & recent work at a glance' })
      ]),
      el('div', { class: 'lib-controls' }, [
        el('button', { class: 'btn btn-secondary btn-sm', onclick: () => this.quickCaptureNote() }, [icon('bolt', 15), 'Quick Note']),
        el('button', { class: 'btn btn-primary btn-sm', onclick: () => this.promptNewNote() }, [icon('plus', 15), 'New Notebook'])
      ])
    ]);

    const bookmarkKpiVal = el('div', { class: 'dash-kpi-val', text: '…' });
    const kpiRow = el('div', { class: 'dash-kpi-grid' }, [
      el('button', { class: 'dash-kpi', onclick: () => this.setFilter('all', null) }, [
        el('div', { class: 'dash-kpi-label', text: 'Total Notes' }),
        el('div', { class: 'dash-kpi-val', text: String(activeNotes.length) })
      ]),
      el('button', { class: `dash-kpi ${dueNotes.length ? 'warn' : ''}`, onclick: () => this.setFilter('review', null) }, [
        el('div', { class: 'dash-kpi-label', text: 'Due for Review' }),
        el('div', { class: 'dash-kpi-val', text: String(dueNotes.length) })
      ]),
      el('div', { class: 'dash-kpi ok' }, [
        el('div', { class: 'dash-kpi-label', text: 'Mastered' }),
        el('div', { class: 'dash-kpi-val', text: `${masteredCount} (${masteryPct}%)` })
      ]),
      el('div', { class: 'dash-kpi' }, [
        el('div', { class: 'dash-kpi-label', text: 'Bookmarked Pages' }),
        bookmarkKpiVal
      ])
    ]);

    // Continue Studying
    const recentSection = el('section', { class: 'dash-section' }, [
      el('div', { class: 'dash-section-head' }, [
        el('h2', { text: 'Continue Studying' }),
        el('button', { class: 'btn btn-ghost btn-sm', text: 'View All', onclick: () => this.setFilter('all', null) })
      ]),
      recentNotes.length
        ? el('div', { class: 'dash-recent-grid' }, recentNotes.map((n) => this.buildNoteCard(n)))
        : el('div', { class: 'dash-empty', text: 'No notebooks yet — click New Notebook to start!' })
    ]);

    // Due for Revision + Subjects 2-col row
    const dueList = el('div', { class: 'dash-list' });
    if (!dueNotes.length) {
      dueList.appendChild(el('div', { class: 'dash-empty', text: 'All caught up! No reviews due today.' }));
    } else {
      for (const n of dueNotes.slice(0, 6)) {
        const st = getStudyStatusMeta(n.studyStatus);
        dueList.appendChild(el('button', {
          class: 'dash-list-row',
          onclick: () => this.onOpenNote(n.id)
        }, [
          el('div', { class: 'dash-list-main' }, [
            el('strong', { text: n.title || 'Untitled Note' }),
            el('span', { text: `Due ${n.reviewDate}${st ? ` · ${st.label}` : ''}` })
          ]),
          el('span', { class: 'study-pill due', text: 'Review' })
        ]));
      }
    }

    const subjectFolders = store.folders.filter((f) => !!f.isSubject);
    const subjGrid = el('div', { class: 'dash-subjects-grid' });
    if (!subjectFolders.length) {
      subjGrid.appendChild(el('div', { class: 'dash-empty' }, [
        el('div', { style: { marginBottom: '8px' }, text: 'No folders are marked as subjects yet.' }),
        el('button', {
          class: 'btn btn-secondary btn-sm',
          text: 'Choose Subject Folders',
          onclick: () => this.openManageSubjectsModal()
        })
      ]));
    } else {
      for (const f of subjectFolders) {
        const ids = getFolderDescendantIds(store.folders, f.id);
        const fn = activeNotes.filter((n) => ids.has(n.folderId));
        const fm = fn.filter((n) => n.studyStatus === 'mastered').length;
        const pct = fn.length ? Math.round((fm / fn.length) * 100) : 0;
        const pathNames = getFolderPath(store.folders, f.id).slice(0, -1).map((p) => p.name).join(' › ');
        subjGrid.appendChild(el('button', {
          class: 'dash-subject-card',
          onclick: () => this.setFilter('folder', f.id)
        }, [
          el('div', { class: 'dash-subject-top' }, [
            el('span', { class: 'folder-dot', style: { background: f.color || '#3B6EF5', width: '10px', height: '10px' } }),
            el('strong', { text: f.name }),
            el('span', { class: 'dash-subject-cnt', text: `${fn.length} note${fn.length === 1 ? '' : 's'}` })
          ]),
          pathNames ? el('div', { class: 'dash-subject-sub', style: { marginTop: '-3px' }, text: pathNames }) : null,
          el('div', { class: 'dash-progress-track' }, [
            el('div', { class: 'dash-progress-fill', style: { width: `${pct}%`, background: f.color || 'var(--accent)' } })
          ]),
          el('div', { class: 'dash-subject-sub', text: `${fm} mastered · ${pct}%` })
        ]));
      }
    }

    const midRow = el('div', { class: 'dash-two-col' }, [
      el('section', { class: 'dash-section' }, [
        el('div', { class: 'dash-section-head' }, [
          el('h2', { text: 'Due for Revision' }),
          dueNotes.length ? el('button', { class: 'btn btn-ghost btn-sm', text: 'See All', onclick: () => this.setFilter('review', null) }) : null
        ]),
        dueList
      ]),
      el('section', { class: 'dash-section' }, [
        el('div', { class: 'dash-section-head' }, [
          el('h2', { text: 'Subjects Progress' }),
          el('div', { style: { display: 'flex', gap: '4px' } }, [
            el('button', {
              class: 'btn btn-ghost btn-sm',
              text: 'Manage',
              onclick: () => this.openManageSubjectsModal()
            }),
            el('button', {
              class: 'btn btn-ghost btn-sm',
              text: '+ Subject',
              onclick: () => openFolderModal({
                defaultIsSubject: true,
                onSave: async ({ name, color, parentId, isSubject }) => {
                  await putFolder({ id: uid('fld'), name, color, parentId: parentId || null, isSubject: !!isSubject, order: store.folders.length, createdAt: Date.now() });
                  syncManager.schedulePush();
                  await this.refresh();
                }
              })
            })
          ])
        ]),
        subjGrid
      ])
    ]);

    // Bookmarked Pages across ALL notebooks (lazy scan)
    const bmList = el('div', { class: 'dash-list' }, [
      el('div', { class: 'dash-empty', text: 'Scanning bookmarked pages...' })
    ]);
    const bmSection = el('section', { class: 'dash-section' }, [
      el('div', { class: 'dash-section-head' }, [el('h2', { text: 'Bookmarked Pages Across Notebooks' })]),
      bmList
    ]);

    // Exam Countdowns Strip
    const examList = [...(store.exams || [])].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    const daysUntil = (iso) => {
      if (!iso) return null;
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const target = new Date(`${iso}T00:00:00`);
      return Math.round((target - today) / 86400000);
    };
    const examStrip = el('section', { class: 'dash-section' }, [
      el('div', { class: 'dash-section-head' }, [
        el('h2', { text: 'Exam Countdowns' }),
        el('button', {
          class: 'btn btn-ghost btn-sm',
          text: '+ Add Exam',
          onclick: () => this.openAddExamModal()
        })
      ]),
      examList.length
        ? el('div', { class: 'dash-exams-row' }, examList.map((ex) => {
            const diff = daysUntil(ex.date);
            const badge = diff === null ? '' : diff < 0 ? 'Passed' : diff === 0 ? 'Today!' : diff === 1 ? '1 day left' : `${diff} days left`;
            return el('div', { class: `exam-chip ${diff !== null && diff <= 3 && diff >= 0 ? 'urgent' : ''}` }, [
              el('span', { class: 'folder-dot', style: { background: ex.color || '#3B6EF5' } }),
              el('div', { class: 'exam-chip-text' }, [
                el('strong', { text: ex.name }),
                el('span', { text: `${ex.date} · ${badge}` })
              ]),
              el('button', {
                class: 'icon-btn sm',
                style: { width: '20px', height: '20px' },
                title: 'Remove exam',
                onclick: async () => {
                  const next = (store.exams || []).filter((x) => x.id !== ex.id);
                  await store.updatePref('exams', next);
                  this.renderNotes();
                }
              }, icon('x', 12))
            ]);
          }))
        : el('div', { class: 'dash-empty', text: 'No upcoming exams added yet — add one to track your countdown!' })
    ]);

    this.contentEl.append(header, kpiRow, examStrip, recentSection, midRow, bmSection);

    // Async scan of bookmarked pages (safe if user navigates away mid-scan)
    (async () => {
      const found = [];
      for (const n of activeNotes) {
        if (!n.pageOrder?.length) continue;
        const pages = await getPagesForNote(n.id, n.pageOrder);
        pages.forEach((p, idx) => {
          if (p.bookmarked) found.push({ note: n, pageNum: idx + 1, label: p.bookmarkLabel || '' });
        });
      }
      if (store.activeFilter.type !== 'dashboard') return;
      bookmarkKpiVal.textContent = String(found.length);
      bmList.innerHTML = '';
      if (!found.length) {
        bmList.appendChild(el('div', { class: 'dash-empty', text: 'No bookmarked pages yet — star key formula pages inside any notebook!' }));
      } else {
        for (const item of found.slice(0, 10)) {
          bmList.appendChild(el('button', {
            class: 'dash-list-row',
            onclick: () => this.onOpenNote(item.note.id)
          }, [
            el('div', { class: 'dash-list-main' }, [
              el('strong', { text: `${item.note.title || 'Untitled Note'} — Page ${item.pageNum}` }),
              el('span', { text: item.label || 'Bookmarked page' })
            ]),
            el('span', { style: { color: '#F59E0B', display: 'inline-flex' } }, icon('starFill', 14))
          ]));
        }
      }
    })();
  }

  openManageSubjectsModal() {
    const items = getIndentedFolders(store.folders);
    const listEl = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } });
    if (!items.length) {
      listEl.appendChild(el('div', { class: 'dash-empty', text: 'Create a folder first, then mark your subjects here.' }));
    } else {
      for (const { folder: f, depth } of items) {
        const cb = el('input', {
          type: 'checkbox',
          checked: !!f.isSubject,
          onchange: async (e) => {
            f.isSubject = e.target.checked;
            await putFolder(f);
            syncManager.schedulePush();
            this.renderNotes();
          }
        });
        listEl.appendChild(el('label', {
          class: 'menu-item',
          style: { paddingLeft: `${10 + depth * 18}px`, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px' }
        }, [
          cb,
          el('span', { class: 'folder-dot', style: { background: f.color || '#3B6EF5' } }),
          el('span', { text: f.name })
        ]));
      }
    }
    const modal = openModal({
      title: 'Choose Subject Folders',
      size: 'narrow',
      body: [
        el('p', { style: { margin: '0', fontSize: '12.5px', color: 'var(--text-3)' }, text: 'Select only the folders (or sub-folders) you want tracked in Dashboard Subject Progress. Utility folders like Inbox or Journal stay hidden.' }),
        listEl
      ],
      footer: [el('button', { class: 'btn btn-primary', text: 'Done', onclick: () => modal.close() })]
    });
  }

  openAddExamModal() {
    const nameInp = el('input', { class: 'input', type: 'text', placeholder: 'e.g., Physics Midterm' });
    const dateInp = el('input', { class: 'input', type: 'date' });
    const colors = ['#3B6EF5', '#E11D48', '#10B981', '#D97706', '#7C3AED', '#0D9488'];
    let color = colors[0];
    const swatchRow = el('div', { class: 'swatch-grid' });
    const renderSw = () => {
      swatchRow.innerHTML = '';
      for (const c of colors) {
        swatchRow.appendChild(el('button', {
          class: `swatch ${color === c ? 'active' : ''}`,
          style: { background: c, borderColor: 'transparent' },
          onclick: () => { color = c; renderSw(); }
        }));
      }
    };
    renderSw();
    const modal = openModal({
      title: 'Add Exam Countdown',
      size: 'narrow',
      body: [
        el('label', { class: 'field' }, [el('span', { class: 'field-label', text: 'Exam Name' }), nameInp]),
        el('label', { class: 'field' }, [el('span', { class: 'field-label', text: 'Exam Date' }), dateInp]),
        el('div', { class: 'field' }, [el('span', { class: 'field-label', text: 'Color' }), swatchRow])
      ],
      footer: [
        el('button', { class: 'btn btn-secondary', text: 'Cancel', onclick: () => modal.close() }),
        el('button', {
          class: 'btn btn-primary',
          text: 'Add Exam',
          onclick: async () => {
            const name = nameInp.value.trim();
            const date = dateInp.value;
            if (!name || !date) { showToast('Enter exam name and date', 'error'); return; }
            const next = [...(store.exams || []), { id: uid('ex'), name, date, color }];
            await store.updatePref('exams', next);
            modal.close();
            this.renderNotes();
          }
        })
      ]
    });
    setTimeout(() => nameInp.focus(), 50);
  }

  renderNotes() {
    const filterKey = `${store.activeFilter.type}:${store.activeFilter.id || ''}:${store.searchQuery}`;
    const keepScroll = this._lastFilterKey === filterKey;
    const prevContentScroll = keepScroll ? (this.contentEl.scrollTop || 0) : 0;
    this._lastFilterKey = filterKey;
    this.contentEl.innerHTML = '';

    if (store.activeFilter.type === 'dashboard' && !store.searchQuery.trim()) {
      this.renderDashboard();
      return;
    }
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
          class: `btn btn-sm ${this.bulkMode ? 'btn-primary' : 'btn-secondary'}`,
          title: 'Select multiple notes to move, tag, update status, or delete',
          onclick: () => {
            this.bulkMode = !this.bulkMode;
            if (!this.bulkMode) this.selectedNoteIds.clear();
            this.renderNotes();
          }
        }, [icon('check', 15), this.bulkMode ? 'Done' : 'Select']),
        el('button', {
          class: 'btn btn-secondary btn-sm',
          title: 'Create a new folder to organize notes',
          onclick: () => openFolderModal({
            defaultParentId: store.activeFilter.type === 'folder' ? store.activeFilter.id : null,
            onSave: async ({ name, color, parentId, isSubject }) => {
              await putFolder({ id: uid('fld'), name, color, parentId: parentId || null, isSubject: !!isSubject, order: store.folders.length, createdAt: Date.now() });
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

    if (this.bulkMode) {
      this.contentEl.appendChild(this.buildBulkBar(notes));
    }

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

    // Always-visible contextual Folder Strip (with breadcrumb trail for nested folders!)
    if (store.activeFilter.type !== 'trash') {
      const activeNotes = store.notes.filter((n) => !n.trashed);
      const inFolder = store.activeFilter.type === 'folder' ? store.activeFilter.id : null;
      if (inFolder) {
        const path = getFolderPath(store.folders, inFolder);
        if (path.length) {
          const crumbs = el('nav', { class: 'folder-breadcrumbs', 'aria-label': 'Folder path' }, [
            el('button', { class: 'folder-crumb', text: 'All Notes', onclick: () => this.setFilter('all', null) }),
            ...path.flatMap((pf, i) => [
              el('span', { class: 'folder-crumb-sep', text: '›' }),
              el('button', {
                class: `folder-crumb ${i === path.length - 1 ? 'current' : ''}`,
                text: pf.name,
                onclick: () => this.setFilter('folder', pf.id)
              })
            ])
          ]);
          this.contentEl.appendChild(crumbs);
        }
      }

      const displayFolders = inFolder ? getFolderChildren(store.folders, inFolder) : getFolderChildren(store.folders, null);
      const strip = el('div', { class: 'lib-folder-strip' }, [
        !inFolder ? el('button', {
          class: `folder-pill ${store.activeFilter.type === 'all' ? 'active' : ''}`,
          onclick: () => this.setFilter('all', null)
        }, [icon('notes', 14), 'All', el('span', { class: 'folder-pill-cnt', text: String(activeNotes.length) })]) : null,
        ...displayFolders.map((f) => {
          const ids = getFolderDescendantIds(store.folders, f.id);
          const cnt = activeNotes.filter((n) => ids.has(n.folderId)).length;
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
            defaultParentId: inFolder,
            onSave: async ({ name, color, parentId, isSubject }) => {
              await putFolder({ id: uid('fld'), name, color, parentId: parentId || null, isSubject: !!isSubject, order: store.folders.length, createdAt: Date.now() });
              syncManager.schedulePush();
              await this.refresh();
              showToast(`Folder "${name}" created`, 'success');
            }
          })
        }, [icon('folderPlus', 14), inFolder ? 'Add Sub-folder' : 'Add Folder'])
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
    if (prevContentScroll > 0) {
      this.contentEl.scrollTop = prevContentScroll;
      requestAnimationFrame(() => { this.contentEl.scrollTop = prevContentScroll; });
    }
  }

  buildBulkBar(visibleNotes) {
    const selNotes = store.notes.filter((n) => this.selectedNoteIds.has(n.id));
    const count = selNotes.length;
    const allSelected = visibleNotes.length > 0 && visibleNotes.every((n) => this.selectedNoteIds.has(n.id));
    const inTrash = store.activeFilter.type === 'trash';

    const finishBulk = async (msg) => {
      syncManager.schedulePush();
      this.selectedNoteIds.clear();
      this.bulkMode = false;
      await this.refresh();
      if (msg) showToast(msg, 'success', 1600);
    };

    const actions = inTrash ? [
      el('button', {
        class: 'btn btn-secondary btn-sm',
        disabled: !count,
        onclick: async () => {
          for (const n of selNotes) { n.trashed = false; n.trashedAt = null; await putNote(n); }
          await finishBulk(`Restored ${count} note${count === 1 ? '' : 's'}`);
        }
      }, [icon('restore', 14), 'Restore']),
      el('button', {
        class: 'btn btn-danger btn-sm',
        disabled: !count,
        onclick: async () => {
          const ok = await confirmDialog({
            title: `Delete ${count} Note${count === 1 ? '' : 's'} Forever?`,
            message: 'This cannot be undone.',
            confirmLabel: 'Delete Forever',
            danger: true
          });
          if (!ok) return;
          for (const n of selNotes) await deleteNotePermanent(n.id);
          await finishBulk(`Deleted ${count} note${count === 1 ? '' : 's'}`);
        }
      }, [icon('trash', 14), 'Delete Forever'])
    ] : [
      el('button', {
        class: 'btn btn-secondary btn-sm',
        disabled: !count,
        onclick: () => {
          let m;
          const list = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } }, [
            el('button', {
              class: 'menu-item',
              onclick: async () => {
                m?.close();
                for (const n of selNotes) { n.folderId = null; n.updatedAt = Date.now(); await putNote(n); }
                await finishBulk(`Moved ${count} note${count === 1 ? '' : 's'} to All Notes`);
              }
            }, [icon('notes', 16), 'No Folder (All Notes)']),
            ...getIndentedFolders(store.folders).map(({ folder: f, depth }) => el('button', {
              class: 'menu-item',
              style: { paddingLeft: `${12 + depth * 16}px` },
              onclick: async () => {
                m?.close();
                for (const n of selNotes) { n.folderId = f.id; n.updatedAt = Date.now(); await putNote(n); }
                await finishBulk(`Moved ${count} note${count === 1 ? '' : 's'} to ${f.name}`);
              }
            }, [el('span', { class: 'folder-dot', style: { background: f.color } }), f.name]))
          ]);
          m = openModal({ title: `Move ${count} Note${count === 1 ? '' : 's'}`, size: 'narrow', body: list });
        }
      }, [icon('folder', 14), 'Move']),
      el('button', {
        class: 'btn btn-secondary btn-sm',
        disabled: !count,
        onclick: () => {
          const inp = el('input', { class: 'input', type: 'text', placeholder: 'e.g. midsem, imp' });
          const m = openModal({
            title: `Add Tag to ${count} Note${count === 1 ? '' : 's'}`,
            size: 'narrow',
            body: el('label', { class: 'field' }, [el('span', { class: 'field-label', text: 'Tag Name' }), inp]),
            footer: [
              el('button', { class: 'btn btn-secondary', text: 'Cancel', onclick: () => m.close() }),
              el('button', {
                class: 'btn btn-primary',
                text: 'Add Tag',
                onclick: async () => {
                  const tag = inp.value.trim().toLowerCase().replace(/^#+/, '').replace(/\s+/g, '-');
                  if (!tag) return;
                  m.close();
                  for (const n of selNotes) {
                    n.tags = n.tags || [];
                    if (!n.tags.includes(tag)) n.tags.push(tag);
                    n.updatedAt = Date.now();
                    await putNote(n);
                  }
                  await finishBulk(`Added #${tag} to ${count} note${count === 1 ? '' : 's'}`);
                }
              })
            ]
          });
          setTimeout(() => inp.focus(), 50);
        }
      }, [icon('tag', 14), 'Tag']),
      el('button', {
        class: 'btn btn-secondary btn-sm',
        disabled: !count,
        onclick: () => openStudyStatusModal({
          note: selNotes[0],
          onSave: async ({ studyStatus, reviewDate }) => {
            for (const n of selNotes) {
              n.studyStatus = studyStatus;
              n.reviewDate = reviewDate;
              n.updatedAt = Date.now();
              await putNote(n);
            }
            await finishBulk(`Updated status for ${count} note${count === 1 ? '' : 's'}`);
          }
        })
      }, [icon('history', 14), 'Status']),
      el('button', {
        class: 'btn btn-secondary btn-sm',
        disabled: !count,
        onclick: async () => {
          const pinTarget = selNotes.some((n) => !n.pinned);
          for (const n of selNotes) { n.pinned = pinTarget; n.updatedAt = Date.now(); await putNote(n); }
          await finishBulk(`${pinTarget ? 'Pinned' : 'Unpinned'} ${count} note${count === 1 ? '' : 's'}`);
        }
      }, [icon('pin', 14), selNotes.some((n) => !n.pinned) ? 'Pin' : 'Unpin']),
      el('button', {
        class: 'btn btn-danger btn-sm',
        disabled: !count,
        onclick: async () => {
          for (const n of selNotes) { n.trashed = true; n.trashedAt = Date.now(); await putNote(n); }
          await finishBulk(`Moved ${count} note${count === 1 ? '' : 's'} to Trash`);
        }
      }, [icon('trash', 14), 'Trash'])
    ];

    return el('div', { class: 'bulk-bar' }, [
      el('div', { class: 'bulk-bar-left' }, [
        el('strong', { text: `${count} selected` }),
        el('button', {
          class: 'btn btn-ghost btn-sm',
          text: allSelected ? 'Clear' : 'Select All',
          onclick: () => {
            if (allSelected) visibleNotes.forEach((n) => this.selectedNoteIds.delete(n.id));
            else visibleNotes.forEach((n) => this.selectedNoteIds.add(n.id));
            this.renderNotes();
          }
        })
      ]),
      el('div', { class: 'bulk-bar-actions' }, actions)
    ]);
  }

  toggleBulkNote(id) {
    if (this.selectedNoteIds.has(id)) this.selectedNoteIds.delete(id);
    else this.selectedNoteIds.add(id);
    this.renderNotes();
  }

  buildNoteCard(n) {
    const isSel = this.bulkMode && this.selectedNoteIds.has(n.id);
    const folder = store.folders.find((f) => f.id === n.folderId);
    const menuBtn = !this.bulkMode ? el('button', {
      class: 'note-card-menu-btn',
      title: 'Note actions',
      onclick: (e) => {
        e.stopPropagation();
        this.openNoteMenu(menuBtn, n);
      }
    }, icon('more', 16)) : null;

    const checkEl = this.bulkMode ? el('div', { class: `note-select-check ${isSel ? 'checked' : ''}` }, isSel ? icon('check', 13, 3) : null) : null;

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
      class: `note-card ${isSel ? 'bulk-selected' : ''}`,
      onclick: () => {
        if (this.bulkMode) this.toggleBulkNote(n.id);
        else if (n.trashed) this.openNoteMenu(menuBtn, n);
        else this.onOpenNote(n.id);
      }
    }, [
      el('div', { class: 'note-thumb' }, [
        thumbContent,
        checkEl,
        badges,
        menuBtn
      ]),
      el('div', { class: 'note-card-body' }, [
        el('div', { class: 'note-card-title', text: n.title || 'Untitled Note' }),
        el('div', { class: 'note-card-meta' }, [
          el('span', { text: `${n.mode === 'infinite' ? 'Infinite' : `${n.pageOrder?.length || 1} pg`} · ${formatRelativeDate(n.updatedAt)}` }),
          folder ? el('span', { class: 'folder-dot', style: { background: folder.color }, title: folder.name }) : null
        ]),
        (() => {
          const st = getStudyStatusMeta(n.studyStatus);
          const due = isNoteDueForReview(n);
          const hasTags = n.tags?.length > 0;
          if (!st && !due && !hasTags) return null;
          return el('div', { class: 'note-card-tags' }, [
            due ? el('span', { class: 'study-pill due', text: 'Due!' }) : null,
            st ? el('span', { class: `study-pill ${st.id}`, text: st.label }) : null,
            ...(n.tags || []).slice(0, 2).map((t) => el('span', { class: 'mini-tag', text: `#${t}` }))
          ]);
        })()
      ])
    ]);
  }

  buildNoteRow(n) {
    const isSel = this.bulkMode && this.selectedNoteIds.has(n.id);
    const folder = store.folders.find((f) => f.id === n.folderId);
    const menuBtn = !this.bulkMode ? el('button', {
      class: 'icon-btn sm',
      title: 'Note actions',
      onclick: (e) => {
        e.stopPropagation();
        this.openNoteMenu(menuBtn, n);
      }
    }, icon('more', 17)) : null;

    const checkEl = this.bulkMode ? el('div', { class: `note-select-check inline ${isSel ? 'checked' : ''}` }, isSel ? icon('check', 13, 3) : null) : null;

    return el('div', {
      class: `note-row ${isSel ? 'bulk-selected' : ''}`,
      onclick: () => {
        if (this.bulkMode) this.toggleBulkNote(n.id);
        else if (n.trashed) this.openNoteMenu(menuBtn, n);
        else this.onOpenNote(n.id);
      }
    }, [
      checkEl,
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
          ...(() => {
            const st = getStudyStatusMeta(n.studyStatus);
            const due = isNoteDueForReview(n);
            return [
              due ? el('span', { class: 'study-pill due', text: 'Due!' }) : null,
              st ? el('span', { class: `study-pill ${st.id}`, text: st.label }) : null
            ].filter(Boolean);
          })(),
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
            openStudyStatusModal({
              note: n,
              onSave: async ({ studyStatus, reviewDate }) => {
                n.studyStatus = studyStatus;
                n.reviewDate = reviewDate;
                n.updatedAt = Date.now();
                await putNote(n);
                syncManager.schedulePush();
                await this.refresh();
                showToast('Study status updated', 'success', 1300);
              }
            });
          }
        }, [icon('history', 16), 'Study Status & Review...']),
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
        onclick: async () => { n.folderId = null; await putNote(n); syncManager.schedulePush(); await this.refresh(); m?.close(); }
      }, [icon('notes', 16), 'No Folder (All Notes)']),
      ...getIndentedFolders(store.folders).map(({ folder: f, depth }) => el('button', {
        class: `menu-item ${n.folderId === f.id ? 'active' : ''}`,
        style: { paddingLeft: `${12 + depth * 16}px` },
        onclick: async () => { n.folderId = f.id; await putNote(n); syncManager.schedulePush(); await this.refresh(); m?.close(); }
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
