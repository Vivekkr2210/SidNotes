// Reusable modals, popovers, confirm dialog, Template Picker & Settings for SidNotes
import { el, formatBytes, showToast } from '../utils.js';
import { icon } from '../icons.js';
import { store, FOLDER_COLORS, getFolderDescendantIds, getIndentedFolders } from '../state.js';
import { TEMPLATES, PAPER_COLORS, DEFAULT_TEMPLATE_OPTIONS, createTemplateThumbCanvas } from '../canvas/templates.js';
import { getStorageEstimate } from '../db.js';
import { exportFullBackup, parsePageRange, exportPagesWithOptions } from '../export/exporter.js';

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

const modalCloseStack = [];

export function closeTopModal() {
  if (!modalCloseStack.length) return false;
  const close = modalCloseStack[modalCloseStack.length - 1];
  close();
  return true;
}

export function openModal({ title, body, footer, size = '', onClose }) {
  const root = document.getElementById('modal-root');
  if (!root) return { close: () => {} };

  const backdrop = el('div', { class: 'modal-backdrop' });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    const idx = modalCloseStack.indexOf(close);
    if (idx !== -1) modalCloseStack.splice(idx, 1);
    backdrop.remove();
    document.removeEventListener('keydown', onKey);
    onClose?.();
  };
  modalCloseStack.push(close);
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
  const preset = store.defaultNotePreset || { template: 'lined', paperColor: '#FFFFFF', orientation: 'portrait' };
  let selectedTemplate = preset.template || 'lined';
  let selectedPaper = preset.paperColor || '#FFFFFF';
  let selectedFolder = defaultFolderId;
  let noteMode = 'pages'; // 'pages' | 'infinite'
  let orientation = preset.orientation || 'portrait'; // 'portrait' | 'landscape'
  let coverPreset = ''; // '' = live thumbnail
  let saveAsDefault = false;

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
    ...getIndentedFolders(store.folders).map(({ folder: f, depth }) => el('option', {
      value: f.id,
      text: `${'  '.repeat(depth)}${depth > 0 ? '└ ' : ''}${f.name}`,
      selected: f.id === selectedFolder
    }))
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
      el('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', marginRight: 'auto', fontSize: '12px', color: 'var(--text-2)', cursor: 'pointer' } }, [
        el('input', {
          type: 'checkbox',
          onchange: (e) => { saveAsDefault = e.target.checked; }
        }),
        'Save as default preset'
      ]),
      el('button', { class: 'btn btn-secondary', text: 'Cancel', onclick: () => modal.close() }),
      el('button', {
        class: 'btn btn-primary',
        onclick: async () => {
          const title = titleInput.value.trim() || `Note ${new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
          if (saveAsDefault) {
            await store.updatePref('defaultNotePreset', { template: selectedTemplate, paperColor: selectedPaper, orientation });
          }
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

export function openFolderModal({ existing = null, defaultParentId = null, defaultIsSubject = false, onSave }) {
  let color = existing?.color || FOLDER_COLORS[0];
  let parentId = existing ? (existing.parentId || null) : (defaultParentId || null);
  let isSubject = existing ? !!existing.isSubject : !!defaultIsSubject;
  const input = el('input', {
    class: 'input',
    type: 'text',
    placeholder: 'e.g., Physics, Unit 2, Assignments',
    value: existing?.name || ''
  });

  const subjectCheck = el('input', {
    type: 'checkbox',
    checked: isSubject,
    onchange: (e) => { isSubject = e.target.checked; }
  });

  const excluded = existing ? getFolderDescendantIds(store.folders, existing.id) : null;
  const parentOptions = getIndentedFolders(store.folders, excluded);
  const parentSelect = el('select', { class: 'input' }, [
    el('option', { value: '', text: 'None (Top-Level Folder)', selected: !parentId }),
    ...parentOptions.map(({ folder: f, depth }) => el('option', {
      value: f.id,
      text: `${'  '.repeat(depth)}${depth > 0 ? '└ ' : ''}${f.name}`,
      selected: f.id === parentId
    }))
  ]);
  parentSelect.addEventListener('change', () => { parentId = parentSelect.value || null; });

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
    title: existing ? 'Edit Folder' : (defaultParentId ? 'New Sub-Folder' : 'New Folder'),
    size: 'narrow',
    body: [
      el('label', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Folder Name' }),
        input
      ]),
      el('label', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Parent Folder (optional)' }),
        parentSelect
      ]),
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Color' }),
        swatches
      ]),
      el('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: 'var(--text-1)', cursor: 'pointer', paddingTop: '2px' } }, [
        subjectCheck,
        el('span', { text: 'Mark as Subject (show in Dashboard Subject Progress)' })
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
          onSave?.({ name, color, parentId, isSubject });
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
          el('span', { class: 'setting-label', text: 'Smart Alignment Guides' }),
          el('span', { class: 'setting-desc', text: 'Show subtle dotted snap lines when moving/resizing shapes (hold Alt to bypass)' })
        ]),
        mkSwitch(store.snapAlignment, (on) => store.updatePref('snapAlignment', on))
      ]),
      (() => {
        const stabVal = el('span', { style: { fontWeight: '700', fontSize: '12.5px', minWidth: '40px', textAlign: 'right' }, text: `${store.inkStabilization ?? 35}%` });
        return el('div', { class: 'setting-row' }, [
          el('div', { class: 'setting-meta' }, [
            el('span', { class: 'setting-label', text: 'Ink Stability (Streamline)' }),
            el('span', { class: 'setting-desc', text: 'Smooths hand jitter for neater handwriting & curves (0% = raw)' })
          ]),
          el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', width: '160px', flexShrink: '0' } }, [
            el('input', {
              class: 'range',
              type: 'range',
              min: '0',
              max: '100',
              step: '5',
              value: store.inkStabilization ?? 35,
              oninput: (e) => {
                const v = parseInt(e.target.value, 10);
                store.updatePref('inkStabilization', v);
                stabVal.textContent = `${v}%`;
              }
            }),
            stabVal
          ])
        ]);
      })(),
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
          storageEl,
          el('span', {
            class: 'setting-desc',
            style: { color: (store.lastBackupAt && Date.now() - store.lastBackupAt < 14 * 86400000) ? 'var(--text-3)' : 'var(--warning)' },
            text: store.lastBackupAt
              ? `Last backup: ${new Date(store.lastBackupAt).toLocaleDateString()}`
              : 'No full backup exported yet — export one to keep your notes extra safe!'
          })
        ]),
        el('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap' } }, [
          el('button', { class: 'btn btn-secondary', onclick: () => exportFullBackup() }, [icon('export', 16), 'Export All Notes (.json)']),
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
          }, [icon('import', 16), 'Restore Backup'])
        ])
      ])
    ],
    footer: [
      el('button', { class: 'btn btn-primary', text: 'Done', onclick: () => modal.close() })
    ]
  });
}

export function openExportModal({ note, pages, currentIndex = 0 }) {
  const total = Math.max(1, pages.length);
  let format = 'pdf';         // pdf | png | jpg | json
  let rangeMode = 'all';      // all | current | custom
  let customRange = total > 1 ? `1-${total}` : '1';
  let scale = 2;              // 1.5 | 2 | 3
  let jpegQuality = 0.9;      // 0.72 | 0.9 | 0.96
  let includeBg = true;

  const nameInput = el('input', {
    class: 'input',
    type: 'text',
    value: note?.title || 'SidNote',
    placeholder: 'File name'
  });

  const formatGrid = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '8px' } });
  const rangeSection = el('div', { class: 'field' });
  const qualitySection = el('div', { class: 'field' });
  const bgRow = el('div', { class: 'setting-row', style: { padding: '6px 0 0', borderBottom: 'none' } });
  const rangeError = el('div', { style: { fontSize: '12px', color: 'var(--danger)', display: 'none' } });
  const summaryEl = el('div', {
    style: {
      padding: '10px 12px',
      borderRadius: '10px',
      background: 'var(--bg-surface-2)',
      border: '1px solid var(--border)',
      fontSize: '12.5px',
      color: 'var(--text-2)',
      fontWeight: '500'
    }
  });
  const exportBtn = el('button', { class: 'btn btn-primary' }, [icon('export', 16), 'Export']);

  const customInput = el('input', {
    class: 'input',
    type: 'text',
    value: customRange,
    placeholder: `e.g. 1-${Math.min(3, total)}, ${total}`,
    oninput: (e) => { customRange = e.target.value; updateSummary(); }
  });

  const bgSwitch = el('button', {
    class: `switch ${includeBg ? 'on' : ''}`,
    onclick: () => {
      includeBg = !includeBg;
      bgSwitch.classList.toggle('on', includeBg);
      updateSummary();
    }
  });

  const resolveIndices = () => {
    if (format === 'json') return { indices: pages.map((_, i) => i), error: null };
    if (rangeMode === 'current') return { indices: [Math.min(currentIndex, total - 1)], error: null };
    if (rangeMode === 'all') return { indices: pages.map((_, i) => i), error: null };
    return parsePageRange(customRange, total);
  };

  const updateSummary = () => {
    const isJson = format === 'json';
    rangeSection.classList.toggle('hidden', isJson);
    qualitySection.classList.toggle('hidden', isJson);
    bgRow.classList.toggle('hidden', isJson);
    customInput.classList.toggle('hidden', rangeMode !== 'custom');

    const { indices, error } = resolveIndices();
    if (error) {
      rangeError.textContent = error;
      rangeError.style.display = 'block';
      exportBtn.disabled = true;
      summaryEl.textContent = 'Fix the page range above to continue.';
      return;
    }
    rangeError.style.display = 'none';
    exportBtn.disabled = false;

    const base = (nameInput.value.trim() || note?.title || 'SidNote').replace(/[\\/:*?"<>|]+/g, '_');
    if (isJson) {
      summaryEl.textContent = `Saves ${base}.sidnotes.json (full editable note with strokes, covers, PDFs & audio).`;
      exportBtn.lastChild.textContent = 'Export Backup';
    } else {
      const qLabel = scale === 1.5 ? 'Standard' : scale === 3 ? 'Ultra Print' : 'High';
      const extLabel = format.toUpperCase();
      const bgLabel = includeBg ? 'With template/background' : (format === 'png' ? 'Transparent ink only' : 'Plain white background');
      const countLabel = `${indices.length} page${indices.length === 1 ? '' : 's'}`;
      summaryEl.textContent = `Ready: ${base}.${format === 'jpg' ? 'jpg' : format} · ${countLabel} · ${qLabel} (${scale}×) · ${bgLabel}`;
      exportBtn.lastChild.textContent = `Export ${extLabel}`;
    }
  };

  const renderFormats = () => {
    formatGrid.innerHTML = '';
    const defs = [
      { id: 'pdf', title: 'PDF Document', desc: 'Multi-page, printable', ic: 'pdf' },
      { id: 'png', title: 'PNG Image', desc: 'Sharp, supports transparency', ic: 'image' },
      { id: 'jpg', title: 'JPEG Image', desc: 'Compact size for sharing', ic: 'image' },
      { id: 'json', title: 'SidNotes Backup', desc: 'Editable + audio/media', ic: 'copy' }
    ];
    for (const d of defs) {
      const active = format === d.id;
      formatGrid.appendChild(el('button', {
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          padding: '10px 12px',
          borderRadius: '10px',
          border: `1.5px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
          background: active ? 'var(--accent-soft)' : 'var(--bg-surface-2)',
          color: active ? 'var(--accent)' : 'var(--text-1)',
          textAlign: 'left'
        },
        onclick: () => { format = d.id; renderFormats(); updateSummary(); }
      }, [
        icon(d.ic, 19),
        el('div', { style: { display: 'flex', flexDirection: 'column', gap: '1px' } }, [
          el('span', { style: { fontWeight: '700', fontSize: '13px' }, text: d.title }),
          el('span', { style: { fontSize: '11px', color: 'var(--text-3)' }, text: d.desc })
        ])
      ]));
    }
  };

  const rangeTabs = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px' } });
  const renderRanges = () => {
    rangeTabs.innerHTML = '';
    for (const r of [
      { id: 'all', label: `All Pages (1–${total})` },
      { id: 'current', label: `Current Page (${currentIndex + 1})` },
      { id: 'custom', label: 'Custom Range' }
    ]) {
      rangeTabs.appendChild(el('button', {
        class: `chip ${rangeMode === r.id ? 'active' : ''}`,
        style: { height: '32px', padding: '0 12px' },
        text: r.label,
        onclick: () => { rangeMode = r.id; renderRanges(); updateSummary(); }
      }));
    }
  };

  const qualityTabs = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px' } });
  const renderQuality = () => {
    qualityTabs.innerHTML = '';
    for (const q of [
      { label: 'Standard (1.5×)', scale: 1.5, q: 0.8 },
      { label: 'High (2×)', scale: 2, q: 0.9 },
      { label: 'Ultra Print (3×)', scale: 3, q: 0.95 }
    ]) {
      qualityTabs.appendChild(el('button', {
        class: `chip ${scale === q.scale ? 'active' : ''}`,
        style: { height: '32px', padding: '0 12px' },
        text: q.label,
        onclick: () => { scale = q.scale; jpegQuality = q.q; renderQuality(); updateSummary(); }
      }));
    }
  };

  nameInput.addEventListener('input', updateSummary);

  rangeSection.append(
    el('span', { class: 'field-label', text: 'Page Range' }),
    rangeTabs,
    customInput,
    rangeError
  );
  qualitySection.append(
    el('span', { class: 'field-label', text: 'Resolution & Quality' }),
    qualityTabs
  );
  bgRow.append(
    el('div', { class: 'setting-meta' }, [
      el('span', { class: 'setting-label', text: 'Include Paper Template / PDF Background' }),
      el('span', { class: 'setting-desc', text: 'Turn off to export ink only (transparent on PNG)' })
    ]),
    bgSwitch
  );

  renderFormats();
  renderRanges();
  renderQuality();
  updateSummary();

  const modal = openModal({
    title: 'Export Note',
    size: 'wide',
    body: [
      el('label', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'File Name' }),
        nameInput
      ]),
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'File Format' }),
        formatGrid
      ]),
      rangeSection,
      qualitySection,
      bgRow,
      summaryEl
    ],
    footer: [
      el('button', { class: 'btn btn-secondary', text: 'Cancel', onclick: () => modal.close() }),
      exportBtn
    ]
  });

  exportBtn.addEventListener('click', async () => {
    const { indices, error } = resolveIndices();
    if (error) return;
    const filename = nameInput.value.trim() || note?.title || 'SidNote';
    modal.close();
    await exportPagesWithOptions({
      note,
      pages,
      indices,
      format,
      filename,
      scale,
      includeBg,
      jpegQuality
    });
  });
}

