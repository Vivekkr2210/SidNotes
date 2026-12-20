// Paper templates & color presets for SidNotes
import { isDarkColor } from '../utils.js';

export const PAPER_COLORS = [
  { id: 'white', name: 'White', hex: '#FFFFFF' },
  { id: 'ivory', name: 'Ivory', hex: '#FCFBF5' },
  { id: 'sepia', name: 'Sepia', hex: '#F7EFE0' },
  { id: 'sage', name: 'Sage', hex: '#EFF6F0' },
  { id: 'slate', name: 'Slate', hex: '#1E2532' },
  { id: 'midnight', name: 'Midnight', hex: '#121620' }
];

export const TEMPLATES = [
  { id: 'blank', name: 'Blank' },
  { id: 'lined', name: 'College Ruled' },
  { id: 'wide', name: 'Wide Ruled' },
  { id: 'narrow', name: 'Narrow Ruled' },
  { id: 'grid', name: 'Square Grid' },
  { id: 'dotted', name: 'Dot Grid' },
  { id: 'cornell', name: 'Cornell Notes' },
  { id: 'checklist', name: 'To-Do List' },
  { id: 'music', name: 'Music Staff' }
];

export function getTemplateName(id) {
  return TEMPLATES.find((t) => t.id === id)?.name || 'Blank';
}

