// Smooth pressure-sensitive ink rendering engine for SidNotes
import { hexToRgba } from '../utils.js';

// Subtle deterministic pencil grain pattern cached once
let pencilPatternCache = new Map();

function getPencilPattern(ctx, color) {
  if (pencilPatternCache.has(color)) return pencilPatternCache.get(color);
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const pctx = c.getContext('2d');
  pctx.fillStyle = color;
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 650; i++) {
    const x = rand() * 64;
    const y = rand() * 64;
    const r = 0.5 + rand() * 1.1;
    pctx.globalAlpha = 0.35 + rand() * 0.65;
    pctx.fillRect(x, y, r, r);
  }
  const pat = ctx.createPattern(c, 'repeat');
  if (pencilPatternCache.size > 20) pencilPatternCache.clear();
  pencilPatternCache.set(color, pat);
  return pat;
}

/**
 * Filter raw pointer samples to reduce micro-jitter while preserving tight handwriting corners.
 * @param {Array<{x:number,y:number,p:number,t?:number}>} points
 * @param {number} stabilization 0..100 (0 = raw, 35 = natural, 75+ = silky calligraphy)
 */
export function simplifyAndSmooth(points, stabilization = 35) {
  if (!points || points.length <= 2) return points || [];
  const amt = Math.max(0, Math.min(100, stabilization ?? 35)) / 100;
  if (amt <= 0.02) return points;

  const minStep = 0.6 + amt * 1.4;
  const blend = 0.1 + amt * 0.42;
  const filtered = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const prev = filtered[filtered.length - 1];
    const curr = points[i];
    const dist = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    if (dist >= minStep || i === points.length - 1) {
      filtered.push({
        x: prev.x * blend + curr.x * (1 - blend),
        y: prev.y * blend + curr.y * (1 - blend),
        p: (prev.p ?? 0.5) * 0.28 + (curr.p ?? 0.5) * 0.72,
        t: curr.t
      });
    }
  }

  // Extra gentle Laplacian smoothing passes for higher stabilization settings
  const passes = amt >= 0.75 ? 3 : amt >= 0.45 ? 2 : amt >= 0.18 ? 1 : 0;
  let result = filtered;
  for (let pass = 0; pass < passes; pass++) {
    if (result.length < 3) break;
    const next = [result[0]];
    const w = 0.18 + amt * 0.16;
    for (let i = 1; i < result.length - 1; i++) {
      const a = result[i - 1];
      const b = result[i];
      const c = result[i + 1];
      next.push({
        ...b,
        x: b.x * (1 - 2 * w) + (a.x + c.x) * w,
        y: b.y * (1 - 2 * w) + (a.y + c.y) * w
      });
    }
    next.push(result[result.length - 1]);
    result = next;
  }
  return result;
}

function pressureRadius(baseSize, p, style) {
  const cp = Math.max(0.06, Math.min(1, p ?? 0.5));
  if (style === 'ballpoint') {
    return baseSize * (0.42 + 0.18 * cp);
  }
  if (style === 'brush') {
    return baseSize * (0.14 + 1.18 * Math.pow(cp, 0.85));
  }
  if (style === 'fountain') {
    return baseSize * (0.24 + 0.82 * Math.pow(cp, 0.72));
  }
  return baseSize * (0.28 + 0.62 * cp);
}

export const LINE_TYPES = [
  { id: 'solid', label: 'Solid' },
  { id: 'dashed', label: 'Dashed' },
  { id: 'dotted', label: 'Dotted' },
  { id: 'dashdot', label: 'Dash-Dot' }
];

export function getLineDashPattern(lineType, size = 4) {
  const s = Math.max(2, size);
  if (lineType === 'dashed') return [s * 3.4, s * 2.2];
  if (lineType === 'dotted') return [Math.max(0.5, s * 0.12), s * 2.0];
  if (lineType === 'dashdot') return [s * 3.2, s * 1.8, Math.max(0.5, s * 0.12), s * 1.8];
  return [];
}

/**
 * Draw a single stroke object onto ctx in page coordinates.
 */
