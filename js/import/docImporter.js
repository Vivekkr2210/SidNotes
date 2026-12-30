// Universal Offline Document Importer for SidNotes
// Supports: PDF, Word (.docx), Text / Markdown (.txt/.md/.log/.json/.xml/.yml),
//           CSV / TSV spreadsheets (editable tables), HTML (safe DOMParser), Images (multi-page),
//           and SidNotes Backups (.sidnotes.json).
import { el, uid, showBusy, showToast } from '../utils.js';
import { icon } from '../icons.js';
import { createPageData, putAsset, putNote, putPage } from '../db.js';
import { generateThumbnailDataUrl } from '../canvas/renderer.js';
import { rasterizePdfToPages } from '../pdf/pdfManager.js';
import { importBackupFile } from '../export/exporter.js';
import { openModal } from '../ui/modals.js';

export const DOC_ACCEPT_ATTR = [
  '.pdf', 'application/pdf',
  '.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.txt', '.md', '.markdown', '.log', '.xml', '.yml', '.yaml',
  '.csv', '.tsv', 'text/csv', 'text/tab-separated-values',
  '.html', '.htm', 'text/html',
  '.json', '.sidnotes', 'application/json',
  'image/*', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg'
].join(',');

export const SUPPORTED_DOC_FORMATS = [
  { label: 'PDF', ext: '.pdf', desc: 'Annotatable high-DPI pages', ic: 'pdf' },
  { label: 'Word', ext: '.docx', desc: 'Editable text & tables', ic: 'notes' },
  { label: 'Text / Markdown', ext: '.txt, .md', desc: 'Auto-paginated notes', ic: 'text' },
  { label: 'CSV / TSV', ext: '.csv, .tsv', desc: 'Editable tables', ic: 'table' },
  { label: 'HTML', ext: '.html, .htm', desc: 'Safe structured import', ic: 'layout' },
  { label: 'Images', ext: '.png, .jpg, .webp', desc: 'Multi-image pages', ic: 'image' },
  { label: 'Backup', ext: '.sidnotes.json', desc: 'Restore notebooks', ic: 'restore' }
];

const TEXT_EXTS = new Set(['txt', 'md', 'markdown', 'log', 'xml', 'yml', 'yaml', 'ini', 'cfg']);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg']);

function getExt(name = '') {
  const lower = String(name).toLowerCase();
  if (lower.endsWith('.sidnotes.json')) return 'sidnotes';
  const dot = lower.lastIndexOf('.');
  return dot >= 0 ? lower.slice(dot + 1) : '';
}

function stripExt(name = '') {
  return String(name).replace(/\.sidnotes\.json$/i, '').replace(/\.[^.]+$/, '') || 'Imported Document';
}

function makeTextItem(x, y, w, h, text, opts = {}) {
  return {
    id: uid('it'),
    type: 'text',
    x,
    y,
    w,
    h,
    text,
    fontFamily: opts.fontFamily || 'sans',
    fontSize: opts.fontSize || 16,
    color: opts.color || '#1E293B',
    bold: !!opts.bold,
    italic: !!opts.italic,
    underline: false,
    bgColor: opts.bgColor || 'transparent',
    align: opts.align || 'left'
  };
}

function makeTableItem(x, y, w, cells, opts = {}) {
  const cols = Math.max(1, ...cells.map((r) => r.length));
  const norm = cells.map((r) => {
    const out = r.slice(0, cols).map((v) => String(v ?? ''));
    while (out.length < cols) out.push('');
    return out;
  });
  const rows = norm.length;
  const rowH = opts.rowH || 40;
  return {
    id: uid('tbl'),
    type: 'table',
    x,
    y,
    w,
    h: Math.max(84, rows * rowH),
    rows,
    cols,
    cells: norm,
    headerRow: opts.headerRow !== false,
    headerBg: 'rgba(59, 110, 245, 0.14)',
    borderColor: '#64748B',
    borderWidth: 1.5,
    bgColor: 'transparent',
    textColor: '#1E293B',
    fontSize: opts.fontSize || 13
  };
}

function estimateWrappedLines(text, maxCharsPerLine) {
  let lines = 0;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    if (!rawLine) {
      lines += 1;
      continue;
    }
    const words = rawLine.split(/\s+/);
    let len = 0;
    let count = 1;
    for (const w of words) {
      if (len > 0 && len + 1 + w.length > maxCharsPerLine) {
        count += 1;
        len = w.length;
      } else {
        len = len === 0 ? w.length : len + 1 + w.length;
      }
    }
    lines += count;
  }
  return Math.max(1, lines);
}

