// Samsung Notes style floating & dockable drawing toolbar with rich tool popovers
import { el } from '../utils.js';
import { icon } from '../icons.js';
import { store } from '../state.js';
import { renderPreviewStroke } from '../canvas/ink.js';
import { SHAPE_LIST } from '../canvas/shapes.js';
import { STICKER_PACKS } from './stickers.js';
import { openPopover, closePopover } from './modals.js';

export class FloatingToolbar {
  constructor(mountEl, opts) {
    this.mountEl = mountEl;
    this.onInsertImage = opts.onInsertImage;
    this.onInsertSticker = opts.onInsertSticker;
    this.onToggleAudio = opts.onToggleAudio;
    this.onToolChange = opts.onToolChange || (() => {});

    this.el = el('div', { class: 'floating-toolbar', role: 'toolbar', 'aria-label': 'Drawing tools' });
    this.mountEl.appendChild(this.el);

    this.enableDragging();
    this.render();
  }

  destroy() {
    closePopover();
    this.el.remove();
  }

  setTool(toolId, anchorBtn = null) {
    const wasSame = store.tool.activeTool === toolId;
    store.tool.activeTool = toolId;
    store.saveTool();
    this.render();
    this.onToolChange(toolId);

    if (wasSame && anchorBtn) {
      if (toolId === 'pen') this.openPenPopover(anchorBtn);
      else if (toolId === 'pencil') this.openPencilPopover(anchorBtn);
      else if (toolId === 'highlighter') this.openHighlighterPopover(anchorBtn);
      else if (toolId === 'eraser') this.openEraserPopover(anchorBtn);
      else if (toolId === 'shape') this.openShapePopover(anchorBtn);
    }
  }

