// Note Editor View — Full tablet studio with canvas, page drawer, media overlay, toolbar, audio & export
import { el, uid, debounce, showToast, showBusy, deepClone } from '../utils.js';
import { icon } from '../icons.js';
import { store } from '../state.js';
import {
  getNote,
  getPagesForNote,
  putNote,
  putPage,
  deletePage,
  putAsset,
  createPageData
} from '../db.js';
import { CanvasEngine } from '../canvas/engine.js';
import { generateThumbnailDataUrl, clearImageCache } from '../canvas/renderer.js';
import { MediaLayer } from './mediaLayer.js';
import { FloatingToolbar } from './toolbar.js';
import { AudioDrawer } from './audio.js';
import { rasterizePdfToPages } from '../pdf/pdfManager.js';
import { exportNoteAsPdf, exportPageAsPng, exportSingleNoteBackup } from '../export/exporter.js';
import { openHandwritingToTextModal } from '../ocr/handwriting.js';
import { openCoverDesignerModal } from './covers.js';
import { syncManager } from '../sync/syncManager.js';
import {
  openModal,
  openPopover,
  closePopover,
  openTemplateModal,
  confirmDialog
} from './modals.js';

export class EditorView {
  constructor(mountEl, { onBack }) {
    this.mountEl = mountEl;
    this.onBack = onBack;

    this.note = null;
    this.pages = [];
    this.pageIndex = 0;
    this.pageThumbs = new Map();
    this.drawerOpen = window.innerWidth > 900;

    this.engine = null;
    this.mediaLayer = null;
    this.toolbar = null;
    this.audioDrawer = null;

    this.debouncedSave = debounce(() => this.persistCurrentPage(), 380);
    this.debouncedThumb = debounce(() => this.refreshCurrentThumb(), 650);
  }

  get currentPage() {
    return this.pages[this.pageIndex] || null;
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
      const p = createPageData(noteId, { template: note.defaultTemplate || 'lined', paperColor: note.defaultPaperColor || '#FFFFFF' });
      this.pages = [p];
      note.pageOrder = [p.id];
      await putPage(p);
      await putNote(note);
    }
    this.pageIndex = 0;
    this.pageThumbs.clear();

