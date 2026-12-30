// Interactive DOM overlay for rich text boxes, images, and SVG stickers
import { el, uid } from '../utils.js';
import { icon } from '../icons.js';
import { getAsset } from '../db.js';

const FONT_MAP = {
  sans: 'var(--font-sans)',
  serif: 'var(--font-serif)',
  mono: 'var(--font-mono)',
  hand: 'var(--font-hand)'
};

export class MediaLayer {
  constructor(layerEl, opts) {
    this.layerEl = layerEl;
    this.getPage = opts.getPage;
    this.getZoom = opts.getZoom;
    this.onBeforeMutate = opts.onBeforeMutate || (() => {});
    this.onChange = opts.onChange || (() => {});

    this.selectedId = null;
    this.urlCache = new Map(); // assetId -> objectURL
    this.activeDrag = null;
    this.onSelectionChange = opts.onSelectionChange || (() => {});
    this.onOpenLink = opts.onOpenLink || (() => {});

    this._onStageDown = (e) => {
      if (!e.target.closest('.media-item') && !e.target.closest('.floating-toolbar, .popover-card, .lasso-bar') && this.selectedId) {
        this.selectedId = null;
        this.layerEl.classList.remove('editing');
        this.render();
        this.onSelectionChange(null);
      }
    };
    document.addEventListener('pointerdown', this._onStageDown);
  }

  destroy() {
    document.removeEventListener('pointerdown', this._onStageDown);
    for (const url of this.urlCache.values()) URL.revokeObjectURL(url);
    this.urlCache.clear();
  }

  clearSelection() {
    this.selectedId = null;
    this.layerEl.classList.remove('editing');
    this.render();
    this.onSelectionChange(null);
  }

  selectItem(id) {
    this.selectedId = id;
    this.layerEl.classList.toggle('editing', !!id);
    this.render();
    this.onSelectionChange(id);
  }

  async resolveAssetUrl(assetId) {
    if (!assetId) return '';
    if (this.urlCache.has(assetId)) return this.urlCache.get(assetId);
    const asset = await getAsset(assetId);
    if (!asset?.blob) return '';
    const url = URL.createObjectURL(asset.blob);
    this.urlCache.set(assetId, url);
    return url;
  }

  addTextBox(x, y, initialText = '') {
    const page = this.getPage();
    if (!page) return;
    this.onBeforeMutate();
    const item = {
      id: uid('it'),
      type: 'text',
      x,
      y,
      w: 260,
      h: 64,
      text: initialText,
      fontFamily: 'sans',
      fontSize: 20,
      color: '#1E293B',
      bold: false,
      italic: false,
      underline: false,
      bgColor: 'transparent',
      align: 'left'
    };
    page.items.push(item);
    this.selectedId = item.id;
    this.render();
    this.onChange();

    // Focus editable text right away
    requestAnimationFrame(() => {
      const node = this.layerEl.querySelector(`[data-item-id="${item.id}"] .text-editable`);
      if (node) node.focus();
    });
  }

  addImageItem(assetId, naturalW, naturalH) {
    const page = this.getPage();
    if (!page) return;
    this.onBeforeMutate();
    const maxW = Math.min(480, page.width * 0.62);
    const scale = Math.min(1, maxW / Math.max(1, naturalW));
    const w = Math.max(80, Math.round(naturalW * scale));
    const h = Math.max(60, Math.round(naturalH * scale));
    const item = {
      id: uid('it'),
      type: 'image',
      assetId,
      x: Math.round((page.width - w) / 2),
      y: Math.round(Math.min(200, (page.height - h) / 2)),
      w,
      h
    };
    page.items.push(item);
    this.selectedId = item.id;
    this.layerEl.classList.add('editing');
    this.render();
    this.onChange();
    this.onSelectionChange(item.id);
  }

  addStickerItem(svg, defaultW = 130, defaultH = 100) {
    const page = this.getPage();
    if (!page) return;
    this.onBeforeMutate();
    const item = {
      id: uid('it'),
      type: 'sticker',
      svg,
      x: Math.round((page.width - defaultW) / 2),
      y: Math.round(Math.min(240, (page.height - defaultH) / 2)),
      w: defaultW,
      h: defaultH
    };
    page.items.push(item);
    this.selectedId = item.id;
    this.layerEl.classList.add('editing');
    this.render();
    this.onChange();
    this.onSelectionChange(item.id);
  }

