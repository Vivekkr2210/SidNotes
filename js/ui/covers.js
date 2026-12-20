// Custom Notebook Covers — Presets, Patterns, Renderer & Designer Modal
import { el } from '../utils.js';
import { openModal } from './modals.js';

export const COVER_PRESETS = [
  { id: 'cobalt', name: 'Cobalt', bg: 'linear-gradient(145deg, #3B6EF5 0%, #1E40AF 100%)', spine: '#172E80', accent: '#93C5FD', text: '#FFFFFF' },
  { id: 'indigo', name: 'Indigo Dusk', bg: 'linear-gradient(145deg, #6366F1 0%, #4338CA 55%, #312E81 100%)', spine: '#1E1B4B', accent: '#C7D2FE', text: '#FFFFFF' },
  { id: 'emerald', name: 'Emerald', bg: 'linear-gradient(145deg, #10B981 0%, #047857 100%)', spine: '#064E3B', accent: '#A7F3D0', text: '#FFFFFF' },
  { id: 'teal', name: 'Ocean Teal', bg: 'linear-gradient(145deg, #14B8A6 0%, #0F766E 100%)', spine: '#115E59', accent: '#99F6E4', text: '#FFFFFF' },
  { id: 'crimson', name: 'Crimson', bg: 'linear-gradient(145deg, #E11D48 0%, #9F1239 100%)', spine: '#881337', accent: '#FECDD3', text: '#FFFFFF' },
  { id: 'coral', name: 'Sunset Coral', bg: 'linear-gradient(145deg, #FB7185 0%, #F97316 100%)', spine: '#C2410C', accent: '#FFEDD5', text: '#FFFFFF' },
  { id: 'amber', name: 'Amber Gold', bg: 'linear-gradient(145deg, #F59E0B 0%, #B45309 100%)', spine: '#78350F', accent: '#FEF3C7', text: '#FFFFFF' },
  { id: 'lavender', name: 'Lavender', bg: 'linear-gradient(145deg, #A78BFA 0%, #7C3AED 100%)', spine: '#5B21B6', accent: '#EDE9FE', text: '#FFFFFF' },
  { id: 'sakura', name: 'Blush', bg: 'linear-gradient(145deg, #FCE7F3 0%, #FBCFE8 100%)', spine: '#F472B6', accent: '#DB2777', text: '#831843' },
  { id: 'sage', name: 'Sage Linen', bg: 'linear-gradient(145deg, #E6F0EA 0%, #CBDED3 100%)', spine: '#5F8D74', accent: '#2D5A43', text: '#1C3A2B' },
  { id: 'slate', name: 'Slate Pro', bg: 'linear-gradient(145deg, #334155 0%, #0F172A 100%)', spine: '#020617', accent: '#94A3B8', text: '#F8FAFC' },
  { id: 'ivory', name: 'Classic Cream', bg: 'linear-gradient(145deg, #FAF7F0 0%, #EFE8D8 100%)', spine: '#B49A73', accent: '#8B6F47', text: '#3E3224' }
];

export const COVER_PATTERNS = [
  { id: 'spine', name: 'Classic Spine' },
  { id: 'stripe', name: 'Band Stripe' },
  { id: 'dots', name: 'Minimal Dots' },
  { id: 'ribbon', name: 'Corner Ribbon' }
];

export const COVER_EMOJIS = ['', '📓', '📚', '🧠', '⚡', '🎨', '🔬', '∑', '💼', '🎵', '🌱', '✨'];

export function getCoverPreset(id) {
  return COVER_PRESETS.find((c) => c.id === id) || COVER_PRESETS[0];
}

export function renderCoverElement(cover, fallbackTitle = 'Untitled', compact = false) {
  const preset = getCoverPreset(cover?.preset || 'cobalt');
  const pattern = cover?.pattern || 'spine';
  const title = cover?.label || fallbackTitle || 'Untitled';
  const subtitle = cover?.subtitle || '';
  const emoji = cover?.emoji || '';

  const node = el('div', {
    class: `nb-cover pattern-${pattern} ${compact ? 'compact' : ''}`,
    style: {
      background: cover?.customBg || preset.bg,
      color: preset.text,
      '--cover-spine': preset.spine,
      '--cover-accent': preset.accent
    }
  }, [
    el('div', { class: 'nb-cover-spine' }),
    pattern === 'stripe' ? el('div', { class: 'nb-cover-stripe' }) : null,
    pattern === 'ribbon' ? el('div', { class: 'nb-cover-ribbon' }) : null,
    pattern === 'dots' ? el('div', { class: 'nb-cover-dots' }) : null,
    el('div', { class: 'nb-cover-content' }, [
      emoji ? el('div', { class: 'nb-cover-emoji', text: emoji }) : null,
      el('div', { class: 'nb-cover-label', text: title }),
      subtitle ? el('div', { class: 'nb-cover-sub', text: subtitle }) : null
    ])
  ]);
  return node;
}