    this.renderShell();
    this.initEngines();
    await this.loadPage(0, true);
    await this.audioDrawer.load();
    this.updateAudioBadge();
    this.generateAllThumbs();
    this.bindGlobalKeys();
  }

  destroy() {
    this.debouncedSave.cancel();
    this.debouncedThumb.cancel();
    this.unbindGlobalKeys();
    this.engine?.destroy();
    this.mediaLayer?.destroy();
    this.toolbar?.destroy();
    this.audioDrawer?.destroy();
    clearImageCache();
    this.engine = null;
    this.mediaLayer = null;
    this.toolbar = null;
    this.audioDrawer = null;
  }

  async closeAndReturn() {
    if (this.note && this.currentPage) {
      await this.persistCurrentPage();
      await this.refreshCurrentThumb(true);
    }
    this.destroy();
    this.onBack();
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
      }
    });

    this.undoBtn = el('button', { class: 'icon-btn sm', title: 'Undo (Ctrl+Z)', disabled: true, onclick: () => this.engine?.undo() }, icon('undo', 18));
    this.redoBtn = el('button', { class: 'icon-btn sm', title: 'Redo (Ctrl+Y)', disabled: true, onclick: () => this.engine?.redo() }, icon('redo', 18));

    this.palmBtn = el('button', {
      class: `palm-pill ${store.palmRejection ? 'active' : ''}`,
      title: 'Palm rejection: when ON, stylus writes and finger pans/zooms',
      onclick: async () => {
        await store.updatePref('palmRejection', !store.palmRejection);
        this.palmBtn.classList.toggle('active', store.palmRejection);
        this.palmLabel.textContent = store.palmRejection ? 'Stylus Only' : 'Touch Draw';
        showToast(store.palmRejection ? 'Palm rejection ON — finger pans & zooms' : 'Touch draw ON — finger & stylus draw', 'info', 1800);
      }
    }, [
      icon('stylus', 15),
      this.palmLabel = el('span', { class: 'palm-label', text: store.palmRejection ? 'Stylus Only' : 'Touch Draw' })
    ]);

    this.zoomPill = el('button', {
      class: 'zoom-pill',
      title: 'Fit page to screen',
      text: '100%',
      onclick: () => this.engine?.fitToStage()
    });

    this.audioToggleBtn = el('button', {
      class: 'icon-btn sm',
      title: 'Audio memos',
      style: { position: 'relative' },
      onclick: () => this.audioDrawer?.toggle()
    }, icon('mic', 18));

    const moreBtn = el('button', {
      class: 'icon-btn sm',
      title: 'More options & export',
      onclick: () => this.openMoreMenu(moreBtn)
    }, icon('more', 19));

    const topbar = el('header', { class: 'editor-topbar' }, [
      el('button', { class: 'icon-btn sm', title: 'Back to library', onclick: () => this.closeAndReturn() }, icon('back', 20)),
      el('button', {
        class: `icon-btn sm ${this.drawerOpen ? 'active' : ''}`,
        title: 'Toggle pages sidebar',
        onclick: (e) => {
          this.drawerOpen = !this.drawerOpen;
          this.pageDrawerEl.classList.toggle('collapsed', !this.drawerOpen);
          e.currentTarget.classList.toggle('active', this.drawerOpen);
        }
      }, icon('pages', 18)),
      el('div', { class: 'editor-title-wrap' }, [this.titleInput, this.saveDot]),
      el('div', { class: 'editor-topbar-spacer' }),
      el('div', { class: 'editor-topbar-center' }, [this.undoBtn, this.redoBtn]),
      el('div', { class: 'editor-topbar-right' }, [
        this.palmBtn,
        this.zoomPill,
        this.audioToggleBtn,
        moreBtn
      ])
    ]);

    // Left Page Drawer
    this.pageListEl = el('div', { class: 'page-drawer-list' });
    this.pageDrawerEl = el('aside', { class: `page-drawer ${this.drawerOpen ? '' : 'collapsed'}` }, [
      el('div', { class: 'page-drawer-header' }, [
        el('span', { text: 'Pages' }),
        el('button', { class: 'icon-btn sm', title: 'Add page', onclick: () => this.addPageAfterCurrent() }, icon('pageAdd', 16))
      ]),
      this.pageListEl,
      el('div', { class: 'page-drawer-footer' }, [
        el('button', {
          class: 'btn btn-secondary btn-sm',
          style: { width: '100%' },
          onclick: () => this.addPageAfterCurrent()
        }, [icon('plus', 15), 'Add Page'])
      ])
    ]);

    // Layered Canvas Sheet
    this.bgCanvas = el('canvas', { id: 'canvas-bg' });
    this.inkCanvas = el('canvas', { id: 'canvas-ink' });
    this.mediaLayerEl = el('div', { class: 'media-layer' });
    this.liveCanvas = el('canvas', { id: 'canvas-live' });
    this.overlayCanvas = el('canvas', { id: 'canvas-overlay' });

    this.sheetEl = el('div', { class: 'page-sheet' }, [
      this.bgCanvas,
      this.inkCanvas,
      this.mediaLayerEl,
      this.liveCanvas,
      this.overlayCanvas
    ]);

    this.viewportEl = el('div', { class: 'canvas-viewport' }, this.sheetEl);
    this.stageEl = el('div', { class: 'canvas-stage' }, this.viewportEl);

    // Floating Lasso Selection Bar
    this.lassoBar = el('div', { class: 'lasso-bar hidden' }, [
      el('button', {
        title: 'Convert selected handwriting to editable text',
        onclick: () => this.convertHandwriting(true)
      }, [icon('sparkles', 14), 'To Text']),
      el('button', { onclick: () => this.engine?.duplicateSelection() }, [icon('copy', 14), 'Duplicate']),
      el('button', {
        onclick: (e) => {
          const colors = ['#111827', '#3B6EF5', '#DC2626', '#16A34A', '#7C3AED', '#D97706'];
          openPopover(e.currentTarget, el('div', { class: 'swatch-grid' }, colors.map((c) => el('button', {
            class: 'swatch',
            style: { background: c },
            onclick: () => { this.engine?.recolorSelection(c); closePopover(); }
          }))), { placement: 'top', align: 'center' });
        }
      }, 'Color'),
      el('button', { class: 'danger', onclick: () => this.engine?.deleteSelection() }, [icon('trash', 14), 'Delete'])
    ]);
    this.stageEl.appendChild(this.lassoBar);

    // Floating Page Nav Pill
    this.pageNavLabel = el('span', { text: '1 / 1' });
    const pageNav = el('div', { class: 'page-nav-pill' }, [
      el('button', { class: 'icon-btn sm', style: { width: '26px', height: '26px' }, title: 'Previous page', onclick: () => this.goPage(this.pageIndex - 1) }, icon('back', 15)),
      this.pageNavLabel,
      el('button', { class: 'icon-btn sm', style: { width: '26px', height: '26px' }, title: 'Next page', onclick: () => this.goPage(this.pageIndex + 1) }, icon('chevronRight', 15))
    ]);
    this.stageEl.appendChild(pageNav);

    const body = el('div', { class: 'editor-body' }, [this.pageDrawerEl, this.stageEl]);
    this.mountEl.append(topbar, body);
  }

  initEngines() {
    this.mediaLayer = new MediaLayer(this.mediaLayerEl, {
      getPage: () => this.currentPage,
      getZoom: () => this.engine?.zoom || 1,
      onBeforeMutate: () => this.engine?.pushSnapshot(),
      onChange: () => this.markDirty()
    });

    this.engine = new CanvasEngine({
      stageEl: this.stageEl,
      viewportEl: this.viewportEl,
      sheetEl: this.sheetEl,
      bgCanvas: this.bgCanvas,
      inkCanvas: this.inkCanvas,
      liveCanvas: this.liveCanvas,
      overlayCanvas: this.overlayCanvas,
      onChange: () => this.markDirty(),
      onZoomChange: (z) => { this.zoomPill.textContent = `${Math.round(z * 100)}%`; },
      onHistoryChange: ({ canUndo, canRedo }) => {
        this.undoBtn.disabled = !canUndo;
        this.redoBtn.disabled = !canRedo;
      },
      onSelectionChange: (rect) => this.updateLassoBar(rect),
      onRequestTextBox: (x, y) => {
        this.mediaLayer.addTextBox(x, y, '');
        this.syncMediaInteractivity();
      },
      onMediaRedraw: () => this.mediaLayer.render()
    });

    this.toolbar = new FloatingToolbar(this.stageEl, {
      onInsertImage: () => this.promptInsertImage(),
      onInsertSticker: (svg, w, h) => {
        this.mediaLayer.addStickerItem(svg, w, h);
        this.syncMediaInteractivity();
      },
      onToggleAudio: () => this.audioDrawer?.toggle(),
      onToolChange: () => {
        this.engine?.clearSelection();
        this.mediaLayer?.clearSelection();
        this.syncMediaInteractivity();
      }
    });
    this.syncMediaInteractivity();

    this.audioDrawer = new AudioDrawer(this.stageEl, {
      getNoteId: () => this.note?.id,
      onCountChange: async (cnt) => {
        if (!this.note) return;
        if (this.note.audioCount !== cnt) {
          this.note.audioCount = cnt;
          await putNote(this.note);
        }
        this.updateAudioBadge();
      }
    });
  }

  syncMediaInteractivity() {
    if (!this.mediaLayerEl) return;
    this.mediaLayerEl.classList.toggle('interactive', store.tool.activeTool === 'text');
  }

  updateAudioBadge() {
    const cnt = this.note?.audioCount || 0;
    this.audioToggleBtn.classList.toggle('active', cnt > 0);
    this.audioToggleBtn.title = cnt > 0 ? `Audio memos (${cnt})` : 'Audio memos';
  }

  updateLassoBar(rect) {
    if (!rect) {
      this.lassoBar.classList.add('hidden');
      return;
    }
    this.lassoBar.classList.remove('hidden');
    const left = Math.max(110, Math.min(this.stageEl.clientWidth - 110, rect.cx));
    const top = Math.max(54, rect.y - 12);
    this.lassoBar.style.left = `${left}px`;
    this.lassoBar.style.top = `${top}px`;
  }

  async loadPage(index, fit = false) {
    if (index < 0 || index >= this.pages.length) return;
    if (this.currentPage) await this.persistCurrentPage();
    this.pageIndex = index;
    const page = this.pages[index];
    await this.engine.setPage(page, true);
    if (fit) this.engine.fitToStage();
    this.pageNavLabel.textContent = `${this.pageIndex + 1} / ${this.pages.length}`;
    this.renderPageDrawer();
  }

  async goPage(index) {
    if (index < 0 || index >= this.pages.length) return;
    await this.loadPage(index, false);
  }

  markDirty() {
    this.saveDot.classList.add('saving');
    this.debouncedSave();
    this.debouncedThumb();
  }

  async persistCurrentPage() {
    const page = this.currentPage;
    if (!page || !this.note) return;
    await putPage(page);
    await this.persistNoteMeta();
    this.saveDot.classList.remove('saving');
    syncManager.schedulePush();
  }

  async persistNoteMeta() {
    if (!this.note) return;
    const textSnippets = [];
    for (const p of this.pages) {
      for (const it of p.items || []) {
        if (it.type === 'text' && it.text) textSnippets.push(it.text);
      }
    }
    this.note.updatedAt = Date.now();
    this.note.pageOrder = this.pages.map((p) => p.id);
    this.note.hasPdf = this.pages.some((p) => !!p.pdfBgId);
    this.note.searchText = `${this.note.title} ${(this.note.tags || []).join(' ')} ${textSnippets.join(' ')}`.toLowerCase().slice(0, 4000);
    await putNote(this.note);
  }

  async refreshCurrentThumb(forceSaveNote = false) {
    const page = this.currentPage;
    if (!page || !this.note) return;
    const dataUrl = await generateThumbnailDataUrl(page);
    if (dataUrl) {
      this.pageThumbs.set(page.id, dataUrl);
      const img = this.pageListEl.querySelector(`[data-thumb-id="${page.id}"]`);
      if (img) img.src = dataUrl;
      if (this.pageIndex === 0) {
        this.note.thumbnail = dataUrl;
        if (forceSaveNote) await putNote(this.note);
        else await putNote(this.note);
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

  renderPageDrawer() {
    this.pageListEl.innerHTML = '';
    this.pages.forEach((p, idx) => {
      const thumbSrc = this.pageThumbs.get(p.id) || '';
      const item = el('div', {
        class: `page-thumb-item ${idx === this.pageIndex ? 'active' : ''}`,
        onclick: () => this.goPage(idx)
      }, [
        el('div', { class: 'page-thumb-frame' }, [
          el('img', { 'data-thumb-id': p.id, src: thumbSrc, alt: `Page ${idx + 1}` })
        ]),
        el('div', { class: 'page-thumb-actions' }, [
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
        ]),
        el('span', { class: 'page-thumb-num', text: `${idx + 1}` })
      ]);
      this.pageListEl.appendChild(item);
    });
  }

  async addPageAfterCurrent(tplOpts = null) {
    const template = tplOpts?.template || this.currentPage?.template || this.note.defaultTemplate || 'lined';
    const paperColor = tplOpts?.paperColor || this.currentPage?.paperColor || this.note.defaultPaperColor || '#FFFFFF';
    const newPage = createPageData(this.note.id, { template, paperColor });
    const insertAt = this.pageIndex + 1;
    this.pages.splice(insertAt, 0, newPage);
    await putPage(newPage);
    await this.persistNoteMeta();
    const url = await generateThumbnailDataUrl(newPage);
    if (url) this.pageThumbs.set(newPage.id, url);
    await this.loadPage(insertAt, false);
    showToast(`Added page ${insertAt + 1}`, 'success', 1200);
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
    const url = await generateThumbnailDataUrl(copy);
    if (url) this.pageThumbs.set(copy.id, url);
    await this.loadPage(idx + 1, false);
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
    const [removed] = this.pages.splice(idx, 1);
    await deletePage(removed.id);
    this.pageThumbs.delete(removed.id);
    await this.persistNoteMeta();
    const nextIdx = Math.min(idx, this.pages.length - 1);
    await this.loadPage(nextIdx, false);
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
    this.mediaLayer.addImageItem(assetId, dims.w, dims.h);
    showToast('Image inserted', 'success', 1200);
  }

  promptAppendPdf() {
    const inp = document.getElementById('file-pdf-input');
    inp.value = '';
    inp.onchange = async () => {
      const file = inp.files?.[0];
      if (!file) return;
      const busy = showBusy('Importing PDF pages...');
      try {
        const pairs = await rasterizePdfToPages(file, this.note.id, (i, total) => busy.update(`Adding PDF page ${i} of ${total}...`));
        const insertAt = this.pageIndex + 1;
        for (let k = 0; k < pairs.length; k++) {
          const { page, asset } = pairs[k];
          await putAsset(asset);
          await putPage(page);
          this.pages.splice(insertAt + k, 0, page);
        }
        await this.persistNoteMeta();
        await this.loadPage(insertAt, true);
        this.generateAllThumbs();
        showToast(`Inserted ${pairs.length} PDF page${pairs.length === 1 ? '' : 's'}`, 'success');
      } catch (err) {
        showToast(err.message || 'Could not import PDF', 'error', 4500);
      } finally {
        busy.close();
      }
    };
    inp.click();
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

  convertHandwriting(selectedOnly = false) {
    const page = this.currentPage;
    if (!page) return;
    let strokes = page.strokes || [];
    if (selectedOnly && this.engine?.selection?.strokeIds?.size) {
      const ids = this.engine.selection.strokeIds;
      strokes = strokes.filter((s) => ids.has(s.id));
    }
    openHandwritingToTextModal({
      strokes,
      onInsertText: (text, bounds) => {
        this.mediaLayer.addTextBox(
          Math.max(24, Math.round(bounds.x)),
          Math.max(24, Math.round(bounds.y + bounds.h + 18)),
          text
        );
        this.syncMediaInteractivity();
      },
      onReplaceStrokes: (text, bounds, strokeIds) => {
        this.engine.pushSnapshot();
        page.strokes = page.strokes.filter((s) => !strokeIds.has(s.id));
        this.engine.clearSelection();
        this.engine.redrawInk();
        this.mediaLayer.addTextBox(Math.max(24, Math.round(bounds.x)), Math.max(24, Math.round(bounds.y)), text);
        this.syncMediaInteractivity();
        this.markDirty();
      }
    });
  }

  openMoreMenu(anchor) {
    const items = [
      el('button', {
        class: 'menu-item',
        onclick: () => {
          closePopover();
          openTemplateModal({
            title: 'Customize Page Template',
            currentTemplate: this.currentPage?.template,
            currentPaperColor: this.currentPage?.paperColor,
            currentOptions: this.currentPage?.templateOptions,
            onApply: async ({ template, paperColor, templateOptions }) => {
              this.currentPage.template = template;
              this.currentPage.paperColor = paperColor;
              this.currentPage.templateOptions = templateOptions;
              if (this.currentPage.pdfBgId) {
                const ok = await confirmDialog({
                  title: 'Replace PDF Background?',
                  message: 'Applying a paper template will replace the PDF background on this page.',
                  confirmLabel: 'Replace'
                });
                if (!ok) return;
                this.currentPage.pdfBgId = null;
              }
              await this.engine.refreshBackground();
              this.markDirty();
            }
          });
        }
      }, [icon('sliders', 16), 'Template & Line Settings']),
      el('button', {
        class: 'menu-item',
        onclick: () => {
          closePopover();
          this.convertHandwriting(false);
        }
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
          this.currentPage.infinite = !this.currentPage.infinite;
          if (this.currentPage.infinite) {
            this.currentPage.width = Math.max(this.currentPage.width, 3600);
            this.currentPage.height = Math.max(this.currentPage.height, 2800);
            this.note.mode = 'infinite';
          } else {
            this.currentPage.width = 900;
            this.currentPage.height = 1200;
            this.note.mode = 'pages';
          }
          this.engine.setPage(this.currentPage, false).then(() => this.engine.fitToStage());
          this.markDirty();
          showToast(this.currentPage.infinite ? 'Switched to Infinite Canvas' : 'Switched to Standard Page', 'info');
        }
      }, [icon('infinity', 16), this.currentPage?.infinite ? 'Switch to Standard Page' : 'Switch to Infinite Canvas']),
      el('button', {
        class: 'menu-item',
        onclick: () => { closePopover(); this.openTagsModal(); }
      }, [icon('tag', 16), 'Folder & Tags']),
      el('button', {
        class: 'menu-item',
        onclick: () => { closePopover(); this.promptAppendPdf(); }
      }, [icon('pdf', 16), 'Insert PDF Pages Here']),
      el('div', { class: 'menu-sep' }),
      el('button', {
        class: 'menu-item',
        onclick: async () => {
          closePopover();
          await this.persistCurrentPage();
          await exportPageAsPng(this.currentPage, this.note.title, this.pageIndex + 1);
        }
      }, [icon('image', 16), 'Export Page as PNG']),
      el('button', {
        class: 'menu-item',
        onclick: async () => {
          closePopover();
          await this.persistCurrentPage();
          await exportNoteAsPdf(this.note, this.pages);
        }
      }, [icon('download', 16), 'Export Notebook as PDF']),
      el('button', {
        class: 'menu-item',
        onclick: async () => {
          closePopover();
          await this.persistCurrentPage();
          await exportSingleNoteBackup(this.note.id);
        }
      }, [icon('copy', 16), 'Backup Note (.json)']),
      el('div', { class: 'menu-sep' }),
      el('button', {
        class: 'menu-item danger',
        onclick: async () => {
          closePopover();
          const ok = await confirmDialog({
            title: 'Clear This Page?',
            message: 'Remove all strokes, shapes, text boxes, and images from this page?',
            confirmLabel: 'Clear Page',
            danger: true
          });
          if (!ok) return;
          this.engine.pushSnapshot();
          this.currentPage.strokes = [];
          this.currentPage.shapes = [];
          this.currentPage.items = [];
          this.engine.redrawInk();
          this.mediaLayer.render();
          this.markDirty();
        }
      }, [icon('trash', 16), 'Clear Page Content'])
    ];
    openPopover(anchor, el('div', { class: 'menu-list' }, items), { align: 'right' });
  }

  bindGlobalKeys() {
    this._onKeyDown = (e) => {
      const inEditable = e.target.closest('input, textarea, [contenteditable="true"]');
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !inEditable) {
        e.preventDefault();
        if (e.shiftKey) this.engine?.redo();
        else this.engine?.undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !inEditable) {
        e.preventDefault();
        this.engine?.redo();
        return;
      }
      if (inEditable) return;

      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (this.engine?.selection) {
          e.preventDefault();
          this.engine.deleteSelection();
        } else if (this.mediaLayer?.selectedId) {
          e.preventDefault();
          this.mediaLayer.deleteItem(this.mediaLayer.selectedId);
        }
      } else if (e.key === '+' || e.key === '=') {
        this.engine?.setZoom(this.engine.zoom * 1.15);
      } else if (e.key === '-') {
        this.engine?.setZoom(this.engine.zoom / 1.15);
      } else if (e.key === '0') {
        this.engine?.fitToStage();
      } else if (e.key.toLowerCase() === 'p') {
        this.toolbar?.setTool('pen');
      } else if (e.key.toLowerCase() === 'h') {
        this.toolbar?.setTool('highlighter');
      } else if (e.key.toLowerCase() === 'e') {
        this.toolbar?.setTool('eraser');
      } else if (e.key.toLowerCase() === 'l') {
        this.toolbar?.setTool('lasso');
      } else if (e.key.toLowerCase() === 't') {
        this.toolbar?.setTool('text');
      }
    };

    this._onPaste = async (e) => {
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

    this._onDrop = async (e) => {
      e.preventDefault();
      const files = [...(e.dataTransfer?.files || [])];
      for (const f of files) {
        if (f.type.startsWith('image/')) {
          await this.insertImageBlob(f, f.name);
        } else if (f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')) {
          const busy = showBusy('Importing dropped PDF...');
          try {
            const pairs = await rasterizePdfToPages(f, this.note.id, (i, total) => busy.update(`Adding PDF page ${i} of ${total}...`));
            const insertAt = this.pageIndex + 1;
            for (let k = 0; k < pairs.length; k++) {
              await putAsset(pairs[k].asset);
              await putPage(pairs[k].page);
              this.pages.splice(insertAt + k, 0, pairs[k].page);
            }
            await this.persistNoteMeta();
            await this.loadPage(insertAt, true);
            this.generateAllThumbs();
            showToast(`Inserted ${pairs.length} PDF page${pairs.length === 1 ? '' : 's'}`, 'success');
          } catch (err) {
            showToast(err.message || 'Could not import PDF', 'error', 4500);
          } finally {
            busy.close();
          }
        }
      }
    };
    this._onDragOver = (e) => e.preventDefault();

    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('paste', this._onPaste);
    this.stageEl.addEventListener('dragover', this._onDragOver);
    this.stageEl.addEventListener('drop', this._onDrop);
  }

  unbindGlobalKeys() {
    if (this._onKeyDown) window.removeEventListener('keydown', this._onKeyDown);
    if (this._onPaste) window.removeEventListener('paste', this._onPaste);
    if (this._onDragOver && this.stageEl) this.stageEl.removeEventListener('dragover', this._onDragOver);
    if (this._onDrop && this.stageEl) this.stageEl.removeEventListener('drop', this._onDrop);
  }
}
