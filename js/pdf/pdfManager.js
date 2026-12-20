// PDF Import Manager — loads local pdf.js (if vendored) or cached CDN fallback, rasterizes pages offline into IndexedDB
import { uid, showBusy, showToast } from '../utils.js';
import { createPageData, putAsset, putNote, putPage } from '../db.js';
import { generateThumbnailDataUrl } from '../canvas/renderer.js';

let pdfjsLibPromise = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      if (window.pdfjsLib) return resolve(window.pdfjsLib);
      existing.addEventListener('load', () => resolve(window.pdfjsLib));
      existing.addEventListener('error', reject);
      return;
    }
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve(window.pdfjsLib);
    s.onerror = reject;
    document.head.appendChild(s);
  });
}

async function ensurePdfJs() {
  if (window.pdfjsLib) return window.pdfjsLib;
  if (pdfjsLibPromise) return pdfjsLibPromise;

  pdfjsLibPromise = (async () => {
    // 1. Try local vendored copy first (works 100% offline with zero network)
    try {
      const lib = await loadScript('./vendor/pdfjs/pdf.min.js');
      if (lib) {
        lib.GlobalWorkerOptions.workerSrc = './vendor/pdfjs/pdf.worker.min.js';
        return lib;
      }
    } catch {
      // Fallback below
    }

    // 2. Fallback to jsDelivr CDN (cached permanently by sw.js after first load)
    const cdnBase = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build';
    const lib = await loadScript(`${cdnBase}/pdf.min.js`);
    if (!lib) throw new Error('Could not initialize PDF engine');
    lib.GlobalWorkerOptions.workerSrc = `${cdnBase}/pdf.worker.min.js`;
    return lib;
  })().catch((err) => {
    pdfjsLibPromise = null;
    throw err;
  });

  return pdfjsLibPromise;
}

/**
 * Rasterizes a PDF File into an array of { page, asset } pairs ready for offline annotation.
 */
export async function rasterizePdfToPages(file, noteId, onProgress) {
  let pdfjsLib;
  try {
    pdfjsLib = await ensurePdfJs();
  } catch {
    throw new Error(
      'PDF import requires pdf.js. Connect to the internet once (it caches offline automatically) or place pdf.min.js & pdf.worker.min.js in ./vendor/pdfjs/.'
    );
  }

  const buffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
  const total = pdf.numPages;
  const results = [];

  for (let i = 1; i <= total; i++) {
    onProgress?.(i, total);
    const pdfPage = await pdf.getPage(i);
    const baseVp = pdfPage.getViewport({ scale: 1 });

    // Normalize page width around 900 logical units (crisp aspect ratio for any PDF size)
    const logicalW = 900;
    const logicalH = Math.round((baseVp.height / baseVp.width) * logicalW);

    // Render at 2x resolution for super sharp tablet zoom & highlighting
    const renderScale = (logicalW * 2) / baseVp.width;
    const vp = pdfPage.getViewport({ scale: renderScale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(vp.width);
    canvas.height = Math.ceil(vp.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await pdfPage.render({ canvasContext: ctx, viewport: vp }).promise;

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
    const assetId = uid('pdfbg');
    const asset = {
      id: assetId,
      noteId,
      kind: 'pdfbg',
      mime: 'image/jpeg',
      name: `${file.name} — Page ${i}`,
      blob,
      createdAt: Date.now()
    };

    const page = createPageData(noteId, {
      width: logicalW,
      height: logicalH,
      template: 'blank',
      paperColor: '#FFFFFF',
      pdfBgId: assetId
    });

    results.push({ page, asset });
  }

  return results;
}

/**
 * Imports a PDF as a brand new notebook inside SidNotes.
 */
export async function importPdfAsNewNote(file, folderId = null) {
  const busy = showBusy('Opening PDF...');
  try {
    const noteId = uid('note');
    const pagesAndAssets = await rasterizePdfToPages(file, noteId, (i, total) => {
      busy.update(`Importing PDF page ${i} of ${total}...`);
    });

    const pageOrder = [];
    for (const { page, asset } of pagesAndAssets) {
      await putAsset(asset);
      await putPage(page);
      pageOrder.push(page.id);
    }

    const firstPage = pagesAndAssets[0]?.page;
    const thumb = firstPage ? await generateThumbnailDataUrl(firstPage) : null;
    const now = Date.now();
    const title = file.name.replace(/\.pdf$/i, '') || 'Imported PDF';

    const note = {
      id: noteId,
      title,
      folderId,
      tags: ['pdf'],
      pinned: false,
      trashed: false,
      trashedAt: null,
      hasPdf: true,
      audioCount: 0,
      pageOrder,
      thumbnail: thumb,
      defaultTemplate: 'blank',
      defaultPaperColor: '#FFFFFF',
      createdAt: now,
      updatedAt: now,
      searchText: `${title.toLowerCase()} pdf`
    };
    await putNote(note);
    showToast(`Imported ${pageOrder.length} PDF page${pageOrder.length === 1 ? '' : 's'}`, 'success');
    return note;
  } catch (err) {
    showToast(err.message || 'Failed to import PDF', 'error', 5000);
    return null;
  } finally {
    busy.close();
  }
}