export function openShortcutsModal() {
  const rows = [
    ['P', 'Pen tool'],
    ['H', 'Highlighter tool'],
    ['S', 'Study Reveal Tape tool'],
    ['E', 'Eraser tool'],
    ['L', 'Lasso select & align'],
    ['T', 'Text box tool'],
    ['R', 'Laser pointer'],
    ['G', 'Toggle on-canvas Ruler'],
    ['V', 'Toggle Read Mode (lock editing)'],
    ['F', 'Toggle Full Screen'],
    ['Ctrl + Z / Ctrl + Y', 'Undo / Redo (incl. page ops)'],
    ['Ctrl + N', 'Quick Capture note (Inbox)'],
    ['Alt (while dragging)', 'Temporarily bypass alignment snap'],
    ['Shift (lines/shapes)', 'Lock 15° angle or square ratio'],
    ['Double-tap shape', 'Add/edit centered text label'],
    ['Delete / Backspace', 'Delete selected shape/item'],
    ['+ / − / 0', 'Zoom in / out / fit width'],
    ['?', 'Open this shortcuts cheatsheet']
  ];
  const modal = openModal({
    title: 'Keyboard Shortcuts',
    size: 'wide',
    body: el('div', { class: 'shortcuts-grid' }, rows.map(([k, d]) => el('div', { class: 'shortcut-row' }, [
      el('kbd', { class: 'kbd-pill', text: k }),
      el('span', { text: d })
    ]))),
    footer: [el('button', { class: 'btn btn-primary', text: 'Close', onclick: () => modal.close() })]
  });
}

