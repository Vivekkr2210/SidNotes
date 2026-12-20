// Geometric shape rendering & freehand shape snapping for SidNotes

import { getLineDashPattern } from './ink.js';

export const SHAPE_LIST = [
  { id: 'line', name: 'Line', icon: 'line' },
  { id: 'arrow', name: 'Arrow', icon: 'arrow' },
  { id: 'darrow', name: 'Double Arrow', icon: 'darrow' },
  { id: 'rect', name: 'Rectangle', icon: 'rect' },
  { id: 'roundRect', name: 'Rounded Box', icon: 'roundRect' },
  { id: 'circle', name: 'Ellipse', icon: 'circle' },
  { id: 'triangle', name: 'Triangle', icon: 'triangle' },
  { id: 'diamond', name: 'Diamond', icon: 'diamond' },
  { id: 'star', name: 'Star', icon: 'star' }
];

export function drawShape(ctx, sh) {
  const { shape, x1, y1, x2, y2, color = '#3B6EF5', size = 3, fill = 'none', opacity = 1, lineType = 'solid' } = sh;
  const left = Math.min(x1, x2);
  const top = Math.min(y1, y2);
  const w = Math.abs(x2 - x1);
  const h = Math.abs(y2 - y1);
  const cx = left + w / 2;
  const cy = top + h / 2;

  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, size);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const dash = getLineDashPattern(lineType, size);
  if (dash.length) ctx.setLineDash(dash);
  const hasFill = fill && fill !== 'none' && fill !== 'transparent';
  if (hasFill) ctx.fillStyle = fill;

  ctx.beginPath();
  if (shape === 'line') {
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  } else if (shape === 'arrow' || shape === 'darrow') {
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    drawArrowHead(ctx, x1, y1, x2, y2, size);
    if (shape === 'darrow') drawArrowHead(ctx, x2, y2, x1, y1, size);
  } else if (shape === 'rect') {
    ctx.rect(left, top, w, h);
    if (hasFill) ctx.fill();
    ctx.stroke();
  } else if (shape === 'roundRect') {
    const r = Math.min(18, w * 0.22, h * 0.22);
    ctx.moveTo(left + r, top);
    ctx.arcTo(left + w, top, left + w, top + h, r);
    ctx.arcTo(left + w, top + h, left, top + h, r);
    ctx.arcTo(left, top + h, left, top, r);
    ctx.arcTo(left, top, left + w, top, r);
    ctx.closePath();
    if (hasFill) ctx.fill();
    ctx.stroke();
  } else if (shape === 'circle') {
    ctx.ellipse(cx, cy, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2);
    if (hasFill) ctx.fill();
    ctx.stroke();
  } else if (shape === 'triangle') {
    ctx.moveTo(cx, top);
    ctx.lineTo(left + w, top + h);
    ctx.lineTo(left, top + h);
    ctx.closePath();
    if (hasFill) ctx.fill();
    ctx.stroke();
  } else if (shape === 'diamond') {
    ctx.moveTo(cx, top);
    ctx.lineTo(left + w, cy);
    ctx.lineTo(cx, top + h);
    ctx.lineTo(left, cy);
    ctx.closePath();
    if (hasFill) ctx.fill();
    ctx.stroke();
  } else if (shape === 'star') {
    const outerR = Math.min(w, h) / 2;
    const innerR = outerR * 0.44;
    for (let i = 0; i < 10; i++) {
      const ang = -Math.PI / 2 + (i * Math.PI) / 5;
      const r = i % 2 === 0 ? outerR : innerR;
      const px = cx + Math.cos(ang) * r * (w / Math.max(1, Math.min(w, h)));
      const py = cy + Math.sin(ang) * r * (h / Math.max(1, Math.min(w, h)));
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    if (hasFill) ctx.fill();
    ctx.stroke();
  }

  ctx.restore();
}

function drawArrowHead(ctx, fx, fy, tx, ty, size) {
  const angle = Math.atan2(ty - fy, tx - fx);
  const headLen = Math.max(12, size * 4.2);
  ctx.save();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(tx, ty);
  ctx.lineTo(tx - headLen * Math.cos(angle - Math.PI / 6), ty - headLen * Math.sin(angle - Math.PI / 6));
  ctx.moveTo(tx, ty);
  ctx.lineTo(tx - headLen * Math.cos(angle + Math.PI / 6), ty - headLen * Math.sin(angle + Math.PI / 6));
  ctx.stroke();
  ctx.restore();
}

/**
 * Lightweight freehand shape recognition (hold-to-snap): recognizes line, circle/ellipse, or rectangle.
 */
export function recognizeFreehandShape(pts, color, size) {
  if (!pts || pts.length < 8) return null;
  let pathLen = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
    if (i > 0) pathLen += Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y);
  }
  const w = maxX - minX;
  const h = maxY - minY;
  const diag = Math.hypot(w, h);
  if (diag < 30) return null;

  const start = pts[0];
  const end = pts[pts.length - 1];
  const directDist = Math.hypot(end.x - start.x, end.y - start.y);

  // Straight line detection
  if (directDist > 40 && directDist / Math.max(1, pathLen) > 0.91) {
    return { shape: 'line', x1: start.x, y1: start.y, x2: end.x, y2: end.y, color, size, fill: 'none', opacity: 1 };
  }

  // Closed shape checks
  const isClosed = directDist < Math.max(45, diag * 0.28);
  if (isClosed && w > 24 && h > 24) {
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const rx = w / 2;
    const ry = h / 2;
    let ellipseErr = 0;
    let rectErr = 0;
    for (const p of pts) {
      const nd = Math.hypot((p.x - cx) / rx, (p.y - cy) / ry);
      ellipseErr += Math.abs(nd - 1);
      const dx = Math.min(Math.abs(p.x - minX), Math.abs(p.x - maxX)) / Math.max(1, rx);
      const dy = Math.min(Math.abs(p.y - minY), Math.abs(p.y - maxY)) / Math.max(1, ry);
      rectErr += Math.min(dx, dy);
    }
    ellipseErr /= pts.length;
    rectErr /= pts.length;

    if (ellipseErr < 0.17 && ellipseErr < rectErr * 1.15) {
      return { shape: 'circle', x1: minX, y1: minY, x2: maxX, y2: maxY, color, size, fill: 'none', opacity: 1 };
    }
    if (rectErr < 0.14) {
      return { shape: 'rect', x1: minX, y1: minY, x2: maxX, y2: maxY, color, size, fill: 'none', opacity: 1 };
    }
  }
  return null;
}

