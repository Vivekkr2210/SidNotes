// Dockable & Floating Drawing Toolbar — Bottom / Top / Left / Right / Floating
// Includes Pen, Pencil, Highlighter, Laser Pen, Eraser, Lasso, Shapes, Color Wheel, Rich Media & Placement Picker.
import { el } from '../utils.js';
import { icon } from '../icons.js';
import { store } from '../state.js';
import { renderPreviewStroke, LINE_TYPES } from '../canvas/ink.js';
import { SHAPE_LIST } from '../canvas/shapes.js';
import { STICKER_PACKS } from './stickers.js';
import { createColorWheel } from './colorWheel.js';
import { openPopover, closePopover } from './modals.js';

const LASER_COLORS = ['#FF2D55', '#00E5FF', '#39FF14', '#BF5AF2', '#FF9F0A'];

export class FloatingToolbar {
  constructor(mountEl, opts) {
    this.mountEl = mountEl;
    this.onInsertImage = opts.onInsertImage;
    this.onInsertSticker = opts.onInsertSticker;
    this.onInsertTable = opts.onInsertTable;
    this.onInsertLink = opts.onInsertLink || (() => {});
    this.onToggleAudio = opts.onToggleAudio;
    this.onToggleRuler = opts.onToggleRuler || (() => {});
    this.isRulerActive = opts.isRulerActive || (() => false);
    this.onTapeBulkAction = opts.onTapeBulkAction || (() => {});
    this.onToolChange = opts.onToolChange || (() => {});
    this.onPositionChange = opts.onPositionChange || (() => {});

    this.el = el('div', { class: 'floating-toolbar', role: 'toolbar', 'aria-label': 'Drawing tools' });
    this.mountEl.appendChild(this.el);

    this.enableDragging();
    this.applyPosition(store.toolbarPosition || 'bottom', false);
    this.render();
  }

  destroy() {
    closePopover();
    this.el.remove();
  }

  get popoverOpts() {
    const pos = store.toolbarPosition || 'bottom';
    if (pos === 'top') return { placement: 'bottom', align: 'center' };
    if (pos === 'left') return { placement: 'right', align: 'center' };
    if (pos === 'right') return { placement: 'left', align: 'center' };
    return { placement: 'top', align: 'center' };
  }

