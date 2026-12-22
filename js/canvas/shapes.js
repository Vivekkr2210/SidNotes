// Advanced geometric shape rendering, 18+ shapes, rotation, styling & freehand snapping for SidNotes
import { getLineDashPattern } from './ink.js';
import { hexToRgba } from '../utils.js';

export const SHAPE_LIST = [
  // Lines & Connectors
  { id: 'line', name: 'Line', icon: 'line', group: 'lines' },
  { id: 'arrow', name: 'Arrow', icon: 'arrow', group: 'lines' },
  { id: 'darrow', name: 'Double Arrow', icon: 'darrow', group: 'lines' },
  { id: 'curvedArrow', name: 'Curved Arrow', icon: 'curvedArrow', group: 'lines' },
  { id: 'elbow', name: 'Elbow Connector', icon: 'elbow', group: 'lines' },
  // Basic & Diagram
  { id: 'rect', name: 'Rectangle', icon: 'rect', group: 'basic' },
  { id: 'roundRect', name: 'Rounded Box', icon: 'roundRect', group: 'basic' },
  { id: 'circle', name: 'Ellipse / Circle', icon: 'circle', group: 'basic' },
  { id: 'triangle', name: 'Triangle', icon: 'triangle', group: 'basic' },
  { id: 'rightTriangle', name: 'Right Triangle', icon: 'rightTriangle', group: 'basic' },
  { id: 'diamond', name: 'Diamond', icon: 'diamond', group: 'diagram' },
  { id: 'pentagon', name: 'Pentagon', icon: 'pentagon', group: 'diagram' },
  { id: 'hexagon', name: 'Hexagon', icon: 'hexagon', group: 'diagram' },
  { id: 'parallelogram', name: 'Parallelogram', icon: 'parallelogram', group: 'diagram' },
  { id: 'trapezoid', name: 'Trapezoid', icon: 'trapezoid', group: 'diagram' },
  { id: 'star', name: 'Star', icon: 'star', group: 'special' },
  { id: 'heart', name: 'Heart', icon: 'heart', group: 'special' },
  { id: 'callout', name: 'Speech Callout', icon: 'callout', group: 'special' }
];

export const LINE_ONLY_SHAPES = new Set(['line', 'arrow', 'darrow', 'curvedArrow', 'elbow']);

export function resolveShapeFill(sh) {
  if (sh.fillMode === 'solid') return sh.fillColor || sh.color || '#3B6EF5';
  if (sh.fillMode === 'tint') return hexToRgba(sh.fillColor || sh.color || '#3B6EF5', 0.16);
  if (sh.fillMode === 'none') return 'none';
  // Backwards compatibility with older saved notes storing sh.fill directly
  return sh.fill || 'none';
}

