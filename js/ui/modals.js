// Reusable modals, popovers, confirm dialog, Template Picker & Settings for SidNotes
import { el, formatBytes, showToast } from '../utils.js';
import { icon } from '../icons.js';
import { store, FOLDER_COLORS } from '../state.js';
import { TEMPLATES, PAPER_COLORS, DEFAULT_TEMPLATE_OPTIONS, createTemplateThumbCanvas } from '../canvas/templates.js';
import { getStorageEstimate } from '../db.js';
import { exportFullBackup } from '../export/exporter.js';

let activePopoverCleanup = null;

export function closePopover() {
  if (activePopoverCleanup) {
    activePopoverCleanup();
    activePopoverCleanup = null;
  }
  const root = document.getElementById('popover-root');
  if (root) root.innerHTML = '';
}

export function openPopover(anchorEl, contentEl, opts = {}) {
  closePopover();
  const root = document.getElementById('popover-root');
  if (!root) return;

  const card = el('div', { class: 'popover-card' }, contentEl);
  root.appendChild(card);

  const position = () => {
    const ar = anchorEl.getBoundingClientRect();
    const cr = card.getBoundingClientRect();
    const pad = 10;
    let left = ar.left;
    let top = ar.bottom + 8;

    if (opts.align === 'right') left = ar.right - cr.width;
    else if (opts.align === 'center') left = ar.left + ar.width / 2 - cr.width / 2;

    if (opts.placement === 'top' || top + cr.height > window.innerHeight - pad) {
      top = ar.top - cr.height - 8;
    }
    if (top < pad) top = pad;
    if (left + cr.width > window.innerWidth - pad) left = window.innerWidth - cr.width - pad;
    if (left < pad) left = pad;

    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
  };
  requestAnimationFrame(position);

  const onDown = (e) => {
    if (!card.contains(e.target) && !anchorEl.contains(e.target)) {
      closePopover();
    }
  };
  const onKey = (e) => {
    if (e.key === 'Escape') closePopover();
  };
  setTimeout(() => {
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
  }, 0);

  activePopoverCleanup = () => {
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('keydown', onKey);
  };
  return { close: closePopover, card };
}

export function openModal({ title, body, footer, size = '', onClose }) {
  const root = document.getElementById('modal-root');
  if (!root) return { close: () => {} };

  const backdrop = el('div', { class: 'modal-backdrop' });
  const close = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onKey);
    onClose?.();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKey);

  const card = el('div', { class: `modal-card ${size}` }, [
    el('div', { class: 'modal-header' }, [
      el('h3', { class: 'modal-title', text: title }),
      el('button', { class: 'icon-btn sm', title: 'Close', onclick: close }, icon('x', 18))
    ]),
    el('div', { class: 'modal-body' }, body),
    footer ? el('div', { class: 'modal-footer' }, footer) : null
  ]);

  backdrop.appendChild(card);
  backdrop.addEventListener('pointerdown', (e) => {
    if (e.target === backdrop) close();
  });
  root.appendChild(backdrop);

  return { close, card, backdrop };
}

export function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      modal.close();
      resolve(val);
    };
    const modal = openModal({
      title,
      size: 'narrow',
      body: el('p', { style: { margin: '0', color: 'var(--text-2)', lineHeight: '1.5' }, text: message }),
      footer: [
        el('button', { class: 'btn btn-secondary', text: 'Cancel', onclick: () => done(false) }),
        el('button', { class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, text: confirmLabel, onclick: () => done(true) })
      ],
      onClose: () => {
        if (!settled) {
          settled = true;
          resolve(false);
        }
      }
    });
  });
}