export function openShapeLabelModal({ shape, onSave }) {
  const input = el('textarea', {
    class: 'input',
    rows: '3',
    placeholder: 'Type text to display inside this shape...',
    style: { height: 'auto', padding: '10px 12px', resize: 'vertical' }
  });
  input.value = shape?.label || '';

  const modal = openModal({
    title: 'Shape Text Label',
    size: 'narrow',
    body: [
      el('label', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Centered Label (supports multiple lines)' }),
        input
      ])
    ],
    footer: [
      shape?.label ? el('button', {
        class: 'btn btn-danger',
        style: { marginRight: 'auto' },
        text: 'Clear',
        onclick: () => { modal.close(); onSave?.(''); }
      }) : null,
      el('button', { class: 'btn btn-secondary', text: 'Cancel', onclick: () => modal.close() }),
      el('button', {
        class: 'btn btn-primary',
        text: 'Save Label',
        onclick: () => { modal.close(); onSave?.(input.value.trim()); }
      })
    ]
  });
  setTimeout(() => input.focus(), 50);
}

export function openLinkModal({ notes = [], pages = [], currentNoteId = null, onSave }) {
  let targetType = 'page'; // 'page' | 'note'
  const labelInput = el('input', { class: 'input', type: 'text', placeholder: 'e.g. See Chapter 2 Summary' });
  const pageSel = el('select', { class: 'input' }, pages.map((p, i) => el('option', {
    value: String(i),
    text: `Page ${i + 1}${p.bookmarked ? ' ★' : ''}${p.bookmarkLabel ? ` — ${p.bookmarkLabel}` : ''}`
  })));
  const noteSel = el('select', { class: 'input' }, notes.filter((n) => !n.trashed && n.id !== currentNoteId).map((n) => el('option', {
    value: n.id,
    text: n.title || 'Untitled Note'
  })));

  const pageWrap = el('label', { class: 'field' }, [el('span', { class: 'field-label', text: 'Target Page' }), pageSel]);
  const noteWrap = el('label', { class: 'field hidden' }, [el('span', { class: 'field-label', text: 'Target Notebook' }), noteSel]);
  const tabRow = el('div', { style: { display: 'flex', gap: '8px' } });
  const renderTabs = () => {
    tabRow.innerHTML = '';
    for (const m of [{ id: 'page', label: 'Page in This Note' }, { id: 'note', label: 'Another Notebook' }]) {
      tabRow.appendChild(el('button', {
        class: `chip ${targetType === m.id ? 'active' : ''}`,
        style: { flex: '1', justifyContent: 'center', height: '32px' },
        text: m.label,
        onclick: () => {
          targetType = m.id;
          pageWrap.classList.toggle('hidden', targetType !== 'page');
          noteWrap.classList.toggle('hidden', targetType !== 'note');
          renderTabs();
        }
      }));
    }
  };
  renderTabs();

  const modal = openModal({
    title: 'Insert Internal Link',
    size: 'narrow',
    body: [
      tabRow,
      pageWrap,
      noteWrap,
      el('label', { class: 'field' }, [el('span', { class: 'field-label', text: 'Link Label (optional)' }), labelInput])
    ],
    footer: [
      el('button', { class: 'btn btn-secondary', text: 'Cancel', onclick: () => modal.close() }),
      el('button', {
        class: 'btn btn-primary',
        text: 'Insert Link',
        onclick: () => {
          if (targetType === 'note' && !noteSel.value) {
            showToast('No other notebooks available to link yet', 'info');
            return;
          }
          const pageIndex = parseInt(pageSel.value, 10) || 0;
          const targetId = targetType === 'note' ? noteSel.value : null;
          const autoLbl = targetType === 'page'
            ? `Page ${pageIndex + 1}`
            : (notes.find((n) => n.id === targetId)?.title || 'Open Note');
          modal.close();
          onSave?.({ label: labelInput.value.trim() || autoLbl, targetType, targetId, pageIndex });
        }
      })
    ]
  });
}

