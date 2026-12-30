// Note Editor View — Stable vertical multi-page scrollable studio (Samsung Notes style)
import { el, uid, clamp, debounce, showToast, showBusy, deepClone } from '../utils.js';
import { icon } from '../icons.js';
import { store } from '../state.js';
import {
  getNote,
  getPagesForNote,
  putNote,
  putPage,
  deletePage,
  putAsset,
  createPageData,
  getPref,
  setPref
} from '../db.js';
import { PageCanvasController } from '../canvas/pageEngine.js';
import { generateThumbnailDataUrl, clearImageCache, renderPageToCanvas } from '../canvas/renderer.js';
import { FloatingToolbar } from './toolbar.js';
import { AudioDrawer } from './audio.js';
import { StudyTimerWidget } from './studyTimer.js';
import { RulerOverlay } from './ruler.js';
import { createColorWheel } from './colorWheel.js';
import { importDocumentsToPages, openImportDocumentModal } from '../import/docImporter.js';
import { openHandwritingToTextModal } from '../ocr/handwriting.js';
import { openCoverDesignerModal } from './covers.js';
import { syncManager } from '../sync/syncManager.js';
import { LINE_ONLY_SHAPES } from '../canvas/shapes.js';
import {
  openModal,
  openPopover,
  closePopover,
  openTemplateModal,
  openExportModal,
  openShortcutsModal,
  openShapeLabelModal,
  openLinkModal,
  openSnapshotsModal,
  openStudyStatusModal,
  confirmDialog
} from './modals.js';

const MAX_HISTORY = 60;

