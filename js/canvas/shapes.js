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

function getContrastTextColor(hex) {
  const clean = String(hex || '').replace('#', '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return '#FFFFFF';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.62 ? '#0F172A' : '#FFFFFF';
}

function drawShapeLabel(ctx, sh, cx, cy, w, h) {
  const raw = String(sh.label || '').trim();
  if (!raw || LINE_ONLY_SHAPES.has(sh.shape)) return;
  const maxW = Math.max(24, w * 0.78);
  const fontSize = Math.max(12, Math.min(22, Math.round(sh.labelSize || Math.min(w, h) * 0.16 || 15)));
  const lineH = fontSize * 1.28;
  ctx.save();
  ctx.setLineDash([]);
  ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = sh.labelColor || (sh.fillMode === 'solid' ? getContrastTextColor(sh.fillColor || sh.color) : '#0F172A');

  const lines = [];
  for (const para of raw.split('\n')) {
    const words = para.split(/\s+/);
    let cur = '';
    for (const wd of words) {
      const test = cur ? `${cur} ${wd}` : wd;
      if (cur && ctx.measureText(test).width > maxW) {
        lines.push(cur);
        cur = wd;
      } else {
        cur = test;
      }
    }
    if (cur) lines.push(cur);
  }
  const startY = cy - ((lines.length - 1) * lineH) / 2;
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], cx, startY + i * lineH, maxW);
  }
  ctx.restore();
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

  // Optional centered label (rotates seamlessly with the shape!)
  if (sh.label) drawShapeLabel(ctx, sh, cx, cy, w, h);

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
    let x2 = end.x;
    let y2 = end.y;
    const deg = Math.abs((Math.atan2(y2 - start.y, x2 - start.x) * 180) / Math.PI);
    if (deg <= 5 || deg >= 175) y2 = start.y;
    else if (Math.abs(deg - 90) <= 5) x2 = start.x;
    return { shape: 'line', x1: start.x, y1: start.y, x2, y2, color, size, fillMode: 'none', opacity: 1, zOrder: 'back' };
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

/**
 * Samples a straight segment every ~step px for precise partial erasing.
 */
function sampleSeg(x1, y1, x2, y2, step = 3) {
  const dist = Math.hypot(x2 - x1, y2 - y1);
  const n = Math.max(1, Math.ceil(dist / step));
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    out.push({ x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t, p: 0.5 });
  }
  return out;
}

function samplePolyline(vertices, closed = false, step = 3) {
  const pts = [];
  for (let i = 0; i < vertices.length - 1; i++) {
    const seg = sampleSeg(vertices[i][0], vertices[i][1], vertices[i + 1][0], vertices[i + 1][1], step);
    if (i > 0) seg.shift();
    pts.push(...seg);
  }
  if (closed && vertices.length >= 2) {
    const a = vertices[vertices.length - 1];
    const b = vertices[0];
    const seg = sampleSeg(a[0], a[1], b[0], b[1], step);
    seg.shift();
    pts.push(...seg);
  }
  return pts;
}

