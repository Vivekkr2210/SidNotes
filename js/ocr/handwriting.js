// Handwriting-to-Text OCR converter for SidNotes (Tesseract.js with offline cache & clean preview modal)
import { el, showToast } from '../utils.js';
import { icon } from '../icons.js';
import { drawStroke } from '../canvas/ink.js';
import { getStrokeBounds, unionBounds } from '../canvas/geometry.js';
import { openModal } from '../ui/modals.js';

let tesseractPromise = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      if (window.Tesseract) return resolve(window.Tesseract);
      existing.addEventListener('load', () => resolve(window.Tesseract));
      existing.addEventListener('error', reject);
      return;
    }
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve(window.Tesseract);
    s.onerror = reject;
    document.head.appendChild(s);
  });
}

async function ensureTesseract() {
  if (window.Tesseract) return window.Tesseract;
  if (tesseractPromise) return tesseractPromise;
  tesseractPromise = (async () => {
    try {
      const lib = await loadScript('./vendor/tesseract/tesseract.min.js');
      if (lib) return lib;
    } catch {
      // Fallback to CDN (cached by Service Worker for future offline use)
    }
    const lib = await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js');
    if (!lib) throw new Error('Could not load OCR engine');
    return lib;
  })().catch((err) => {
    tesseractPromise = null;
    throw err;
  });
  return tesseractPromise;
}

/**
 * Renders selected strokes (or all non-highlighter strokes) in high-contrast black-on-white
 * for best OCR accuracy.
 */
export function renderStrokesForOcr(strokes) {
  const inkStrokes = (strokes || []).filter((s) => s.tool !== 'highlighter' && s.points?.length);
  if (!inkStrokes.length) return null;

  const bounds = unionBounds(inkStrokes.map(getStrokeBounds));
  if (!bounds || bounds.w < 4 || bounds.h < 4) return null;

  const pad = 32;
  const maxW = 1400;
  const scale = Math.min(2.2, Math.max(1.2, maxW / Math.max(1, bounds.w + pad * 2)));

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(120, Math.ceil((bounds.w + pad * 2) * scale));
  canvas.height = Math.max(80, Math.ceil((bounds.h + pad * 2) * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(-bounds.x + pad, -bounds.y + pad);
  for (const s of inkStrokes) {
    // Force crisp dark ink for recognition even if user wrote in light color on dark paper
    drawStroke(ctx, { ...s, color: '#000000', opacity: 1 });
  }
  ctx.restore();

  return { canvas, bounds, strokeIds: new Set(inkStrokes.map((s) => s.id)) };
}

export async function openHandwritingToTextModal({ strokes, onInsertText, onReplaceStrokes }) {
  const prepared = renderStrokesForOcr(strokes);
  if (!prepared) {
    showToast('No handwriting strokes found to convert', 'error');
    return;
  }

  const previewUrl = prepared.canvas.toDataURL('image/png');
  const statusEl = el('div', { class: 'ocr-status', text: 'Preparing handwriting recognition engine...' });
  const textarea = el('textarea', {
    class: 'textarea',
    rows: '5',
    placeholder: 'Recognized text will appear here (you can edit it before inserting)...',
    style: { minHeight: '112px', fontSize: '15px' }
  });
  const progBar = el('div', { class: 'ocr-progress-fill', style: { width: '8%' } });
  const progWrap = el('div', { class: 'ocr-progress' }, progBar);

  const copyBtn = el('button', {
    class: 'btn btn-secondary',
    disabled: true,
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(textarea.value);
        showToast('Copied text to clipboard', 'success');
      } catch {
        textarea.select();
        document.execCommand('copy');
        showToast('Copied text', 'success');
      }
    }
  }, [icon('copy', 15), 'Copy']);

  const insertBtn = el('button', {
    class: 'btn btn-primary',
    disabled: true,
    onclick: () => {
      const text = textarea.value.trim();
      if (!text) return showToast('Nothing to insert', 'error');
      modal.close();
      onInsertText?.(text, prepared.bounds);
    }
  }, [icon('text', 15), 'Insert Text Box']);

  const replaceBtn = onReplaceStrokes ? el('button', {
    class: 'btn btn-secondary',
    disabled: true,
    onclick: () => {
      const text = textarea.value.trim();
      if (!text) return showToast('Nothing to replace', 'error');
      modal.close();
      onReplaceStrokes(text, prepared.bounds, prepared.strokeIds);
    }
  }, 'Replace Ink') : null;

  const modal = openModal({
    title: 'Handwriting to Text',
    size: 'wide',
    body: [
      el('div', { class: 'ocr-preview-box' }, [
        el('img', { src: previewUrl, alt: 'Handwriting crop' })
      ]),
      statusEl,
      progWrap,
      textarea,
      el('div', { style: { fontSize: '11.5px', color: 'var(--text-3)' }, text: 'Powered by Tesseract.js (downloads once when online and caches offline automatically). Edit any word above before inserting.' })
    ],
    footer: [copyBtn, replaceBtn, insertBtn]
  });

  // Enable buttons as soon as user types or OCR finishes
  const enableActions = () => {
    const has = textarea.value.trim().length > 0;
    copyBtn.disabled = !has;
    insertBtn.disabled = !has;
    if (replaceBtn) replaceBtn.disabled = !has;
  };
  textarea.addEventListener('input', enableActions);

  try {
    const Tesseract = await ensureTesseract();
    statusEl.textContent = 'Analyzing handwriting...';
    progBar.style.width = '28%';

    const result = await Tesseract.recognize(prepared.canvas, 'eng', {
      logger: (m) => {
        if (m.status === 'loading language traineddata') {
          statusEl.textContent = 'Downloading English language model (one-time)...';
          progBar.style.width = `${Math.round(20 + (m.progress || 0) * 40)}%`;
        } else if (m.status === 'recognizing text') {
          statusEl.textContent = `Recognizing handwriting... ${Math.round((m.progress || 0) * 100)}%`;
          progBar.style.width = `${Math.round(60 + (m.progress || 0) * 40)}%`;
        }
      }
    });

    const cleanText = (result?.data?.text || '').replace(/\n{3,}/g, '\n\n').trim();
    textarea.value = cleanText;
    progBar.style.width = '100%';
    statusEl.textContent = cleanText
      ? 'Done! Review or edit the text below.'
      : 'No clear text detected — try writing slightly larger or type manually.';
    enableActions();
  } catch (err) {
    progBar.style.width = '0%';
    statusEl.textContent = 'Offline OCR engine unavailable. Connect once to cache Tesseract.js, or type your conversion below.';
    showToast('OCR engine unavailable offline', 'error', 4000);
    enableActions();
  }
}