export function drawTemplate(ctx, width, height, templateId = 'blank', paperColor = '#FFFFFF') {
  ctx.save();
  ctx.fillStyle = paperColor || '#FFFFFF';
  ctx.fillRect(0, 0, width, height);

  const dark = isDarkColor(paperColor || '#FFFFFF');
  const lineMain = dark ? 'rgba(203, 213, 225, 0.16)' : 'rgba(100, 116, 139, 0.22)';
  const lineSoft = dark ? 'rgba(203, 213, 225, 0.09)' : 'rgba(100, 116, 139, 0.14)';
  const lineAccent = dark ? 'rgba(248, 113, 113, 0.34)' : 'rgba(239, 68, 68, 0.30)';
  const dotColor = dark ? 'rgba(203, 213, 225, 0.28)' : 'rgba(100, 116, 139, 0.34)';

  ctx.lineWidth = 1;

  if (templateId === 'lined' || templateId === 'wide' || templateId === 'narrow') {
    const gap = templateId === 'wide' ? 46 : templateId === 'narrow' ? 28 : 36;
    const topMargin = 88;
    // Left red margin rule
    ctx.strokeStyle = lineAccent;
    ctx.beginPath();
    ctx.moveTo(96, 0);
    ctx.lineTo(96, height);
    ctx.stroke();

    // Header double line
    ctx.strokeStyle = lineMain;
    ctx.beginPath();
    ctx.moveTo(0, topMargin);
    ctx.lineTo(width, topMargin);
    ctx.stroke();

    ctx.strokeStyle = lineMain;
    ctx.beginPath();
    for (let y = topMargin + gap; y < height - 24; y += gap) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(width, y + 0.5);
    }
    ctx.stroke();
  } else if (templateId === 'grid') {
    const gap = 30;
    ctx.strokeStyle = lineSoft;
    ctx.beginPath();
    for (let x = gap; x < width; x += gap) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, height);
    }
    for (let y = gap; y < height; y += gap) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(width, y + 0.5);
    }
    ctx.stroke();

    // Subtle major grid every 5 squares
    ctx.strokeStyle = lineMain;
    ctx.beginPath();
    for (let x = gap * 5; x < width; x += gap * 5) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, height);
    }
    for (let y = gap * 5; y < height; y += gap * 5) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(width, y + 0.5);
    }
    ctx.stroke();
  } else if (templateId === 'dotted') {
    const gap = 30;
    ctx.fillStyle = dotColor;
    for (let y = gap; y < height - 10; y += gap) {
      for (let x = gap; x < width - 10; x += gap) {
        ctx.beginPath();
        ctx.arc(x, y, 1.55, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (templateId === 'cornell') {
    const headerY = 104;
    const cueX = Math.round(width * 0.28);
    const summaryY = height - 170;
    const gap = 34;

    // Header rules
    ctx.strokeStyle = lineMain;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, headerY);
    ctx.lineTo(width, headerY);
    ctx.moveTo(cueX, headerY);
    ctx.lineTo(cueX, summaryY);
    ctx.moveTo(0, summaryY);
    ctx.lineTo(width, summaryY);
    ctx.stroke();

    // Notes horizontal lines
    ctx.lineWidth = 1;
    ctx.strokeStyle = lineSoft;
    ctx.beginPath();
    for (let y = headerY + gap; y < summaryY - 8; y += gap) {
      ctx.moveTo(cueX + 1, y + 0.5);
      ctx.lineTo(width - 28, y + 0.5);
    }
    for (let y = summaryY + gap; y < height - 16; y += gap) {
      ctx.moveTo(32, y + 0.5);
      ctx.lineTo(width - 32, y + 0.5);
    }
    ctx.stroke();

    // Subtle labels
    ctx.fillStyle = dark ? 'rgba(148,163,184,0.45)' : 'rgba(100,116,139,0.55)';
    ctx.font = '600 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText('TOPIC / TITLE', 32, 40);
    ctx.fillText('DATE', width - 160, 40);
    ctx.fillText('CUES / QUESTIONS', 32, headerY + 24);
    ctx.fillText('NOTES', cueX + 20, headerY + 24);
    ctx.fillText('SUMMARY', 32, summaryY + 24);
  } else if (templateId === 'checklist') {
    const gap = 42;
    const topMargin = 86;
    ctx.strokeStyle = lineMain;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(40, topMargin);
    ctx.lineTo(width - 40, topMargin);
    ctx.stroke();

    ctx.fillStyle = dark ? 'rgba(148,163,184,0.45)' : 'rgba(100,116,139,0.55)';
    ctx.font = '700 13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText('CHECKLIST', 44, topMargin - 16);

    ctx.lineWidth = 1.2;
    for (let y = topMargin + gap; y < height - 30; y += gap) {
      ctx.strokeStyle = lineSoft;
      ctx.beginPath();
      ctx.moveTo(86, y + 0.5);
      ctx.lineTo(width - 40, y + 0.5);
      ctx.stroke();

      ctx.strokeStyle = dark ? 'rgba(148,163,184,0.42)' : 'rgba(100,116,139,0.45)';
      ctx.beginPath();
      roundRectPath(ctx, 44, y - 19, 20, 20, 5);
      ctx.stroke();
    }
  } else if (templateId === 'music') {
    const lineGap = 10;
    const staffGap = 62;
    let y = 78;
    ctx.strokeStyle = lineMain;
    ctx.lineWidth = 1;
    while (y + lineGap * 4 < height - 40) {
      ctx.beginPath();
      for (let i = 0; i < 5; i++) {
        const ly = y + i * lineGap + 0.5;
        ctx.moveTo(48, ly);
        ctx.lineTo(width - 48, ly);
      }
      ctx.stroke();
      // Left & right barlines
      ctx.beginPath();
      ctx.moveTo(48.5, y);
      ctx.lineTo(48.5, y + lineGap * 4);
      ctx.moveTo(width - 48.5, y);
      ctx.lineTo(width - 48.5, y + lineGap * 4);
      ctx.stroke();
      y += lineGap * 4 + staffGap;
    }
  }

  ctx.restore();
}

function roundRectPath(ctx, x, y, w, h, r) {
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function createTemplateThumbCanvas(templateId, paperColor = '#FFFFFF', w = 120, h = 160) {
  const c = document.createElement('canvas');
  c.width = w * 2;
  c.height = h * 2;
  const ctx = c.getContext('2d');
  ctx.scale((w * 2) / 900, (h * 2) / 1200);
  drawTemplate(ctx, 900, 1200, templateId, paperColor);
  return c;
}