export function drawStroke(ctx, stroke) {
  const pts = stroke.points;
  if (!pts || pts.length === 0) return;

  ctx.save();
  const tool = stroke.tool || 'pen';
  const style = stroke.style || 'fountain';
  const lineType = stroke.lineType || 'solid';
  const color = stroke.color || '#111827';
  const size = Math.max(0.8, stroke.size || 4);
  const opacity = stroke.opacity ?? 1;
  const dash = getLineDashPattern(lineType, size);

  if (tool === 'highlighter') {
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha = opacity ?? 0.42;
    ctx.strokeStyle = color;
    ctx.lineWidth = size;
    ctx.lineCap = lineType === 'dotted' ? 'round' : 'butt';
    ctx.lineJoin = 'round';
    if (dash.length) ctx.setLineDash(dash);
    drawSmoothCenterline(ctx, pts, true);
    ctx.restore();
    return;
  }

  if (tool === 'pencil') {
    ctx.globalAlpha = opacity ?? 0.85;
    const pat = getPencilPattern(ctx, color);
    const strokeStyle = pat || color;
    if (dash.length) {
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = size;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.setLineDash(dash);
      drawSmoothCenterline(ctx, pts, false);
      ctx.restore();
      return;
    }
    if (pts.length === 1) {
      ctx.fillStyle = strokeStyle;
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, size * 0.45, 0, Math.PI * 2);
      ctx.fill();
    } else {
      drawVariableWidthStroke(ctx, pts, size, 'ballpoint', strokeStyle, 0.88);
      // Soft secondary graphite edge pass
      ctx.globalAlpha = (opacity ?? 0.85) * 0.28;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.8, size * 0.75);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      drawSmoothCenterline(ctx, pts, false);
    }
    ctx.restore();
    return;
  }

  // Pen tools
  ctx.globalAlpha = opacity;
  if (dash.length) {
    ctx.strokeStyle = color;
    ctx.lineWidth = size;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash(dash);
    drawSmoothCenterline(ctx, pts, false);
  } else if (style === 'calligraphy') {
    drawCalligraphyStroke(ctx, pts, size, color);
  } else if (style === 'ballpoint') {
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (pts.length === 1) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, Math.max(0.8, size * 0.48), 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.lineWidth = size;
      drawSmoothCenterline(ctx, pts, false);
    }
  } else {
    drawVariableWidthStroke(ctx, pts, size, style, color);
  }

  ctx.restore();
}

function drawSmoothCenterline(ctx, pts, addCaps) {
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x - 0.5, pts[0].y);
    ctx.lineTo(pts[0].x + 0.5, pts[0].y);
    ctx.stroke();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  if (pts.length === 2) {
    ctx.lineTo(pts[1].x, pts[1].y);
  } else {
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i].x + pts[i + 1].x) * 0.5;
      const my = (pts[i].y + pts[i + 1].y) * 0.5;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x, last.y);
  }
  ctx.stroke();
  if (addCaps) {
    // tiny rounded hint for single dot highlighter
  }
}

/**
 * Draws a filled variable-width ribbon outline polygon around the stroke centerline.
 */