  applyPosition(pos, persist = true) {
    const valid = ['bottom', 'top', 'left', 'right', 'floating'];
    const p = valid.includes(pos) ? pos : 'bottom';
    store.toolbarPosition = p;
    if (persist) store.updatePref('toolbarPosition', p);

    // Reset inline free-drag coordinates when docking
    if (p !== 'floating') {
      this.el.style.left = '';
      this.el.style.top = '';
      this.el.style.right = '';
      this.el.style.bottom = '';
      this.el.style.transform = '';
    } else if (!this.el.style.left) {
      this.el.style.left = '50%';
      this.el.style.bottom = '20px';
      this.el.style.transform = 'translateX(-50%)';
    }

    this.el.classList.remove('tb-bottom', 'tb-top', 'tb-left', 'tb-right', 'tb-floating');
    this.el.classList.add(`tb-${p}`);

    // Update parent stage padding so docked rail never covers page edge
    this.mountEl.classList.remove('tb-pad-top', 'tb-pad-left', 'tb-pad-right', 'tb-pad-bottom');
    if (p === 'top') this.mountEl.classList.add('tb-pad-top');
    else if (p === 'left') this.mountEl.classList.add('tb-pad-left');
    else if (p === 'right') this.mountEl.classList.add('tb-pad-right');
    else if (p === 'bottom') this.mountEl.classList.add('tb-pad-bottom');

    this.onPositionChange(p);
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
      else if (toolId === 'laser') this.openLaserPopover(anchorBtn);
      else if (toolId === 'tape') this.openTapePopover(anchorBtn);
    }
  }

  enableDragging() {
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
      this.applyPosition('floating', true);
      this.el.style.transform = 'none';
      this.el.style.bottom = 'auto';
      this.el.style.right = 'auto';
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

    const dragHandle = el('button', {
      class: 'tb-drag-handle',
      type: 'button',
      title: 'Drag toolbar anywhere (or click placement icon to dock)',
      'aria-label': 'Drag toolbar'
    }, [el('span', { class: 'tb-grip-bar' })]);

    const configurableTools = new Set(['pen', 'pencil', 'highlighter', 'laser', 'eraser', 'shape', 'tape']);
    const openToolPopover = (toolId, anchor) => {
      if (toolId === 'pen') this.openPenPopover(anchor);
      else if (toolId === 'pencil') this.openPencilPopover(anchor);
      else if (toolId === 'highlighter') this.openHighlighterPopover(anchor);
      else if (toolId === 'eraser') this.openEraserPopover(anchor);
      else if (toolId === 'shape') this.openShapePopover(anchor);
      else if (toolId === 'laser') this.openLaserPopover(anchor);
      else if (toolId === 'tape') this.openTapePopover(anchor);
    };

    const toolBtn = (id, iconName, title, dotColor = null) => {
      const isAct = t.activeTool === id;
      const canTune = configurableTools.has(id);
      const btn = el('button', {
        class: `tool-btn ${isAct ? 'active' : ''}`,
        type: 'button',
        title,
        'aria-label': title,
        'aria-pressed': isAct ? 'true' : 'false',
        onclick: () => this.setTool(id, btn)
      }, [
        icon(iconName, 19, isAct ? 2.05 : 1.85),
        dotColor ? el('span', { class: 'tool-ink-bar', style: { background: dotColor } }) : null,
        isAct && canTune ? el('span', { class: 'tool-tune-dot', title: 'Tap again for options' }) : null
      ]);
      return btn;
    };

    const actionBtn = (iconName, title, onClick) => el('button', {
      class: 'tool-btn',
      type: 'button',
      title,
      'aria-label': title,
      onclick: onClick
    }, icon(iconName, 19, 1.85));

    const sep = () => el('div', { class: 'tb-sep', role: 'separator' });

    const activeColor = t.activeTool === 'highlighter' ? t.highlighter.color
      : t.activeTool === 'pencil' ? t.pencil.color
        : t.activeTool === 'shape' ? t.shape.color
          : t.activeTool === 'laser' ? t.laser.color
            : t.pen.color;

    const favKey = t.activeTool === 'highlighter'
      ? 'highlighterFavorites'
      : t.activeTool === 'laser'
        ? 'laserFavorites'
        : 'colorFavorites';
    const favList = store[favKey] || ['#111827', '#3B6EF5', '#DC2626'];
    const palette = favList.slice(0, 3);

    const setActiveColor = (c) => {
      if (t.activeTool === 'highlighter') t.highlighter.color = c;
      else if (t.activeTool === 'pencil') t.pencil.color = c;
      else if (t.activeTool === 'shape') t.shape.color = c;
      else if (t.activeTool === 'laser') t.laser.color = c;
      else { t.pen.color = c; t.activeTool = 'pen'; }
      store.saveTool();
      this.render();
    };

    const editSlotColor = (anchor, slotIdx) => {
      const current = favList[slotIdx];
      const presets = t.activeTool === 'highlighter'
        ? store.highlighterFavorites
        : t.activeTool === 'laser'
          ? LASER_COLORS
          : ['#111827', '#3B6EF5', '#DC2626', '#16A34A', '#7C3AED', '#D97706', '#0D9488', '#EC4899'];

      const applySlot = (hex) => {
        favList[slotIdx] = hex;
        store.saveFavorites();
        setActiveColor(hex);
      };

      const swatchRow = el('div', { class: 'swatch-grid' }, presets.map((pc) => el('button', {
        class: `swatch ${current.toLowerCase() === pc.toLowerCase() ? 'active' : ''}`,
        style: { background: pc },
        onclick: () => { applySlot(pc); closePopover(); }
      })));

      const wheel = createColorWheel({
        value: current,
        size: 152,
        onChange: (hex) => {
          favList[slotIdx] = hex;
          store.saveFavorites();
          if (t.activeTool === 'highlighter') t.highlighter.color = hex;
          else if (t.activeTool === 'pencil') t.pencil.color = hex;
          else if (t.activeTool === 'shape') t.shape.color = hex;
          else if (t.activeTool === 'laser') t.laser.color = hex;
          else t.pen.color = hex;
          store.saveTool();
          this.render();
        }
      });

      openPopover(anchor, el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', width: '220px' } }, [
        el('span', { class: 'field-label', text: `Customize Color Slot ${slotIdx + 1}` }),
        swatchRow,
        wheel
      ]), this.popoverOpts);
    };

    // Refined Color Wheel swatch matching the exact size & geometry of the 3 preset swatches
    const wheelBtn = el('button', {
      class: 'q-color q-color-wheel',
      type: 'button',
      title: 'Color wheel (pick any custom color)',
      'aria-label': 'Open color wheel',
      onclick: () => this.openColorWheelPopover(wheelBtn, activeColor, setActiveColor)
    }, [
      el('span', { class: 'q-wheel-core', style: { background: activeColor } })
    ]);

    const eyedropperBtn = el('button', {
      class: `tb-mini-btn ${t.activeTool === 'eyedropper' ? 'active' : ''}`,
      type: 'button',
      title: 'Eyedropper — pick any color from canvas (or screen)',
      'aria-label': 'Eyedropper color picker',
      onclick: async () => {
        if (window.EyeDropper) {
          try {
            const res = await new window.EyeDropper().open();
            if (res?.sRGBHex) {
              setActiveColor(res.sRGBHex.toUpperCase());
              return;
            }
          } catch {
            // User cancelled or API blocked -> fall through cleanly
          }
        }
        this.setTool('eyedropper');
      }
    }, icon('eyedropper', 14));

    const colorGroup = el('div', { class: 'tb-group tb-color-well', role: 'group', 'aria-label': 'Colors' }, [
      el('div', { class: 'quick-colors' }, [
        ...palette.map((c, idx) => {
          const isAct = activeColor.toLowerCase() === c.toLowerCase();
          const btn = el('button', {
            class: `q-color ${isAct ? 'active' : ''}`,
            type: 'button',
            style: { background: c },
            title: `Color slot ${idx + 1} (${c}) — tap again, long-press, or right-click to change`,
            'aria-label': `Color ${c}`,
            'aria-pressed': isAct ? 'true' : 'false',
            onclick: () => {
              if (isAct) editSlotColor(btn, idx);
              else setActiveColor(c);
            },
            oncontextmenu: (e) => {
              e.preventDefault();
              editSlotColor(btn, idx);
            }
          });
          // Long-press support for touch/stylus on tablets!
          let lpTimer = null;
          btn.addEventListener('pointerdown', () => {
            lpTimer = setTimeout(() => { editSlotColor(btn, idx); }, 480);
          });
          ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => {
            btn.addEventListener(ev, () => clearTimeout(lpTimer));
          });
          return btn;
        }),
        wheelBtn,
        eyedropperBtn
      ])
    ]);

    // Compact live size / options chip for configurable tools
    const sizeInfo = this.getActiveSizeInfo();
    const sizeChip = sizeInfo ? el('button', {
      class: 'tb-size-chip',
      type: 'button',
      title: `Adjust ${t.activeTool} thickness (${sizeInfo.label})`,
      'aria-label': `Tool thickness ${sizeInfo.label}`,
      onclick: () => openToolPopover(t.activeTool, sizeChip)
    }, [
      el('span', { class: 'tb-size-dot-box' }, [
        el('span', { class: 'tb-size-dot' })
      ]),
      el('span', { class: 'tb-size-num', text: sizeInfo.label })
    ]) : null;

    if (sizeChip) {
      colorGroup.appendChild(el('div', { class: 'tb-well-divider' }));
      colorGroup.appendChild(sizeChip);
    }

    const drawGroup = el('div', { class: 'tb-group', role: 'group', 'aria-label': 'Drawing tools' }, [
      toolBtn('pen', 'pen', 'Pen (P) — tap again for styles & stabilizer', t.pen.color),
      toolBtn('pencil', 'pencil', 'Pencil — tap again for options', t.pencil.color),
      toolBtn('highlighter', 'highlighter', 'Highlighter (H) — tap again for width & opacity', t.highlighter.color),
      toolBtn('tape', 'tape', 'Study Reveal Tape (S) — hide answers & tap to reveal', (t.tape || {}).color || '#6366F1'),
      toolBtn('laser', 'laser', 'Laser pointer (R) — fading beam / dot', t.laser.color),
      toolBtn('eraser', 'eraser', 'Eraser (E) — tap again for area/stroke mode'),
      toolBtn('lasso', 'lasso', 'Lasso select & move (L)'),
      toolBtn('shape', 'shapes', 'Shapes — tap again for library & Draw/Select mode', t.activeTool === 'shape' ? t.shape.color : null)
    ]);

    const stickerBtn = actionBtn('sticker', 'Insert sticker', () => this.openStickerPopover(stickerBtn));
    const tableBtn = actionBtn('table', 'Insert editable table', () => this.openTablePopover(tableBtn));
    const linkBtn = actionBtn('link', 'Insert internal page or note link', () => this.onInsertLink?.());

    const insertGroup = el('div', { class: 'tb-group', role: 'group', 'aria-label': 'Insert' }, [
      toolBtn('text', 'text', 'Text box (T)'),
      tableBtn,
      linkBtn,
      actionBtn('image', 'Insert image', () => this.onInsertImage?.()),
      stickerBtn,
      actionBtn('mic', 'Audio memos', () => this.onToggleAudio?.())
    ]);

    const rulerBtn = el('button', {
      class: `tool-btn ${this.isRulerActive() ? 'active' : ''}`,
      type: 'button',
      title: 'Ruler / Protractor (G)',
      'aria-label': 'Toggle ruler overlay',
      onclick: () => {
        this.onToggleRuler();
        this.render();
      }
    }, icon('ruler', 19, 1.85));

    const posBtn = actionBtn('layout', 'Toolbar placement (Top / Bottom / Left / Right / Float)', () => this.openPositionPopover(posBtn));
    const viewGroup = el('div', { class: 'tb-group', role: 'group', 'aria-label': 'Navigation & layout' }, [
      rulerBtn,
      toolBtn('hand', 'hand', 'Scroll / pan mode'),
      posBtn
    ]);

    this.el.append(
      dragHandle,
      drawGroup,
      sep(),
      colorGroup,
      sep(),
      insertGroup,
      sep(),
      viewGroup
    );
    this.syncSizeChip();
  }

  getActiveSizeInfo() {
    const t = store.tool;
    const map = {
      pen: { size: t.pen.size, min: 1.5, max: 18, color: t.pen.color },
      pencil: { size: t.pencil.size, min: 2, max: 18, color: t.pencil.color },
      highlighter: { size: t.highlighter.size, min: 12, max: 52, color: t.highlighter.color },
      eraser: { size: t.eraser.size, min: 10, max: 72, color: null },
      shape: { size: t.shape.size, min: 1, max: 16, color: t.shape.color },
      laser: { size: t.laser.size, min: 3, max: 14, color: t.laser.color },
      tape: { size: (t.tape || {}).size || 28, min: 16, max: 60, color: (t.tape || {}).color || '#6366F1' }
    };
    const cfg = map[t.activeTool];
    if (!cfg) return null;
    const num = Number.isInteger(cfg.size) ? String(cfg.size) : cfg.size.toFixed(1);
    const ratio = Math.max(0, Math.min(1, (cfg.size - cfg.min) / Math.max(1, cfg.max - cfg.min)));
    const dotPx = Math.round(3 + ratio * 9); // smooth 3px..12px preview across each tool's real range
    return { ...cfg, label: `${num}px`, dotPx, isEraser: t.activeTool === 'eraser' };
  }

  syncSizeChip() {
    const chip = this.el.querySelector('.tb-size-chip');
    const info = this.getActiveSizeInfo();
    if (!chip || !info) return;
    chip.title = `Adjust ${store.tool.activeTool} thickness (${info.label})`;
    chip.setAttribute('aria-label', `Tool thickness ${info.label}`);
    const dot = chip.querySelector('.tb-size-dot');
    if (dot) {
      dot.style.width = `${info.dotPx}px`;
      dot.style.height = `${info.dotPx}px`;
      dot.style.background = info.isEraser ? 'transparent' : info.color;
      dot.style.border = info.isEraser ? '1.5px solid currentColor' : '1px solid rgba(15, 23, 42, 0.14)';
    }
    const numEl = chip.querySelector('.tb-size-num');
    if (numEl) numEl.textContent = info.label;
  }

  openColorWheelPopover(anchor, initialColor, onPick) {
    const wheel = createColorWheel({
      value: initialColor,
      size: 164,
      onChange: (hex) => onPick(hex)
    });
    openPopover(anchor, el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', width: '216px' } }, [
      el('span', { class: 'field-label', text: 'Pick Any Color' }),
      wheel
    ]), this.popoverOpts);
  }

  openPositionPopover(anchor) {
    const curr = store.toolbarPosition || 'bottom';
    const opts = [
      { id: 'bottom', label: 'Bottom', ic: 'dockBottom' },
      { id: 'top', label: 'Top', ic: 'dockTop' },
      { id: 'left', label: 'Left Side', ic: 'dockLeft' },
      { id: 'right', label: 'Right Side', ic: 'dockRight' },
      { id: 'floating', label: 'Floating', ic: 'grip' }
    ];
    const grid = el('div', { class: 'dock-grid' }, opts.map((o) => el('button', {
      class: `dock-btn ${curr === o.id ? 'active' : ''}`,
      onclick: () => {
        this.applyPosition(o.id, true);
        closePopover();
      }
    }, [icon(o.ic, 16), o.label])));

    openPopover(anchor, el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, [
      el('span', { class: 'field-label', text: 'Toolbar Placement' }),
      grid
    ]), this.popoverOpts);
  }

  openTapePopover(anchor) {
    if (!store.tool.tape) store.tool.tape = { color: '#6366F1', size: 28 };
    const tc = store.tool.tape;
    const sizeLbl = el('span', { style: { fontWeight: '700', fontSize: '12px' }, text: `${tc.size}px` });
    const palette = ['#6366F1', '#3B6EF5', '#10B981', '#F59E0B', '#EC4899', '#334155'];
    const swatches = el('div', { class: 'swatch-grid' });
    const renderSwatches = () => {
      swatches.innerHTML = '';
      for (const c of palette) {
        swatches.appendChild(el('button', {
          class: `swatch ${tc.color.toLowerCase() === c.toLowerCase() ? 'active' : ''}`,
          style: { background: c },
          onclick: () => { tc.color = c; store.saveTool(); renderSwatches(); this.render(); }
        }));
      }
    };
    renderSwatches();

    openPopover(anchor, el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', width: '240px' } }, [
      el('div', { style: { fontWeight: '700', fontSize: '12.5px' }, text: 'Study Reveal Tape' }),
      el('div', { style: { fontSize: '11.5px', color: 'var(--text-3)' }, text: 'Drag over answers to cover them. Tap any strip to reveal/hide.' }),
      el('div', { class: 'field' }, [
        el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [
          el('span', { class: 'field-label', text: 'Tape Width' }),
          sizeLbl
        ]),
        el('input', {
          class: 'range', type: 'range', min: '16', max: '60', step: '2', value: tc.size,
          oninput: (e) => { tc.size = parseInt(e.target.value, 10); sizeLbl.textContent = `${tc.size}px`; this.syncSizeChip(); store.saveTool(); }
        })
      ]),
      swatches,
      el('div', { style: { display: 'flex', gap: '6px' } }, [
        el('button', { class: 'btn btn-secondary btn-sm', style: { flex: '1' }, text: 'Reveal All', onclick: () => { this.onTapeBulkAction('reveal'); closePopover(); } }),
        el('button', { class: 'btn btn-secondary btn-sm', style: { flex: '1' }, text: 'Hide All', onclick: () => { this.onTapeBulkAction('hide'); closePopover(); } })
      ]),
      el('button', { class: 'btn btn-danger btn-sm', text: 'Clear Tape on Page', onclick: () => { this.onTapeBulkAction('clear'); closePopover(); } })
    ]), this.popoverOpts);
  }

  openLaserPopover(anchor) {
    const l = store.tool.laser;
    const modeRow = el('div', { class: 'pen-style-grid' });
    const renderModes = () => {
      modeRow.innerHTML = '';
      for (const m of [{ id: 'trail', label: 'Fading Trail' }, { id: 'dot', label: 'Laser Dot' }]) {
        modeRow.appendChild(el('button', {
          class: `pen-style-btn ${l.mode === m.id ? 'active' : ''}`,
          text: m.label,
          onclick: () => { l.mode = m.id; store.saveTool(); renderModes(); }
        }));
      }
    };
    renderModes();

    const sizeLabel = el('span', { style: { fontWeight: '700', fontSize: '12px' }, text: `${l.size}px` });
    const swatches = el('div', { class: 'swatch-grid' }, LASER_COLORS.map((c) => el('button', {
      class: `swatch ${l.color.toLowerCase() === c.toLowerCase() ? 'active' : ''}`,
      style: { background: c, borderColor: 'transparent' },
      onclick: () => { l.color = c; store.saveTool(); this.render(); closePopover(); }
    })));

    const wheel = createColorWheel({
      value: l.color,
      size: 132,
      onChange: (hex) => { l.color = hex; store.saveTool(); this.render(); }
    });

    openPopover(anchor, el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', width: '236px' } }, [
      el('div', { style: { fontWeight: '700', fontSize: '12.5px' }, text: 'Laser Pointer (not saved)' }),
      modeRow,
      el('div', { class: 'field' }, [
        el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [
          el('span', { class: 'field-label', text: 'Beam Size' }),
          sizeLabel
        ]),
        el('input', {
          class: 'range', type: 'range', min: '3', max: '14', step: '1', value: l.size,
          oninput: (e) => { l.size = parseInt(e.target.value, 10); sizeLabel.textContent = `${l.size}px`; this.syncSizeChip(); store.saveTool(); }
        })
      ]),
      swatches,
      wheel
    ]), this.popoverOpts);
  }

  buildLineTypePicker(targetCfg, onChange) {
    const row = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '5px' } });
    const render = () => {
      row.innerHTML = '';
      for (const lt of LINE_TYPES) {
        const dashSvg = lt.id === 'dashed' ? 'stroke-dasharray="6 4"'
          : lt.id === 'dotted' ? 'stroke-dasharray="1 4.5" stroke-linecap="round"'
            : lt.id === 'dashdot' ? 'stroke-dasharray="6 3.5 1 3.5" stroke-linecap="round"'
              : '';
        row.appendChild(el('button', {
          class: `pen-style-btn ${(targetCfg.lineType || 'solid') === lt.id ? 'active' : ''}`,
          title: lt.label,
          style: { padding: '7px 4px', justifyContent: 'center', fontSize: '10.5px', flexDirection: 'column', gap: '3px' },
          onclick: () => {
            targetCfg.lineType = lt.id;
            store.saveTool();
            render();
            onChange?.();
          }
        }, [
          el('span', { html: `<svg width="34" height="8" viewBox="0 0 34 8"><line x1="2" y1="4" x2="32" y2="4" stroke="currentColor" stroke-width="2.4" ${dashSvg}/></svg>` }),
          el('span', { text: lt.label })
        ]));
      }
    };
    render();
    return row;
  }

  buildStabilizerControl() {
    const val = store.inkStabilization ?? 35;
    const labelOf = (v) => (v === 0 ? 'Off (0%)' : v < 30 ? `Light (${v}%)` : v < 60 ? `Smooth (${v}%)` : v < 85 ? `Steady (${v}%)` : `Calligraphy (${v}%)`);
    const readEl = el('span', { style: { fontWeight: '700', fontSize: '12px' }, text: labelOf(val) });
    const slider = el('input', {
      class: 'range',
      type: 'range',
      min: '0',
      max: '100',
      step: '5',
      value: val,
      oninput: (e) => {
        const v = parseInt(e.target.value, 10);
        store.inkStabilization = v;
        readEl.textContent = labelOf(v);
        store.updatePref('inkStabilization', v);
        renderPresets();
      }
    });

    const presetRow = el('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap' } });
    const presets = [
      { label: 'Raw', val: 0 },
      { label: 'Crisp', val: 15 },
      { label: 'Balanced', val: 40 },
      { label: 'Smooth', val: 75 }
    ];
    const renderPresets = () => {
      presetRow.innerHTML = '';
      for (const pr of presets) {
        presetRow.appendChild(el('button', {
          class: `chip ${(store.inkStabilization ?? 35) === pr.val ? 'active' : ''}`,
          style: { height: '24px', fontSize: '11px', padding: '0 8px' },
          text: pr.label,
          onclick: () => {
            store.inkStabilization = pr.val;
            slider.value = pr.val;
            readEl.textContent = labelOf(pr.val);
            store.updatePref('inkStabilization', pr.val);
            renderPresets();
          }
        }));
      }
    };
    renderPresets();

    return el('div', { class: 'field' }, [
      el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [
        el('span', { class: 'field-label', text: 'Ink Stability (One-Euro)' }),
        readEl
      ]),
      slider,
      presetRow
    ]);
  }

  openPenPopover(anchor) {
    const p = store.tool.pen;
    const preview = el('canvas', { width: '240', height: '48' });
    const redraw = () => renderPreviewStroke(preview, 'pen', p.style, p.color, p.size, p.opacity, p.lineType || 'solid');
    redraw();

    const styleGrid = el('div', { class: 'pen-style-grid' });
    const renderStyles = () => {
      styleGrid.innerHTML = '';
      for (const s of [
        { id: 'fountain', label: 'Fountain' },
        { id: 'ballpoint', label: 'Ballpoint' },
        { id: 'brush', label: 'Brush' },
        { id: 'calligraphy', label: 'Calligraphy' }
      ]) {
        styleGrid.appendChild(el('button', {
          class: `pen-style-btn ${p.style === s.id ? 'active' : ''}`,
          text: s.label,
          onclick: () => { p.style = s.id; store.saveTool(); renderStyles(); redraw(); this.render(); }
        }));
      }
    };
    renderStyles();

    const lineTypeRow = this.buildLineTypePicker(p, redraw);
    const sizeLabel = el('span', { style: { fontWeight: '700', fontSize: '12px' }, text: `${p.size}px` });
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
    };
    renderSwatches();

    const wheel = createColorWheel({
      value: p.color,
      size: 136,
      onChange: (hex) => { p.color = hex; store.saveTool(); renderSwatches(); redraw(); this.render(); }
    });

    openPopover(anchor, el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', width: '264px' } }, [
      el('div', { class: 'stroke-preview-box' }, preview),
      styleGrid,
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Line Type' }),
        lineTypeRow
      ]),
      el('div', { class: 'field' }, [
        el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [
          el('span', { class: 'field-label', text: 'Thickness' }),
          sizeLabel
        ]),
        el('input', {
          class: 'range', type: 'range', min: '1.5', max: '18', step: '0.5', value: p.size,
          oninput: (e) => { p.size = parseFloat(e.target.value); sizeLabel.textContent = `${p.size}px`; redraw(); this.syncSizeChip(); store.saveTool(); }
        })
      ]),
      this.buildStabilizerControl(),
      swatches,
      wheel
    ]), this.popoverOpts);
  }

  openPencilPopover(anchor) {
    const p = store.tool.pencil;
    const preview = el('canvas', { width: '240', height: '48' });
    const redraw = () => renderPreviewStroke(preview, 'pencil', 'pencil', p.color, p.size, p.opacity, p.lineType || 'solid');
    redraw();

    const lineTypeRow = this.buildLineTypePicker(p, redraw);
    const sizeLabel = el('span', { style: { fontWeight: '700', fontSize: '12px' }, text: `${p.size}px` });
    const wheel = createColorWheel({
      value: p.color,
      size: 136,
      onChange: (hex) => { p.color = hex; store.saveTool(); redraw(); this.render(); }
    });

    openPopover(anchor, el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', width: '258px' } }, [
      el('div', { class: 'stroke-preview-box' }, preview),
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Line Type' }),
        lineTypeRow
      ]),
      el('div', { class: 'field' }, [
        el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [
          el('span', { class: 'field-label', text: 'Lead Size' }),
          sizeLabel
        ]),
        el('input', {
          class: 'range', type: 'range', min: '2', max: '18', step: '0.5', value: p.size,
          oninput: (e) => { p.size = parseFloat(e.target.value); sizeLabel.textContent = `${p.size}px`; redraw(); this.syncSizeChip(); store.saveTool(); }
        })
      ]),
      this.buildStabilizerControl(),
      wheel
    ]), this.popoverOpts);
  }

  openHighlighterPopover(anchor) {
    const h = store.tool.highlighter;
    const preview = el('canvas', { width: '240', height: '48' });
    const redraw = () => renderPreviewStroke(preview, 'highlighter', 'chisel', h.color, h.size * 0.65, h.opacity, h.lineType || 'solid');
    redraw();

    const lineTypeRow = this.buildLineTypePicker(h, redraw);
    const sizeLabel = el('span', { style: { fontWeight: '700', fontSize: '12px' }, text: `${h.size}px` });
    const opLabel = el('span', { style: { fontWeight: '700', fontSize: '12px' }, text: `${Math.round(h.opacity * 100)}%` });

    const wheel = createColorWheel({
      value: h.color,
      size: 132,
      onChange: (hex) => { h.color = hex; store.saveTool(); redraw(); this.render(); }
    });

    openPopover(anchor, el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', width: '264px' } }, [
      el('div', { class: 'stroke-preview-box' }, preview),
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Line Type' }),
        lineTypeRow
      ]),
      el('div', { class: 'field' }, [
        el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [
          el('span', { class: 'field-label', text: 'Width' }),
          sizeLabel
        ]),
        el('input', {
          class: 'range', type: 'range', min: '12', max: '52', step: '2', value: h.size,
          oninput: (e) => { h.size = parseFloat(e.target.value); sizeLabel.textContent = `${h.size}px`; redraw(); this.syncSizeChip(); store.saveTool(); }
        })
      ]),
      el('div', { class: 'field' }, [
        el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [
          el('span', { class: 'field-label', text: 'Opacity' }),
          opLabel
        ]),
        el('input', {
          class: 'range', type: 'range', min: '0.18', max: '0.75', step: '0.02', value: h.opacity,
          oninput: (e) => { h.opacity = parseFloat(e.target.value); opLabel.textContent = `${Math.round(h.opacity * 100)}%`; redraw(); store.saveTool(); }
        })
      ]),
      this.buildStabilizerControl(),
      el('div', { class: 'swatch-grid' }, store.highlighterFavorites.map((c) => el('button', {
        class: `swatch ${h.color.toLowerCase() === c.toLowerCase() ? 'active' : ''}`,
        style: { background: c },
        onclick: () => { h.color = c; store.saveTool(); redraw(); this.render(); }
      }))),
      wheel
    ]), this.popoverOpts);
  }

  openEraserPopover(anchor) {
    const er = store.tool.eraser;
    const sizeLabel = el('span', { style: { fontWeight: '700', fontSize: '12px' }, text: `${er.size}px` });
    const modes = el('div', { class: 'pen-style-grid' });
    const renderModes = () => {
      modes.innerHTML = '';
      for (const m of [{ id: 'area', label: 'Partial (Area)' }, { id: 'stroke', label: 'Whole Stroke' }]) {
        modes.appendChild(el('button', {
          class: `pen-style-btn ${er.mode === m.id ? 'active' : ''}`,
          text: m.label,
          onclick: () => { er.mode = m.id; store.saveTool(); renderModes(); }
        }));
      }
    };
    renderModes();

    openPopover(anchor, el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', width: '240px' } }, [
      modes,
      el('div', { class: 'field' }, [
        el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [
          el('span', { class: 'field-label', text: 'Eraser Size' }),
          sizeLabel
        ]),
        el('input', {
          class: 'range', type: 'range', min: '10', max: '72', step: '2', value: er.size,
          oninput: (e) => { er.size = parseFloat(e.target.value); sizeLabel.textContent = `${er.size}px`; this.syncSizeChip(); store.saveTool(); }
        })
      ])
    ]), this.popoverOpts);
  }

  openTablePopover(anchor) {
    let hoverR = 3, hoverC = 3;
    const label = el('span', { class: 'field-label', text: 'Insert Table: 3 × 3' });
    const grid = el('div', { class: 'tbl-picker-grid' });
    const cells = [];

    const highlight = (rMax, cMax) => {
      hoverR = rMax;
      hoverC = cMax;
      label.textContent = `Insert Table: ${rMax} × ${cMax}`;
      for (const c of cells) {
        c.node.classList.toggle('active', c.r <= rMax && c.c <= cMax);
      }
    };

    for (let r = 1; r <= 8; r++) {
      for (let c = 1; c <= 8; c++) {
        const cell = el('button', {
          class: 'tbl-picker-cell',
          title: `${r} × ${c} table`,
          onpointerenter: () => highlight(r, c),
          onclick: () => {
            closePopover();
            this.onInsertTable?.(r, c);
          }
        });
        cells.push({ r, c, node: cell });
        grid.appendChild(cell);
      }
    }
    highlight(3, 3);

    const rowsInp = el('input', { class: 'input', type: 'number', min: '1', max: '15', value: '3', style: { height: '32px', width: '62px', padding: '0 8px' } });
    const colsInp = el('input', { class: 'input', type: 'number', min: '1', max: '12', value: '3', style: { height: '32px', width: '62px', padding: '0 8px' } });

    openPopover(anchor, el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } }, [
      label,
      grid,
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
        rowsInp,
        el('span', { style: { fontSize: '12px', color: 'var(--text-3)' }, text: '×' }),
        colsInp,
        el('button', {
          class: 'btn btn-primary btn-sm',
          style: { flex: '1' },
          text: 'Insert',
          onclick: () => {
            const rr = Math.max(1, Math.min(15, parseInt(rowsInp.value, 10) || hoverR));
            const cc = Math.max(1, Math.min(12, parseInt(colsInp.value, 10) || hoverC));
            closePopover();
            this.onInsertTable?.(rr, cc);
          }
        })
      ])
    ]), this.popoverOpts);
  }

  openShapePopover(anchor) {
    const sh = store.tool.shape;
    if (!sh.fillMode) sh.fillMode = sh.filled ? 'tint' : 'none';
    if (!sh.mode) sh.mode = 'draw';

    const modeRow = el('div', { style: { display: 'flex', gap: '5px' } });
    const renderMode = () => {
      modeRow.innerHTML = '';
      for (const m of [
        { id: 'draw', label: 'Draw New (nested OK)' },
        { id: 'select', label: 'Select / Move' }
      ]) {
        modeRow.appendChild(el('button', {
          class: `chip ${sh.mode === m.id ? 'active' : ''}`,
          style: { flex: '1', justifyContent: 'center', height: '28px', fontSize: '11px' },
          text: m.label,
          onclick: () => {
            sh.mode = m.id;
            store.saveTool();
            renderMode();
          }
        }));
      }
    };
    renderMode();

    const snapBtn = el('button', {
      class: `switch ${store.snapAlignment ? 'on' : ''}`,
      onclick: async () => {
        await store.updatePref('snapAlignment', !store.snapAlignment);
        snapBtn.classList.toggle('on', store.snapAlignment);
      }
    });

    const grid = el('div', { class: 'shape-grid' });
    const renderGrid = () => {
      grid.innerHTML = '';
      for (const item of SHAPE_LIST) {
        grid.appendChild(el('button', {
          class: `shape-btn ${sh.kind === item.id ? 'active' : ''}`,
          style: { width: '40px', height: '38px' },
          title: item.name,
          onclick: () => {
            sh.kind = item.id;
            sh.mode = 'draw';
            store.saveTool();
            renderMode();
            renderGrid();
          }
        }, icon(item.icon, 19)));
      }
    };
    renderGrid();

    const fillRow = el('div', { style: { display: 'flex', gap: '5px' } });
    const renderFill = () => {
      fillRow.innerHTML = '';
      for (const m of [
        { id: 'none', label: 'Outline' },
        { id: 'tint', label: 'Soft Tint' },
        { id: 'solid', label: 'Solid' }
      ]) {
        fillRow.appendChild(el('button', {
          class: `chip ${sh.fillMode === m.id ? 'active' : ''}`,
          style: { flex: '1', justifyContent: 'center', height: '28px' },
          text: m.label,
          onclick: () => {
            sh.fillMode = m.id;
            sh.filled = m.id !== 'none';
            store.saveTool();
            renderFill();
          }
        }));
      }
    };
    renderFill();

    const sizeLbl = el('span', { style: { fontWeight: '700', fontSize: '12px' }, text: `${sh.size}px` });
    const opLbl = el('span', { style: { fontWeight: '700', fontSize: '12px' }, text: `${Math.round((sh.opacity ?? 1) * 100)}%` });
    const lineTypeRow = this.buildLineTypePicker(sh);
    const wheel = createColorWheel({
      value: sh.color,
      size: 132,
      onChange: (hex) => {
        sh.color = hex;
        sh.fillColor = hex;
        store.saveTool();
        this.render();
      }
    });

    openPopover(anchor, el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', width: '276px' } }, [
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Shape Mode (move while selected, deselect to draw anywhere)' }),
        modeRow
      ]),
      grid,
      el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' } }, [
        el('span', { class: 'field-label', text: 'Smart Alignment Guides' }),
        snapBtn
      ]),
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Fill Mode' }),
        fillRow
      ]),
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Line Type' }),
        lineTypeRow
      ]),
      el('div', { class: 'field' }, [
        el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [
          el('span', { class: 'field-label', text: 'Border Thickness' }),
          sizeLbl
        ]),
        el('input', {
          class: 'range', type: 'range', min: '1', max: '16', step: '0.5', value: sh.size,
          oninput: (e) => { sh.size = parseFloat(e.target.value); sizeLbl.textContent = `${sh.size}px`; this.syncSizeChip(); store.saveTool(); }
        })
      ]),
      el('div', { class: 'field' }, [
        el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [
          el('span', { class: 'field-label', text: 'Opacity' }),
          opLbl
        ]),
        el('input', {
          class: 'range', type: 'range', min: '0.2', max: '1', step: '0.05', value: sh.opacity ?? 1,
          oninput: (e) => { sh.opacity = parseFloat(e.target.value); opLbl.textContent = `${Math.round(sh.opacity * 100)}%`; store.saveTool(); }
        })
      ]),
      wheel
    ]), this.popoverOpts);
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
        grid.appendChild(el('button', {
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
        }));
      }
    };
    renderPack();

    openPopover(anchor, el('div', {}, [tabs, grid]), this.popoverOpts);
  }
}