  enableDragging() {
    // Allow user to slide the floating toolbar smoothly along bottom/top if desired
    let dragging = false;
    let startX = 0, startY = 0, origLeft = 0, origTop = 0;

    this.el.addEventListener('pointerdown', (e) => {
      if (!e.target.closest('.tb-drag-handle')) return;
      e.preventDefault();
      dragging = true;
      const r = this.el.getBoundingClientRect();
      const pr = this.mountEl.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      origLeft = r.left - pr.left;
      origTop = r.top - pr.top;
      this.el.style.transform = 'none';
      this.el.style.bottom = 'auto';
      this.el.style.left = `${origLeft}px`;
      this.el.style.top = `${origTop}px`;
    });

    window.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const pr = this.mountEl.getBoundingClientRect();
      const r = this.el.getBoundingClientRect();
      const nx = Math.max(8, Math.min(pr.width - r.width - 8, origLeft + (e.clientX - startX)));
      const ny = Math.max(8, Math.min(pr.height - r.height - 8, origTop + (e.clientY - startY)));
      this.el.style.left = `${nx}px`;
      this.el.style.top = `${ny}px`;
    });

    window.addEventListener('pointerup', () => { dragging = false; });
  }

  render() {
    const t = store.tool;
    this.el.innerHTML = '';

    const dragHandle = el('div', { class: 'tb-drag-handle', title: 'Drag toolbar' }, icon('grip', 14));

    const toolBtn = (id, iconName, title, badge = null, dotColor = null) => {
      const btn = el('button', {
        class: `tool-btn ${t.activeTool === id ? 'active' : ''}`,
        title,
        onclick: () => this.setTool(id, btn)
      }, [
        icon(iconName, 20),
        dotColor ? el('span', { style: { position: 'absolute', bottom: '5px', left: '50%', transform: 'translateX(-50%)', width: '16px', height: '3px', borderRadius: '2px', background: dotColor } }) : null,
        badge ? el('span', { class: 'tool-size-badge', text: badge }) : null
      ]);
      return btn;
    };

    const sep = () => el('div', { class: 'tb-sep' });

    // Quick color swatches matching current tool
    const activeColor = t.activeTool === 'highlighter' ? t.highlighter.color
      : t.activeTool === 'pencil' ? t.pencil.color
        : t.activeTool === 'shape' ? t.shape.color
          : t.pen.color;
    const palette = t.activeTool === 'highlighter' ? store.highlighterFavorites.slice(0, 5) : ['#111827', '#3B6EF5', '#DC2626', '#16A34A', '#7C3AED'];
    const quickColors = el('div', { class: 'quick-colors' }, palette.map((c) => el('button', {
      class: `q-color ${activeColor.toLowerCase() === c.toLowerCase() ? 'active' : ''}`,
      style: { background: c },
      title: `Color ${c}`,
      onclick: () => {
        if (t.activeTool === 'highlighter') t.highlighter.color = c;
        else if (t.activeTool === 'pencil') t.pencil.color = c;
        else if (t.activeTool === 'shape') t.shape.color = c;
        else { t.pen.color = c; t.activeTool = 'pen'; }
        store.saveTool();
        this.render();
      }
    })));

    const stickerBtn = el('button', {
      class: 'tool-btn',
      title: 'Insert sticker',
      onclick: () => this.openStickerPopover(stickerBtn)
    }, icon('sticker', 20));

    this.el.append(
      dragHandle,
      toolBtn('pen', 'pen', 'Pen (tap again for styles & size)', null, t.pen.color),
      toolBtn('pencil', 'pencil', 'Pencil (tap again for options)', null, t.pencil.color),
      toolBtn('highlighter', 'highlighter', 'Highlighter (tap again for options)', null, t.highlighter.color),
      toolBtn('eraser', 'eraser', 'Eraser (tap again for stroke/area mode)'),
      toolBtn('lasso', 'lasso', 'Lasso select & move'),
      toolBtn('shape', 'shapes', 'Shapes (tap again to pick shape)'),
      sep(),
      quickColors,
      sep(),
      toolBtn('text', 'text', 'Add text box'),
      el('button', { class: 'tool-btn', title: 'Insert image', onclick: () => this.onInsertImage?.() }, icon('image', 20)),
      stickerBtn,
      el('button', { class: 'tool-btn', title: 'Audio memos', onclick: () => this.onToggleAudio?.() }, icon('mic', 20)),
      sep(),
      toolBtn('hand', 'hand', 'Pan & zoom hand tool')
    );
  }

  openPenPopover(anchor) {
    const p = store.tool.pen;
    const preview = el('canvas', { width: '240', height: '48' });
    const redraw = () => renderPreviewStroke(preview, 'pen', p.style, p.color, p.size, p.opacity);
    redraw();

    const styles = [
      { id: 'fountain', label: 'Fountain' },
      { id: 'ballpoint', label: 'Ballpoint' },
      { id: 'brush', label: 'Brush' },
      { id: 'calligraphy', label: 'Calligraphy' }
    ];

    const styleGrid = el('div', { class: 'pen-style-grid' });
    const renderStyles = () => {
      styleGrid.innerHTML = '';
      for (const s of styles) {
        styleGrid.appendChild(el('button', {
          class: `pen-style-btn ${p.style === s.id ? 'active' : ''}`,
          text: s.label,
          onclick: () => { p.style = s.id; store.saveTool(); renderStyles(); redraw(); this.render(); }
        }));
      }
    };
    renderStyles();

    const sizeLabel = el('span', { style: { fontWeight: '700', fontSize: '12px' }, text: `${p.size}px` });
    const sizeSlider = el('input', {
      class: 'range',
      type: 'range',
      min: '1.5',
      max: '18',
      step: '0.5',
      value: p.size,
      oninput: (e) => {
        p.size = parseFloat(e.target.value);
        sizeLabel.textContent = `${p.size}px`;
        redraw();
        store.saveTool();
      }
    });

    const swatches = el('div', { class: 'swatch-grid' });
    const renderSwatches = () => {
      swatches.innerHTML = '';
      for (const c of store.colorFavorites) {
        swatches.appendChild(el('button', {
          class: `swatch ${p.color.toLowerCase() === c.toLowerCase() ? 'active' : ''}`,
          style: { background: c },
          onclick: () => { p.color = c; store.saveTool(); renderSwatches(); redraw(); this.render(); }
        }));
      }
      swatches.appendChild(el('input', {
        type: 'color',
        value: p.color,
        title: 'Custom color',
        style: { width: '28px', height: '28px', border: 'none', background: 'none', padding: '0', cursor: 'pointer' },
        oninput: (e) => { p.color = e.target.value; store.saveTool(); renderSwatches(); redraw(); this.render(); }
      }));
    };
    renderSwatches();

    const wrap = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', width: '248px' } }, [
      el('div', { class: 'stroke-preview-box' }, preview),
      styleGrid,
      el('div', { class: 'field' }, [
        el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [
          el('span', { class: 'field-label', text: 'Thickness' }),
          sizeLabel
        ]),
        sizeSlider
      ]),
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Ink Color' }),
        swatches
      ])
    ]);
    openPopover(anchor, wrap, { placement: 'top', align: 'center' });
  }

  openPencilPopover(anchor) {
    const p = store.tool.pencil;
    const preview = el('canvas', { width: '240', height: '48' });
    const redraw = () => renderPreviewStroke(preview, 'pencil', 'pencil', p.color, p.size, p.opacity);
    redraw();

    const sizeLabel = el('span', { style: { fontWeight: '700', fontSize: '12px' }, text: `${p.size}px` });
    const wrap = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', width: '240px' } }, [
      el('div', { class: 'stroke-preview-box' }, preview),
      el('div', { class: 'field' }, [
        el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [
          el('span', { class: 'field-label', text: 'Lead Size' }),
          sizeLabel
        ]),
        el('input', {
          class: 'range',
          type: 'range',
          min: '2',
          max: '18',
          step: '0.5',
          value: p.size,
          oninput: (e) => { p.size = parseFloat(e.target.value); sizeLabel.textContent = `${p.size}px`; redraw(); store.saveTool(); }
        })
      ]),
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Graphite Tone' }),
        el('div', { class: 'swatch-grid' }, ['#1E293B', '#334155', '#64748B', '#3B6EF5', '#DC2626', '#16A34A'].map((c) => el('button', {
          class: `swatch ${p.color.toLowerCase() === c.toLowerCase() ? 'active' : ''}`,
          style: { background: c },
          onclick: () => { p.color = c; store.saveTool(); redraw(); this.render(); closePopover(); }
        })))
      ])
    ]);
    openPopover(anchor, wrap, { placement: 'top', align: 'center' });
  }

  openHighlighterPopover(anchor) {
    const h = store.tool.highlighter;
    const preview = el('canvas', { width: '240', height: '48' });
    const redraw = () => renderPreviewStroke(preview, 'highlighter', 'chisel', h.color, h.size * 0.65, h.opacity);
    redraw();

    const sizeLabel = el('span', { style: { fontWeight: '700', fontSize: '12px' }, text: `${h.size}px` });
    const opLabel = el('span', { style: { fontWeight: '700', fontSize: '12px' }, text: `${Math.round(h.opacity * 100)}%` });

    const wrap = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', width: '244px' } }, [
      el('div', { class: 'stroke-preview-box' }, preview),
      el('div', { class: 'field' }, [
        el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [
          el('span', { class: 'field-label', text: 'Width' }),
          sizeLabel
        ]),
        el('input', {
          class: 'range',
          type: 'range',
          min: '12',
          max: '52',
          step: '2',
          value: h.size,
          oninput: (e) => { h.size = parseFloat(e.target.value); sizeLabel.textContent = `${h.size}px`; redraw(); store.saveTool(); }
        })
      ]),
      el('div', { class: 'field' }, [
        el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [
          el('span', { class: 'field-label', text: 'Opacity' }),
          opLabel
        ]),
        el('input', {
          class: 'range',
          type: 'range',
          min: '0.18',
          max: '0.75',
          step: '0.02',
          value: h.opacity,
          oninput: (e) => { h.opacity = parseFloat(e.target.value); opLabel.textContent = `${Math.round(h.opacity * 100)}%`; redraw(); store.saveTool(); }
        })
      ]),
      el('div', { class: 'swatch-grid' }, store.highlighterFavorites.map((c) => el('button', {
        class: `swatch ${h.color.toLowerCase() === c.toLowerCase() ? 'active' : ''}`,
        style: { background: c },
        onclick: () => { h.color = c; store.saveTool(); redraw(); this.render(); }
      })))
    ]);
    openPopover(anchor, wrap, { placement: 'top', align: 'center' });
  }

  openEraserPopover(anchor) {
    const er = store.tool.eraser;
    const sizeLabel = el('span', { style: { fontWeight: '700', fontSize: '12px' }, text: `${er.size}px` });
    const modes = el('div', { class: 'pen-style-grid' });
    const renderModes = () => {
      modes.innerHTML = '';
      for (const m of [{ id: 'stroke', label: 'Stroke Eraser' }, { id: 'area', label: 'Area Eraser' }]) {
        modes.appendChild(el('button', {
          class: `pen-style-btn ${er.mode === m.id ? 'active' : ''}`,
          text: m.label,
          onclick: () => { er.mode = m.id; store.saveTool(); renderModes(); }
        }));
      }
    };
    renderModes();

    const wrap = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', width: '240px' } }, [
      modes,
      el('div', { class: 'field' }, [
        el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [
          el('span', { class: 'field-label', text: 'Eraser Size' }),
          sizeLabel
        ]),
        el('input', {
          class: 'range',
          type: 'range',
          min: '10',
          max: '72',
          step: '2',
          value: er.size,
          oninput: (e) => { er.size = parseFloat(e.target.value); sizeLabel.textContent = `${er.size}px`; store.saveTool(); }
        })
      ])
    ]);
    openPopover(anchor, wrap, { placement: 'top', align: 'center' });
  }

  openShapePopover(anchor) {
    const sh = store.tool.shape;
    const grid = el('div', { class: 'shape-grid' });
    const renderGrid = () => {
      grid.innerHTML = '';
      for (const item of SHAPE_LIST) {
        grid.appendChild(el('button', {
          class: `shape-btn ${sh.kind === item.id ? 'active' : ''}`,
          title: item.name,
          onclick: () => { sh.kind = item.id; store.saveTool(); renderGrid(); }
        }, icon(item.icon, 20)));
      }
    };
    renderGrid();

    const fillBtn = el('button', { class: `switch ${sh.filled ? 'on' : ''}` });
    fillBtn.addEventListener('click', () => {
      sh.filled = !sh.filled;
      fillBtn.classList.toggle('on', sh.filled);
      store.saveTool();
    });

    const wrap = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', width: '220px' } }, [
      grid,
      el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } }, [
        el('span', { class: 'field-label', text: 'Soft Tint Fill' }),
        fillBtn
      ]),
      el('div', { class: 'swatch-grid' }, store.colorFavorites.slice(0, 7).map((c) => el('button', {
        class: `swatch ${sh.color.toLowerCase() === c.toLowerCase() ? 'active' : ''}`,
        style: { background: c },
        onclick: () => { sh.color = c; store.saveTool(); this.render(); closePopover(); }
      })))
    ]);
    openPopover(anchor, wrap, { placement: 'top', align: 'center' });
  }

  openStickerPopover(anchor) {
    let activePack = STICKER_PACKS[0].id;
    const tabs = el('div', { class: 'sticker-tabs' });
    const grid = el('div', { class: 'sticker-grid' });

    const renderPack = () => {
      tabs.innerHTML = '';
      for (const p of STICKER_PACKS) {
        tabs.appendChild(el('button', {
          class: `chip ${activePack === p.id ? 'active' : ''}`,
          text: p.label,
          onclick: () => { activePack = p.id; renderPack(); }
        }));
      }
      grid.innerHTML = '';
      const pack = STICKER_PACKS.find((p) => p.id === activePack) || STICKER_PACKS[0];
      for (const st of pack.stickers) {
        const btn = el('button', {
          class: 'sticker-btn',
          title: st.name,
          html: st.svg,
          onclick: () => {
            const vb = /viewBox="0 0 (\d+) (\d+)"/.exec(st.svg);
            const w = vb ? Math.min(180, parseInt(vb[1], 10) * 1.45) : 120;
            const h = vb ? Math.min(160, parseInt(vb[2], 10) * 1.45) : 96;
            this.onInsertSticker?.(st.svg, Math.round(w), Math.round(h));
            closePopover();
          }
        });
        grid.appendChild(btn);
      }
    };
    renderPack();

    openPopover(anchor, el('div', {}, [tabs, grid]), { placement: 'top', align: 'center' });
  }
}