export function openSnapshotsModal({ snapshots = [], onRestore }) {
  const listEl = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } });
  if (!snapshots.length) {
    listEl.appendChild(el('div', {
      style: { padding: '20px', textAlign: 'center', color: 'var(--text-3)', fontSize: '13px' },
      text: 'No automatic snapshots yet. Snapshots are created automatically before clearing a page, deleting multiple pages, or importing documents.'
    }));
  } else {
    for (const sn of [...snapshots].reverse()) {
      listEl.appendChild(el('div', {
        style: {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
          padding: '10px 12px',
          borderRadius: '10px',
          background: 'var(--bg-surface-2)',
          border: '1px solid var(--border)'
        }
      }, [
        el('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } }, [
          el('span', { style: { fontWeight: '700', fontSize: '13px' }, text: sn.reason || 'Snapshot' }),
          el('span', { style: { fontSize: '11.5px', color: 'var(--text-3)' }, text: `${new Date(sn.savedAt).toLocaleString()} · ${sn.pages?.length || 0} pg` })
        ]),
        el('button', {
          class: 'btn btn-secondary btn-sm',
          text: 'Restore',
          onclick: () => {
            modal.close();
            onRestore?.(sn);
          }
        })
      ]));
    }
  }
  const modal = openModal({
    title: 'Version History (Snapshots)',
    size: 'narrow',
    body: listEl,
    footer: [el('button', { class: 'btn btn-primary', text: 'Done', onclick: () => modal.close() })]
  });
}