/**
 * Lays out structured blocks ({ kind: 'text' | 'heading' | 'table', ... })
 * across clean paginated 900x1200 SidNotes pages.
 */
function paginateBlocks(noteId, blocks, docTitle = null) {
  const PAGE_W = 900;
  const PAGE_H = 1200;
  const MARGIN_X = 56;
  const MARGIN_TOP = 54;
  const MARGIN_BOTTOM = 56;
  const CONTENT_W = PAGE_W - MARGIN_X * 2;
  const MAX_Y = PAGE_H - MARGIN_BOTTOM;

  const pages = [];
  let page = null;
  let curY = MARGIN_TOP;

  const pushNewPage = () => {
    page = createPageData(noteId, {
      width: PAGE_W,
      height: PAGE_H,
      template: 'blank',
      paperColor: '#FFFFFF'
    });
    pages.push({ page, asset: null });
    curY = MARGIN_TOP;
  };

  pushNewPage();

  if (docTitle) {
    const h = 44;
    page.items.push(makeTextItem(MARGIN_X, curY, CONTENT_W, h, docTitle, {
      fontSize: 26,
      bold: true,
      color: '#0F172A'
    }));
    curY += h + 14;
  }

  for (const blk of blocks) {
    if (blk.kind === 'table' && Array.isArray(blk.rows) && blk.rows.length > 0) {
      const header = blk.hasHeader ? blk.rows[0] : null;
      const bodyRows = blk.hasHeader ? blk.rows.slice(1) : blk.rows;
      const MAX_ROWS_PER_CHUNK = 16;
      const rowH = 38;
      let idx = 0;
      const totalBody = bodyRows.length;

      do {
        const remainingH = MAX_Y - curY;
        const fitRows = Math.floor(remainingH / rowH) - (header ? 1 : 0);
        if (fitRows < 2 && curY > MARGIN_TOP + 20) {
          pushNewPage();
          continue;
        }
        const chunkCount = Math.max(1, Math.min(MAX_ROWS_PER_CHUNK, Math.max(1, fitRows)));
        const chunkBody = bodyRows.slice(idx, idx + chunkCount);
        const chunkCells = header ? [header, ...chunkBody] : chunkBody;
        const item = makeTableItem(MARGIN_X, curY, CONTENT_W, chunkCells, {
          headerRow: !!header,
          rowH,
          fontSize: chunkCells[0].length > 6 ? 11 : 13
        });
        page.items.push(item);
        curY += item.h + 18;
        idx += chunkCount;
        if (idx < totalBody) pushNewPage();
      } while (idx < totalBody);
      continue;
    }

    const text = String(blk.text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (!text.trim()) {
      curY += 10;
      continue;
    }

    const fontSize = blk.fontSize || (blk.kind === 'heading' ? (blk.level === 1 ? 24 : blk.level === 2 ? 20 : 17) : 15);
    const lineH = fontSize * 1.48;
    const avgChars = Math.max(24, Math.floor(CONTENT_W / (fontSize * 0.52)));
    const rawParas = text.split('\n');

    let buffer = [];
    const flushBuffer = () => {
      if (!buffer.length) return;
      const str = buffer.join('\n');
      const lines = estimateWrappedLines(str, avgChars);
      const h = Math.max(32, Math.ceil(lines * lineH + 14));
      page.items.push(makeTextItem(MARGIN_X, curY, CONTENT_W, h, str, {
        fontSize,
        bold: blk.kind === 'heading' || !!blk.bold,
        italic: !!blk.italic,
        fontFamily: blk.mono ? 'mono' : 'sans',
        color: blk.kind === 'heading' ? '#0F172A' : '#1E293B',
        bgColor: blk.mono ? 'rgba(148, 163, 184, 0.12)' : 'transparent'
      }));
      curY += h + (blk.kind === 'heading' ? 8 : 6);
      buffer = [];
    };

    for (const para of rawParas) {
      // Split very long single lines gently if needed
      const linesNeeded = estimateWrappedLines(para, avgChars);
      const paraH = Math.ceil(linesNeeded * lineH);
      const bufLines = buffer.length ? estimateWrappedLines(buffer.join('\n'), avgChars) : 0;
      const bufH = buffer.length ? Math.ceil(bufLines * lineH + 14) : 0;

      if (curY + bufH + paraH > MAX_Y) {
        if (buffer.length) flushBuffer();
        if (curY > MARGIN_TOP + 20) pushNewPage();
      }
      buffer.push(para);

      // If single paragraph still exceeds a page height, flush and let next lines paginate
      if (estimateWrappedLines(buffer.join('\n'), avgChars) * lineH + 24 > (MAX_Y - MARGIN_TOP)) {
        flushBuffer();
        pushNewPage();
      }
    }
    flushBuffer();
  }

  return pages.filter((p, idx) => idx === 0 || (p.page.items && p.page.items.length > 0));
}

/**
 * RFC-4180 CSV / TSV parser supporting quoted values, commas/tabs inside quotes, and escaped "" quotes.
 */
export function parseDelimitedText(raw, delimiter = ',') {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const text = String(raw || '').replace(/^\uFEFF/, '');

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => String(cell).trim().length > 0));
}

