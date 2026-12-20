// Pure-JS zero-dependency multi-page PDF 1.4 writer (embeds JPEG page images at exact aspect ratios)

function strToBytes(str) {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Generates a valid multi-page PDF Blob from JPEG data URLs.
 * @param {Array<{ dataUrl: string, widthPx: number, heightPx: number, ptWidth?: number, ptHeight?: number }>} pages
 * @returns {Blob}
 */
export function buildPdfFromJpegs(pages) {
  const chunks = [];
  let offset = 0;
  const offsets = [0]; // 1-indexed object offsets

  const push = (data) => {
    const bytes = typeof data === 'string' ? strToBytes(data) : data;
    chunks.push(bytes);
    offset += bytes.length;
  };

  const beginObj = (id) => {
    offsets[id] = offset;
    push(`${id} 0 obj\n`);
  };

  const endObj = () => push('\nendobj\n');

  push('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  // Object layout:
  // 1 = Catalog, 2 = Pages
  // For each page i: imageObj = 3 + i*3, contentObj = 4 + i*3, pageObj = 5 + i*3
  const pageIds = [];
  const nextId = (i, k) => 3 + i * 3 + k;

  // Placeholder: we write Catalog & Pages first after computing pageIds
  for (let i = 0; i < pages.length; i++) pageIds.push(nextId(i, 2));

  beginObj(1);
  push('<< /Type /Catalog /Pages 2 0 R >>');
  endObj();

  beginObj(2);
  push(`<< /Type /Pages /Kids [ ${pageIds.map((id) => `${id} 0 R`).join(' ')} ] /Count ${pages.length} >>`);
  endObj();

  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const b64 = p.dataUrl.split(',')[1];
    const jpgBytes = base64ToBytes(b64);

    // Default PDF page width: US Letter/A4-like 595.28pt, preserving aspect ratio
    const ptW = p.ptWidth || 595.28;
    const ptH = p.ptHeight || (ptW * (p.heightPx / Math.max(1, p.widthPx)));

    const imgId = nextId(i, 0);
    const contentId = nextId(i, 1);
    const pageId = nextId(i, 2);

    // Image XObject
    beginObj(imgId);
    push(
      `<< /Type /XObject /Subtype /Image /Width ${p.widthPx} /Height ${p.heightPx} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpgBytes.length} >>\nstream\n`
    );
    push(jpgBytes);
    push('\nendstream');
    endObj();

    // Content stream drawing image full-bleed
    const streamStr = `q\n${ptW.toFixed(2)} 0 0 ${ptH.toFixed(2)} 0 0 cm\n/Im0 Do\nQ\n`;
    beginObj(contentId);
    push(`<< /Length ${streamStr.length} >>\nstream\n${streamStr}endstream`);
    endObj();

    // Page object
    beginObj(pageId);
    push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [ 0 0 ${ptW.toFixed(2)} ${ptH.toFixed(2)} ] ` +
      `/Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    endObj();
  }

  // XRef table
  const xrefPos = offset;
  const totalObjs = offsets.length;
  push(`xref\n0 ${totalObjs}\n`);
  push('0000000000 65535 f \n');
  for (let i = 1; i < totalObjs; i++) {
    push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }

  push(`trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`);

  return new Blob(chunks, { type: 'application/pdf' });
}

