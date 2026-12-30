// Layered canvas renderer & offscreen compositor for SidNotes
import { drawTemplate } from './templates.js';
import { drawStroke } from './ink.js';
import { drawShape } from './shapes.js';
import { getAsset } from '../db.js';

const imageCache = new Map(); // assetId -> { url, img }

export function clearImageCache() {
  for (const entry of imageCache.values()) {
    if (entry.url && entry.url.startsWith('blob:')) URL.revokeObjectURL(entry.url);
  }
  imageCache.clear();
}

export async function loadAssetImage(assetId) {
  if (!assetId) return null;
  if (imageCache.has(assetId)) return imageCache.get(assetId).img;
  const asset = await getAsset(assetId);
  if (!asset || !asset.blob) return null;
  const url = URL.createObjectURL(asset.blob);
  const img = await new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = reject;
    im.src = url;
  }).catch(() => null);
  if (!img) {
    URL.revokeObjectURL(url);
    return null;
  }
  imageCache.set(assetId, { url, img });
  return img;
}

export function getAssetObjectUrl(assetId) {
  return imageCache.get(assetId)?.url || null;
}

export function sizeCanvasDpr(canvas, logicalW, logicalH, dpr) {
  const targetW = Math.max(1, Math.round(logicalW * dpr));
  const targetH = Math.max(1, Math.round(logicalH * dpr));
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

export async function renderBackgroundLayer(canvas, page, dpr = 1) {
  const ctx = sizeCanvasDpr(canvas, page.width, page.height, dpr);
  if (page.infinite) {
    // Seamless infinite canvas backdrop painted softly on sheet
    ctx.clearRect(0, 0, page.width, page.height);
    drawTemplate(ctx, page.width, page.height, page.template || 'dotted', page.paperColor || '#FFFFFF', page.templateOptions);
    return;
  }
  if (page.pdfBgId) {
    const img = await loadAssetImage(page.pdfBgId);
    if (img) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, page.width, page.height);
      ctx.drawImage(img, 0, 0, page.width, page.height);
      return;
    }
  }
  drawTemplate(ctx, page.width, page.height, page.template || 'blank', page.paperColor || '#FFFFFF', page.templateOptions);
}

/**
 * Renders study reveal-tape flash-cover strips over answers/formulas.
 */
export function drawTapeStrip(ctx, tape, forceReveal = false) {
  const { x1, y1, x2, y2, width = 28, color = '#6366F1', revealed = false } = tape;
  const isOpen = forceReveal || !!revealed;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 2) return;
  const ang = Math.atan2(dy, dx);

  ctx.save();
  ctx.translate(x1, y1);
  ctx.rotate(ang);
  if (isOpen) {
    // Faint dashed outline showing where revealed tape sits so user can re-hide it easily
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(0, -width / 2, len, width);
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.05;
    ctx.fillRect(0, -width / 2, len, width);
  } else {
    // Opaque hatched study cover strip
    ctx.globalAlpha = 0.96;
    ctx.fillStyle = color;
    ctx.beginPath();
    roundRect(ctx, 0, -width / 2, len, width, Math.min(8, width * 0.28));
    ctx.fill();
    ctx.clip();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 3;
    for (let sx = -width; sx < len + width; sx += 14) {
      ctx.beginPath();
      ctx.moveTo(sx, -width);
      ctx.lineTo(sx + width, width);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(1, -width / 2 + 1, Math.max(0, len - 2), Math.max(0, width - 2));
  }
  ctx.restore();
}

export function renderInkLayer(canvas, page, dpr = 1, hiddenIds = null) {
  const ctx = sizeCanvasDpr(canvas, page.width, page.height, dpr);
  ctx.clearRect(0, 0, page.width, page.height);

  // 1. Default shapes render UNDER ink so pen drawings & highlights ALWAYS stay on top!
  for (const sh of page.shapes || []) {
    if (hiddenIds && hiddenIds.has(sh.id)) continue;
    if (sh.zOrder !== 'front') drawShape(ctx, sh);
  }

  // 2. Highlighters (multiply blend sits cleanly under pen ink)
  const strokes = page.strokes || [];
  for (const s of strokes) {
    if (hiddenIds && hiddenIds.has(s.id)) continue;
    if (s.tool === 'highlighter') drawStroke(ctx, s);
  }

  // 3. Pen & pencil strokes crisp on top of shapes & highlighters
  for (const s of strokes) {
    if (hiddenIds && hiddenIds.has(s.id)) continue;
    if (s.tool !== 'highlighter') drawStroke(ctx, s);
  }

  // 4. Optional shapes explicitly brought to front layer
  for (const sh of page.shapes || []) {
    if (hiddenIds && hiddenIds.has(sh.id)) continue;
    if (sh.zOrder === 'front') drawShape(ctx, sh);
  }

  // 5. Study Reveal-Tape strips sit on top of ink so answers stay hidden until tapped!
  for (const tp of page.tapes || []) {
    if (hiddenIds && hiddenIds.has(tp.id)) continue;
    drawTapeStrip(ctx, tp, false);
  }
}