function rotatePts(pts, cx, cy, rotation) {
  if (!rotation) return pts;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  return pts.map((pt) => {
    const dx = pt.x - cx;
    const dy = pt.y - cy;
    return { ...pt, x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
  });
}

/**
 * Converts any of the 18 geometric shapes into dense vector polyline stroke(s)
 * so the Area Eraser can erase ONLY the exact spot touched without deleting the whole shape!
 */
export function shapeToOutlineStrokes(sh) {
  const {
    id, shape, x1, y1, x2, y2,
    color = '#3B6EF5', size = 3, opacity = 1,
    lineType = 'solid', rotation = 0, cornerRadius = 16
  } = sh;

  const left = Math.min(x1, x2);
  const top = Math.min(y1, y2);
  const w = Math.abs(x2 - x1);
  const h = Math.abs(y2 - y1);
  const cx = left + w / 2;
  const cy = top + h / 2;
  const step = 3;
  const paths = [];

  const arrowHead = (fx, fy, tx, ty) => {
    const ang = Math.atan2(ty - fy, tx - fx);
    const hl = Math.max(12, size * 4.2);
    paths.push(sampleSeg(tx, ty, tx - hl * Math.cos(ang - Math.PI / 6), ty - hl * Math.sin(ang - Math.PI / 6), step));
    paths.push(sampleSeg(tx, ty, tx - hl * Math.cos(ang + Math.PI / 6), ty - hl * Math.sin(ang + Math.PI / 6), step));
  };

  if (shape === 'line') {
    paths.push(sampleSeg(x1, y1, x2, y2, step));
  } else if (shape === 'arrow' || shape === 'darrow') {
    paths.push(sampleSeg(x1, y1, x2, y2, step));
    arrowHead(x1, y1, x2, y2);
    if (shape === 'darrow') arrowHead(x2, y2, x1, y1);
  } else if (shape === 'curvedArrow') {
    const cpx = x1 + (x2 - x1) * 0.15;
    const cpy = y2 + (y1 - y2) * 0.85;
    const n = Math.max(24, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 3));
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const mt = 1 - t;
      pts.push({
        x: mt * mt * x1 + 2 * mt * t * cpx + t * t * x2,
        y: mt * mt * y1 + 2 * mt * t * cpy + t * t * y2,
        p: 0.5
      });
    }
    paths.push(pts);
    arrowHead(cpx, cpy, x2, y2);
  } else if (shape === 'elbow') {
    const midX = x1 + (x2 - x1) * 0.5;
    paths.push(samplePolyline([[x1, y1], [midX, y1], [midX, y2], [x2, y2]], false, step));
    arrowHead(midX, y2, x2, y2);
  } else if (shape === 'rect') {
    paths.push(samplePolyline([[left, top], [left + w, top], [left + w, top + h], [left, top + h]], true, step));
  } else if (shape === 'roundRect') {
    const r = Math.min(cornerRadius, w * 0.45, h * 0.45);
    const verts = [];
    const arc = (acx, acy, a0, a1) => {
      for (let i = 0; i <= 8; i++) {
        const a = a0 + (a1 - a0) * (i / 8);
        verts.push([acx + Math.cos(a) * r, acy + Math.sin(a) * r]);
      }
    };
    arc(left + w - r, top + r, -Math.PI / 2, 0);
    arc(left + w - r, top + h - r, 0, Math.PI / 2);
    arc(left + r, top + h - r, Math.PI / 2, Math.PI);
    arc(left + r, top + r, Math.PI, Math.PI * 1.5);
    paths.push(samplePolyline(verts, true, step));
  } else if (shape === 'circle') {
    const rx = Math.max(1, w / 2);
    const ry = Math.max(1, h / 2);
    const approx = Math.PI * (rx + ry);
    const n = Math.max(36, Math.ceil(approx / step));
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry, p: 0.5 });
    }
    paths.push(pts);
  } else if (shape === 'triangle') {
    paths.push(samplePolyline([[cx, top], [left + w, top + h], [left, top + h]], true, step));
  } else if (shape === 'rightTriangle') {
    paths.push(samplePolyline([[left, top], [left + w, top + h], [left, top + h]], true, step));
  } else if (shape === 'diamond') {
    paths.push(samplePolyline([[cx, top], [left + w, cy], [cx, top + h], [left, cy]], true, step));
  } else if (shape === 'pentagon' || shape === 'hexagon') {
    const sides = shape === 'pentagon' ? 5 : 6;
    const verts = [];
    for (let i = 0; i < sides; i++) {
      const a = -Math.PI / 2 + (i * Math.PI * 2) / sides;
      verts.push([cx + Math.cos(a) * (w / 2), cy + Math.sin(a) * (h / 2)]);
    }
    paths.push(samplePolyline(verts, true, step));
  } else if (shape === 'parallelogram') {
    const skew = Math.min(w * 0.22, 48);
    paths.push(samplePolyline([[left + skew, top], [left + w, top], [left + w - skew, top + h], [left, top + h]], true, step));
  } else if (shape === 'trapezoid') {
    const inset = Math.min(w * 0.2, 54);
    paths.push(samplePolyline([[left + inset, top], [left + w - inset, top], [left + w, top + h], [left, top + h]], true, step));
  } else if (shape === 'star') {
    const verts = [];
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const rx = (i % 2 === 0 ? 1 : 0.44) * (w / 2);
      const ry = (i % 2 === 0 ? 1 : 0.44) * (h / 2);
      verts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
    }
    paths.push(samplePolyline(verts, true, step));
  } else if (shape === 'heart') {
    const topY = top + h * 0.28;
    const sampleBezier = (p0, p1, p2, p3, segs = 32) => {
      const out = [];
      for (let i = 0; i <= segs; i++) {
        const t = i / segs, mt = 1 - t;
        out.push({
          x: mt * mt * mt * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t * t * t * p3[0],
          y: mt * mt * mt * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t * t * t * p3[1],
          p: 0.5
        });
      }
      return out;
    };
    const leftArc = sampleBezier([cx, top + h * 0.94], [left - w * 0.08, top + h * 0.56], [left + w * 0.08, top - h * 0.06], [cx, topY]);
    const rightArc = sampleBezier([cx, topY], [left + w * 0.92, top - h * 0.06], [left + w * 1.08, top + h * 0.56], [cx, top + h * 0.94]);
    rightArc.shift();
    paths.push([...leftArc, ...rightArc]);
  } else if (shape === 'callout') {
    const bodyH = h * 0.78;
    const tailX = left + Math.min(w * 0.28, 48);
    paths.push(samplePolyline([
      [left, top], [left + w, top], [left + w, top + bodyH],
      [tailX + 20, top + bodyH], [tailX - 4, top + h], [tailX, top + bodyH],
      [left, top + bodyH]
    ], true, step));
  }

  const isClosed = !LINE_ONLY_SHAPES.has(shape);
  return paths.map((pts, idx) => ({
    id: `${id}_p${idx}_${Math.random().toString(36).slice(2, 6)}`,
    tool: 'pen',
    style: 'shape',
    closed: isClosed,
    lineType,
    color,
    size,
    opacity,
    points: rotatePts(pts, cx, cy, rotation)
  }));
}
