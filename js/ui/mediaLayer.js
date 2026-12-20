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

    this._onStageDown = (e) => {
      if (!e.target.closest('.media-item') && this.selectedId) {
        this.selectedId = null;
        this.render();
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
    this.render();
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
    this.render();
    this.onChange();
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
    this.render();
    this.onChange();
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
    }

    // Resize handle
    const handle = el('div', { class: 'media-handle-resize', title: 'Resize' });
    handle.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.startResize(e, item, wrapper);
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

  startResize(e, item, wrapper) {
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
      const nextW = Math.max(60, Math.round(origW + dx));
      item.w = nextW;
      if (item.type === 'text') {
        item.h = Math.max(38, Math.round(origH + dy));
        wrapper.style.width = `${item.w}px`;
        wrapper.style.minHeight = `${item.h}px`;
      } else {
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