/**
 * Full-page offscreen composite (used for note thumbnails, PNG export, PDF export).
 */
export async function renderPageToCanvas(page, scale = 1, options = {}) {
  const includeBg = options.includeBg !== false;
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(page.width * scale));
  out.height = Math.max(1, Math.round(page.height * scale));
  const ctx = out.getContext('2d');
  ctx.setTransform(scale, 0, 0, scale, 0, 0);

  // 1. Background (template or PDF page)
  if (includeBg) {
    if (page.pdfBgId) {
      const bgImg = await loadAssetImage(page.pdfBgId);
      if (bgImg) {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, page.width, page.height);
        ctx.drawImage(bgImg, 0, 0, page.width, page.height);
      } else {
        drawTemplate(ctx, page.width, page.height, page.template || 'blank', page.paperColor || '#FFFFFF', page.templateOptions);
      }
    } else {
      drawTemplate(ctx, page.width, page.height, page.template || 'blank', page.paperColor || '#FFFFFF', page.templateOptions);
    }
  }

  // 2. Default shapes UNDER ink so drawings stay clearly on top!
  for (const sh of page.shapes || []) {
    if (sh.zOrder !== 'front') drawShape(ctx, sh);
  }

  // 3. Images, stickers, tables & text boxes
  for (const item of page.items || []) {
    if (item.type === 'image' && item.assetId) {
      const img = await loadAssetImage(item.assetId);
      if (img) ctx.drawImage(img, item.x, item.y, item.w, item.h);
    } else if (item.type === 'sticker' && item.svg) {
      const img = await svgStringToImage(item.svg);
      if (img) ctx.drawImage(img, item.x, item.y, item.w, item.h);
    } else if (item.type === 'text') {
      drawTextItem(ctx, item);
    } else if (item.type === 'table') {
      drawTableItem(ctx, item);
    } else if (item.type === 'link') {
      drawLinkItem(ctx, item);
    }
  }

  // 4. Highlighters (multiply against bg/shapes/tables)
  const strokes = page.strokes || [];
  for (const s of strokes) {
    if (s.tool === 'highlighter') drawStroke(ctx, s);
  }

  // 5. Pen & pencil strokes crisp on top!
  for (const s of strokes) {
    if (s.tool !== 'highlighter') drawStroke(ctx, s);
  }

  // 6. Optional front-layer shapes
  for (const sh of page.shapes || []) {
    if (sh.zOrder === 'front') drawShape(ctx, sh);
  }

  // 7. Study Reveal-Tape strips (shown when hidden, subtle dashed when revealed)
  for (const tp of page.tapes || []) {
    if (!tp.revealed) drawTapeStrip(ctx, tp, false);
  }

  return out;
}

function drawLinkItem(ctx, item) {
  ctx.save();
  ctx.fillStyle = 'rgba(59, 110, 245, 0.12)';
  ctx.strokeStyle = 'rgba(59, 110, 245, 0.55)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  roundRect(ctx, item.x, item.y, item.w || 180, item.h || 38, 999);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#2B5CE6';
  ctx.font = '600 13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(`↗ ${item.label || 'Open Link'}`, item.x + 14, item.y + (item.h || 38) / 2, Math.max(20, (item.w || 180) - 24));
  ctx.restore();
}

