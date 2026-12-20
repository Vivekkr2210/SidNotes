// Reusable modals, popovers, confirm dialog, Template Picker & Settings for SidNotes
import { el, formatBytes, showToast } from '../utils.js';
import { icon } from '../icons.js';
import { store, FOLDER_COLORS } from '../state.js';
import { TEMPLATES, PAPER_COLORS, createTemplateThumbCanvas } from '../canvas/templates.js';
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

  const titleInput = el('input', {
    class: 'input',
    type: 'text',
    placeholder: 'Untitled Note',
    value: ''
  });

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
            paperColor: selectedPaper
          });
        }
      }, [icon('plus', 17), 'Create Note'])
    ]
  });

  setTimeout(() => titleInput.focus(), 60);
}

export function openTemplateModal({ currentTemplate, currentPaperColor, title = 'Page Template', onApply }) {
  let selectedTemplate = currentTemplate || 'lined';
  let selectedPaper = currentPaperColor || '#FFFFFF';

  const gridEl = el('div', { class: 'template-grid' });
  const renderGrid = () => {
    gridEl.innerHTML = '';
    for (const tpl of TEMPLATES) {
      const thumb = createTemplateThumbCanvas(tpl.id, selectedPaper, 96, 128);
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

  const modal = openModal({
    title,
    size: 'wide',
    body: [
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Paper Color' }),
        colorRow
      ]),
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'Template' }),
        gridEl
      ])
    ],
    footer: [
      el('button', { class: 'btn btn-secondary', text: 'Cancel', onclick: () => modal.close() }),
      el('button', {
        class: 'btn btn-primary',
        text: 'Apply',
        onclick: () => {
          modal.close();
          onApply?.({ template: selectedTemplate, paperColor: selectedPaper });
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