export function openNewNoteModal({ defaultFolderId = null, onCreate }) {
  let selectedTemplate = 'lined';
  let selectedPaper = '#FFFFFF';
  let selectedFolder = defaultFolderId;
  let noteMode = 'pages'; // 'pages' | 'infinite'
  let orientation = 'portrait'; // 'portrait' | 'landscape'
  let coverPreset = ''; // '' = live thumbnail

  const titleInput = el('input', {
    class: 'input',
    type: 'text',
    placeholder: 'Untitled Note',
    value: ''
  });

  const modeRow = el('div', { style: { display: 'flex', gap: '8px' } });
  const renderMode = () => {
    modeRow.innerHTML = '';
    for (const m of [
      { id: 'pages', label: 'Standard Pages', ic: 'pages' },
      { id: 'infinite', label: 'Infinite Canvas', ic: 'infinity' }
    ]) {
      modeRow.appendChild(el('button', {
        class: `chip ${noteMode === m.id ? 'active' : ''}`,
        style: { height: '34px', padding: '0 13px', fontSize: '12.5px' },
        onclick: () => {
          noteMode = m.id;
          if (noteMode === 'infinite' && selectedTemplate === 'lined') selectedTemplate = 'dotted';
          renderMode();
          renderGrid();
        }
      }, [icon(m.ic, 15), m.label]));
    }
  };
  renderMode();

  const orientRow = el('div', { style: { display: 'flex', gap: '8px' } });
  const renderOrient = () => {
    orientRow.innerHTML = '';
    for (const o of [
      { id: 'portrait', label: 'Portrait (Vertical)' },
      { id: 'landscape', label: 'Landscape (Wide)' }
    ]) {
      orientRow.appendChild(el('button', {
        class: `chip ${orientation === o.id ? 'active' : ''}`,
        style: { height: '34px', padding: '0 13px', fontSize: '12.5px' },
        text: o.label,
        onclick: () => { orientation = o.id; renderOrient(); }
      }));
    }
  };
  renderOrient();

  const coverRow = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '7px', alignItems: 'center' } });
  const coverSwatches = [
    { id: '', label: 'Page Preview', bg: 'var(--bg-surface-3)' },
    { id: 'cobalt', label: 'Cobalt', bg: 'linear-gradient(145deg, #3B6EF5, #1E40AF)' },
    { id: 'indigo', label: 'Indigo', bg: 'linear-gradient(145deg, #6366F1, #312E81)' },
    { id: 'emerald', label: 'Emerald', bg: 'linear-gradient(145deg, #10B981, #047857)' },
    { id: 'crimson', label: 'Crimson', bg: 'linear-gradient(145deg, #E11D48, #9F1239)' },
    { id: 'amber', label: 'Amber', bg: 'linear-gradient(145deg, #F59E0B, #B45309)' },
    { id: 'slate', label: 'Slate', bg: 'linear-gradient(145deg, #334155, #0F172A)' },
    { id: 'sakura', label: 'Blush', bg: 'linear-gradient(145deg, #FCE7F3, #FBCFE8)' }
  ];
  const renderCovers = () => {
    coverRow.innerHTML = '';
    for (const c of coverSwatches) {
      coverRow.appendChild(el('button', {
        class: `paper-color-btn ${coverPreset === c.id ? 'active' : ''}`,
        onclick: () => { coverPreset = c.id; renderCovers(); }
      }, [
        el('span', { class: 'paper-color-dot', style: { background: c.bg } }),
        el('span', { text: c.label })
      ]));
    }
  };
  renderCovers();

  const gridEl = el('div', { class: 'template-grid' });
  const renderGrid = () => {
    gridEl.innerHTML = '';
    for (const tpl of TEMPLATES) {
      const thumb = createTemplateThumbCanvas(tpl.id, selectedPaper, 96, 128);
      const card = el('div', {
        class: `template-card ${selectedTemplate === tpl.id ? 'active' : ''}`,
        onclick: () => {
          selectedTemplate = tpl.id;
          renderGrid();
        }
      }, [
        el('div', { class: 'template-thumb' }, thumb),
        el('div', { class: 'template-name', text: tpl.name })
      ]);
      gridEl.appendChild(card);
    }
  };
  renderGrid();

  const colorRow = el('div', { class: 'paper-color-row' });
  const renderColors = () => {
    colorRow.innerHTML = '';
    for (const c of PAPER_COLORS) {
      colorRow.appendChild(el('button', {
        class: `paper-color-btn ${selectedPaper === c.hex ? 'active' : ''}`,
        onclick: () => {
          selectedPaper = c.hex;
          renderColors();
          renderGrid();
        }
      }, [
        el('span', { class: 'paper-color-dot', style: { background: c.hex } }),
        el('span', { text: c.name })
      ]));
    }
  };
  renderColors();

  const folderSelect = el('select', { class: 'input' }, [
    el('option', { value: '', text: 'No folder (All Notes)' }),
    ...store.folders.map((f) => el('option', { value: f.id, text: f.name, selected: f.id === selectedFolder }))
  ]);
  folderSelect.addEventListener('change', () => { selectedFolder = folderSelect.value || null; });

  const modal = openModal({
    title: 'New Notebook',
    size: 'wide',
    body: [
      el('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' } }, [
        el('label', { class: 'field' }, [
          el('span', { class: 'field-label', text: 'Title' }),
          titleInput
        ]),
        el('label', { class: 'field' }, [
          el('span', { class: 'field-label', text: 'Folder' }),
          folderSelect
        ])
      ]),
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Canvas Mode' }),
        modeRow
      ]),
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Page Orientation' }),
        orientRow
      ]),
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Notebook Cover (optional)' }),
        coverRow
      ]),
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Paper Color' }),
        colorRow
      ]),
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Paper Template' }),
        gridEl
      ])
    ],
    footer: [
      el('button', { class: 'btn btn-secondary', text: 'Cancel', onclick: () => modal.close() }),
      el('button', {
        class: 'btn btn-primary',
        onclick: () => {
          const title = titleInput.value.trim() || `Note ${new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
          modal.close();
          onCreate?.({
            title,
            folderId: selectedFolder,
            template: selectedTemplate,
            paperColor: selectedPaper,
            infinite: noteMode === 'infinite',
            orientation,
            cover: coverPreset ? { enabled: true, preset: coverPreset, pattern: 'spine', label: title, subtitle: '', emoji: noteMode === 'infinite' ? '∞' : '📓' } : null
          });
        }
      }, [icon('plus', 17), 'Create Note'])
    ]
  });

  setTimeout(() => titleInput.focus(), 60);
}

export function openTemplateModal({ currentTemplate, currentPaperColor, currentOptions = null, currentOrientation = 'portrait', title = 'Page Template & Orientation', onApply }) {
  let selectedTemplate = currentTemplate || 'lined';
  let selectedPaper = currentPaperColor || '#FFFFFF';
  let selectedOrientation = currentOrientation === 'landscape' ? 'landscape' : 'portrait';
  const tplOpts = { ...DEFAULT_TEMPLATE_OPTIONS, ...(currentOptions || {}) };

  const orientRow = el('div', { style: { display: 'flex', gap: '8px' } });
  const renderOrient = () => {
    orientRow.innerHTML = '';
    for (const o of [
      { id: 'portrait', label: 'Portrait (900×1200)' },
      { id: 'landscape', label: 'Landscape (1200×900)' }
    ]) {
      orientRow.appendChild(el('button', {
        class: `chip ${selectedOrientation === o.id ? 'active' : ''}`,
        style: { height: '32px', padding: '0 13px', fontSize: '12.5px' },
        text: o.label,
        onclick: () => { selectedOrientation = o.id; renderOrient(); }
      }));
    }
  };
  renderOrient();

  const lineStyleRow = el('div', { style: { display: 'flex', gap: '6px' } });
  const renderLineStyle = () => {
    lineStyleRow.innerHTML = '';
    for (const ls of [{ id: 'solid', label: 'Solid' }, { id: 'dashed', label: 'Dashed' }, { id: 'dotted', label: 'Dotted' }]) {
      lineStyleRow.appendChild(el('button', {
        class: `chip ${(tplOpts.lineStyle || 'solid') === ls.id ? 'active' : ''}`,
        text: ls.label,
        onclick: () => { tplOpts.lineStyle = ls.id; renderLineStyle(); renderGrid(); }
      }));
    }
  };
  renderLineStyle();

  const gridEl = el('div', { class: 'template-grid' });
  const renderGrid = () => {
    gridEl.innerHTML = '';
    for (const tpl of TEMPLATES) {
      const thumb = createTemplateThumbCanvas(tpl.id, selectedPaper, 96, 128, tplOpts);
      gridEl.appendChild(el('div', {
        class: `template-card ${selectedTemplate === tpl.id ? 'active' : ''}`,
        onclick: () => { selectedTemplate = tpl.id; renderGrid(); }
      }, [
        el('div', { class: 'template-thumb' }, thumb),
        el('div', { class: 'template-name', text: tpl.name })
      ]));
    }
  };
  renderGrid();

  const colorRow = el('div', { class: 'paper-color-row' });
  const renderColors = () => {
    colorRow.innerHTML = '';
    for (const c of PAPER_COLORS) {
      colorRow.appendChild(el('button', {
        class: `paper-color-btn ${selectedPaper === c.hex ? 'active' : ''}`,
        onclick: () => { selectedPaper = c.hex; renderColors(); renderGrid(); }
      }, [
        el('span', { class: 'paper-color-dot', style: { background: c.hex } }),
        el('span', { text: c.name })
      ]));
    }
  };
  renderColors();

  const spacingVal = el('span', { style: { fontWeight: '700', fontSize: '12px' }, text: `${tplOpts.spacing}px` });
  const opVal = el('span', { style: { fontWeight: '700', fontSize: '12px' }, text: `${Math.round(tplOpts.lineOpacity * 100)}%` });
  const dotVal = el('span', { style: { fontWeight: '700', fontSize: '12px' }, text: `${tplOpts.dotSize}px` });

  const marginSwitch = el('button', {
    class: `switch ${tplOpts.showMargin !== false ? 'on' : ''}`,
    onclick: () => {
      tplOpts.showMargin = !tplOpts.showMargin;
      marginSwitch.classList.toggle('on', tplOpts.showMargin);
      renderGrid();
    }
  });

  const customControls = el('div', { class: 'tpl-customize-grid' }, [
    el('div', { class: 'field' }, [
      el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [
        el('span', { class: 'field-label', text: 'Line / Grid Spacing' }),
        spacingVal
      ]),
      el('input', {
        class: 'range', type: 'range', min: '18', max: '64', step: '2', value: tplOpts.spacing,
        oninput: (e) => { tplOpts.spacing = parseInt(e.target.value, 10); spacingVal.textContent = `${tplOpts.spacing}px`; renderGrid(); }
      })
    ]),
    el('div', { class: 'field' }, [
      el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [
        el('span', { class: 'field-label', text: 'Line Opacity' }),
        opVal
      ]),
      el('input', {
        class: 'range', type: 'range', min: '0.08', max: '0.65', step: '0.02', value: tplOpts.lineOpacity,
        oninput: (e) => { tplOpts.lineOpacity = parseFloat(e.target.value); opVal.textContent = `${Math.round(tplOpts.lineOpacity * 100)}%`; renderGrid(); }
      })
    ]),
    el('div', { class: 'field' }, [
      el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [
        el('span', { class: 'field-label', text: 'Dot Size' }),
        dotVal
      ]),
      el('input', {
        class: 'range', type: 'range', min: '1.0', max: '3.5', step: '0.2', value: tplOpts.dotSize,
        oninput: (e) => { tplOpts.dotSize = parseFloat(e.target.value); dotVal.textContent = `${tplOpts.dotSize}px`; renderGrid(); }
      })
    ]),
      el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' } }, [
        el('span', { class: 'field-label', text: 'Template Line Style' }),
        lineStyleRow
      ]),
      el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' } }, [
        el('span', { class: 'field-label', text: 'Margin Line (Ruled)' }),
        marginSwitch
      ]),
    el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' } }, [
      el('span', { class: 'field-label', text: 'Custom Line Color' }),
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
        el('input', {
          type: 'color', value: tplOpts.lineColor || '#64748B',
          style: { width: '30px', height: '26px', border: 'none', background: 'none', cursor: 'pointer' },
          oninput: (e) => { tplOpts.lineColor = e.target.value; renderGrid(); }
        }),
        el('button', {
          class: 'btn btn-ghost btn-sm', text: 'Auto',
          onclick: () => { tplOpts.lineColor = null; renderGrid(); }
        })
      ])
    ])
  ]);

  const modal = openModal({
    title,
    size: 'wide',
    body: [
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Page Orientation' }),
        orientRow
      ]),
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Paper Color' }),
        colorRow
      ]),
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Template' }),
        gridEl
      ]),
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Customize Lines & Grid' }),
        customControls
      ])
    ],
    footer: [
      el('button', { class: 'btn btn-secondary', text: 'Cancel', onclick: () => modal.close() }),
      el('button', {
        class: 'btn btn-primary',
        text: 'Apply',
        onclick: () => {
          modal.close();
          onApply?.({ template: selectedTemplate, paperColor: selectedPaper, orientation: selectedOrientation, templateOptions: { ...tplOpts } });
        }
      })
    ]
  });
}

export function openFolderModal({ existing = null, onSave }) {
  let color = existing?.color || FOLDER_COLORS[0];
  const input = el('input', {
    class: 'input',
    type: 'text',
    placeholder: 'e.g., Physics, Journal, Sketches',
    value: existing?.name || ''
  });

  const swatches = el('div', { class: 'swatch-grid' });
  const renderSwatches = () => {
    swatches.innerHTML = '';
    for (const c of FOLDER_COLORS) {
      swatches.appendChild(el('button', {
        class: `swatch ${color === c ? 'active' : ''}`,
        style: { background: c, borderColor: 'transparent' },
        onclick: () => { color = c; renderSwatches(); }
      }));
    }
  };
  renderSwatches();

  const modal = openModal({
    title: existing ? 'Rename Folder' : 'New Folder',
    size: 'narrow',
    body: [
      el('label', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Folder Name' }),
        input
      ]),
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Color' }),
        swatches
      ])
    ],
    footer: [
      el('button', { class: 'btn btn-secondary', text: 'Cancel', onclick: () => modal.close() }),
      el('button', {
        class: 'btn btn-primary',
        text: existing ? 'Save' : 'Create',
        onclick: () => {
          const name = input.value.trim();
          if (!name) return showToast('Please enter a folder name', 'error');
          modal.close();
          onSave?.({ name, color });
        }
      })
    ]
  });

  setTimeout(() => input.focus(), 60);
}

export function openSettingsModal({ onBackupImported }) {
  const mkSwitch = (checked, onChange) => {
    const btn = el('button', { class: `switch ${checked ? 'on' : ''}`, role: 'switch', 'aria-checked': String(checked) });
    btn.addEventListener('click', () => {
      const next = !btn.classList.contains('on');
      btn.classList.toggle('on', next);
      btn.setAttribute('aria-checked', String(next));
      onChange(next);
    });
    return btn;
  };

  const storageEl = el('span', { class: 'setting-desc', text: 'Calculating local offline storage...' });
  getStorageEstimate().then((est) => {
    if (est && est.usage !== undefined) {
      storageEl.textContent = `${formatBytes(est.usage)} used locally on this device${est.quota ? ` of ${formatBytes(est.quota)} available` : ''}.`;
    } else {
      storageEl.textContent = 'Stored locally in browser IndexedDB (works 100% offline).';
    }
  });

  const modal = openModal({
    title: 'Settings & Backup',
    body: [
      el('div', { class: 'setting-row' }, [
        el('div', { class: 'setting-meta' }, [
          el('span', { class: 'setting-label', text: 'Dark Mode' }),
          el('span', { class: 'setting-desc', text: 'Easy on the eyes for night studying' })
        ]),
        mkSwitch(store.theme === 'dark', (on) => store.setTheme(on ? 'dark' : 'light'))
      ]),
      el('div', { class: 'setting-row' }, [
        el('div', { class: 'setting-meta' }, [
          el('span', { class: 'setting-label', text: 'Palm Rejection (Stylus Mode)' }),
          el('span', { class: 'setting-desc', text: 'S Pen / stylus writes; finger strictly pans & pinch-zooms' })
        ]),
        mkSwitch(store.palmRejection, (on) => store.updatePref('palmRejection', on))
      ]),
      el('div', { class: 'setting-row' }, [
        el('div', { class: 'setting-meta' }, [
          el('span', { class: 'setting-label', text: 'Stylus Button / Eraser Tip Shortcut' }),
          el('span', { class: 'setting-desc', text: 'Hold S Pen side button or flip pen to erase temporarily' })
        ]),
        mkSwitch(store.stylusEraserShortcut, (on) => store.updatePref('stylusEraserShortcut', on))
      ]),
      el('div', { class: 'setting-row' }, [
        el('div', { class: 'setting-meta' }, [
          el('span', { class: 'setting-label', text: 'Two-Finger Tap to Undo' }),
          el('span', { class: 'setting-desc', text: 'Quickly tap the canvas with two fingers to undo' })
        ]),
        mkSwitch(store.twoFingerUndo, (on) => store.updatePref('twoFingerUndo', on))
      ]),
      el('div', { class: 'setting-row' }, [
        el('div', { class: 'setting-meta' }, [
          el('span', { class: 'setting-label', text: 'Hold-to-Snap Shapes' }),
          el('span', { class: 'setting-desc', text: 'Pause at end of line, circle, or box stroke to straighten' })
        ]),
        mkSwitch(store.snapShapes, (on) => store.updatePref('snapShapes', on))
      ]),
      el('div', { class: 'setting-row' }, [
        el('div', { class: 'setting-meta' }, [
          el('span', { class: 'setting-label', text: 'Toolbar Placement' }),
          el('span', { class: 'setting-desc', text: 'Dock the drawing toolbar on any edge or float freely' })
        ]),
        el('select', {
          class: 'select-pill',
          onchange: (e) => store.updatePref('toolbarPosition', e.target.value)
        }, [
          el('option', { value: 'bottom', text: 'Bottom', selected: store.toolbarPosition === 'bottom' }),
          el('option', { value: 'top', text: 'Top', selected: store.toolbarPosition === 'top' }),
          el('option', { value: 'left', text: 'Left Side', selected: store.toolbarPosition === 'left' }),
          el('option', { value: 'right', text: 'Right Side', selected: store.toolbarPosition === 'right' }),
          el('option', { value: 'floating', text: 'Floating', selected: store.toolbarPosition === 'floating' })
        ])
      ]),
      el('div', { class: 'setting-row', style: { flexDirection: 'column', alignItems: 'stretch', gap: '10px', paddingTop: '14px' } }, [
        el('div', { class: 'setting-meta' }, [
          el('span', { class: 'setting-label', text: 'Offline Storage & Backup' }),
          storageEl
        ]),
        el('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap' } }, [
          el('button', { class: 'btn btn-secondary', onclick: () => exportFullBackup() }, [icon('download', 16), 'Export All Notes (.json)']),
          el('button', {
            class: 'btn btn-secondary',
            onclick: () => {
              const inp = document.getElementById('file-backup-input');
              inp.value = '';
              inp.onchange = async () => {
                const file = inp.files?.[0];
                if (!file) return;
                modal.close();
                onBackupImported?.(file);
              };
              inp.click();
            }
          }, [icon('upload', 16), 'Restore Backup'])
        ])
      ])
    ],
    footer: [
      el('button', { class: 'btn btn-primary', text: 'Done', onclick: () => modal.close() })
    ]
  });
}