function drawVariableWidthStroke(ctx, pts, baseSize, style, fillStyle, taperScale = 1) {
  if (pts.length === 1) {
    const r = pressureRadius(baseSize, pts[0].p ?? 0.5, style);
    ctx.fillStyle = fillStyle;
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, Math.max(0.8, r), 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  const leftPts = [];
  const rightPts = [];
  const n = pts.length;
  let lastNx = 0;
  let lastNy = -1;

  for (let i = 0; i < n; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[Math.min(n - 1, i + 1)];
    let dx = p1.x - p0.x;
    let dy = p1.y - p0.y;
    const len = Math.hypot(dx, dy);
    let nx = lastNx;
    let ny = lastNy;
    if (len > 0.001) {
      nx = -dy / len;
      ny = dx / len;
      lastNx = nx;
      lastNy = ny;
    }

    // Subtle start & end taper for fountain/brush feel
    let taper = 1;
    if (n > 5 && style !== 'ballpoint') {
      if (i === 0) taper = 0.55;
      else if (i === n - 1) taper = 0.45;
      else if (i === n - 2) taper = 0.78;
    }
    const r = Math.max(0.55, pressureRadius(baseSize, pts[i].p ?? 0.5, style) * taper * taperScale);
    leftPts.push({ x: pts[i].x + nx * r, y: pts[i].y + ny * r });
    rightPts.push({ x: pts[i].x - nx * r, y: pts[i].y - ny * r });
  }

  ctx.fillStyle = fillStyle;
  ctx.beginPath();
  ctx.moveTo(leftPts[0].x, leftPts[0].y);
  for (let i = 1; i < leftPts.length - 1; i++) {
    const mx = (leftPts[i].x + leftPts[i + 1].x) * 0.5;
    const my = (leftPts[i].y + leftPts[i + 1].y) * 0.5;
    ctx.quadraticCurveTo(leftPts[i].x, leftPts[i].y, mx, my);
  }
  const lLast = leftPts[leftPts.length - 1];
  ctx.lineTo(lLast.x, lLast.y);

  // Rounded end cap
  const rLast = rightPts[rightPts.length - 1];
  const endMidX = (lLast.x + rLast.x) * 0.5;
  const endMidY = (lLast.y + rLast.y) * 0.5;
  const endR = Math.hypot(lLast.x - rLast.x, lLast.y - rLast.y) * 0.5;
  const endAngle = Math.atan2(lLast.y - endMidY, lLast.x - endMidX);
  ctx.arc(endMidX, endMidY, endR, endAngle, endAngle + Math.PI, false);

  for (let i = rightPts.length - 2; i >= 1; i--) {
    const mx = (rightPts[i].x + rightPts[i - 1].x) * 0.5;
    const my = (rightPts[i].y + rightPts[i - 1].y) * 0.5;
    ctx.quadraticCurveTo(rightPts[i].x, rightPts[i].y, mx, my);
  }
  const rFirst = rightPts[0];
  ctx.lineTo(rFirst.x, rFirst.y);

  // Rounded start cap
  const lFirst = leftPts[0];
  const startMidX = (lFirst.x + rFirst.x) * 0.5;
  const startMidY = (lFirst.y + rFirst.y) * 0.5;
  const startR = Math.hypot(lFirst.x - rFirst.x, lFirst.y - rFirst.y) * 0.5;
  const startAngle = Math.atan2(rFirst.y - startMidY, rFirst.x - startMidX);
  ctx.arc(startMidX, startMidY, startR, startAngle, startAngle + Math.PI, false);

  ctx.closePath();
  ctx.fill();
}

/**
 * Fixed-angle oblique chisel calligraphy nib (38 deg).
 */
function drawCalligraphyStroke(ctx, pts, size, color) {
  const angle = -38 * (Math.PI / 180);
  const ox = Math.cos(angle) * size * 0.72;
  const oy = Math.sin(angle) * size * 0.72;

  ctx.fillStyle = color;
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x - ox, pts[0].y - oy);
    ctx.lineTo(pts[0].x + ox, pts[0].y + oy);
    ctx.lineWidth = 2;
    ctx.strokeStyle = color;
    ctx.stroke();
    return;
  }

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const pScale = 0.75 + 0.5 * ((a.p ?? 0.5) + (b.p ?? 0.5)) * 0.5;
    const dx = ox * pScale;
    const dy = oy * pScale;
    ctx.beginPath();
    ctx.moveTo(a.x - dx, a.y - dy);
    ctx.lineTo(a.x + dx, a.y + dy);
    ctx.lineTo(b.x + dx, b.y + dy);
    ctx.lineTo(b.x - dx, b.y - dy);
    ctx.closePath();
    ctx.fill();
  }
}

export function renderPreviewStroke(canvas, tool, style, color, size, opacity = 1, lineType = 'solid') {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  const pts = [];
  for (let i = 0; i <= 28; i++) {
    const t = i / 28;
    const x = 22 + t * (w - 44);
    const y = h / 2 + Math.sin(t * Math.PI * 2.2) * (h * 0.22);
    const p = 0.2 + 0.75 * Math.sin(t * Math.PI);
    pts.push({ x, y, p });
  }
  drawStroke(ctx, { tool, style, lineType, color, size: size * 1.4, opacity, points: pts });
}