  addTableItem(rows = 3, cols = 3) {
    const page = this.getPage();
    if (!page) return;
    this.onBeforeMutate();
    const r = Math.max(1, Math.min(15, rows));
    const c = Math.max(1, Math.min(12, cols));
    const w = Math.min(page.width - 80, Math.max(260, c * 140));
    const h = Math.max(100, r * 48);
    const cells = Array.from({ length: r }, (_, ri) =>
      Array.from({ length: c }, (_, ci) => (ri === 0 ? `Header ${ci + 1}` : ''))
    );
    const item = {
      id: uid('tbl'),
      type: 'table',
      x: Math.round((page.width - w) / 2),
      y: Math.round(Math.min(180, (page.height - h) / 2)),
      w,
      h,
      rows: r,
      cols: c,
      cells,
      headerRow: true,
      headerBg: 'rgba(59, 110, 245, 0.14)',
      borderColor: '#64748B',
      borderWidth: 1.5,
      bgColor: 'transparent',
      textColor: '#1E293B',
      fontSize: 15
    };
    page.items.push(item);
    this.selectedId = item.id;
    this.layerEl.classList.add('editing');
    this.render();
    this.onChange();
    this.onSelectionChange(item.id);
  }

  addLinkItem({ label, targetType, targetId, pageIndex = 0 }) {
    const page = this.getPage();
    if (!page) return;
    this.onBeforeMutate();
    const w = Math.min(340, Math.max(170, String(label || '').length * 8.5 + 54));
    const item = {
      id: uid('lnk'),
      type: 'link',
      label: label || (targetType === 'page' ? `Go to Page ${pageIndex + 1}` : 'Open Note'),
      targetType, // 'page' | 'note'
      targetId: targetId || null,
      pageIndex,
      x: Math.round((page.width - w) / 2),
      y: 96,
      w,
      h: 40
    };
    page.items.push(item);
    this.selectedId = item.id;
    this.layerEl.classList.add('editing');
    this.render();
    this.onChange();
    this.onSelectionChange(item.id);
  }

  render() {
    const page = this.getPage();
    this.layerEl.innerHTML = '';
    if (!page) return;

    for (const item of page.items || []) {
      const node = this.buildItemEl(item);
      if (node) this.layerEl.appendChild(node);
    }
  }