export function openCoverDesignerModal({ noteTitle, currentCover = null, onApply }) {
  let state = currentCover
    ? { ...currentCover }
    : { enabled: true, preset: 'cobalt', pattern: 'spine', label: noteTitle || '', subtitle: '', emoji: '📓' };

  const previewWrap = el('div', { class: 'cover-preview-wrap' });
  const renderPreview = () => {
    previewWrap.innerHTML = '';
    if (!state.enabled) {
      previewWrap.appendChild(el('div', {
        style: {
          width: '150px',
          aspectRatio: '3 / 4',
          borderRadius: '10px',
          border: '2px dashed var(--border-strong)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--text-3)',
          fontSize: '12px',
          textAlign: 'center',
          padding: '12px'
        },
        text: 'Showing live Page 1 thumbnail'
      }));
    } else {
      previewWrap.appendChild(renderCoverElement(state, noteTitle));
    }
  };

  const enabledSwitch = el('button', {
    class: `switch ${state.enabled ? 'on' : ''}`,
    onclick: () => {
      state.enabled = !state.enabled;
      enabledSwitch.classList.toggle('on', state.enabled);
      renderPreview();
    }
  });

  const labelInput = el('input', {
    class: 'input',
    type: 'text',
    placeholder: noteTitle || 'Cover title',
    value: state.label || '',
    oninput: (e) => { state.label = e.target.value; state.enabled = true; enabledSwitch.classList.add('on'); renderPreview(); }
  });

  const subInput = el('input', {
    class: 'input',
    type: 'text',
    placeholder: 'Optional subtitle (e.g. Semester 2)',
    value: state.subtitle || '',
    oninput: (e) => { state.subtitle = e.target.value; renderPreview(); }
  });

  const presetGrid = el('div', { class: 'cover-swatch-grid' });
  const renderPresets = () => {
    presetGrid.innerHTML = '';
    for (const p of COVER_PRESETS) {
      presetGrid.appendChild(el('button', {
        class: `cover-swatch ${state.preset === p.id ? 'active' : ''}`,
        style: { background: p.bg },
        title: p.name,
        onclick: () => { state.preset = p.id; state.enabled = true; enabledSwitch.classList.add('on'); renderPresets(); renderPreview(); }
      }));
    }
  };
  renderPresets();

  const patternRow = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } });
  const renderPatterns = () => {
    patternRow.innerHTML = '';
    for (const pat of COVER_PATTERNS) {
      patternRow.appendChild(el('button', {
        class: `chip ${state.pattern === pat.id ? 'active' : ''}`,
        text: pat.name,
        onclick: () => { state.pattern = pat.id; state.enabled = true; enabledSwitch.classList.add('on'); renderPatterns(); renderPreview(); }
      }));
    }
  };
  renderPatterns();

  const emojiRow = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '5px' } });
  const renderEmojis = () => {
    emojiRow.innerHTML = '';
    for (const em of COVER_EMOJIS) {
      emojiRow.appendChild(el('button', {
        class: `chip ${state.emoji === em ? 'active' : ''}`,
        text: em || 'None',
        onclick: () => { state.emoji = em; state.enabled = true; enabledSwitch.classList.add('on'); renderEmojis(); renderPreview(); }
      }));
    }
  };
  renderEmojis();

  renderPreview();

  const modal = openModal({
    title: 'Customize Notebook Cover',
    size: 'wide',
    body: [
      el('div', { class: 'cover-designer-layout' }, [
        previewWrap,
        el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', flex: '1', minWidth: '220px' } }, [
          el('div', { class: 'setting-row', style: { padding: '0 0 8px' } }, [
            el('span', { class: 'setting-label', text: 'Show custom cover on shelf' }),
            enabledSwitch
          ]),
          el('label', { class: 'field' }, [
            el('span', { class: 'field-label', text: 'Cover Title' }),
            labelInput
          ]),
          el('label', { class: 'field' }, [
            el('span', { class: 'field-label', text: 'Subtitle' }),
            subInput
          ]),
          el('div', { class: 'field' }, [
            el('span', { class: 'field-label', text: 'Style' }),
            presetGrid
          ]),
          el('div', { class: 'field' }, [
            el('span', { class: 'field-label', text: 'Pattern' }),
            patternRow
          ]),
          el('div', { class: 'field' }, [
            el('span', { class: 'field-label', text: 'Badge' }),
            emojiRow
          ])
        ])
      ])
    ],
    footer: [
      el('button', {
        class: 'btn btn-ghost',
        text: 'Use Page Thumbnail',
        onclick: () => {
          modal.close();
          onApply?.(null);
        }
      }),
      el('button', { class: 'btn btn-secondary', text: 'Cancel', onclick: () => modal.close() }),
      el('button', {
        class: 'btn btn-primary',
        text: 'Save Cover',
        onclick: () => {
          modal.close();
          onApply?.(state.enabled ? { ...state } : null);
        }
      })
    ]
  });
}

