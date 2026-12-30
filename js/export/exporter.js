// Export & Backup utilities — Configurable PDF, PNG, JPEG, page ranges, quality & JSON backup/restore
import {
  getAllRaw,
  getAssetsForNote,
  getNote,
  getPagesForNote,
  putAsset,
  putFolder,
  putNote,
  putPage,
  setPref
} from '../db.js';
import { renderPageToCanvas } from '../canvas/renderer.js';
import { buildPdfFromJpegs } from './pdfWriter.js';
import {
  blobToDataUrl,
  dataUrlToBlob,
  downloadBlob,
  sanitizeFilename,
  showBusy,
  showToast
} from '../utils.js';

/**
 * Parses a page range string like "1-3, 5, 7-9" into sorted 0-based page indices.
 * Returns { indices: number[], error: string|null }.
 */
export function parsePageRange(spec, totalPages) {
  const total = Math.max(1, totalPages || 1);
  const raw = (spec || '').trim();
  if (!raw) return { indices: [], error: 'Enter a page range (e.g. 1-3, 5)' };

  const set = new Set();
  const parts = raw.split(',');
  for (const part of parts) {
    const token = part.trim();
    if (!token) continue;
    if (/^\d+$/.test(token)) {
      const n = parseInt(token, 10);
      if (n < 1 || n > total) return { indices: [], error: `Page ${n} is out of range (1–${total})` };
      set.add(n - 1);
    } else if (/^\d+\s*-\s*\d+$/.test(token)) {
      let [a, b] = token.split('-').map((x) => parseInt(x.trim(), 10));
      if (a < 1 || b < 1 || a > total || b > total) {
        return { indices: [], error: `Range "${token}" is out of range (1–${total})` };
      }
      if (a > b) [a, b] = [b, a];
      for (let i = a; i <= b; i++) set.add(i - 1);
    } else {
      return { indices: [], error: `Invalid range syntax: "${token}"` };
    }
  }
  const indices = [...set].sort((a, b) => a - b);
  if (!indices.length) return { indices: [], error: 'No pages selected' };
  return { indices, error: null };
}

export async function exportPagesWithOptions({
  note,
  pages,
  indices,
  format = 'pdf',
  filename = '',
  scale = 2,
  includeBg = true,
  jpegQuality = 0.9
}) {
  const safeName = sanitizeFilename(filename || note?.title || 'SidNote');
  const selected = indices.map((i) => ({ page: pages[i], num: i + 1 })).filter((x) => !!x.page);
  if (!selected.length) {
    showToast('No pages selected to export', 'error');
    return;
  }

  if (format === 'json') {
    await exportSingleNoteBackup(note.id, safeName);
    return;
  }

  if (format === 'pdf') {
    const busy = showBusy('Preparing PDF...');
    try {
      const rendered = [];
      for (let k = 0; k < selected.length; k++) {
        busy.update(`Rendering page ${k + 1} of ${selected.length}...`);
        const canvas = await renderPageToCanvas(selected[k].page, scale, { includeBg });
        // If includeBg is false, paint pure white behind ink before JPEG compression for PDF
        let outCanvas = canvas;
        if (!includeBg) {
          outCanvas = document.createElement('canvas');
          outCanvas.width = canvas.width;
          outCanvas.height = canvas.height;
          const ctx = outCanvas.getContext('2d');
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, outCanvas.width, outCanvas.height);
          ctx.drawImage(canvas, 0, 0);
        }
        const isLand = selected[k].page.width > selected[k].page.height;
        const ptWidth = isLand ? 841.89 : 595.28; // Standard A4 landscape / portrait width
        rendered.push({
          dataUrl: outCanvas.toDataURL('image/jpeg', jpegQuality),
          widthPx: outCanvas.width,
          heightPx: outCanvas.height,
          ptWidth,
          ptHeight: ptWidth * (outCanvas.height / Math.max(1, outCanvas.width))
        });
      }
      busy.update('Building PDF...');
      const pdfBlob = buildPdfFromJpegs(rendered);
      downloadBlob(pdfBlob, `${safeName}.pdf`);
      showToast(`Exported ${selected.length}-page PDF`, 'success');
    } catch (err) {
      showToast('PDF export failed: ' + err.message, 'error');
    } finally {
      busy.close();
    }
    return;
  }

  // PNG or JPEG images
  const isPng = format === 'png';
  const mime = isPng ? 'image/png' : 'image/jpeg';
  const ext = isPng ? 'png' : 'jpg';
  const busy = showBusy(`Rendering ${ext.toUpperCase()}...`);
  try {
    for (let k = 0; k < selected.length; k++) {
      busy.update(`Exporting page ${k + 1} of ${selected.length}...`);
      const canvas = await renderPageToCanvas(selected[k].page, scale, { includeBg });
      let outCanvas = canvas;
      if (!isPng && !includeBg) {
        outCanvas = document.createElement('canvas');
        outCanvas.width = canvas.width;
        outCanvas.height = canvas.height;
        const ctx = outCanvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, outCanvas.width, outCanvas.height);
        ctx.drawImage(canvas, 0, 0);
      }
      const blob = await new Promise((resolve) => outCanvas.toBlob(resolve, mime, isPng ? undefined : jpegQuality));
      const suffix = selected.length === 1 && indices.length === 1 && pages.length === 1
        ? ''
        : `_page${selected[k].num}`;
      downloadBlob(blob, `${safeName}${suffix}.${ext}`);
      if (k < selected.length - 1) await new Promise((r) => setTimeout(r, 220));
    }
    showToast(`Exported ${selected.length} ${ext.toUpperCase()} image${selected.length === 1 ? '' : 's'}`, 'success');
  } catch (err) {
    showToast(`${ext.toUpperCase()} export failed: ` + err.message, 'error');
  } finally {
    busy.close();
  }
}