export function getTodayIso() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function isNoteDueForReview(note) {
  if (!note || note.trashed || !note.reviewDate) return false;
  if (note.studyStatus === 'mastered') return false;
  return note.reviewDate <= getTodayIso();
}

export function getStudyStatusMeta(status) {
  if (status === 'todo') return { id: 'todo', label: 'To Read' };
  if (status === 'revising') return { id: 'revising', label: 'Revising' };
  if (status === 'mastered') return { id: 'mastered', label: 'Mastered' };
  return null;
}

export function openStudyStatusModal({ note, onSave }) {
  let studyStatus = note?.studyStatus || '';
  let reviewDate = note?.reviewDate || '';

  const statusRow = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '6px' } });
  const renderStatuses = () => {
    statusRow.innerHTML = '';
    for (const s of [
      { id: '', label: 'None' },
      { id: 'todo', label: 'To Read' },
      { id: 'revising', label: 'Revising' },
      { id: 'mastered', label: 'Mastered' }
    ]) {
      statusRow.appendChild(el('button', {
        class: `chip ${studyStatus === s.id ? 'active' : ''}`,
        style: { justifyContent: 'center', height: '32px', fontSize: '12px' },
        text: s.label,
        onclick: () => {
          studyStatus = s.id;
          if (studyStatus === 'mastered') {
            reviewDate = '';
            dateInp.value = '';
          }
          renderStatuses();
        }
      }));
    }
  };

  const dateInp = el('input', {
    class: 'input',
    type: 'date',
    value: reviewDate,
    onchange: (e) => { reviewDate = e.target.value; }
  });

  const addDaysIso = (days) => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const presets = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } }, [
    ...[
      { label: 'Today', days: 0 },
      { label: '+1 day', days: 1 },
      { label: '+3 days', days: 3 },
      { label: '+7 days', days: 7 },
      { label: '+14 days', days: 14 }
    ].map((p) => el('button', {
      class: 'chip',
      style: { height: '28px', fontSize: '11.5px' },
      text: p.label,
      onclick: () => {
        reviewDate = addDaysIso(p.days);
        dateInp.value = reviewDate;
        if (!studyStatus || studyStatus === 'mastered') {
          studyStatus = 'revising';
          renderStatuses();
        }
      }
    })),
    el('button', {
      class: 'chip',
      style: { height: '28px', fontSize: '11.5px' },
      text: 'Clear Date',
      onclick: () => { reviewDate = ''; dateInp.value = ''; }
    })
  ]);

  renderStatuses();

  const modal = openModal({
    title: 'Study Status & Review Date',
    size: 'narrow',
    body: [
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Revision Progress' }),
        statusRow
      ]),
      el('label', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Next Review Date (Spaced Repetition)' }),
        dateInp
      ]),
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Quick Schedule' }),
        presets
      ])
    ],
    footer: [
      el('button', { class: 'btn btn-secondary', text: 'Cancel', onclick: () => modal.close() }),
      el('button', {
        class: 'btn btn-primary',
        text: 'Save',
        onclick: () => { modal.close(); onSave?.({ studyStatus, reviewDate }); }
      })
    ]
  });
}