export class EditorView {
  constructor(mountEl, { onBack }) {
    this.mountEl = mountEl;
    this.onBack = onBack;

    this.note = null;
    this.pages = [];
    this.controllers = []; // PageCanvasController[] in vertical order
    this.activeIndex = 0;
    this.zoom = 1;
    this.pageThumbs = new Map();
    this.drawerOpen = window.innerWidth > 900;
    this.readMode = false;
    this.isFullscreen = false;
    this._drawerBeforeFs = null;
    this.selectMode = false;
    this.selectedPageIds = new Set();

    this.history = []; // [{ pageId, strokes, shapes, items }]
    this.redoStack = [];
    this.activeSelectionCtrl = null;
    this.activeShapeCtrl = null;
    this.activeShape = null;

    this.toolbar = null;
    this.audioDrawer = null;
    this.pendingDirtyPages = new Set();

    this.debouncedSave = debounce(() => this.persistDirtyPages(), 850);
    this.debouncedThumb = debounce(() => {
      const run = () => this.refreshThumbForPage(this.activeIndex);
      if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 2500 });
      else run();
    }, 2200);
  }

  get currentPage() {
    return this.pages[this.activeIndex] || null;
  }

  get currentCtrl() {
    return this.controllers[this.activeIndex] || null;
  }

  async open(noteId) {
    this.destroy();
    const note = await getNote(noteId);
    if (!note) {
      showToast('Note not found', 'error');
      this.onBack();
      return;
    }
    this.note = note;
    this.pages = await getPagesForNote(noteId, note.pageOrder);
    if (!this.pages.length) {
      const p = createPageData(noteId, {
        template: note.defaultTemplate || 'lined',
        paperColor: note.defaultPaperColor || '#FFFFFF'
      });
      this.pages = [p];
      note.pageOrder = [p.id];
      await putPage(p);
      await putNote(note);
    }

    this.activeIndex = 0;
    this.readMode = false;
    this.isFullscreen = false;
    this._drawerBeforeFs = null;
    this.history = [];
    this.redoStack = [];
    this.pageThumbs.clear();
    this.pendingDirtyPages.clear();

    this.renderShell();
    this.computeInitialZoom();
    await this.rebuildPages();
    this.initChrome();
    await this.audioDrawer.load();
    this.updateAudioBadge();
    this.generateAllThumbs();
    this.bindGlobalEvents();
  }

  destroy() {
    this.debouncedSave.cancel();
    this.debouncedThumb.cancel();
    this.unbindGlobalEvents();
    for (const c of this.controllers) c.destroy();
    this.controllers = [];
    this.toolbar?.destroy();
    this.audioDrawer?.destroy();
    this.studyTimer?.destroy();
    this.ruler?.destroy();
    clearImageCache();
    this.toolbar = null;
    this.audioDrawer = null;
    this.studyTimer = null;
    this.ruler = null;
    this.splitNoteId = null;
    this.activeSelectionCtrl = null;
    this.activeShapeCtrl = null;
    this.activeShape = null;
    this.readMode = false;
    this.isFullscreen = false;
    this._drawerBeforeFs = null;
    this.mountEl?.classList.remove('read-mode', 'is-fullscreen');
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    }
  }

  async closeAndReturn() {
    if (this._isClosing) return;
    this._isClosing = true;
    try {
      if (this.note) {
        await this.persistDirtyPages();
        await this.refreshThumbForPage(0, true);
      }
      this.destroy();
      this.onBack();
    } finally {
      this._isClosing = false;
    }
  }

  setDrawerOpen(open) {
    this.drawerOpen = Boolean(open);
    this.pageDrawerEl?.classList.toggle('collapsed', !this.drawerOpen);
    this.drawerToggleBtn?.classList.toggle('active', this.drawerOpen);
  }

  async setFullscreen(enabled) {
    const on = Boolean(enabled);
    if (this.isFullscreen === on) return;
    this.isFullscreen = on;

    if (on) {
      closePopover();
      this._drawerBeforeFs = this.drawerOpen;
      this.setDrawerOpen(false);
      this.mountEl.classList.add('is-fullscreen');
      try {
        if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
          await document.documentElement.requestFullscreen();
        }
      } catch {
        // Best-effort OS fullscreen — in-app Focus Full Screen stays active either way
      }
    } else {
      this.mountEl.classList.remove('is-fullscreen');
      if (this._drawerBeforeFs !== null) {
        this.setDrawerOpen(this._drawerBeforeFs);
        this._drawerBeforeFs = null;
      }
      try {
        if (document.fullscreenElement && document.exitFullscreen) {
          await document.exitFullscreen();
        }
      } catch {
        // Ignore OS fullscreen exit errors
      }
    }

    if (this.fullscreenBtn) {
      this.fullscreenBtn.innerHTML = '';
      this.fullscreenBtn.append(icon(on ? 'minimize' : 'maximize', 17));
      this.fullscreenBtn.classList.toggle('active', on);
      this.fullscreenBtn.title = on ? 'Exit Full Screen (F)' : 'Full Screen (F)';
    }

    if (this.scrollerEl) {
      const widest = Math.max(...this.pages.map((p) => p.width * this.zoom), 0);
      this.scrollerEl.classList.toggle('zoomed-x', widest > this.scrollerEl.clientWidth - 24);
    }
  }

  async setReadMode(enabled) {
    const on = Boolean(enabled);
    if (this.readMode === on) return;
    this.readMode = on;

    if (on) {
      closePopover();
      this.lassoBar?.classList.add('hidden');
      this.shapeBar?.classList.add('hidden');
      if (this.selectMode) this.togglePageSelectMode(false);
      if (this.ruler?.visible) {
        this.ruler.toggle();
        this.rulerTopBtn?.classList.remove('active');
      }
      for (const c of this.controllers) {
        c.clearSelection();
        c.clearShapeSelection();
        c.mediaLayer.clearSelection();
      }
      await this.persistDirtyPages();
    }

    this.mountEl.classList.toggle('read-mode', on);
    if (this.titleInput) this.titleInput.readOnly = on;

    if (this.readModeBtn) {
      this.readModeBtn.classList.toggle('active', on);
      this.readModeBtn.innerHTML = '';
      this.readModeBtn.append(
        icon(on ? 'edit' : 'bookOpen', 15),
        this.readModeLabel = el('span', { class: 'read-mode-label', text: on ? 'Reading' : 'Read' })
      );
      this.readModeBtn.title = on
        ? 'Exit Read Mode and resume editing (V)'
        : 'Read Mode — lock editing for distraction-free scrolling & study (V)';
    }
    if (this.fsReadBtn) {
      this.fsReadBtn.innerHTML = '';
      this.fsReadBtn.append(
        icon(on ? 'edit' : 'bookOpen', 14),
        el('span', { text: on ? 'Edit' : 'Read' })
      );
    }

    for (const c of this.controllers) {
      c.readMode = on;
      c.syncTouchAction();
      c.mediaLayerEl.querySelectorAll('.text-editable, [contenteditable]').forEach((node) => {
        node.setAttribute('contenteditable', on ? 'false' : 'true');
      });
    }

    if (this.scrollerEl) {
      const widest = Math.max(...this.pages.map((p) => p.width * this.zoom), 0);
      this.scrollerEl.classList.toggle('zoomed-x', widest > this.scrollerEl.clientWidth - 24);
    }

    this.renderPageDrawer();

    showToast(
      on ? 'Read Mode ON — editing locked (tap tape & links anytime)' : 'Edit Mode ON',
      'info',
      1700
    );
  }

  computeInitialZoom() {
    const sw = this.scrollerEl?.clientWidth || window.innerWidth - (this.drawerOpen ? 180 : 0);
    const pad = 56;
    const baseW = this.pages[0]?.width || 900;
    this.zoom = clamp((sw - pad) / baseW, 0.45, 1.05);
  }

  applyZoom(nextZoom, anchorClientX = null, anchorClientY = null) {
    const prevZoom = this.zoom;
    const targetZoom = clamp(nextZoom, 0.35, 3.0);
    if (Math.abs(targetZoom - prevZoom) < 0.001) return;

    const sc = this.scrollerEl;
    const rect = sc.getBoundingClientRect();
    const ax = anchorClientX ?? (rect.left + rect.width / 2);
    const ay = anchorClientY ?? (rect.top + rect.height / 2);
    const relX = ax - rect.left;
    const relY = ay - rect.top;
    // Content coordinate under the anchor BEFORE zoom
    const contentX = (sc.scrollLeft + relX) / prevZoom;
    const contentY = (sc.scrollTop + relY) / prevZoom;

    this.zoom = targetZoom;
    for (const c of this.controllers) c.applyZoom(this.zoom);
    this.zoomPill.textContent = `${Math.round(this.zoom * 100)}%`;

    // Restore scroll position so the anchored spot stays right under your fingers/cursor!
    sc.scrollLeft = Math.max(0, contentX * this.zoom - relX);
    sc.scrollTop = Math.max(0, contentY * this.zoom - relY);

    if (this.activeSelectionCtrl?.selection) {
      this.activeSelectionCtrl.emitSelection();
    }
    if (this.activeShapeCtrl?.selectedShapeId) {
      this.activeShapeCtrl.emitShapeSelection();
    }

    clearTimeout(this._sharpTimer);
    this._sharpTimer = setTimeout(() => {
      for (const c of this.controllers) c.refreshSharp();
    }, 240);
  }

  fitToWidth() {
    const sw = this.scrollerEl.clientWidth || 800;
    const baseW = this.currentPage?.width || 900;
    this.zoom = clamp((sw - 64) / baseW, 0.4, 1.35);
    for (const c of this.controllers) c.applyZoom(this.zoom);
    this.zoomPill.textContent = `${Math.round(this.zoom * 100)}%`;
    this.scrollerEl.scrollLeft = 0;
    clearTimeout(this._sharpTimer);
    this._sharpTimer = setTimeout(() => {
      for (const c of this.controllers) c.refreshSharp();
    }, 200);
  }

  renderShell() {
    this.mountEl.innerHTML = '';

    this.saveDot = el('span', { class: 'save-dot', title: 'Saved offline' });
    this.titleInput = el('input', {
      class: 'editor-title-input',
      type: 'text',
      value: this.note.title || 'Untitled Note',
      placeholder: 'Note title',
      onchange: async () => {
        this.note.title = this.titleInput.value.trim() || 'Untitled Note';
        this.titleInput.value = this.note.title;
        await this.persistNoteMeta();
        syncManager.schedulePush();
      }
    });

    this.undoBtn = el('button', { class: 'icon-btn sm', title: 'Undo (Ctrl+Z)', disabled: true, onclick: () => this.undo() }, icon('undo', 18));
    this.redoBtn = el('button', { class: 'icon-btn sm', title: 'Redo (Ctrl+Y)', disabled: true, onclick: () => this.redo() }, icon('redo', 18));

    this.readModeBtn = el('button', {
      class: `read-mode-pill ${this.readMode ? 'active' : ''}`,
      title: 'Read Mode — lock editing for distraction-free scrolling & study (V)',
      onclick: () => this.setReadMode(!this.readMode)
    }, [
      icon(this.readMode ? 'edit' : 'bookOpen', 15),
      this.readModeLabel = el('span', { class: 'read-mode-label', text: this.readMode ? 'Reading' : 'Read' })
    ]);

    this.palmBtn = el('button', {
      class: `palm-pill ${store.palmRejection ? 'active' : ''}`,
      title: 'Palm rejection: when ON, stylus writes and finger strictly scrolls',
      onclick: async () => {
        await store.updatePref('palmRejection', !store.palmRejection);
        this.palmBtn.classList.toggle('active', store.palmRejection);
        this.palmLabel.textContent = store.palmRejection ? 'Stylus Only' : 'Touch Draw';
        for (const c of this.controllers) c.syncTouchAction();
        showToast(store.palmRejection ? 'Palm rejection ON — finger scrolls cleanly' : 'Touch draw ON — finger & stylus draw', 'info', 1800);
      }
    }, [
      icon('stylus', 15),
      this.palmLabel = el('span', { class: 'palm-label', text: store.palmRejection ? 'Stylus Only' : 'Touch Draw' })
    ]);

    this.zoomPill = el('button', {
      class: 'zoom-pill',
      title: 'Fit page width',
      text: `${Math.round(this.zoom * 100)}%`,
      onclick: () => this.fitToWidth()
    });

    this.zoomGroup = el('div', { class: 'zoom-group', title: 'Zoom controls' }, [
      el('button', {
        class: 'zoom-step-btn',
        title: 'Zoom out',
        text: '−',
        onclick: () => this.applyZoom(this.zoom / 1.18)
      }),
      this.zoomPill,
      el('button', {
        class: 'zoom-step-btn',
        title: 'Zoom in',
        text: '+',
        onclick: () => this.applyZoom(this.zoom * 1.18)
      })
    ]);

    this.audioToggleBtn = el('button', {
      class: 'icon-btn sm',
      title: 'Audio memos (syncs with ink while recording!)',
      onclick: () => this.audioDrawer?.toggle()
    }, icon('mic', 18));

    this.rulerTopBtn = el('button', {
      class: 'icon-btn sm editor-edit-only',
      title: 'Toggle Ruler / Protractor (G)',
      onclick: () => this.toggleRuler()
    }, icon('ruler', 18));

    this.studyBtn = el('button', {
      class: `icon-btn sm ${store.studyMode ? 'active' : ''}`,
      title: 'Study Mode — tap reveal-tape strips anytime to peek at answers',
      onclick: async () => {
        await store.updatePref('studyMode', !store.studyMode);
        this.studyBtn.classList.toggle('active', store.studyMode);
        showToast(store.studyMode ? 'Study Mode ON — tap tape strips to reveal/hide' : 'Study Mode OFF', 'info', 1600);
      }
    }, icon('tape', 18));

    this.timerTopBtn = el('button', {
      class: 'icon-btn sm',
      title: 'Pomodoro / Focus Study Timer',
      onclick: () => {
        const on = this.studyTimer?.toggle();
        this.timerTopBtn.classList.toggle('active', !!on);
      }
    }, icon('history', 18));

    this.splitBtn = el('button', {
      class: 'icon-btn sm',
      title: 'Split View — view another notebook or PDF side-by-side',
      onclick: () => this.toggleSplitView()
    }, icon('split', 18));

    const exportBtn = el('button', {
      class: 'icon-btn sm',
      title: 'Export note (PDF / PNG / JPEG / Backup)',
      onclick: async () => {
        await this.persistDirtyPages();
        openExportModal({ note: this.note, pages: this.pages, currentIndex: this.activeIndex });
      }
    }, icon('export', 18));

    this.fullscreenBtn = el('button', {
      class: 'icon-btn sm',
      title: 'Full Screen (F)',
      onclick: () => this.setFullscreen(!this.isFullscreen)
    }, icon('maximize', 17));

    const moreBtn = el('button', {
      class: 'icon-btn sm',
      title: 'More options & export',
      onclick: () => this.openMoreMenu(moreBtn)
    }, icon('more', 19));

    const topbar = el('header', { class: 'editor-topbar' }, [
      el('button', { class: 'icon-btn sm', title: 'Back to library', onclick: () => this.closeAndReturn() }, icon('back', 20)),
      this.drawerToggleBtn = el('button', {
        class: `icon-btn sm ${this.drawerOpen ? 'active' : ''}`,
        title: 'Toggle pages sidebar',
        onclick: () => this.setDrawerOpen(!this.drawerOpen)
      }, icon('pages', 18)),
      el('div', { class: 'editor-title-wrap' }, [this.titleInput, this.saveDot]),
      el('div', { class: 'editor-topbar-spacer' }),
      el('div', { class: 'editor-topbar-center' }, [this.undoBtn, this.redoBtn]),
      el('div', { class: 'editor-topbar-right' }, [
        this.readModeBtn,
        this.fullscreenBtn,
        this.palmBtn,
        this.zoomGroup,
        this.rulerTopBtn,
        this.studyBtn,
        this.timerTopBtn,
        this.splitBtn,
        this.audioToggleBtn,
        exportBtn,
        moreBtn
      ])
    ]);

    // Left Page Drawer
    this.pageListEl = el('div', { class: 'page-drawer-list' });
    this.pageDrawerHeaderEl = el('div', { class: 'page-drawer-header' });
    this.pageDrawerFooterEl = el('div', { class: 'page-drawer-footer' });
    this.pageDrawerEl = el('aside', { class: `page-drawer ${this.drawerOpen ? '' : 'collapsed'}` }, [
      this.pageDrawerHeaderEl,
      this.pageListEl,
      this.pageDrawerFooterEl
    ]);

    // Stable vertical document scroller (next page sits directly below previous page!)
    this.docColumnEl = el('div', { class: 'doc-column' });
    this.addPageBottomBtn = el('button', {
      class: 'doc-add-page-btn',
      onclick: () => this.addPageAfterIndex(this.pages.length - 1)
    }, [icon('pageAdd', 18), 'Add Next Page']);
    this.scrollerEl = el('div', { class: 'doc-scroller' }, [this.docColumnEl, this.addPageBottomBtn]);
    this.stageEl = el('div', { class: 'canvas-stage' }, this.scrollerEl);

    // Floating Full-Screen controls (only visible while in Full Screen mode)
    this.fsReadBtn = el('button', {
      class: 'fs-pill-btn',
      title: 'Toggle Read Mode (V)',
      onclick: () => this.setReadMode(!this.readMode)
    }, [icon(this.readMode ? 'edit' : 'bookOpen', 14), el('span', { text: this.readMode ? 'Edit' : 'Read' })]);
    this.fsExitBtn = el('button', {
      class: 'fs-pill-btn primary',
      title: 'Exit Full Screen (F / Esc)',
      onclick: () => this.setFullscreen(false)
    }, [icon('minimize', 14), el('span', { text: 'Exit Full Screen' })]);
    this.fsControlsEl = el('div', { class: 'fs-controls' }, [this.fsReadBtn, this.fsExitBtn]);
    this.stageEl.appendChild(this.fsControlsEl);

    // Floating Lasso Selection Bar (includes "Edit Shape" when shapes are inside the lasso!)
    this.lassoEditShapeBtn = el('button', {
      class: 'hidden',
      title: 'Edit shape (8 resize handles, rotate, fill, border, layer)',
      onclick: () => {
        const ctrl = this.activeSelectionCtrl;
        if (!ctrl?.selection?.shapeIds?.size) return;
        const firstShapeId = [...ctrl.selection.shapeIds][0];
        ctrl.clearSelection();
        store.tool.activeTool = 'shape';
        store.saveTool();
        this.toolbar?.render();
        ctrl.syncTouchAction();
        ctrl.selectShape(firstShapeId);
      }
    }, [icon('edit', 14), 'Edit Shape']);

    // Note: Do NOT switch activeTool to 'text' — keep user's tool as-is so tapping outside never creates stray text boxes!
    this.lassoEditTableBtn = el('button', {
      class: 'hidden',
      title: 'Edit table (move, resize width/height, edit cells, add/remove rows & cols)',
      onclick: () => {
        const ctrl = this.activeSelectionCtrl;
        if (!ctrl?.selection?.itemIds?.size) return;
        const tbl = ctrl.page.items.find((it) => ctrl.selection.itemIds.has(it.id) && it.type === 'table');
        if (!tbl) return;
        ctrl.clearSelection();
        ctrl.syncTouchAction();
        ctrl.mediaLayer.selectItem(tbl.id);
        showToast('Table selected — drag Move, resize edges, or tap outside to finish', 'info', 2200);
      }
    }, [icon('table', 14), 'Edit Table']);

    this.lassoAudioBtn = el('button', {
      class: 'hidden',
      title: 'Play voice memo from the moment this ink was written',
      onclick: () => {
        const link = this.activeSelectionCtrl?.getSelectionAudioLink();
        if (link) this.audioDrawer?.seekAndPlay(link.audioId, link.offsetMs);
      }
    }, [icon('play', 12), 'Audio']);

    this.lassoGroupBtn = el('button', {
      title: 'Group / Ungroup selected objects',
      onclick: () => {
        const ctrl = this.activeSelectionCtrl;
        if (!ctrl) return;
        if (ctrl.selectionHasGroup()) ctrl.ungroupSelection();
        else ctrl.groupSelection();
        this.lassoGroupBtn.lastChild.textContent = ctrl.selectionHasGroup() ? 'Ungroup' : 'Group';
      }
    }, [icon('group', 13), 'Group']);

    const alignBtn = el('button', {
      title: 'Align & distribute selected shapes/items',
      onclick: (e) => {
        const ctrl = this.activeSelectionCtrl;
        if (!ctrl) return;
        const row1 = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '5px' } }, [
          el('button', { class: 'chip', style: { justifyContent: 'center' }, text: 'Left', onclick: () => { ctrl.alignSelection('left'); closePopover(); } }),
          el('button', { class: 'chip', style: { justifyContent: 'center' }, text: 'Center', onclick: () => { ctrl.alignSelection('center'); closePopover(); } }),
          el('button', { class: 'chip', style: { justifyContent: 'center' }, text: 'Right', onclick: () => { ctrl.alignSelection('right'); closePopover(); } })
        ]);
        const row2 = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '5px' } }, [
          el('button', { class: 'chip', style: { justifyContent: 'center' }, text: 'Top', onclick: () => { ctrl.alignSelection('top'); closePopover(); } }),
          el('button', { class: 'chip', style: { justifyContent: 'center' }, text: 'Middle', onclick: () => { ctrl.alignSelection('middle'); closePopover(); } }),
          el('button', { class: 'chip', style: { justifyContent: 'center' }, text: 'Bottom', onclick: () => { ctrl.alignSelection('bottom'); closePopover(); } })
        ]);
        const row3 = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '5px' } }, [
          el('button', { class: 'chip', style: { justifyContent: 'center' }, text: 'Distribute H', onclick: () => { ctrl.distributeSelection('h'); closePopover(); } }),
          el('button', { class: 'chip', style: { justifyContent: 'center' }, text: 'Distribute V', onclick: () => { ctrl.distributeSelection('v'); closePopover(); } })
        ]);
        openPopover(e.currentTarget, el('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px', width: '220px' } }, [
          el('span', { class: 'field-label', text: 'Align & Distribute' }),
          row1, row2, row3
        ]), { placement: 'top', align: 'center' });
      }
    }, [icon('alignLeft', 13), 'Align']);

    this.lassoBar = el('div', { class: 'lasso-bar hidden' }, [
      this.lassoEditShapeBtn,
      this.lassoEditTableBtn,
      this.lassoAudioBtn,
      alignBtn,
      this.lassoGroupBtn,
      el('button', {
        title: 'Convert selected handwriting to text',
        onclick: () => this.convertHandwriting(true)
      }, [icon('sparkles', 14), 'To Text']),
      el('button', { onclick: () => this.activeSelectionCtrl?.duplicateSelection() }, [icon('copy', 14), 'Dup']),
      el('button', {
        onclick: (e) => {
          const ctrl = this.activeSelectionCtrl;
          if (!ctrl) return;
          const wheel = createColorWheel({
            value: '#3B6EF5',
            size: 136,
            onChange: (hex) => ctrl.recolorSelection(hex)
          });
          openPopover(e.currentTarget, el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', width: '200px' } }, [
            el('div', { class: 'swatch-grid' }, ['#111827', '#3B6EF5', '#DC2626', '#16A34A', '#7C3AED', '#D97706'].map((c) => el('button', {
              class: 'swatch', style: { background: c },
              onclick: () => { ctrl.recolorSelection(c); closePopover(); }
            }))),
            wheel
          ]), { placement: 'top', align: 'center' });
        }
      }, 'Color'),
      el('button', { class: 'danger', onclick: () => this.activeSelectionCtrl?.deleteSelection() }, [icon('trash', 14)])
    ]);
    this.stageEl.appendChild(this.lassoBar);

    // Floating Shape Inspector Bar (shown when a shape is selected via Shape tool)
    this.shapeBar = el('div', { class: 'shape-bar hidden' });
    this.stageEl.appendChild(this.shapeBar);

    // Floating Page Indicator Pill
    this.pageNavLabel = el('span', { text: '1 / 1' });
    const pageNav = el('div', { class: 'page-nav-pill' }, [
      el('button', { class: 'icon-btn sm', style: { width: '26px', height: '26px' }, title: 'Previous page', onclick: () => this.scrollToPage(this.activeIndex - 1) }, icon('arrowUp', 15)),
      this.pageNavLabel,
      el('button', { class: 'icon-btn sm', style: { width: '26px', height: '26px' }, title: 'Next page', onclick: () => this.scrollToPage(this.activeIndex + 1) }, icon('arrowDown', 15))
    ]);
    this.stageEl.appendChild(pageNav);

    this.splitPaneEl = el('aside', { class: 'split-pane hidden' });
    const body = el('div', { class: 'editor-body' }, [this.pageDrawerEl, this.stageEl, this.splitPaneEl]);
    this.mountEl.append(topbar, body);
  }

  toggleRuler() {
    if (this.readMode || !this.ruler) return;
    const on = this.ruler.toggle();
    this.rulerTopBtn?.classList.toggle('active', on);
    this.toolbar?.render();
    showToast(on ? 'Ruler ON — draw along either edge to snap straight (wheel/knob rotates)' : 'Ruler hidden', 'info', 1800);
  }

  async toggleSplitView(forceNoteId = null) {
    if (!forceNoteId && !this.splitPaneEl.classList.contains('hidden')) {
      this.splitPaneEl.classList.add('hidden');
      this.splitPaneEl.innerHTML = '';
      this.splitBtn?.classList.remove('active');
      this.splitNoteId = null;
      return;
    }
    const others = (store.notes || []).filter((n) => !n.trashed && n.id !== this.note?.id);
    if (!others.length) {
      showToast('Create another note first to use Split View', 'info');
      return;
    }
    const targetId = forceNoteId || this.splitNoteId || others[0].id;
    this.splitNoteId = targetId;
    this.splitBtn?.classList.add('active');
    this.splitPaneEl.classList.remove('hidden');
    this.splitPaneEl.innerHTML = '';

    const sel = el('select', {
      class: 'select-pill',
      style: { flex: '1', minWidth: '0', height: '30px' },
      onchange: (e) => this.toggleSplitView(e.target.value)
    }, others.map((n) => el('option', { value: n.id, text: n.title || 'Untitled Note', selected: n.id === targetId })));

    const header = el('div', { class: 'split-pane-header' }, [
      icon('split', 15),
      sel,
      el('button', { class: 'icon-btn sm', title: 'Close split view', onclick: () => this.toggleSplitView() }, icon('x', 16))
    ]);

    const scroller = el('div', { class: 'split-pane-scroll' }, [
      el('div', { style: { padding: '20px', textAlign: 'center', color: 'var(--text-3)', fontSize: '12.5px' }, text: 'Loading reference note...' })
    ]);
    this.splitPaneEl.append(header, scroller);

    const refNote = await getNote(targetId);
    const refPages = refNote ? await getPagesForNote(targetId, refNote.pageOrder) : [];
    scroller.innerHTML = '';
    for (let i = 0; i < refPages.length; i++) {
      const c = await renderPageToCanvas(refPages[i], 0.9, { includeBg: true });
      c.className = 'split-page-canvas';
      scroller.appendChild(el('div', { class: 'split-page-wrap' }, [
        el('span', { class: 'split-page-num', text: `Page ${i + 1}` }),
        c
      ]));
    }
  }

  async saveAutoSnapshot(reason = 'Before edit') {
    if (!this.note) return;
    try {
      const key = `snaps_${this.note.id}`;
      const existing = (await getPref(key, [])) || [];
      existing.push({ id: uid('snap'), reason, savedAt: Date.now(), pages: deepClone(this.pages) });
      while (existing.length > 5) existing.shift();
      await setPref(key, existing);
    } catch {
      // Ignore quota issues silently
    }
  }

  async openVersionHistory() {
    if (!this.note) return;
    const key = `snaps_${this.note.id}`;
    const snaps = (await getPref(key, [])) || [];
    openSnapshotsModal({
      snapshots: snaps,
      onRestore: async (sn) => {
        const ok = await confirmDialog({
          title: 'Restore Snapshot?',
          message: `Replace current notebook pages with "${sn.reason}" from ${new Date(sn.savedAt).toLocaleString()}?`,
          confirmLabel: 'Restore'
        });
        if (!ok) return;
        await this.saveAutoSnapshot('Before restore');
        await this.applyPageOpState(sn.pages || []);
        showToast('Snapshot restored', 'success');
      }
    });
  }

  openInsertLinkDialog() {
    openLinkModal({
      notes: store.notes || [],
      pages: this.pages,
      currentNoteId: this.note?.id,
      onSave: ({ label, targetType, targetId, pageIndex }) => {
        this.currentCtrl?.mediaLayer.addLinkItem({ label, targetType, targetId, pageIndex });
        this.currentCtrl?.syncTouchAction();
        showToast('Link inserted — tap pill to jump', 'success', 1600);
      }
    });
  }

  initChrome() {
    this.ruler = new RulerOverlay(this.stageEl, {
      onClose: () => {
        this.rulerTopBtn?.classList.remove('active');
        this.toolbar?.render();
      }
    });

    this.studyTimer = new StudyTimerWidget(this.stageEl, {
      onClose: () => this.timerTopBtn?.classList.remove('active')
    });

    this.toolbar = new FloatingToolbar(this.stageEl, {
      onInsertImage: () => this.promptInsertImage(),
      onInsertSticker: (svg, w, h) => {
        this.currentCtrl?.mediaLayer.addStickerItem(svg, w, h);
        this.currentCtrl?.syncTouchAction();
      },
      onInsertTable: (rows, cols) => {
        // Keep active tool as Pen (or whatever user chose) — NEVER force Text Box tool!
        // Table stays selected in editing overlay until you tap outside or start drawing.
        this.currentCtrl?.clearSelection();
        this.currentCtrl?.clearShapeSelection();
        this.currentCtrl?.mediaLayer.addTableItem(rows, cols);
        this.currentCtrl?.syncTouchAction();
        showToast('Table inserted — drag Move / resize edges, or tap outside to write on it', 'info', 2500);
      },
      onInsertLink: () => this.openInsertLinkDialog(),
      onToggleAudio: () => this.audioDrawer?.toggle(),
      onToggleRuler: () => this.toggleRuler(),
      isRulerActive: () => !!this.ruler?.visible,
      onTapeBulkAction: (act) => {
        const ctrl = this.currentCtrl;
        if (!ctrl?.page?.tapes?.length) { showToast('No study tape on this page', 'info', 1400); return; }
        this.pushSnapshot(ctrl.page);
        if (act === 'reveal') ctrl.page.tapes.forEach((tp) => { tp.revealed = true; });
        else if (act === 'hide') ctrl.page.tapes.forEach((tp) => { tp.revealed = false; });
        else if (act === 'clear') ctrl.page.tapes = [];
        ctrl.redrawInk();
        this.markDirty(ctrl.page);
      },
      onToolChange: () => {
        for (const c of this.controllers) {
          c.clearSelection();
          c.clearShapeSelection();
          c.mediaLayer.clearSelection();
          c.syncTouchAction();
        }
      },
      onPositionChange: () => {
        // Re-check horizontal fit after rail padding changes
        const widest = Math.max(...this.pages.map((p) => p.width * this.zoom), 0);
        this.scrollerEl.classList.toggle('zoomed-x', widest > this.scrollerEl.clientWidth - 24);
      }
    });

    this.audioDrawer = new AudioDrawer(this.stageEl, {
      getNoteId: () => this.note?.id,
      onCountChange: async (cnt) => {
        if (!this.note) return;
        if (this.note.audioCount !== cnt) {
          this.note.audioCount = cnt;
          await putNote(this.note);
          syncManager.schedulePush();
        }
        this.updateAudioBadge();
      }
    });
  }

  async rebuildPages() {
    for (const c of this.controllers) c.destroy();
    this.controllers = [];
    this.docColumnEl.innerHTML = '';

    for (let i = 0; i < this.pages.length; i++) {
      const ctrl = this.createController(this.pages[i], i);
      this.controllers.push(ctrl);
      this.docColumnEl.appendChild(ctrl.slotEl);
    }

    this.zoomPill.textContent = `${Math.round(this.zoom * 100)}%`;
    this.updatePageLabels();
    this.renderPageDrawer();

    // Render all pages cleanly
    await Promise.all(this.controllers.map((c) => c.renderAll()));
  }

  createController(page, idx) {
    return new PageCanvasController(page, idx, {
      totalPages: this.pages.length,
      zoom: this.zoom,
      readMode: this.readMode,
      onFocus: (ctrl) => {
        const i = this.controllers.indexOf(ctrl);
        if (i >= 0 && i !== this.activeIndex) {
          this.activeIndex = i;
          this.updatePageLabels();
          this.renderPageDrawerActive();
        }
      },
      onBeforeMutate: (ctrl) => this.pushSnapshot(ctrl.page),
      onStrokeAdded: (ctrl, stroke) => this.pushStrokeDelta(ctrl.page, stroke),
      onChange: (ctrl) => this.markDirty(ctrl.page),
      onSelectionChange: (rect, ctrl) => this.updateLassoBar(rect, ctrl),
      onShapeSelectionChange: (rect, shape, ctrl) => this.updateShapeBar(rect, shape, ctrl),
      onDuplicatePage: (i) => this.duplicatePage(i),
      onDeletePage: (i) => this.removePage(i),
      onEditShapeLabel: (shape, c) => {
        openShapeLabelModal({
          shape,
          onSave: (label) => {
            this.pushSnapshot(c.page);
            shape.label = label;
            c.redrawInk();
            this.markDirty(c.page);
          }
        });
      },
      onColorPicked: (hex) => {
        const t = store.tool;
        if (t.activeTool === 'eyedropper') {
          t.pen.color = hex;
          t.shape.color = hex;
          t.activeTool = 'pen';
        }
        store.saveTool();
        this.toolbar?.render();
        showToast(`Picked color ${hex}`, 'success', 1400);
      },
      onOpenLink: async (item) => {
        if (item.targetType === 'page') {
          this.scrollToPage(clamp(item.pageIndex || 0, 0, this.pages.length - 1));
        } else if (item.targetType === 'note' && item.targetId) {
          await this.persistDirtyPages();
          await this.open(item.targetId);
        }
      },
      getRecordingInfo: () => this.audioDrawer?.getRecordingInfo() || null,
      getRuler: () => this.ruler
    });
  }

  // Undo / Redo across pages (O(1) zero-clone deltas for strokes + full snapshots for bulk ops!)
  pushStrokeDelta(page, stroke) {
    this.history.push({ kind: 'addStroke', pageId: page.id, strokeId: stroke.id, stroke });
    if (this.history.length > MAX_HISTORY) this.history.shift();
    this.redoStack = [];
    this.emitHistory();
  }

  pushSnapshot(page) {
    this.history.push({
      kind: 'snapshot',
      pageId: page.id,
      strokes: deepClone(page.strokes || []),
      shapes: deepClone(page.shapes || []),
      items: deepClone(page.items || []),
      tapes: deepClone(page.tapes || [])
    });
    if (this.history.length > MAX_HISTORY) this.history.shift();
    this.redoStack = [];
    this.emitHistory();
  }

  pushPageOp(label, beforePages) {
    this.history.push({ kind: 'pageOp', label, pages: deepClone(beforePages) });
    if (this.history.length > MAX_HISTORY) this.history.shift();
    this.redoStack = [];
    this.emitHistory();
  }

  async applyPageOpState(savedPages) {
    const prevIds = new Set(this.pages.map((p) => p.id));
    const nextIds = new Set(savedPages.map((p) => p.id));
    for (const id of prevIds) {
      if (!nextIds.has(id)) await deletePage(id);
    }
    this.pages = deepClone(savedPages);
    for (const p of this.pages) await putPage(p);
    this.activeIndex = Math.min(this.activeIndex, Math.max(0, this.pages.length - 1));
    await this.persistNoteMeta();
    await this.rebuildPages();
    this.generateAllThumbs();
    syncManager.schedulePush();
  }

  undo() {
    if (!this.history.length) return false;
    const prev = this.history.pop();
    if (prev.kind === 'pageOp') {
      this.redoStack.push({ kind: 'pageOp', label: prev.label, pages: deepClone(this.pages) });
      this.applyPageOpState(prev.pages);
      this.emitHistory();
      showToast(`Undid ${prev.label}`, 'info', 1200);
      return true;
    }
    const ctrl = this.controllers.find((c) => c.page.id === prev.pageId);
    if (!ctrl) return false;

    if (prev.kind === 'addStroke') {
      const idx = ctrl.page.strokes.findIndex((s) => s.id === prev.strokeId);
      const removed = idx >= 0 ? ctrl.page.strokes.splice(idx, 1)[0] : prev.stroke;
      this.redoStack.push({ kind: 'addStroke', pageId: ctrl.page.id, strokeId: prev.strokeId, stroke: removed });
      ctrl.redrawInk();
      this.markDirty(ctrl.page);
      this.emitHistory();
      return true;
    }

    this.redoStack.push({
      kind: 'snapshot',
      pageId: ctrl.page.id,
      strokes: deepClone(ctrl.page.strokes || []),
      shapes: deepClone(ctrl.page.shapes || []),
      items: deepClone(ctrl.page.items || []),
      tapes: deepClone(ctrl.page.tapes || [])
    });
    ctrl.page.strokes = prev.strokes;
    ctrl.page.shapes = prev.shapes;
    ctrl.page.items = prev.items;
    ctrl.page.tapes = prev.tapes || [];
    ctrl.clearSelection();
    ctrl.clearShapeSelection();
    ctrl.redrawInk();
    ctrl.mediaLayer.render();
    this.markDirty(ctrl.page);
    this.emitHistory();
    return true;
  }

  redo() {
    if (!this.redoStack.length) return false;
    const next = this.redoStack.pop();
    if (next.kind === 'pageOp') {
      this.history.push({ kind: 'pageOp', label: next.label, pages: deepClone(this.pages) });
      this.applyPageOpState(next.pages);
      this.emitHistory();
      showToast(`Redid ${next.label}`, 'info', 1200);
      return true;
    }
    const ctrl = this.controllers.find((c) => c.page.id === next.pageId);
    if (!ctrl) return false;

    if (next.kind === 'addStroke') {
      ctrl.page.strokes.push(next.stroke);
      this.history.push({ kind: 'addStroke', pageId: ctrl.page.id, strokeId: next.strokeId, stroke: next.stroke });
      ctrl.appendStrokeToInk(next.stroke);
      this.markDirty(ctrl.page);
      this.emitHistory();
      return true;
    }

    this.history.push({
      kind: 'snapshot',
      pageId: ctrl.page.id,
      strokes: deepClone(ctrl.page.strokes || []),
      shapes: deepClone(ctrl.page.shapes || []),
      items: deepClone(ctrl.page.items || []),
      tapes: deepClone(ctrl.page.tapes || [])
    });
    ctrl.page.strokes = next.strokes;
    ctrl.page.shapes = next.shapes;
    ctrl.page.items = next.items;
    ctrl.page.tapes = next.tapes || [];
    ctrl.clearSelection();
    ctrl.clearShapeSelection();
    ctrl.redrawInk();
    ctrl.mediaLayer.render();
    this.markDirty(ctrl.page);
    this.emitHistory();
    return true;
  }

  emitHistory() {
    this.undoBtn.disabled = this.history.length === 0;
    this.redoBtn.disabled = this.redoStack.length === 0;
  }

  updatePageLabels() {
    this.pageNavLabel.textContent = `${this.activeIndex + 1} / ${this.pages.length}`;
    this.controllers.forEach((c, i) => c.updateMeta(i, this.pages.length));
  }

  renderPageDrawerActive() {
    this.pageListEl.querySelectorAll('.page-thumb-item').forEach((node, i) => {
      node.classList.toggle('active', i === this.activeIndex);
    });
  }

  scrollToPage(index) {
    if (index < 0 || index >= this.controllers.length) return;
    this.activeIndex = index;
    this.controllers[index].slotEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    this.updatePageLabels();
    this.renderPageDrawerActive();
  }

  updateLassoBar(rect, ctrl) {
    if (!rect) {
      if (this.activeSelectionCtrl === ctrl) {
        this.activeSelectionCtrl = null;
        this.lassoBar.classList.add('hidden');
      }
      return;
    }
    this.activeSelectionCtrl = ctrl;
    const hasShapes = !!(ctrl?.selection?.shapeIds?.size);
    const hasTables = !!(ctrl?.selection?.itemIds?.size && ctrl.page.items.some((it) => ctrl.selection.itemIds.has(it.id) && it.type === 'table'));
    if (this.lassoEditShapeBtn) {
      this.lassoEditShapeBtn.classList.toggle('hidden', !hasShapes);
    }
    if (this.lassoEditTableBtn) {
      this.lassoEditTableBtn.classList.toggle('hidden', !hasTables);
    }
    if (this.lassoAudioBtn) {
      this.lassoAudioBtn.classList.toggle('hidden', !ctrl?.getSelectionAudioLink?.());
    }
    if (this.lassoGroupBtn && this.lassoGroupBtn.lastChild) {
      this.lassoGroupBtn.lastChild.textContent = ctrl?.selectionHasGroup?.() ? 'Ungroup' : 'Group';
    }
    const sr = this.stageEl.getBoundingClientRect();
    const left = Math.max(150, Math.min(sr.width - 150, rect.clientCenterX - sr.left));
    const top = Math.max(54, rect.clientTop - sr.top - 12);
    this.lassoBar.style.left = `${left}px`;
    this.lassoBar.style.top = `${top}px`;
    this.lassoBar.classList.remove('hidden');
  }

  updateShapeBar(rect, shape, ctrl) {
    if (!rect || !shape) {
      if (this.activeShapeCtrl === ctrl) {
        this.activeShapeCtrl = null;
        this.activeShape = null;
        this.shapeBar.classList.add('hidden');
      }
      return;
    }
    this.activeShapeCtrl = ctrl;
    this.activeShape = shape;
    this.shapeBar.innerHTML = '';

    const mutate = (fn) => {
      this.pushSnapshot(ctrl.page);
      fn();
      ctrl.redrawInk();
      ctrl.redrawOverlay();
      this.markDirty(ctrl.page);
      this.updateShapeBar(rect, shape, ctrl);
    };

    const strokeDot = el('span', { class: 'shape-bar-dot', style: { background: shape.color || '#3B6EF5' } });
    const strokeBtn = el('button', {
      title: 'Border color',
      onclick: () => {
        const wheel = createColorWheel({
          value: shape.color || '#3B6EF5',
          size: 136,
          onChange: (hex) => {
            shape.color = hex;
            strokeDot.style.background = hex;
            ctrl.redrawInk();
            this.markDirty(ctrl.page);
          }
        });
        openPopover(strokeBtn, wheel, { placement: 'top', align: 'center' });
      }
    }, [strokeDot, 'Line']);

    const fillBtn = el('button', {
      title: 'Fill mode & color',
      onclick: () => {
        const modeRow = el('div', { style: { display: 'flex', gap: '5px' } });
        const renderModes = () => {
          modeRow.innerHTML = '';
          for (const m of [{ id: 'none', label: 'None' }, { id: 'tint', label: 'Tint' }, { id: 'solid', label: 'Solid' }]) {
            modeRow.appendChild(el('button', {
              class: `chip ${(shape.fillMode || 'none') === m.id ? 'active' : ''}`,
              style: { flex: '1', justifyContent: 'center' },
              text: m.label,
              onclick: () => {
                shape.fillMode = m.id;
                if (!shape.fillColor) shape.fillColor = shape.color || '#3B6EF5';
                ctrl.redrawInk();
                this.markDirty(ctrl.page);
                renderModes();
              }
            }));
          }
        };
        renderModes();
        const wheel = createColorWheel({
          value: shape.fillColor || shape.color || '#3B6EF5',
          size: 132,
          onChange: (hex) => {
            shape.fillColor = hex;
            if (!shape.fillMode || shape.fillMode === 'none') shape.fillMode = 'tint';
            ctrl.redrawInk();
            this.markDirty(ctrl.page);
            renderModes();
          }
        });
        openPopover(fillBtn, el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', width: '216px' } }, [modeRow, wheel]), { placement: 'top', align: 'center' });
      }
    }, 'Fill');

    const styleBtn = el('button', {
      title: 'Size, dash, opacity & corner radius',
      onclick: () => {
        const sLbl = el('span', { style: { fontWeight: '700', fontSize: '11.5px' }, text: `${shape.size || 3}px` });
        const oLbl = el('span', { style: { fontWeight: '700', fontSize: '11.5px' }, text: `${Math.round((shape.opacity ?? 1) * 100)}%` });
        const dashRow = el('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap' } });
        const renderDash = () => {
          dashRow.innerHTML = '';
          for (const d of ['solid', 'dashed', 'dotted', 'dashdot']) {
            dashRow.appendChild(el('button', {
              class: `chip ${(shape.lineType || 'solid') === d ? 'active' : ''}`,
              text: d,
              onclick: () => { shape.lineType = d; ctrl.redrawInk(); this.markDirty(ctrl.page); renderDash(); }
            }));
          }
        };
        renderDash();
        openPopover(styleBtn, el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', width: '220px' } }, [
          dashRow,
          el('div', { class: 'field' }, [
            el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [el('span', { class: 'field-label', text: 'Width' }), sLbl]),
            el('input', {
              class: 'range', type: 'range', min: '1', max: '18', step: '0.5', value: shape.size || 3,
              oninput: (e) => { shape.size = parseFloat(e.target.value); sLbl.textContent = `${shape.size}px`; ctrl.redrawInk(); this.markDirty(ctrl.page); }
            })
          ]),
          el('div', { class: 'field' }, [
            el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [el('span', { class: 'field-label', text: 'Opacity' }), oLbl]),
            el('input', {
              class: 'range', type: 'range', min: '0.15', max: '1', step: '0.05', value: shape.opacity ?? 1,
              oninput: (e) => { shape.opacity = parseFloat(e.target.value); oLbl.textContent = `${Math.round(shape.opacity * 100)}%`; ctrl.redrawInk(); this.markDirty(ctrl.page); }
            })
          ]),
          shape.shape === 'roundRect' ? el('div', { class: 'field' }, [
            el('span', { class: 'field-label', text: 'Corner Radius' }),
            el('input', {
              class: 'range', type: 'range', min: '2', max: '60', step: '2', value: shape.cornerRadius ?? 16,
              oninput: (e) => { shape.cornerRadius = parseInt(e.target.value, 10); ctrl.redrawInk(); this.markDirty(ctrl.page); }
            })
          ]) : null
        ]), { placement: 'top', align: 'center' });
      }
    }, 'Style');

    const isFront = shape.zOrder === 'front';
    const layerBtn = el('button', {
      class: isFront ? 'active' : '',
      title: isFront ? 'Currently above ink — click to send behind ink' : 'Currently behind ink — click to bring above ink',
      onclick: () => mutate(() => { shape.zOrder = isFront ? 'back' : 'front'; })
    }, [icon('layers', 13), isFront ? 'Front' : 'Behind Ink']);

    const moveGrip = el('div', {
      class: 'shape-bar-move',
      title: 'Drag to move this shape smoothly anywhere (even huge containers)',
      onpointerdown: (e) => ctrl.startExternalShapeMove(e, shape)
    }, [icon('grip', 12), 'Move']);

    const shapeMode = store.tool.shape.mode || 'draw';
    const modeBtn = el('button', {
      class: shapeMode === 'select' ? 'active' : '',
      title: shapeMode === 'select'
        ? 'Select Mode: drag any shape directly. Click to switch back to Draw Mode.'
        : 'Draw Mode: move selected shape freely; tap outside to deselect & draw next shape anywhere.',
      text: shapeMode === 'select' ? 'Select' : 'Draw',
      onclick: () => {
        store.tool.shape.mode = shapeMode === 'select' ? 'draw' : 'select';
        store.saveTool();
        showToast(
          store.tool.shape.mode === 'select'
            ? 'Shape Select mode — drag any shape to move it'
            : 'Shape Draw mode — drag inside any shape to draw nested shapes',
          'info',
          1800
        );
        this.updateShapeBar(rect, shape, ctrl);
      }
    });

    const snapBtn = el('button', {
      class: store.snapAlignment ? 'active' : '',
      title: 'Toggle smart alignment guides (or hold Alt while dragging to bypass)',
      text: 'Snap',
      onclick: async () => {
        await store.updatePref('snapAlignment', !store.snapAlignment);
        if (!store.snapAlignment) {
          ctrl.snapGuides = [];
          ctrl.redrawOverlay();
        }
        this.updateShapeBar(rect, shape, ctrl);
      }
    });

    const labelBtn = !LINE_ONLY_SHAPES.has(shape.shape) ? el('button', {
      title: 'Add or edit centered text label (or double-tap shape)',
      text: shape.label ? 'Edit Text' : 'Text',
      onclick: () => {
        openShapeLabelModal({
          shape,
          onSave: (label) => {
            this.pushSnapshot(ctrl.page);
            shape.label = label;
            ctrl.redrawInk();
            this.markDirty(ctrl.page);
            this.updateShapeBar(rect, shape, ctrl);
          }
        });
      }
    }) : null;

    this.shapeBar.append(
      moveGrip,
      labelBtn,
      strokeBtn,
      fillBtn,
      styleBtn,
      layerBtn,
      snapBtn,
      modeBtn,
      el('button', { title: 'Duplicate shape', onclick: () => ctrl.duplicateSelectedShape() }, icon('copy', 14)),
      el('button', { class: 'danger', title: 'Delete shape', onclick: () => ctrl.deleteSelectedShape() }, icon('trash', 14))
    );

    const sr = this.stageEl.getBoundingClientRect();
    const halfW = Math.min(240, Math.max(190, this.shapeBar.offsetWidth * 0.5 || 220));
    const left = Math.max(halfW + 8, Math.min(sr.width - halfW - 8, rect.clientCenterX - sr.left));
    const top = Math.max(54, rect.clientTop - sr.top - 42);
    this.shapeBar.style.left = `${left}px`;
    this.shapeBar.style.top = `${top}px`;
    this.shapeBar.classList.remove('hidden');
  }

  updateAudioBadge() {
    const cnt = this.note?.audioCount || 0;
    this.audioToggleBtn.classList.toggle('active', cnt > 0);
    this.audioToggleBtn.title = cnt > 0 ? `Audio memos (${cnt})` : 'Audio memos';
  }

  markDirty(page) {
    if (page) this.pendingDirtyPages.add(page.id);
    this.saveDot.classList.add('saving');
    this.debouncedSave();
    this.debouncedThumb();
  }

  async persistDirtyPages() {
    if (!this.note) return;
    const ids = [...this.pendingDirtyPages];
    this.pendingDirtyPages.clear();
    for (const id of ids) {
      const p = this.pages.find((x) => x.id === id);
      if (p) await putPage(p);
    }
    await this.persistNoteMeta();
    this.saveDot.classList.remove('saving');
    syncManager.schedulePush();
  }

  async persistNoteMeta() {
    if (!this.note) return;
    const textSnippets = [];
    for (const p of this.pages) {
      if (p.bookmarkLabel) textSnippets.push(p.bookmarkLabel);
      for (const sh of p.shapes || []) {
        if (sh.label) textSnippets.push(sh.label);
      }
      for (const it of p.items || []) {
        if (it.type === 'text' && it.text) textSnippets.push(it.text);
        else if (it.type === 'link' && it.label) textSnippets.push(it.label);
        else if (it.type === 'table' && Array.isArray(it.cells)) {
          for (const row of it.cells) for (const cell of row || []) if (cell) textSnippets.push(cell);
        }
      }
    }
    if (this.note.ocrText) textSnippets.push(this.note.ocrText);
    this.note.updatedAt = Date.now();
    this.note.pageOrder = this.pages.map((p) => p.id);
    this.note.hasPdf = this.pages.some((p) => !!p.pdfBgId);
    this.note.searchText = `${this.note.title} ${(this.note.tags || []).join(' ')} ${textSnippets.join(' ')}`.toLowerCase().slice(0, 8000);
    await putNote(this.note);
  }

  async refreshThumbForPage(index, forceSaveNote = false) {
    const page = this.pages[index];
    if (!page || !this.note) return;
    const dataUrl = await generateThumbnailDataUrl(page);
    if (dataUrl) {
      this.pageThumbs.set(page.id, dataUrl);
      const img = this.pageListEl.querySelector(`[data-thumb-id="${page.id}"]`);
      if (img) img.src = dataUrl;
      if (index === 0) {
        this.note.thumbnail = dataUrl;
        if (forceSaveNote || true) await putNote(this.note);
      }
    }
  }

  async generateAllThumbs() {
    for (const p of this.pages) {
      if (this.pageThumbs.has(p.id)) continue;
      const url = await generateThumbnailDataUrl(p);
      if (!url) continue;
      this.pageThumbs.set(p.id, url);
      const img = this.pageListEl.querySelector(`[data-thumb-id="${p.id}"]`);
      if (img) img.src = url;
    }
  }

  togglePageSelectMode(force) {
    const next = force !== undefined ? force : !this.selectMode;
    this.selectMode = next && this.pages.length > 1;
    if (!this.selectMode) this.selectedPageIds.clear();
    this.renderPageDrawer();
  }

  renderPageDrawerChrome() {
    if (!this.pageDrawerHeaderEl || !this.pageDrawerFooterEl) return;
    this.pageDrawerHeaderEl.innerHTML = '';
    this.pageDrawerFooterEl.innerHTML = '';

    if (this.selectMode) {
      this.pageDrawerHeaderEl.append(
        el('span', { text: `${this.selectedPageIds.size} selected` }),
        el('button', {
          class: 'btn btn-ghost btn-sm',
          style: { height: '26px', padding: '0 8px', fontSize: '11.5px' },
          text: 'Cancel',
          onclick: () => this.togglePageSelectMode(false)
        })
      );

      const allSelected = this.selectedPageIds.size === this.pages.length;
      const deleteCount = this.selectedPageIds.size;
      const cannotDeleteAll = deleteCount >= this.pages.length;

      this.pageDrawerFooterEl.append(
        el('div', { class: 'page-select-bar-row' }, [
          el('button', {
            class: 'btn btn-secondary btn-sm',
            style: { flex: '1', padding: '0 6px' },
            text: allSelected ? 'Clear' : 'Select All',
            onclick: () => {
              if (allSelected) this.selectedPageIds.clear();
              else this.pages.forEach((p) => this.selectedPageIds.add(p.id));
              this.renderPageDrawer();
            }
          })
        ]),
        el('button', {
          class: 'btn btn-danger btn-sm',
          style: { width: '100%' },
          disabled: deleteCount === 0 || cannotDeleteAll,
          title: cannotDeleteAll ? 'At least 1 page must remain' : 'Delete selected pages',
          onclick: () => this.deleteSelectedPages()
        }, [icon('trash', 14), cannotDeleteAll ? 'Keep 1 page' : `Delete (${deleteCount})`])
      );
    } else {
      this.pageDrawerHeaderEl.append(
        el('span', { text: this.bookmarksOnly ? 'Bookmarks' : 'Pages' }),
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '2px' } }, [
          el('button', {
            class: `icon-btn sm ${this.bookmarksOnly ? 'active' : ''}`,
            style: { width: '26px', height: '26px' },
            title: 'Filter bookmarked pages',
            onclick: () => {
              this.bookmarksOnly = !this.bookmarksOnly;
              this.renderPageDrawer();
            }
          }, icon(this.bookmarksOnly ? 'starFill' : 'bookmark', 14)),
          this.pages.length > 1 ? el('button', {
            class: 'btn btn-ghost btn-sm',
            style: { height: '26px', padding: '0 6px', fontSize: '11px' },
            title: 'Select multiple pages to delete',
            text: 'Select',
            onclick: () => this.togglePageSelectMode(true)
          }) : null,
          el('button', {
            class: 'icon-btn sm',
            style: { width: '26px', height: '26px' },
            title: 'Add page',
            onclick: () => this.addPageAfterIndex(this.activeIndex)
          }, icon('pageAdd', 15))
        ])
      );

      this.pageDrawerFooterEl.append(
        el('button', {
          class: 'btn btn-secondary btn-sm',
          style: { width: '100%' },
          onclick: () => this.addPageAfterIndex(this.pages.length - 1)
        }, [icon('plus', 15), 'Add Page'])
      );
    }
  }

  renderPageDrawer() {
    const prevScroll = this.pageListEl.scrollTop || 0;
    this.renderPageDrawerChrome();
    this.pageListEl.innerHTML = '';
    const entries = this.pages.map((p, idx) => ({ p, idx })).filter(({ p }) => !this.bookmarksOnly || !!p.bookmarked);
    if (!entries.length && this.bookmarksOnly) {
      this.pageListEl.appendChild(el('div', {
        style: { padding: '18px 10px', textAlign: 'center', fontSize: '12px', color: 'var(--text-3)' },
        text: 'No bookmarked pages yet. Hover a page and tap ★ to bookmark.'
      }));
      return;
    }
    entries.forEach(({ p, idx }) => {
      const thumbSrc = this.pageThumbs.get(p.id) || '';
      const ratio = `${p.width || 900} / ${p.height || 1200}`;
      const isChecked = this.selectedPageIds.has(p.id);
      const item = el('div', {
        class: `page-thumb-item ${idx === this.activeIndex && !this.selectMode ? 'active' : ''} ${this.selectMode && isChecked ? 'multi-selected' : ''} ${p.bookmarked ? 'bookmarked' : ''}`,
        draggable: !this.readMode && !this.selectMode && !this.bookmarksOnly && this.pages.length > 1,
        onclick: () => {
          if (this.selectMode) {
            if (isChecked) this.selectedPageIds.delete(p.id);
            else this.selectedPageIds.add(p.id);
            this.renderPageDrawer();
          } else {
            this.scrollToPage(idx);
          }
        }
      }, [
        this.selectMode ? el('div', { class: 'page-thumb-check' }, isChecked ? icon('check', 13, 3) : null) : null,
        el('div', {
          class: 'page-thumb-frame',
          style: { aspectRatio: ratio }
        }, [
          el('img', { 'data-thumb-id': p.id, src: thumbSrc, alt: `Page ${idx + 1}` })
        ]),
        p.bookmarked ? el('span', { class: 'page-thumb-star', title: 'Bookmarked page' }, icon('starFill', 12)) : null,
        !this.selectMode ? el('div', { class: 'page-thumb-actions' }, [
          el('button', {
            class: `page-thumb-act-btn ${p.bookmarked ? 'active-star' : ''}`,
            title: p.bookmarked ? 'Remove bookmark' : 'Bookmark page',
            onclick: async (e) => {
              e.stopPropagation();
              p.bookmarked = !p.bookmarked;
              await putPage(p);
              this.markDirty(p);
              this.renderPageDrawer();
            }
          }, icon(p.bookmarked ? 'starFill' : 'bookmark', 12)),
          el('button', {
            class: 'page-thumb-act-btn',
            title: 'Duplicate page',
            onclick: (e) => { e.stopPropagation(); this.duplicatePage(idx); }
          }, icon('copy', 12)),
          this.pages.length > 1 ? el('button', {
            class: 'page-thumb-act-btn',
            title: 'Delete page',
            onclick: (e) => { e.stopPropagation(); this.removePage(idx); }
          }, icon('trash', 12)) : null
        ]) : null,
        el('span', { class: 'page-thumb-num', text: `${idx + 1}` })
      ]);

      // Drag-and-drop page reordering
      if (!this.selectMode && !this.bookmarksOnly && this.pages.length > 1) {
        item.addEventListener('dragstart', (e) => {
          this._dragPageIdx = idx;
          item.classList.add('dragging');
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', String(idx));
        });
        item.addEventListener('dragend', () => {
          this._dragPageIdx = null;
          item.classList.remove('dragging');
          this.pageListEl.querySelectorAll('.drag-over').forEach((n) => n.classList.remove('drag-over'));
        });
        item.addEventListener('dragover', (e) => {
          if (this._dragPageIdx === null || this._dragPageIdx === idx) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          item.classList.add('drag-over');
        });
        item.addEventListener('dragleave', () => item.classList.remove('drag-over'));
        item.addEventListener('drop', async (e) => {
          e.preventDefault();
          item.classList.remove('drag-over');
          const from = this._dragPageIdx;
          this._dragPageIdx = null;
          if (from === null || from === idx) return;
          this.pushPageOp('reorder pages', this.pages);
          const [movedP] = this.pages.splice(from, 1);
          const [movedC] = this.controllers.splice(from, 1);
          this.pages.splice(idx, 0, movedP);
          this.controllers.splice(idx, 0, movedC);
          for (const c of this.controllers) this.docColumnEl.appendChild(c.slotEl);
          this.activeIndex = idx;
          await this.persistNoteMeta();
          syncManager.schedulePush();
          this.updatePageLabels();
          this.renderPageDrawer();
          showToast(`Moved page to position ${idx + 1}`, 'info', 1200);
        });
      }
      this.pageListEl.appendChild(item);
    });
    if (prevScroll > 0) {
      this.pageListEl.scrollTop = prevScroll;
      requestAnimationFrame(() => { this.pageListEl.scrollTop = prevScroll; });
    }
  }

  async deleteSelectedPages() {
    const count = this.selectedPageIds.size;
    if (!count) return;
    if (count >= this.pages.length) {
      showToast('Keep at least 1 page in the notebook', 'error');
      return;
    }
    const ok = await confirmDialog({
      title: `Delete ${count} Selected Page${count === 1 ? '' : 's'}?`,
      message: 'The selected pages and all their drawings/media will be permanently removed from this notebook.',
      confirmLabel: `Delete ${count} Page${count === 1 ? '' : 's'}`,
      danger: true
    });
    if (!ok) return;
    await this.saveAutoSnapshot(`Before deleting ${count} page(s)`);
    this.pushPageOp(`delete ${count} page(s)`, this.pages);

    const toRemoveIds = new Set(this.selectedPageIds);
    const nextPages = [];
    const nextCtrls = [];
    for (let i = 0; i < this.pages.length; i++) {
      const p = this.pages[i];
      const c = this.controllers[i];
      if (toRemoveIds.has(p.id)) {
        c?.destroy();
        await deletePage(p.id);
        this.pageThumbs.delete(p.id);
      } else {
        nextPages.push(p);
        nextCtrls.push(c);
      }
    }
    this.pages = nextPages;
    this.controllers = nextCtrls;
    this.selectedPageIds.clear();
    this.selectMode = false;
    this.activeIndex = Math.min(this.activeIndex, this.pages.length - 1);
    await this.persistNoteMeta();
    await this.refreshThumbForPage(0, true);
    syncManager.schedulePush();
    this.updatePageLabels();
    this.renderPageDrawer();
    showToast(`Deleted ${count} page${count === 1 ? '' : 's'}`, 'info');
  }

  async addPageAfterIndex(afterIdx, tplOpts = null) {
    const refPage = this.pages[afterIdx] || this.currentPage;
    const template = tplOpts?.template || refPage?.template || this.note.defaultTemplate || 'lined';
    const paperColor = tplOpts?.paperColor || refPage?.paperColor || this.note.defaultPaperColor || '#FFFFFF';
    const orientation = tplOpts?.orientation || refPage?.orientation || (refPage && refPage.width > refPage.height ? 'landscape' : 'portrait') || this.note.defaultOrientation || 'portrait';
    const templateOptions = tplOpts?.templateOptions || refPage?.templateOptions || null;
    const newPage = createPageData(this.note.id, { template, paperColor, orientation, templateOptions });
    const insertAt = Math.max(0, Math.min(this.pages.length, afterIdx + 1));
    this.pushPageOp('add page', this.pages);

    this.pages.splice(insertAt, 0, newPage);
    await putPage(newPage);
    await this.persistNoteMeta();
    syncManager.schedulePush();

    const ctrl = this.createController(newPage, insertAt);
    this.controllers.splice(insertAt, 0, ctrl);
    if (insertAt < this.docColumnEl.children.length) {
      this.docColumnEl.insertBefore(ctrl.slotEl, this.docColumnEl.children[insertAt]);
    } else {
      this.docColumnEl.appendChild(ctrl.slotEl);
    }
    await ctrl.renderAll();

    const url = await generateThumbnailDataUrl(newPage);
    if (url) this.pageThumbs.set(newPage.id, url);

    this.updatePageLabels();
    this.renderPageDrawer();
    this.scrollToPage(insertAt);
    showToast(`Added page ${insertAt + 1} below`, 'success', 1200);
  }

  async duplicatePage(idx) {
    const src = this.pages[idx];
    if (!src) return;
    const copy = deepClone(src);
    copy.id = uid('pg');
    copy.updatedAt = Date.now();
    this.pages.splice(idx + 1, 0, copy);
    await putPage(copy);
    await this.persistNoteMeta();
    syncManager.schedulePush();

    const ctrl = this.createController(copy, idx + 1);
    this.controllers.splice(idx + 1, 0, ctrl);
    if (idx + 1 < this.docColumnEl.children.length) {
      this.docColumnEl.insertBefore(ctrl.slotEl, this.docColumnEl.children[idx + 1]);
    } else {
      this.docColumnEl.appendChild(ctrl.slotEl);
    }
    await ctrl.renderAll();

    const url = await generateThumbnailDataUrl(copy);
    if (url) this.pageThumbs.set(copy.id, url);
    this.updatePageLabels();
    this.renderPageDrawer();
    this.scrollToPage(idx + 1);
  }

  async removePage(idx) {
    if (this.pages.length <= 1) return;
    const ok = await confirmDialog({
      title: `Delete Page ${idx + 1}?`,
      message: 'This page and its drawings will be removed from the notebook.',
      confirmLabel: 'Delete Page',
      danger: true
    });
    if (!ok) return;
    this.pushPageOp(`delete page ${idx + 1}`, this.pages);
    const [removed] = this.pages.splice(idx, 1);
    const [ctrl] = this.controllers.splice(idx, 1);
    ctrl?.destroy();
    await deletePage(removed.id);
    this.pageThumbs.delete(removed.id);
    await this.persistNoteMeta();
    syncManager.schedulePush();
    this.activeIndex = Math.min(idx, this.pages.length - 1);
    this.updatePageLabels();
    this.renderPageDrawer();
  }

  promptInsertImage() {
    const inp = document.getElementById('file-image-input');
    inp.value = '';
    inp.onchange = async () => {
      const file = inp.files?.[0];
      if (file) await this.insertImageBlob(file, file.name);
    };
    inp.click();
  }

  async insertImageBlob(blob, name = 'Image') {
    const url = URL.createObjectURL(blob);
    const dims = await new Promise((resolve) => {
      const im = new Image();
      im.onload = () => resolve({ w: im.naturalWidth, h: im.naturalHeight });
      im.onerror = () => resolve({ w: 400, h: 300 });
      im.src = url;
    });
    URL.revokeObjectURL(url);

    const assetId = uid('img');
    await putAsset({ id: assetId, noteId: this.note.id, kind: 'image', mime: blob.type || 'image/png', name, blob, createdAt: Date.now() });
    this.currentCtrl?.mediaLayer.addImageItem(assetId, dims.w, dims.h);
    showToast('Image inserted', 'success', 1200);
  }

  promptAppendDocument() {
    openImportDocumentModal({
      title: 'Insert Document Pages Below',
      subtitle: 'Import PDF, Word (.docx), Text/Markdown, CSV/TSV, HTML, or Images directly after this page.',
      includeBackup: false,
      onFiles: async (files) => {
        const busy = showBusy('Importing document pages...');
        try {
          const { results, hasPdf } = await importDocumentsToPages(files, this.note.id, (msg) => busy.update(msg));
          if (!results.length) {
            showToast('No pages were created from the selected file(s)', 'info');
            return;
          }
          await this.saveAutoSnapshot('Before document import');
          this.pushPageOp('import document pages', this.pages);
          const insertAt = this.activeIndex + 1;
          for (let k = 0; k < results.length; k++) {
            if (results[k].asset) await putAsset(results[k].asset);
            await putPage(results[k].page);
            this.pages.splice(insertAt + k, 0, results[k].page);
          }
          if (hasPdf) this.note.hasPdf = true;
          await this.persistNoteMeta();
          syncManager.schedulePush();
          await this.rebuildPages();
          this.generateAllThumbs();
          this.scrollToPage(insertAt);
          showToast(`Inserted ${results.length} page${results.length === 1 ? '' : 's'} below`, 'success');
        } catch (err) {
          showToast(err.message || 'Could not import document', 'error', 5000);
        } finally {
          busy.close();
        }
      }
    });
  }

  convertHandwriting(selectedOnly = false) {
    const ctrl = selectedOnly && this.activeSelectionCtrl ? this.activeSelectionCtrl : this.currentCtrl;
    if (!ctrl) return;
    const page = ctrl.page;
    let strokes = page.strokes || [];
    if (selectedOnly && ctrl.selection?.strokeIds?.size) {
      const ids = ctrl.selection.strokeIds;
      strokes = strokes.filter((s) => ids.has(s.id));
    }
    openHandwritingToTextModal({
      strokes,
      onInsertText: (text, bounds) => {
        if (text) {
          this.note.ocrText = `${this.note.ocrText || ''} ${text}`.trim().slice(-4000);
          this.markDirty(page);
        }
        ctrl.mediaLayer.addTextBox(
          Math.max(24, Math.round(bounds.x)),
          Math.max(24, Math.round(bounds.y + bounds.h + 18)),
          text
        );
        ctrl.syncTouchAction();
      },
      onReplaceStrokes: (text, bounds, strokeIds) => {
        if (text) {
          this.note.ocrText = `${this.note.ocrText || ''} ${text}`.trim().slice(-4000);
        }
        this.pushSnapshot(page);
        page.strokes = page.strokes.filter((s) => !strokeIds.has(s.id));
        ctrl.clearSelection();
        ctrl.redrawInk();
        ctrl.mediaLayer.addTextBox(Math.max(24, Math.round(bounds.x)), Math.max(24, Math.round(bounds.y)), text);
        ctrl.syncTouchAction();
        this.markDirty(page);
      }
    });
  }

  openTagsModal() {
    const input = el('input', { class: 'input', type: 'text', placeholder: 'Add tag & press Enter (e.g. physics)' });
    const chipsWrap = el('div', { class: 'note-tags-editor' });
    const renderChips = () => {
      chipsWrap.innerHTML = '';
      for (const t of this.note.tags || []) {
        chipsWrap.appendChild(el('span', { class: 'chip active' }, [
          `#${t}`,
          el('button', {
            class: 'chip-remove',
            onclick: async () => {
              this.note.tags = this.note.tags.filter((x) => x !== t);
              await this.persistNoteMeta();
              syncManager.schedulePush();
              renderChips();
            }
          }, icon('x', 11))
        ]));
      }
      if (!this.note.tags?.length) chipsWrap.appendChild(el('span', { style: { fontSize: '12.5px', color: 'var(--text-3)' }, text: 'No tags yet.' }));
    };
    renderChips();

    input.addEventListener('keydown', async (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const val = input.value.trim().toLowerCase().replace(/^#+/, '').replace(/\s+/g, '-');
        if (!val) return;
        this.note.tags = this.note.tags || [];
        if (!this.note.tags.includes(val)) {
          this.note.tags.push(val);
          await this.persistNoteMeta();
          syncManager.schedulePush();
        }
        input.value = '';
        renderChips();
      }
    });

    const folderSel = el('select', { class: 'input' }, [
      el('option', { value: '', text: 'No folder' }),
      ...store.folders.map((f) => el('option', { value: f.id, text: f.name, selected: f.id === this.note.folderId }))
    ]);
    folderSel.addEventListener('change', async () => {
      this.note.folderId = folderSel.value || null;
      await this.persistNoteMeta();
      syncManager.schedulePush();
    });

    openModal({
      title: 'Note Details & Tags',
      size: 'narrow',
      body: [
        el('label', { class: 'field' }, [el('span', { class: 'field-label', text: 'Folder' }), folderSel]),
        el('div', { class: 'field' }, [el('span', { class: 'field-label', text: 'Tags' }), input, chipsWrap])
      ]
    });
  }

  openMoreMenu(anchor) {
    const ctrl = this.currentCtrl;
    const page = this.currentPage;
    const items = [
      el('button', {
        class: 'menu-item',
        onclick: () => {
          closePopover();
          this.setReadMode(!this.readMode);
        }
      }, [icon(this.readMode ? 'edit' : 'bookOpen', 16), this.readMode ? 'Exit Read Mode (Edit)' : 'Enter Read Mode (V)']),
      el('button', {
        class: 'menu-item',
        onclick: () => {
          closePopover();
          this.setFullscreen(!this.isFullscreen);
        }
      }, [icon(this.isFullscreen ? 'minimize' : 'maximize', 16), this.isFullscreen ? 'Exit Full Screen (F)' : 'Full Screen (F)']),
      el('div', { class: 'menu-sep' }),
      el('button', {
        class: 'menu-item',
        onclick: () => {
          closePopover();
          openTemplateModal({
            title: 'Template & Orientation',
            currentTemplate: page?.template,
            currentPaperColor: page?.paperColor,
            currentOptions: page?.templateOptions,
            currentOrientation: page?.width > page?.height ? 'landscape' : 'portrait',
            onApply: async ({ template, paperColor, orientation, templateOptions }) => {
              page.template = template;
              page.paperColor = paperColor;
              page.templateOptions = templateOptions;
              if (orientation && !page.infinite) {
                const wantLand = orientation === 'landscape';
                const isLand = page.width > page.height;
                page.orientation = orientation;
                if (wantLand !== isLand) {
                  const tmp = page.width;
                  page.width = page.height;
                  page.height = tmp;
                }
              }
              if (page.pdfBgId && template !== 'blank') {
                const ok = await confirmDialog({
                  title: 'Replace PDF Background?',
                  message: 'Applying a paper template will replace the PDF background on this page.',
                  confirmLabel: 'Replace'
                });
                if (!ok) return;
                page.pdfBgId = null;
              }
              await ctrl.renderAll();
              this.fitToWidth();
              this.renderPageDrawer();
              await this.refreshThumbForPage(this.activeIndex);
              this.markDirty(page);
            }
          });
        }
      }, [icon('sliders', 16), 'Template & Orientation']),
      el('button', {
        class: 'menu-item',
        onclick: async () => {
          closePopover();
          if (!page || page.infinite) return;
          const isLand = page.width > page.height;
          page.orientation = isLand ? 'portrait' : 'landscape';
          const tmp = page.width;
          page.width = page.height;
          page.height = tmp;
          await ctrl.renderAll();
          this.fitToWidth();
          this.renderPageDrawer();
          await this.refreshThumbForPage(this.activeIndex);
          this.markDirty(page);
          showToast(`Switched page to ${page.orientation}`, 'info', 1300);
        }
      }, [icon('layout', 16), (page && page.width > page.height) ? 'Rotate to Portrait' : 'Rotate to Landscape']),
      el('button', {
        class: 'menu-item',
        onclick: () => { closePopover(); this.convertHandwriting(false); }
      }, [icon('sparkles', 16), 'Handwriting to Text (OCR)']),
      el('button', {
        class: 'menu-item',
        onclick: () => {
          closePopover();
          openCoverDesignerModal({
            noteTitle: this.note.title,
            currentCover: this.note.cover || null,
            onApply: async (cover) => {
              this.note.cover = cover;
              await this.persistNoteMeta();
              syncManager.schedulePush();
              showToast(cover ? 'Notebook cover updated' : 'Using page thumbnail', 'success');
            }
          });
        }
      }, [icon('book', 16), 'Customize Notebook Cover']),
      el('button', {
        class: 'menu-item',
        onclick: () => {
          closePopover();
          openStudyStatusModal({
            note: this.note,
            onSave: async ({ studyStatus, reviewDate }) => {
              this.note.studyStatus = studyStatus;
              this.note.reviewDate = reviewDate;
              await this.persistNoteMeta();
              syncManager.schedulePush();
              showToast('Study status updated', 'success', 1300);
            }
          });
        }
      }, [icon('history', 16), 'Study Status & Review Date']),
      el('button', {
        class: 'menu-item',
        onclick: () => { closePopover(); this.openTagsModal(); }
      }, [icon('tag', 16), 'Folder & Tags']),
      el('button', {
        class: 'menu-item',
        onclick: () => { closePopover(); this.openInsertLinkDialog(); }
      }, [icon('link', 16), 'Insert Page / Note Link']),
      el('button', {
        class: 'menu-item',
        onclick: async () => {
          closePopover();
          if (!page) return;
          page.bookmarked = !page.bookmarked;
          await putPage(page);
          this.markDirty(page);
          this.renderPageDrawer();
          showToast(page.bookmarked ? `Bookmarked page ${this.activeIndex + 1}` : 'Bookmark removed', 'info', 1300);
        }
      }, [icon(page?.bookmarked ? 'starFill' : 'bookmark', 16), page?.bookmarked ? 'Remove Page Bookmark' : 'Bookmark This Page']),
      el('button', {
        class: 'menu-item',
        onclick: () => { closePopover(); this.promptAppendDocument(); }
      }, [icon('import', 16), 'Import Document Pages Below']),
      el('button', {
        class: 'menu-item',
        onclick: () => { closePopover(); this.openVersionHistory(); }
      }, [icon('history', 16), 'Version History (Snapshots)']),
      el('button', {
        class: 'menu-item',
        onclick: () => { closePopover(); openShortcutsModal(); }
      }, [icon('keyboard', 16), 'Keyboard Shortcuts (?)']),
      el('div', { class: 'menu-sep' }),
      el('button', {
        class: 'menu-item',
        onclick: async () => {
          closePopover();
          await this.persistDirtyPages();
          openExportModal({ note: this.note, pages: this.pages, currentIndex: this.activeIndex });
        }
      }, [icon('export', 16), 'Export...']),
      el('div', { class: 'menu-sep' }),
      el('button', {
        class: 'menu-item danger',
        onclick: async () => {
          closePopover();
          const ok = await confirmDialog({
            title: `Clear Page ${this.activeIndex + 1}?`,
            message: 'Remove all strokes, shapes, text boxes, and images from this page?',
            confirmLabel: 'Clear Page',
            danger: true
          });
          if (!ok) return;
          await this.saveAutoSnapshot(`Before clearing page ${this.activeIndex + 1}`);
          this.pushSnapshot(page);
          page.strokes = [];
          page.shapes = [];
          page.items = [];
          page.tapes = [];
          ctrl.redrawInk();
          ctrl.mediaLayer.render();
          this.markDirty(page);
        }
      }, [icon('trash', 16), 'Clear Page Content']),
      this.pages.length > 1 ? el('button', {
        class: 'menu-item danger',
        onclick: async () => {
          closePopover();
          await this.removePage(this.activeIndex);
        }
      }, [icon('trash', 16), `Delete Page ${this.activeIndex + 1}`]) : null,
      this.pages.length > 1 ? el('button', {
        class: 'menu-item',
        onclick: () => {
          closePopover();
          this.drawerOpen = true;
          this.pageDrawerEl.classList.remove('collapsed');
          this.togglePageSelectMode(true);
        }
      }, [icon('pages', 16), 'Select / Delete Multiple Pages']) : null
    ];
    openPopover(anchor, el('div', { class: 'menu-list' }, items), { align: 'right' });
  }

  bindGlobalEvents() {
    this._onScroll = () => {
      // Update active page index based on which page occupies center of viewport
      if (!this.controllers.length) return;
      const sr = this.scrollerEl.getBoundingClientRect();
      const midY = sr.top + sr.height * 0.42;
      let best = this.activeIndex;
      let bestDist = Infinity;
      this.controllers.forEach((c, idx) => {
        const r = c.slotEl.getBoundingClientRect();
        const cy = r.top + r.height / 2;
        const dist = (midY >= r.top && midY <= r.bottom) ? 0 : Math.abs(cy - midY);
        if (dist < bestDist) {
          bestDist = dist;
          best = idx;
        }
      });
      if (best !== this.activeIndex) {
        this.activeIndex = best;
        this.updatePageLabels();
        this.renderPageDrawerActive();
      }
      if (this.activeSelectionCtrl?.selection) {
        this.activeSelectionCtrl.emitSelection();
      }
      if (this.activeShapeCtrl?.selectedShapeId) {
        this.activeShapeCtrl.emitShapeSelection();
      }
    };
    this.scrollerEl.addEventListener('scroll', this._onScroll, { passive: true });

    // Pinch-to-zoom & smooth finger scrolling (1-finger scroll when Stylus Only palm rejection is ON,
    // 2-finger pinch-zoom + pan ALWAYS works smoothly without affecting S Pen / stylus drawing!)
    this._activeTouches = new Map();
    this._touchGesture = null;

    this._onTouchDown = (e) => {
      const allowPenScroll = this.readMode && e.pointerType === 'pen';
      if (e.pointerType !== 'touch' && !allowPenScroll) return;
      if (e.target.closest('.floating-toolbar, .lasso-bar, .page-nav-pill, .audio-drawer, .fs-controls, .media-item-text .text-editable, .media-link-pill')) return;
      if (e.pointerType === 'touch') {
        this._activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      if (e.pointerType === 'touch' && this._activeTouches.size === 2) {
        const [a, b] = [...this._activeTouches.values()];
        const dist = Math.max(12, Math.hypot(b.x - a.x, b.y - a.y));
        this._touchGesture = {
          mode: 'pinch',
          startDist: dist,
          startZoom: this.zoom,
          lastMidX: (a.x + b.x) / 2,
          lastMidY: (a.y + b.y) / 2
        };
      } else if (allowPenScroll || (this._activeTouches.size === 1 && (this.readMode || store.palmRejection || store.tool.activeTool === 'hand'))) {
        this._touchGesture = {
          mode: 'scroll',
          pointerId: e.pointerId,
          pointerType: e.pointerType,
          lastX: e.clientX,
          lastY: e.clientY
        };
      }
    };

    this._onTouchMove = (e) => {
      const isPenScroll = this._touchGesture?.mode === 'scroll' && this._touchGesture?.pointerType === 'pen' && e.pointerId === this._touchGesture.pointerId;
      if (!isPenScroll && (e.pointerType !== 'touch' || !this._activeTouches.has(e.pointerId))) return;
      if (e.pointerType === 'touch') {
        this._activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }
      if (!this._touchGesture) return;

      if (this._touchGesture.mode === 'pinch' && this._activeTouches.size >= 2) {
        const [a, b] = [...this._activeTouches.values()];
        const dist = Math.max(12, Math.hypot(b.x - a.x, b.y - a.y));
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        // 2-finger pan delta
        this.scrollerEl.scrollLeft -= (mx - this._touchGesture.lastMidX);
        this.scrollerEl.scrollTop -= (my - this._touchGesture.lastMidY);
        this._touchGesture.lastMidX = mx;
        this._touchGesture.lastMidY = my;
        const ratio = dist / this._touchGesture.startDist;
        this.applyZoom(this._touchGesture.startZoom * ratio, mx, my);
      } else if (this._touchGesture.mode === 'scroll' && e.pointerId === this._touchGesture.pointerId) {
        // Never scroll from palm/finger if a stylus is actively writing on any page!
        if (!isPenScroll && this.controllers.some((c) => c.drawSession?.pointerType === 'pen' || c.laserActive)) return;
        const dx = e.clientX - this._touchGesture.lastX;
        const dy = e.clientY - this._touchGesture.lastY;
        this._touchGesture.lastX = e.clientX;
        this._touchGesture.lastY = e.clientY;
        this.scrollerEl.scrollTop -= dy;
        this.scrollerEl.scrollLeft -= dx;
      }
    };

    this._onTouchEnd = (e) => {
      if (e.pointerType === 'pen' && this._touchGesture?.pointerType === 'pen' && e.pointerId === this._touchGesture.pointerId) {
        this._touchGesture = null;
        return;
      }
      if (e.pointerType !== 'touch') return;
      this._activeTouches.delete(e.pointerId);
      if (this._activeTouches.size < 2 && this._touchGesture?.mode === 'pinch') {
        this._touchGesture = null;
      }
      if (this._activeTouches.size === 0) {
        this._touchGesture = null;
      }
    };

    this.scrollerEl.addEventListener('pointerdown', this._onTouchDown);
    window.addEventListener('pointermove', this._onTouchMove);
    window.addEventListener('pointerup', this._onTouchEnd);
    window.addEventListener('pointercancel', this._onTouchEnd);

    // Desktop Ctrl+Wheel / trackpad pinch zoom anchored cleanly around cursor!
    this._onWheel = (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.0024);
        this.applyZoom(this.zoom * factor, e.clientX, e.clientY);
      }
    };
    this.scrollerEl.addEventListener('wheel', this._onWheel, { passive: false });

    this._onKeyDown = (e) => {
      const inEditable = e.target.closest('input, textarea, [contenteditable="true"]');
      if (!inEditable && e.key.toLowerCase() === 'v' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        this.setReadMode(!this.readMode);
        return;
      }
      if (!inEditable && e.key.toLowerCase() === 'f' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        this.setFullscreen(!this.isFullscreen);
        return;
      }
      if (!inEditable && e.key === 'Escape' && this.isFullscreen && !document.getElementById('modal-root')?.children.length && !document.getElementById('popover-root')?.children.length) {
        this.setFullscreen(false);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !inEditable) {
        if (this.readMode) return;
        e.preventDefault();
        if (e.shiftKey) this.redo();
        else this.undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !inEditable) {
        if (this.readMode) return;
        e.preventDefault();
        this.redo();
        return;
      }
      if (inEditable) return;
      if (e.key === '+' || e.key === '=') {
        this.applyZoom(this.zoom * 1.15);
      } else if (e.key === '-') {
        this.applyZoom(this.zoom / 1.15);
      } else if (e.key === '0') {
        this.fitToWidth();
      } else if (e.key === '?') {
        openShortcutsModal();
      } else if (this.readMode) {
        return;
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (this.activeShapeCtrl?.selectedShapeId) {
          e.preventDefault();
          this.activeShapeCtrl.deleteSelectedShape();
        } else if (this.activeSelectionCtrl?.selection) {
          e.preventDefault();
          this.activeSelectionCtrl.deleteSelection();
        } else if (this.currentCtrl?.mediaLayer?.selectedId) {
          e.preventDefault();
          this.currentCtrl.mediaLayer.deleteItem(this.currentCtrl.mediaLayer.selectedId);
        }
      } else if (e.key.toLowerCase() === 'p') this.toolbar?.setTool('pen');
      else if (e.key.toLowerCase() === 'h') this.toolbar?.setTool('highlighter');
      else if (e.key.toLowerCase() === 's') this.toolbar?.setTool('tape');
      else if (e.key.toLowerCase() === 'e') this.toolbar?.setTool('eraser');
      else if (e.key.toLowerCase() === 'l') this.toolbar?.setTool('lasso');
      else if (e.key.toLowerCase() === 't') this.toolbar?.setTool('text');
      else if (e.key.toLowerCase() === 'r') this.toolbar?.setTool('laser');
      else if (e.key.toLowerCase() === 'g') this.toggleRuler();
    };

    this._onPaste = async (e) => {
      if (this.readMode) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const it of items) {
        if (it.type.startsWith('image/')) {
          const blob = it.getAsFile();
          if (blob) await this.insertImageBlob(blob, 'Pasted image');
          break;
        }
      }
    };

    this._onFullscreenChange = () => {
      if (!document.fullscreenElement && this.isFullscreen) {
        this.isFullscreen = false;
        this.mountEl.classList.remove('is-fullscreen');
        if (this._drawerBeforeFs !== null) {
          this.setDrawerOpen(this._drawerBeforeFs);
          this._drawerBeforeFs = null;
        }
        if (this.fullscreenBtn) {
          this.fullscreenBtn.innerHTML = '';
          this.fullscreenBtn.append(icon('maximize', 17));
          this.fullscreenBtn.classList.remove('active');
          this.fullscreenBtn.title = 'Full Screen (F)';
        }
      }
    };

    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('paste', this._onPaste);
    document.addEventListener('fullscreenchange', this._onFullscreenChange);
  }

  unbindGlobalEvents() {
    clearTimeout(this._sharpTimer);
    if (this._onScroll && this.scrollerEl) this.scrollerEl.removeEventListener('scroll', this._onScroll);
    if (this._onWheel && this.scrollerEl) this.scrollerEl.removeEventListener('wheel', this._onWheel);
    if (this._onTouchDown && this.scrollerEl) this.scrollerEl.removeEventListener('pointerdown', this._onTouchDown);
    if (this._onTouchMove) window.removeEventListener('pointermove', this._onTouchMove);
    if (this._onTouchEnd) {
      window.removeEventListener('pointerup', this._onTouchEnd);
      window.removeEventListener('pointercancel', this._onTouchEnd);
    }
    if (this._onKeyDown) window.removeEventListener('keydown', this._onKeyDown);
    if (this._onPaste) window.removeEventListener('paste', this._onPaste);
    if (this._onFullscreenChange) document.removeEventListener('fullscreenchange', this._onFullscreenChange);
  }
}