/** Converts Markdown or plain text into structured blocks for pagination. */
export function parseTextToBlocks(raw, isMarkdown = false) {
  const text = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!isMarkdown) {
    return text.split(/\n{2,}/).map((chunk) => ({ kind: 'text', text: chunk }));
  }

  const blocks = [];
  const lines = text.split('\n');
  let para = [];
  let inCode = false;
  let codeBuf = [];

  const flushPara = () => {
    if (!para.length) return;
    blocks.push({ kind: 'text', text: para.join('\n') });
    para = [];
  };

  for (const line of lines) {
    if (/^```/.test(line.trim())) {
      if (inCode) {
        blocks.push({ kind: 'text', text: codeBuf.join('\n'), mono: true, fontSize: 13 });
        codeBuf = [];
        inCode = false;
      } else {
        flushPara();
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeBuf.push(line);
      continue;
    }
    const hm = line.match(/^(#{1,3})\s+(.+)/);
    if (hm) {
      flushPara();
      blocks.push({ kind: 'heading', level: hm[1].length, text: hm[2].trim() });
      continue;
    }
    if (!line.trim()) {
      flushPara();
      continue;
    }
    const bm = line.match(/^\s*[-*+]\s+(.+)/);
    para.push(bm ? `• ${bm[1]}` : line);
  }
  if (inCode && codeBuf.length) {
    blocks.push({ kind: 'text', text: codeBuf.join('\n'), mono: true, fontSize: 13 });
  }
  flushPara();
  return blocks;
}

/** Safely extracts headings, paragraphs, lists & tables from HTML without executing scripts. */
function parseHtmlToBlocks(rawHtml) {
  const doc = new DOMParser().parseFromString(String(rawHtml || ''), 'text/html');
  doc.querySelectorAll('script, style, noscript, iframe, svg').forEach((n) => n.remove());
  const blocks = [];

  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        const t = child.textContent.trim();
        if (t) blocks.push({ kind: 'text', text: t });
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = child.tagName.toLowerCase();
      if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4') {
        const t = child.textContent.trim();
        if (t) blocks.push({ kind: 'heading', level: Math.min(3, parseInt(tag[1], 10) || 2), text: t });
      } else if (tag === 'table') {
        const rows = [...child.querySelectorAll('tr')].map((tr) =>
          [...tr.querySelectorAll('th, td')].map((td) => td.textContent.trim())
        ).filter((r) => r.length > 0);
        if (rows.length) {
          const hasHeader = !!child.querySelector('thead th, tr:first-child th');
          blocks.push({ kind: 'table', rows, hasHeader });
        }
      } else if (tag === 'ul' || tag === 'ol') {
        const items = [...child.querySelectorAll(':scope > li')].map((li, i) =>
          `${tag === 'ol' ? `${i + 1}.` : '•'} ${li.textContent.trim()}`
        );
        if (items.length) blocks.push({ kind: 'text', text: items.join('\n') });
      } else if (tag === 'p' || tag === 'blockquote') {
        const t = child.textContent.trim();
        if (t) blocks.push({ kind: 'text', text: t });
      } else if (tag === 'pre') {
        const t = child.textContent;
        if (t.trim()) blocks.push({ kind: 'text', text: t, mono: true, fontSize: 13 });
      } else {
        walk(child);
      }
    }
  };
  walk(doc.body || doc);
  return blocks;
}

/**
 * Minimal pure-JS ZIP reader using the browser's built-in DecompressionStream('deflate-raw').
 * Extracts a single named UTF-8 entry (such as "word/document.xml") from a .docx buffer.
 */
async function readZipEntryText(arrayBuffer, targetPath) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);

  // Locate End of Central Directory (EOCD) signature 0x06054b50
  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('Invalid .docx archive (ZIP header not found).');

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder('utf-8');
  let pos = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > bytes.length || view.getUint32(pos, true) !== 0x02014b50) break;
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);
    const entryName = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    if (entryName !== targetPath) continue;
    if (localHeaderOffset + 30 > bytes.length) throw new Error('Corrupt .docx local entry.');
    const lhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lhExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const compressed = bytes.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      return decoder.decode(compressed);
    }
    if (method === 8) {
      if (typeof DecompressionStream !== 'function') {
        throw new Error('This browser does not support .docx decompression. Save the file as PDF or TXT and import it.');
      }
      const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return await new Response(stream).text();
    }
    throw new Error(`Unsupported .docx compression method (${method}).`);
  }
  throw new Error(`Entry "${targetPath}" not found in .docx file.`);
}

function parseDocxXmlToBlocks(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const body = doc.getElementsByTagNameNS(ns, 'body')[0] || doc.getElementsByTagName('w:body')[0];
  if (!body) throw new Error('Could not read document body inside .docx file.');

  const getParaText = (pNode) => {
    const parts = [];
    const nodes = pNode.getElementsByTagName('*');
    for (const n of nodes) {
      const ln = n.localName;
      if (ln === 't') parts.push(n.textContent || '');
      else if (ln === 'tab') parts.push('\t');
      else if (ln === 'br' || ln === 'cr') parts.push('\n');
    }
    return parts.join('');
  };

  const blocks = [];
  for (const child of body.children) {
    const ln = child.localName;
    if (ln === 'p') {
      const text = getParaText(child);
      if (!text.trim()) {
        blocks.push({ kind: 'text', text: '' });
        continue;
      }
      const pStyle = child.getElementsByTagNameNS(ns, 'pStyle')[0];
      const styleVal = (pStyle?.getAttributeNS(ns, 'val') || pStyle?.getAttribute('w:val') || '').toLowerCase();
      const numPr = child.getElementsByTagNameNS(ns, 'numPr')[0];
      if (styleVal.startsWith('heading') || styleVal === 'title') {
        const lvl = styleVal === 'title' ? 1 : Math.min(3, parseInt(styleVal.replace(/\D/g, ''), 10) || 2);
        blocks.push({ kind: 'heading', level: lvl, text: text.trim() });
      } else {
        blocks.push({ kind: 'text', text: numPr ? `• ${text}` : text });
      }
    } else if (ln === 'tbl') {
      const rows = [];
      for (const tr of child.children) {
        if (tr.localName !== 'tr') continue;
        const cells = [];
        for (const tc of tr.children) {
          if (tc.localName !== 'tc') continue;
          const paras = [];
          for (const p of tc.children) {
            if (p.localName === 'p') paras.push(getParaText(p).trim());
          }
          cells.push(paras.filter(Boolean).join('\n'));
        }
        if (cells.length) rows.push(cells);
      }
      if (rows.length) blocks.push({ kind: 'table', rows, hasHeader: rows.length > 1 });
    }
  }
  return blocks;
}

async function importImageAsPage(file, noteId) {
  const url = URL.createObjectURL(file);
  const dims = await new Promise((resolve) => {
    const im = new Image();
    im.onload = () => resolve({ w: im.naturalWidth || 900, h: im.naturalHeight || 1200 });
    im.onerror = () => resolve({ w: 900, h: 1200 });
    im.src = url;
  });
  URL.revokeObjectURL(url);

  const isLandscape = dims.w > dims.h * 1.1;
  const pageW = isLandscape ? 1200 : 900;
  const pageH = isLandscape ? 900 : 1200;
  const pad = 36;
  const scale = Math.min((pageW - pad * 2) / Math.max(1, dims.w), (pageH - pad * 2) / Math.max(1, dims.h));
  const w = Math.max(80, Math.round(dims.w * scale));
  const h = Math.max(60, Math.round(dims.h * scale));

  const assetId = uid('img');
  const asset = {
    id: assetId,
    noteId,
    kind: 'image',
    mime: file.type || 'image/png',
    name: file.name || 'Imported image',
    blob: file,
    createdAt: Date.now()
  };

  const page = createPageData(noteId, {
    width: pageW,
    height: pageH,
    orientation: isLandscape ? 'landscape' : 'portrait',
    template: 'blank',
    paperColor: '#FFFFFF'
  });
  page.items.push({
    id: uid('it'),
    type: 'image',
    assetId,
    x: Math.round((pageW - w) / 2),
    y: Math.round((pageH - h) / 2),
    w,
    h
  });
  return { page, asset };
}

/**
 * Converts one or more imported document files into an array of { page, asset } pairs
 * suitable for either a brand-new notebook OR appending into an existing notebook.
 */
export async function importDocumentsToPages(files, noteId, onProgress) {
  const list = [...(files || [])];
  const results = [];
  let hasPdf = false;
  let primaryTag = null;

  for (let i = 0; i < list.length; i++) {
    const file = list[i];
    const ext = getExt(file.name);
    onProgress?.(`Importing ${file.name} (${i + 1}/${list.length})...`);

    if (ext === 'pdf' || file.type === 'application/pdf') {
      const pdfPages = await rasterizePdfToPages(file, noteId, (p, tot) => {
        onProgress?.(`Importing PDF ${file.name}: page ${p} of ${tot}...`);
      });
      results.push(...pdfPages);
      hasPdf = true;
      primaryTag = primaryTag || 'pdf';
    } else if (ext === 'docx') {
      const buf = await file.arrayBuffer();
      const xml = await readZipEntryText(buf, 'word/document.xml');
      const blocks = parseDocxXmlToBlocks(xml);
      results.push(...paginateBlocks(noteId, blocks, stripExt(file.name)));
      primaryTag = primaryTag || 'docx';
    } else if (ext === 'doc') {
      throw new Error('Legacy binary .doc files are not supported directly. Please save as .docx or .pdf and import again.');
    } else if (ext === 'csv' || ext === 'tsv') {
      const raw = await file.text();
      const rows = parseDelimitedText(raw, ext === 'tsv' ? '\t' : ',');
      if (!rows.length) throw new Error(`"${file.name}" has no table data.`);
      results.push(...paginateBlocks(noteId, [{ kind: 'table', rows, hasHeader: true }], stripExt(file.name)));
      primaryTag = primaryTag || 'csv';
    } else if (ext === 'html' || ext === 'htm') {
      const raw = await file.text();
      const blocks = parseHtmlToBlocks(raw);
      results.push(...paginateBlocks(noteId, blocks, stripExt(file.name)));
      primaryTag = primaryTag || 'html';
    } else if (TEXT_EXTS.has(ext) || file.type.startsWith('text/')) {
      const raw = await file.text();
      const isMd = ext === 'md' || ext === 'markdown';
      const blocks = parseTextToBlocks(raw, isMd);
      results.push(...paginateBlocks(noteId, blocks, isMd ? null : stripExt(file.name)));
      primaryTag = primaryTag || (isMd ? 'markdown' : 'text');
    } else if (ext === 'json') {
      const raw = await file.text();
      let pretty = raw;
      try { pretty = JSON.stringify(JSON.parse(raw), null, 2); } catch {}
      results.push(...paginateBlocks(noteId, [{ kind: 'text', text: pretty, mono: true, fontSize: 12 }], stripExt(file.name)));
      primaryTag = primaryTag || 'json';
    } else if (IMAGE_EXTS.has(ext) || file.type.startsWith('image/')) {
      results.push(await importImageAsPage(file, noteId));
      primaryTag = primaryTag || 'image';
    } else {
      throw new Error(`Unsupported file type: "${file.name}". Supported: PDF, DOCX, TXT, MD, CSV, TSV, HTML, Images, SidNotes Backup.`);
    }
  }

  return { results, hasPdf, primaryTag };
}

/**
 * Checks whether a single file is a SidNotes backup JSON file.
 */
async function isSidNotesBackup(file) {
  const ext = getExt(file.name);
  if (ext === 'sidnotes') return true;
  if (ext !== 'json') return false;
  try {
    const slice = await file.slice(0, 2048).text();
    return slice.includes('"app":"SidNotes"') || slice.includes('"app": "SidNotes"');
  } catch {
    return false;
  }
}

/**
 * Imports one or more files from the Library as a brand new notebook (or restores a SidNotes backup).
 */
export async function importDocumentsAsNewNote(files, folderId = null) {
  const list = [...(files || [])];
  if (!list.length) return null;

  // Route SidNotes backups directly to the existing backup restorer
  if (list.length === 1 && await isSidNotesBackup(list[0])) {
    await importBackupFile(list[0]);
    return { restoredBackup: true };
  }

  const busy = showBusy('Importing document...');
  try {
    const noteId = uid('note');
    const { results, hasPdf, primaryTag } = await importDocumentsToPages(list, noteId, (msg) => busy.update(msg));
    if (!results.length) throw new Error('No pages could be created from the selected file(s).');

    const pageOrder = [];
    const snippetParts = [];
    for (const { page, asset } of results) {
      if (asset) await putAsset(asset);
      await putPage(page);
      pageOrder.push(page.id);
      for (const it of page.items || []) {
        if (it.type === 'text' && it.text) snippetParts.push(it.text);
      }
    }

    const firstPage = results[0]?.page;
    const thumb = firstPage ? await generateThumbnailDataUrl(firstPage) : null;
    const now = Date.now();
    const title = list.length === 1 ? stripExt(list[0].name) : `${stripExt(list[0].name)} (+${list.length - 1})`;
    const tags = primaryTag ? [primaryTag] : [];
    const firstOrient = firstPage && firstPage.width > firstPage.height ? 'landscape' : 'portrait';

    const note = {
      id: noteId,
      title,
      folderId,
      tags,
      pinned: false,
      trashed: false,
      trashedAt: null,
      hasPdf,
      audioCount: 0,
      defaultOrientation: firstOrient,
      pageOrder,
      thumbnail: thumb,
      defaultTemplate: 'blank',
      defaultPaperColor: '#FFFFFF',
      createdAt: now,
      updatedAt: now,
      searchText: `${title.toLowerCase()} ${tags.join(' ')} ${snippetParts.join(' ').slice(0, 4000).toLowerCase()}`
    };
    await putNote(note);
    showToast(`Imported ${pageOrder.length} page${pageOrder.length === 1 ? '' : 's'} from ${list.length === 1 ? list[0].name : `${list.length} files`}`, 'success');
    return note;
  } catch (err) {
    showToast(err.message || 'Failed to import document', 'error', 5500);
    return null;
  } finally {
    busy.close();
  }
}

/**
 * Opens a clean picker modal listing all supported document formats,
 * then launches the OS file dialog.
 */
export function openImportDocumentModal({ title = 'Import Document', subtitle = 'Choose PDF, Word (.docx), Text/Markdown, CSV/TSV, HTML, Images, or a SidNotes Backup.', includeBackup = true, onFiles }) {
  const formats = includeBackup ? SUPPORTED_DOC_FORMATS : SUPPORTED_DOC_FORMATS.filter((f) => f.label !== 'Backup');
  const grid = el('div', {
    style: {
      display: 'grid',
      gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
      gap: '8px'
    }
  }, formats.map((f) => el('div', {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: '9px',
      padding: '10px 11px',
      borderRadius: '10px',
      background: 'var(--bg-surface-2)',
      border: '1px solid var(--border)'
    }
  }, [
    el('span', { style: { color: 'var(--accent)', display: 'inline-flex' } }, icon(f.ic, 19)),
    el('div', { style: { display: 'flex', flexDirection: 'column', gap: '1px', minWidth: '0' } }, [
      el('span', { style: { fontWeight: '700', fontSize: '12.5px' }, text: f.label }),
      el('span', { style: { fontSize: '11px', color: 'var(--text-3)' }, text: f.ext })
    ])
  ])));

  const triggerPick = () => {
    const inp = document.getElementById('file-doc-input');
    if (!inp) return;
    inp.accept = DOC_ACCEPT_ATTR;
    inp.multiple = true;
    inp.value = '';
    inp.onchange = () => {
      const files = inp.files ? [...inp.files] : [];
      if (files.length) onFiles?.(files);
    };
    inp.click();
  };

  const modal = openModal({
    title,
    size: 'wide',
    body: [
      el('p', { style: { margin: '0', fontSize: '13.5px', color: 'var(--text-2)' }, text: subtitle }),
      grid,
      el('div', {
        style: {
          padding: '10px 12px',
          borderRadius: '10px',
          background: 'var(--accent-soft)',
          color: 'var(--text-1)',
          fontSize: '12px',
          lineHeight: '1.45'
        },
        text: 'Tip: You can select multiple images at once, or drag & drop files straight onto the Library. Text, Markdown, Word (.docx), CSV, and HTML import as editable notes & tables you can write right over.'
      })
    ],
    footer: [
      el('button', { class: 'btn btn-secondary', text: 'Cancel', onclick: () => modal.close() }),
      el('button', {
        class: 'btn btn-primary',
        onclick: () => {
          modal.close();
          triggerPick();
        }
      }, [icon('import', 16), 'Choose File(s)...'])
    ]
  });
}
