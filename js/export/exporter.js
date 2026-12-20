// Export & Backup utilities — PNG, multi-page PDF, JSON backup & restore
import {
  getAllRaw,
  getAssetsForNote,
  getNote,
  getPagesForNote,
  putAsset,
  putFolder,
  putNote,
  putPage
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

export async function exportPageAsPng(page, title = 'SidNote', pageNumber = 1) {
  const busy = showBusy('Rendering PNG...');
  try {
    const canvas = await renderPageToCanvas(page, 2, { includeBg: true });
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    downloadBlob(blob, `${sanitizeFilename(title)}_page${pageNumber}.png`);
    showToast('Exported page as PNG', 'success');
  } catch (err) {
    showToast('PNG export failed: ' + err.message, 'error');
  } finally {
    busy.close();
  }
}

export async function exportNoteAsPdf(note, pages) {
  const busy = showBusy('Preparing PDF...');
  try {
    const rendered = [];
    for (let i = 0; i < pages.length; i++) {
      busy.update(`Rendering page ${i + 1} of ${pages.length}...`);
      const canvas = await renderPageToCanvas(pages[i], 2, { includeBg: true });
      const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
      rendered.push({
        dataUrl,
        widthPx: canvas.width,
        heightPx: canvas.height
      });
    }
    busy.update('Building PDF...');
    const pdfBlob = buildPdfFromJpegs(rendered);
    downloadBlob(pdfBlob, `${sanitizeFilename(note.title)}.pdf`);
    showToast(`Exported ${pages.length}-page PDF`, 'success');
  } catch (err) {
    showToast('PDF export failed: ' + err.message, 'error');
  } finally {
    busy.close();
  }
}

export async function exportSingleNoteBackup(noteId) {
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
    downloadBlob(blob, `${sanitizeFilename(note.title)}.sidnotes.json`);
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