  buildItemEl(item) {
    const isSel = item.id === this.selectedId;
    const baseCls = `media-item media-item-${item.type} ${isSel ? 'selected' : ''}`;

    const wrapper = el('div', {
      class: baseCls,
      'data-item-id': item.id,
      style: {
        left: `${item.x}px`,
        top: `${item.y}px`,
        width: `${item.w}px`,
        height: item.type === 'text' ? 'auto' : `${item.h}px`,
        minHeight: item.type === 'text' ? `${item.h}px` : undefined,
        background: item.type === 'text' ? (item.bgColor || 'transparent') : undefined
      }
    });

    // Select & drag
    wrapper.addEventListener('pointerdown', (e) => {
      if (this.layerEl.classList.contains('read-only')) return;
      if (e.target.closest('.media-handle-resize, .media-item-bar, .text-editable')) return;
      e.stopPropagation();
      this.selectedId = item.id;
      this.startDrag(e, item, wrapper);
      this.renderSelectionVisuals();
    });

    if (item.type === 'text') {
      const edit = el('div', {
        class: 'text-editable',
        contenteditable: 'true',
        spellcheck: 'false',
        style: {
          fontFamily: FONT_MAP[item.fontFamily] || FONT_MAP.sans,
          fontSize: `${item.fontSize || 18}px`,
          color: item.color || '#1E293B',
          fontWeight: item.bold ? '700' : '400',
          fontStyle: item.italic ? 'italic' : 'normal',
          textDecoration: item.underline ? 'underline' : 'none',
          textAlign: item.align || 'left'
        }
      });
      edit.innerText = item.text || '';
      edit.addEventListener('focus', () => {
        if (this.selectedId !== item.id) {
          this.selectedId = item.id;
          this.renderSelectionVisuals();
        }
      });
      edit.addEventListener('pointerdown', (e) => e.stopPropagation());
      edit.addEventListener('input', () => {
        item.text = edit.innerText;
        item.h = Math.max(40, wrapper.offsetHeight);
        this.onChange();
      });
      wrapper.appendChild(edit);
      wrapper.appendChild(this.buildTextBar(item));
    } else if (item.type === 'image') {
      const img = el('img', { alt: 'Inserted image', draggable: 'false' });
      this.resolveAssetUrl(item.assetId).then((url) => { img.src = url; });
      wrapper.appendChild(img);
      wrapper.appendChild(this.buildSimpleBar(item));
    } else if (item.type === 'sticker') {
      wrapper.insertAdjacentHTML('beforeend', item.svg || '');
      wrapper.appendChild(this.buildSimpleBar(item));
    } else if (item.type === 'table') {
      wrapper.appendChild(this.buildTableContent(item, wrapper));
      wrapper.appendChild(this.buildTableBar(item, wrapper));
      // Independent edge resize handles (width-only and height-only!)
      const handleE = el('div', { class: 'media-handle-edge-e', title: 'Resize width' });
      handleE.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        this.startResize(e, item, wrapper, 'e');
      });
      const handleS = el('div', { class: 'media-handle-edge-s', title: 'Resize height' });
      handleS.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        this.startResize(e, item, wrapper, 's');
      });
      wrapper.append(handleE, handleS);
    } else if (item.type === 'link') {
      const btn = el('button', {
        class: 'media-link-pill',
        type: 'button',
        title: `Open link: ${item.label || ''}`,
        onclick: (e) => {
          if (e.detail >= 2 || !this.layerEl.classList.contains('interactive')) {
            e.stopPropagation();
            this.onOpenLink(item);
          }
        }
      }, [
        icon('link', 14),
        el('span', { class: 'media-link-text', text: item.label || 'Open Link' }),
        el('span', { class: 'media-link-arrow', text: '↗' })
      ]);
      wrapper.appendChild(btn);
      wrapper.appendChild(this.buildSimpleBar(item));
    }

    // Corner resize handle (free width & height for table/text, aspect-ratio for image/sticker)
    const handle = el('div', { class: 'media-handle-resize', title: 'Resize' });
    handle.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.startResize(e, item, wrapper, 'se');
    });
    wrapper.appendChild(handle);

    return wrapper;
  }

  renderSelectionVisuals() {
    this.layerEl.querySelectorAll('.media-item').forEach((n) => {
      n.classList.toggle('selected', n.getAttribute('data-item-id') === this.selectedId);
    });
  }

  buildTextBar(item) {
    const fonts = ['sans', 'serif', 'mono', 'hand'];
    const bar = el('div', { class: 'media-item-bar' }, [
      el('button', {
        class: `media-bar-btn ${item.bold ? 'active' : ''}`,
        title: 'Bold',
        onclick: (e) => { e.stopPropagation(); this.onBeforeMutate(); item.bold = !item.bold; this.render(); this.onChange(); }
      }, icon('bold', 14)),
      el('button', {
        class: `media-bar-btn ${item.italic ? 'active' : ''}`,
        title: 'Italic',
        onclick: (e) => { e.stopPropagation(); this.onBeforeMutate(); item.italic = !item.italic; this.render(); this.onChange(); }
      }, icon('italic', 14)),
      el('button', {
        class: `media-bar-btn ${item.underline ? 'active' : ''}`,
        title: 'Underline',
        onclick: (e) => { e.stopPropagation(); this.onBeforeMutate(); item.underline = !item.underline; this.render(); this.onChange(); }
      }, icon('underline', 14)),
      el('button', {
        class: 'media-bar-btn',
        title: 'Smaller text',
        text: 'A-',
        onclick: (e) => { e.stopPropagation(); this.onBeforeMutate(); item.fontSize = Math.max(11, (item.fontSize || 18) - 2); this.render(); this.onChange(); }
      }),
      el('button', {
        class: 'media-bar-btn',
        title: 'Larger text',
        text: 'A+',
        onclick: (e) => { e.stopPropagation(); this.onBeforeMutate(); item.fontSize = Math.min(72, (item.fontSize || 18) + 2); this.render(); this.onChange(); }
      }),
      el('button', {
        class: 'media-bar-btn',
        title: 'Cycle font',
        text: 'F',
        onclick: (e) => {
          e.stopPropagation();
          this.onBeforeMutate();
          const idx = fonts.indexOf(item.fontFamily || 'sans');
          item.fontFamily = fonts[(idx + 1) % fonts.length];
          this.render();
          this.onChange();
        }
      }),
      el('button', {
        class: `media-bar-btn ${item.bgColor && item.bgColor !== 'transparent' ? 'active' : ''}`,
        title: 'Toggle card tint',
        text: 'Bg',
        onclick: (e) => {
          e.stopPropagation();
          this.onBeforeMutate();
          const bgs = ['transparent', 'rgba(254, 249, 195, 0.85)', 'rgba(219, 234, 254, 0.8)', 'rgba(241, 245, 249, 0.88)'];
          const i = bgs.indexOf(item.bgColor || 'transparent');
          item.bgColor = bgs[(i + 1) % bgs.length];
          this.render();
          this.onChange();
        }
      }),
      el('input', {
        type: 'color',
        value: item.color || '#1E293B',
        title: 'Text color',
        style: { width: '24px', height: '24px', border: 'none', background: 'transparent', padding: '0', cursor: 'pointer' },
        oninput: (e) => {
          item.color = e.target.value;
          const ed = this.layerEl.querySelector(`[data-item-id="${item.id}"] .text-editable`);
          if (ed) ed.style.color = item.color;
          this.onChange();
        }
      }),
      el('button', {
        class: 'media-bar-btn danger',
        title: 'Delete',
        onclick: (e) => { e.stopPropagation(); this.deleteItem(item.id); }
      }, icon('trash', 14))
    ]);
    bar.addEventListener('pointerdown', (e) => e.stopPropagation());
    return bar;
  }

  buildTableContent(item, wrapper) {
    const rows = Math.max(1, item.rows || 3);
    const cols = Math.max(1, item.cols || 3);
    const cells = item.cells || [];
    const bw = Math.max(1, item.borderWidth || 1.5);
    const bc = item.borderColor || '#94A3B8';

    // Use CSS Grid (NOT HTML <table>) so width & height resize 100% freely and independently!
    const grid = el('div', {
      class: 'sn-table-grid',
      style: {
        gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
        background: item.bgColor || '#FFFFFF',
        color: item.textColor || '#1E293B',
        fontSize: `${item.fontSize || 15}px`,
        borderTop: `${bw}px solid ${bc}`,
        borderLeft: `${bw}px solid ${bc}`
      }
    });

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const isHdr = item.headerRow !== false && r === 0;
        const cell = el('div', {
          class: 'sn-table-cell',
          contenteditable: 'true',
          spellcheck: 'false',
          style: {
            borderRight: `${bw}px solid ${bc}`,
            borderBottom: `${bw}px solid ${bc}`,
            background: isHdr ? (item.headerBg || 'rgba(59, 110, 245, 0.14)') : 'transparent',
            fontWeight: isHdr ? '700' : '400'
          }
        });
        cell.innerText = (cells[r] && cells[r][c]) || '';

        // Smart drag-vs-edit: dragging an unfocused cell (> 4px) moves the WHOLE table smoothly;
        // simple tap focuses the cell to edit its text!
        cell.addEventListener('pointerdown', (e) => {
          if (document.activeElement === cell) {
            e.stopPropagation();
            return;
          }
          e.stopPropagation();
          this.selectedId = item.id;
          this.renderSelectionVisuals();
          const startX = e.clientX;
          const startY = e.clientY;
          const origX = item.x;
          const origY = item.y;
          const zoom = this.getZoom();
          let dragging = false;

          const onMove = (ev) => {
            const dx = (ev.clientX - startX) / zoom;
            const dy = (ev.clientY - startY) / zoom;
            if (!dragging && Math.hypot(dx, dy) > 4) {
              dragging = true;
              this.onBeforeMutate();
            }
            if (dragging) {
              item.x = Math.round(origX + dx);
              item.y = Math.round(origY + dy);
              wrapper.style.left = `${item.x}px`;
              wrapper.style.top = `${item.y}px`;
            }
          };
          const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            if (dragging) this.onChange();
            else cell.focus();
          };
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
        });

        cell.addEventListener('focus', () => {
          if (this.selectedId !== item.id) {
            this.selectedId = item.id;
            this.renderSelectionVisuals();
          }
        });
        cell.addEventListener('input', () => {
          if (!item.cells) item.cells = [];
          while (item.cells.length <= r) item.cells.push([]);
          item.cells[r][c] = cell.innerText;
          this.onChange();
        });
        grid.appendChild(cell);
      }
    }
    return grid;
  }

  buildTableBar(item, wrapper) {
    const syncCells = () => {
      if (!item.cells) item.cells = [];
      while (item.cells.length < item.rows) item.cells.push(Array(item.cols).fill(''));
      item.cells.length = item.rows;
      for (let r = 0; r < item.rows; r++) {
        if (!Array.isArray(item.cells[r])) item.cells[r] = [];
        while (item.cells[r].length < item.cols) item.cells[r].push('');
        item.cells[r].length = item.cols;
      }
    };

    const moveHandle = el('div', {
      class: 'media-bar-move',
      title: 'Drag to move table'
    }, [icon('grip', 12), 'Move']);
    moveHandle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.startDrag(e, item, wrapper);
    });

    const bar = el('div', { class: 'media-item-bar' }, [
      moveHandle,
      el('button', {
        class: 'media-bar-btn', title: 'Add row', text: '+R',
        onclick: (e) => {
          e.stopPropagation();
          this.onBeforeMutate();
          item.rows = Math.min(15, (item.rows || 3) + 1);
          item.h = Math.round(item.h + 44);
          syncCells(); this.render(); this.onChange();
        }
      }),
      el('button', {
        class: 'media-bar-btn', title: 'Remove last row', text: '−R',
        onclick: (e) => {
          e.stopPropagation();
          if ((item.rows || 3) <= 1) return;
          this.onBeforeMutate();
          item.rows -= 1;
          item.h = Math.max(48, Math.round(item.h - 40));
          syncCells(); this.render(); this.onChange();
        }
      }),
      el('button', {
        class: 'media-bar-btn', title: 'Add column', text: '+C',
        onclick: (e) => {
          e.stopPropagation();
          this.onBeforeMutate();
          item.cols = Math.min(12, (item.cols || 3) + 1);
          item.w = Math.min(860, Math.round(item.w + 110));
          syncCells(); this.render(); this.onChange();
        }
      }),
      el('button', {
        class: 'media-bar-btn', title: 'Remove last column', text: '−C',
        onclick: (e) => {
          e.stopPropagation();
          if ((item.cols || 3) <= 1) return;
          this.onBeforeMutate();
          item.cols -= 1;
          item.w = Math.max(120, Math.round(item.w - 90));
          syncCells(); this.render(); this.onChange();
        }
      }),
      el('button', {
        class: `media-bar-btn ${item.headerRow !== false ? 'active' : ''}`,
        title: 'Toggle header row', text: 'Hdr',
        onclick: (e) => {
          e.stopPropagation();
          this.onBeforeMutate();
          item.headerRow = item.headerRow === false;
          this.render(); this.onChange();
        }
      }),
      el('button', {
        class: `media-bar-btn ${item.bgColor === '#FFFFFF' ? 'active' : ''}`,
        title: 'Toggle transparent vs white table background',
        text: item.bgColor === '#FFFFFF' ? 'Solid' : 'Clear',
        onclick: (e) => {
          e.stopPropagation();
          this.onBeforeMutate();
          item.bgColor = item.bgColor === '#FFFFFF' ? 'transparent' : '#FFFFFF';
          this.render(); this.onChange();
        }
      }),
      el('button', {
        class: 'media-bar-btn',
        title: 'Cycle header tint', text: 'Tint',
        onclick: (e) => {
          e.stopPropagation();
          this.onBeforeMutate();
          const tints = [
            'rgba(59, 110, 245, 0.14)',
            'rgba(16, 185, 129, 0.15)',
            'rgba(245, 158, 11, 0.18)',
            'rgba(239, 68, 68, 0.14)',
            'rgba(139, 92, 246, 0.15)',
            'rgba(15, 23, 42, 0.08)'
          ];
          const i = tints.indexOf(item.headerBg || tints[0]);
          item.headerBg = tints[(i + 1) % tints.length];
          this.render(); this.onChange();
        }
      }),
      el('input', {
        type: 'color',
        value: item.borderColor || '#94A3B8',
        title: 'Border color',
        style: { width: '24px', height: '24px', border: 'none', background: 'transparent', padding: '0', cursor: 'pointer' },
        oninput: (e) => {
          item.borderColor = e.target.value;
          this.render(); this.onChange();
        }
      }),
      el('button', {
        class: 'media-bar-btn',
        title: 'Duplicate table',
        onclick: (e) => {
          e.stopPropagation();
          const page = this.getPage();
          if (!page) return;
          this.onBeforeMutate();
          const clone = { ...item, id: uid('tbl'), x: item.x + 24, y: item.y + 24, cells: JSON.parse(JSON.stringify(item.cells || [])) };
          page.items.push(clone);
          this.selectedId = clone.id;
          this.render(); this.onChange();
        }
      }, icon('copy', 14)),
      el('button', {
        class: 'media-bar-btn danger',
        title: 'Delete table',
        onclick: (e) => { e.stopPropagation(); this.deleteItem(item.id); }
      }, icon('trash', 14))
    ]);
    bar.addEventListener('pointerdown', (e) => e.stopPropagation());
    return bar;
  }

  buildSimpleBar(item) {
    const bar = el('div', { class: 'media-item-bar' }, [
      el('button', {
        class: 'media-bar-btn',
        title: 'Duplicate',
        onclick: (e) => {
          e.stopPropagation();
          const page = this.getPage();
          if (!page) return;
          this.onBeforeMutate();
          const clone = { ...item, id: uid('it'), x: item.x + 22, y: item.y + 22 };
          page.items.push(clone);
          this.selectedId = clone.id;
          this.render();
          this.onChange();
        }
      }, icon('copy', 14)),
      el('button', {
        class: 'media-bar-btn danger',
        title: 'Delete',
        onclick: (e) => { e.stopPropagation(); this.deleteItem(item.id); }
      }, icon('trash', 14))
    ]);
    bar.addEventListener('pointerdown', (e) => e.stopPropagation());
    return bar;
  }

  deleteItem(id) {
    const page = this.getPage();
    if (!page) return;
    this.onBeforeMutate();
    page.items = page.items.filter((i) => i.id !== id);
    if (this.selectedId === id) this.selectedId = null;
    this.render();
    this.onChange();
  }

  startDrag(e, item, wrapper) {
    const zoom = this.getZoom();
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = item.x;
    const origY = item.y;
    let moved = false;

    const onMove = (ev) => {
      const dx = (ev.clientX - startX) / zoom;
      const dy = (ev.clientY - startY) / zoom;
      if (!moved && Math.hypot(dx, dy) > 2) {
        moved = true;
        this.onBeforeMutate();
      }
      if (!moved) return;
      item.x = Math.round(origX + dx);
      item.y = Math.round(origY + dy);
      wrapper.style.left = `${item.x}px`;
      wrapper.style.top = `${item.y}px`;
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (moved) this.onChange();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  startResize(e, item, wrapper, axis = 'se') {
    this.onBeforeMutate();
    const zoom = this.getZoom();
    const startX = e.clientX;
    const startY = e.clientY;
    const origW = item.w;
    const origH = item.h;
    const aspect = origH / Math.max(1, origW);

    const onMove = (ev) => {
      const dx = (ev.clientX - startX) / zoom;
      const dy = (ev.clientY - startY) / zoom;
      if (item.type === 'table') {
        if (axis === 'e' || axis === 'se') {
          item.w = Math.max(100, Math.round(origW + dx));
          wrapper.style.width = `${item.w}px`;
        }
        if (axis === 's' || axis === 'se') {
          item.h = Math.max(44, Math.round(origH + dy));
          wrapper.style.height = `${item.h}px`;
        }
      } else if (item.type === 'text') {
        item.w = Math.max(60, Math.round(origW + dx));
        item.h = Math.max(38, Math.round(origH + dy));
        wrapper.style.width = `${item.w}px`;
        wrapper.style.minHeight = `${item.h}px`;
      } else {
        const nextW = Math.max(60, Math.round(origW + dx));
        item.w = nextW;
        item.h = Math.max(40, Math.round(nextW * aspect));
        wrapper.style.width = `${item.w}px`;
        wrapper.style.height = `${item.h}px`;
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      this.onChange();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }
}

