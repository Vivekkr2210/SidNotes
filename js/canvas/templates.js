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

export const DEFAULT_TEMPLATE_OPTIONS = {
  spacing: 34,        // px between lines / grid / dots (20..64)
  showMargin: true,   // red left margin line on ruled paper
  lineOpacity: 0.24,  // 0.08..0.65
  lineColor: null,    // optional hex override
  lineStyle: 'solid', // solid | dashed | dotted
  dotSize: 1.6        // 1.0..3.5
};

function hexToRgbTuple(hex) {
  let c = (hex || '#64748B').replace('#', '');
  if (c.length === 3) c = c.split('').map((x) => x + x).join('');
  const n = parseInt(c, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function drawTemplate(ctx, width, height, templateId = 'blank', paperColor = '#FFFFFF', opts = null) {
  ctx.save();
  ctx.fillStyle = paperColor || '#FFFFFF';
  ctx.fillRect(0, 0, width, height);

  const o = { ...DEFAULT_TEMPLATE_OPTIONS, ...(opts || {}) };
  const dark = isDarkColor(paperColor || '#FFFFFF');
  const op = Math.max(0.06, Math.min(0.85, o.lineOpacity ?? 0.24));
  const baseRgb = o.lineColor
    ? hexToRgbTuple(o.lineColor)
    : dark ? [203, 213, 225] : [100, 116, 139];

  const rgba = (a) => `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, ${a})`;
  const lineMain = rgba(op);
  const lineSoft = rgba(op * 0.62);
  const lineAccent = dark ? 'rgba(248, 113, 113, 0.36)' : 'rgba(239, 68, 68, 0.32)';
  const dotColor = rgba(Math.min(0.85, op * 1.45));

  ctx.lineWidth = 1;
  if (o.lineStyle === 'dashed') ctx.setLineDash([7, 5]);
  else if (o.lineStyle === 'dotted') ctx.setLineDash([1.5, 4.5]);
  else ctx.setLineDash([]);

  if (templateId === 'lined' || templateId === 'wide' || templateId === 'narrow') {
    const defaultGap = templateId === 'wide' ? 46 : templateId === 'narrow' ? 28 : 36;
    const gap = Math.max(18, Math.min(72, opts?.spacing || defaultGap));
    const topMargin = 88;
    // Optional left red margin rule
    if (o.showMargin !== false) {
      ctx.strokeStyle = lineAccent;
      ctx.beginPath();
      ctx.moveTo(96, 0);
      ctx.lineTo(96, height);
      ctx.stroke();
    }

    // Header rule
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
    const gap = Math.max(18, Math.min(72, opts?.spacing || 30));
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
    const gap = Math.max(18, Math.min(72, opts?.spacing || 30));
    const dr = Math.max(0.9, Math.min(3.8, o.dotSize || 1.6));
    ctx.fillStyle = dotColor;
    for (let y = gap; y < height - 10; y += gap) {
      for (let x = gap; x < width - 10; x += gap) {
        ctx.beginPath();
        ctx.arc(x, y, dr, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (templateId === 'cornell') {
    const headerY = 104;
    const cueX = Math.round(width * 0.28);
    const summaryY = height - 170;
    const gap = Math.max(20, Math.min(60, opts?.spacing || 34));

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
    const gap = Math.max(26, Math.min(64, opts?.spacing || 42));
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
    const staffGap = Math.max(36, Math.min(90, opts?.spacing ? opts.spacing * 1.7 : 62));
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

export function createTemplateThumbCanvas(templateId, paperColor = '#FFFFFF', w = 120, h = 160, opts = null) {
  const c = document.createElement('canvas');
  c.width = w * 2;
  c.height = h * 2;
  const ctx = c.getContext('2d');
  ctx.scale((w * 2) / 900, (h * 2) / 1200);
  drawTemplate(ctx, 900, 1200, templateId, paperColor, opts);
  return c;
}