function drawTableItem(ctx, item) {
  const rows = Math.max(1, item.rows || 3);
  const cols = Math.max(1, item.cols || 3);
  const x = item.x;
  const y = item.y;
  const w = item.w || 480;
  const h = item.h || 180;
  const cw = w / cols;
  const rh = h / rows;
  const borderColor = item.borderColor || '#94A3B8';
  const headerBg = item.headerBg || 'rgba(59, 110, 245, 0.14)';
  const hasHeader = item.headerRow !== false;
  const cells = item.cells || [];

  ctx.save();
  // Transparent by default so page lines/paper feel seamlessly integrated as part of the note!
  if (item.bgColor && item.bgColor !== 'transparent') {
    ctx.fillStyle = item.bgColor;
    ctx.fillRect(x, y, w, h);
  }

  if (hasHeader) {
    ctx.fillStyle = headerBg;
    ctx.fillRect(x, y, w, rh);
  }

  // Cell text
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = item.textColor || '#1E293B';
  for (let r = 0; r < rows; r++) {
    ctx.font = `${(hasHeader && r === 0) ? '700' : '400'} ${item.fontSize || 15}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    for (let c = 0; c < cols; c++) {
      const val = String((cells[r] && cells[r][c]) || '');
      if (!val) continue;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x + c * cw + 6, y + r * rh + 2, Math.max(8, cw - 12), Math.max(8, rh - 4));
      ctx.clip();
      ctx.fillText(val, x + c * cw + 8, y + r * rh + rh / 2);
      ctx.restore();
    }
  }

  // Borders
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = Math.max(1, item.borderWidth || 1.5);
  ctx.strokeRect(x, y, w, h);
  ctx.beginPath();
  for (let r = 1; r < rows; r++) {
    ctx.moveTo(x, y + r * rh);
    ctx.lineTo(x + w, y + r * rh);
  }
  for (let c = 1; c < cols; c++) {
    ctx.moveTo(x + c * cw, y);
    ctx.lineTo(x + c * cw, y + h);
  }
  ctx.stroke();
  ctx.restore();
}

function drawTextItem(ctx, item) {
  ctx.save();
  if (item.bgColor && item.bgColor !== 'transparent') {
    ctx.fillStyle = item.bgColor;
    ctx.beginPath();
    roundRect(ctx, item.x, item.y, item.w, item.h, 6);
    ctx.fill();
  }
  const fontSize = item.fontSize || 18;
  const weight = item.bold ? '700' : '400';
  const style = item.italic ? 'italic' : 'normal';
  const familyMap = {
    sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    serif: 'Georgia, "Times New Roman", serif',
    mono: '"SF Mono", Menlo, Consolas, monospace',
    hand: '"Segoe Print", "Bradley Hand", "Chalkboard SE", cursive'
  };
  const family = familyMap[item.fontFamily] || familyMap.sans;
  ctx.font = `${style} ${weight} ${fontSize}px ${family}`;
  ctx.fillStyle = item.color || '#111827';
  ctx.textBaseline = 'top';
  ctx.textAlign = item.align || 'left';

  const padX = 8;
  const padY = 6;
  const maxW = Math.max(20, item.w - padX * 2);
  const lineH = fontSize * 1.4;
  const paragraphs = String(item.text || '').split('\n');
  let y = item.y + padY;

  const anchorX = item.align === 'center' ? item.x + item.w / 2 : item.align === 'right' ? item.x + item.w - padX : item.x + padX;

  for (const para of paragraphs) {
    const words = para.split(' ');
    let line = '';
    for (let i = 0; i < words.length; i++) {
      const test = line ? `${line} ${words[i]}` : words[i];
      if (ctx.measureText(test).width > maxW && line) {
        ctx.fillText(line, anchorX, y);
        if (item.underline) drawUnderline(ctx, line, anchorX, y + fontSize + 1, item.align);
        line = words[i];
        y += lineH;
      } else {
        line = test;
      }
    }
    ctx.fillText(line, anchorX, y);
    if (item.underline && line) drawUnderline(ctx, line, anchorX, y + fontSize + 1, item.align);
    y += lineH;
  }

  ctx.restore();
}

function drawUnderline(ctx, text, anchorX, y, align) {
  const w = ctx.measureText(text).width;
  let x = anchorX;
  if (align === 'center') x = anchorX - w / 2;
  else if (align === 'right') x = anchorX - w;
  ctx.beginPath();
  ctx.lineWidth = Math.max(1, ctx.measureText('M').width * 0.08);
  ctx.strokeStyle = ctx.fillStyle;
  ctx.moveTo(x, y);
  ctx.lineTo(x + w, y);
  ctx.stroke();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function svgStringToImage(svg) {
  return new Promise((resolve) => {
    const img = new Image();
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

export async function generateThumbnailDataUrl(page) {
  const canvas = await renderPageToCanvas(page, 0.28, { includeBg: true });
  try {
    return canvas.toDataURL('image/jpeg', 0.72);
  } catch {
    return null;
  }
}