export function drawShape(ctx, sh) {
  const {
    shape,
    x1, y1, x2, y2,
    color = '#3B6EF5',
    size = 3,
    opacity = 1,
    lineType = 'solid',
    rotation = 0,
    cornerRadius = 16
  } = sh;

  const left = Math.min(x1, x2);
  const top = Math.min(y1, y2);
  const w = Math.abs(x2 - x1);
  const h = Math.abs(y2 - y1);
  const cx = left + w / 2;
  const cy = top + h / 2;
  const fill = resolveShapeFill(sh);
  const hasFill = fill && fill !== 'none' && fill !== 'transparent' && !LINE_ONLY_SHAPES.has(shape);

  ctx.save();
  if (rotation) {
    ctx.translate(cx, cy);
    ctx.rotate(rotation);
    ctx.translate(-cx, -cy);
  }

  ctx.globalAlpha = opacity;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, size);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const dash = getLineDashPattern(lineType, size);
  if (dash.length) ctx.setLineDash(dash);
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
  } else if (shape === 'curvedArrow') {
    const cpx = x1 + (x2 - x1) * 0.15;
    const cpy = y2 + (y1 - y2) * 0.85;
    ctx.moveTo(x1, y1);
    ctx.quadraticCurveTo(cpx, cpy, x2, y2);
    ctx.stroke();
    drawArrowHead(ctx, cpx, cpy, x2, y2, size);
  } else if (shape === 'elbow') {
    const midX = x1 + (x2 - x1) * 0.5;
    ctx.moveTo(x1, y1);
    ctx.lineTo(midX, y1);
    ctx.lineTo(midX, y2);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    drawArrowHead(ctx, midX, y2, x2, y2, size);
  } else if (shape === 'rect') {
    ctx.rect(left, top, w, h);
    if (hasFill) ctx.fill();
    ctx.stroke();
  } else if (shape === 'roundRect') {
    const r = Math.min(cornerRadius, w * 0.45, h * 0.45);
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
  } else if (shape === 'rightTriangle') {
    ctx.moveTo(left, top);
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
  } else if (shape === 'pentagon') {
    drawRegularPolygon(ctx, cx, cy, w / 2, h / 2, 5, -Math.PI / 2);
    if (hasFill) ctx.fill();
    ctx.stroke();
  } else if (shape === 'hexagon') {
    drawRegularPolygon(ctx, cx, cy, w / 2, h / 2, 6, -Math.PI / 2);
    if (hasFill) ctx.fill();
    ctx.stroke();
  } else if (shape === 'parallelogram') {
    const skew = Math.min(w * 0.22, 48);
    ctx.moveTo(left + skew, top);
    ctx.lineTo(left + w, top);
    ctx.lineTo(left + w - skew, top + h);
    ctx.lineTo(left, top + h);
    ctx.closePath();
    if (hasFill) ctx.fill();
    ctx.stroke();
  } else if (shape === 'trapezoid') {
    const inset = Math.min(w * 0.2, 54);
    ctx.moveTo(left + inset, top);
    ctx.lineTo(left + w - inset, top);
    ctx.lineTo(left + w, top + h);
    ctx.lineTo(left, top + h);
    ctx.closePath();
    if (hasFill) ctx.fill();
    ctx.stroke();
  } else if (shape === 'star') {
    const outerRx = w / 2;
    const outerRy = h / 2;
    const innerRx = outerRx * 0.44;
    const innerRy = outerRy * 0.44;
    for (let i = 0; i < 10; i++) {
      const ang = -Math.PI / 2 + (i * Math.PI) / 5;
      const rx = i % 2 === 0 ? outerRx : innerRx;
      const ry = i % 2 === 0 ? outerRy : innerRy;
      const px = cx + Math.cos(ang) * rx;
      const py = cy + Math.sin(ang) * ry;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    if (hasFill) ctx.fill();
    ctx.stroke();
  } else if (shape === 'heart') {
    const topY = top + h * 0.28;
    ctx.moveTo(cx, top + h * 0.94);
    ctx.bezierCurveTo(left - w * 0.08, top + h * 0.56, left + w * 0.08, top - h * 0.06, cx, topY);
    ctx.bezierCurveTo(left + w * 0.92, top - h * 0.06, left + w * 1.08, top + h * 0.56, cx, top + h * 0.94);
    ctx.closePath();
    if (hasFill) ctx.fill();
    ctx.stroke();
  } else if (shape === 'callout') {
    const bodyH = h * 0.78;
    const r = Math.min(14, w * 0.16, bodyH * 0.25);
    const tailX = left + Math.min(w * 0.28, 48);
    ctx.moveTo(left + r, top);
    ctx.lineTo(left + w - r, top);
    ctx.quadraticCurveTo(left + w, top, left + w, top + r);
    ctx.lineTo(left + w, top + bodyH - r);
    ctx.quadraticCurveTo(left + w, top + bodyH, left + w - r, top + bodyH);
    ctx.lineTo(tailX + 20, top + bodyH);
    ctx.lineTo(tailX - 4, top + h);
    ctx.lineTo(tailX, top + bodyH);
    ctx.lineTo(left + r, top + bodyH);
    ctx.quadraticCurveTo(left, top + bodyH, left, top + bodyH - r);
    ctx.lineTo(left, top + r);
    ctx.quadraticCurveTo(left, top, left + r, top);
    ctx.closePath();
    if (hasFill) ctx.fill();
    ctx.stroke();
  }

  ctx.restore();
}

function drawRegularPolygon(ctx, cx, cy, rx, ry, sides, startAngle) {
  for (let i = 0; i < sides; i++) {
    const ang = startAngle + (i * Math.PI * 2) / sides;
    const px = cx + Math.cos(ang) * rx;
    const py = cy + Math.sin(ang) * ry;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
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

  if (directDist > 40 && directDist / Math.max(1, pathLen) > 0.91) {
    return { shape: 'line', x1: start.x, y1: start.y, x2: end.x, y2: end.y, color, size, fillMode: 'none', opacity: 1, zOrder: 'back' };
  }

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
      return { shape: 'circle', x1: minX, y1: minY, x2: maxX, y2: maxY, color, size, fillMode: 'none', opacity: 1, zOrder: 'back' };
    }
    if (rectErr < 0.14) {
      return { shape: 'rect', x1: minX, y1: minY, x2: maxX, y2: maxY, color, size, fillMode: 'none', opacity: 1, zOrder: 'back' };
    }
  }
  return null;
}