export async function exportPageAsPng(page, title = 'SidNote', pageNumber = 1) {
  await exportPagesWithOptions({
    note: { title },
    pages: [page],
    indices: [0],
    format: 'png',
    filename: `${sanitizeFilename(title)}_page${pageNumber}`,
    scale: 2,
    includeBg: true
  });
}

export async function exportNoteAsPdf(note, pages) {
  await exportPagesWithOptions({
    note,
    pages,
    indices: pages.map((_, i) => i),
    format: 'pdf',
    filename: note.title,
    scale: 2,
    includeBg: true,
    jpegQuality: 0.9
  });
}

export async function exportSingleNoteBackup(noteId, customFilename = null) {
  const busy = showBusy('Creating note backup...');
  try {
    const note = await getNote(noteId);
    if (!note) throw new Error('Note not found');
    const pages = await getPagesForNote(noteId, note.pageOrder);
    const assetsRaw = await getAssetsForNote(noteId);
    const assets = [];
    for (const a of assetsRaw) {
      assets.push({
        ...a,
        blob: undefined,
        dataUrl: a.blob ? await blobToDataUrl(a.blob) : null
      });
    }
    const payload = {
      app: 'SidNotes',
      version: 1,
      kind: 'note-backup',
      exportedAt: Date.now(),
      folders: [],
      notes: [note],
      pages,
      assets
    };
    const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
    downloadBlob(blob, `${sanitizeFilename(customFilename || note.title)}.sidnotes.json`);
    showToast('Note backup saved', 'success');
  } catch (err) {
    showToast('Backup failed: ' + err.message, 'error');
  } finally {
    busy.close();
  }
}

export async function exportFullBackup() {
  const busy = showBusy('Packaging full backup...');
  try {
    const raw = await getAllRaw();
    const assets = [];
    for (let i = 0; i < raw.assets.length; i++) {
      busy.update(`Encoding media ${i + 1} of ${raw.assets.length}...`);
      const a = raw.assets[i];
      assets.push({
        ...a,
        blob: undefined,
        dataUrl: a.blob ? await blobToDataUrl(a.blob) : null
      });
    }
    const payload = {
      app: 'SidNotes',
      version: 1,
      kind: 'full-backup',
      exportedAt: Date.now(),
      folders: raw.folders,
      notes: raw.notes,
      pages: raw.pages,
      assets
    };
    const stamp = new Date().toISOString().slice(0, 10);
    const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
    downloadBlob(blob, `SidNotes-Backup-${stamp}.json`);
    await setPref('lastBackupAt', Date.now());
    showToast(`Backed up ${raw.notes.length} notes`, 'success');
  } catch (err) {
    showToast('Backup failed: ' + err.message, 'error');
  } finally {
    busy.close();
  }
}

export async function importBackupFile(file) {
  const busy = showBusy('Restoring backup...');
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    if (!data || !Array.isArray(data.notes) || !Array.isArray(data.pages)) {
      throw new Error('Invalid SidNotes backup file');
    }

    for (const f of data.folders || []) await putFolder(f);
    for (const a of data.assets || []) {
      const blob = a.dataUrl ? dataUrlToBlob(a.dataUrl) : null;
      await putAsset({
        id: a.id,
        noteId: a.noteId,
        kind: a.kind,
        mime: a.mime,
        name: a.name,
        duration: a.duration,
        blob,
        createdAt: a.createdAt || Date.now()
      });
    }
    for (const p of data.pages || []) await putPage(p);
    for (const n of data.notes || []) await putNote(n);

    showToast(`Restored ${data.notes.length} note${data.notes.length === 1 ? '' : 's'}`, 'success');
    return data.notes.length;
  } catch (err) {
    showToast('Restore failed: ' + err.message, 'error', 4000);
    return 0;
  } finally {
    busy.close();
  }
}
