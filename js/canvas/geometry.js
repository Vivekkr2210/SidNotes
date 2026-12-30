// Geometry helpers for lasso selection, erasing, hit-testing, and transforms

export function distToSegment(px, py, x1, y1, x2, y2) {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const wx = px - x1;
  const wy = py - y1;
  const len2 = vx * vx + vy * vy;
  if (len2 < 1e-6) return Math.hypot(px - x1, py - y1);
  let t = (wx * vx + wy * vy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * vx), py - (y1 + t * vy));
}

export function pointInPolygon(x, y, poly) {
  if (!poly || poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersect = ((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

export function getStrokeBounds(stroke) {
  const pts = stroke.points;
  if (!pts || pts.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const pad = Math.max(4, (stroke.size || 4) * 0.65);
  return { x: minX - pad, y: minY - pad, w: (maxX - minX) + pad * 2, h: (maxY - minY) + pad * 2 };
}

export function getShapeBounds(sh) {
  const minX = Math.min(sh.x1, sh.x2);
  const minY = Math.min(sh.y1, sh.y2);
  const w = Math.abs(sh.x2 - sh.x1);
  const h = Math.abs(sh.y2 - sh.y1);
  const pad = Math.max(6, (sh.size || 3) * 0.8);
  return { x: minX - pad, y: minY - pad, w: w + pad * 2, h: h + pad * 2 };
}

export function unionBounds(rects) {
  const valid = rects.filter(Boolean);
  if (!valid.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of valid) {
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.x + r.w > maxX) maxX = r.x + r.w;
    if (r.y + r.h > maxY) maxY = r.y + r.h;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export function hitTestStroke(stroke, x, y, radius = 12) {
  const pts = stroke.points;
  if (!pts || !pts.length) return false;
  const hitR = radius + (stroke.size || 4) * 0.45;
  if (pts.length === 1) return Math.hypot(x - pts[0].x, y - pts[0].y) <= hitR;
  for (let i = 0; i < pts.length - 1; i++) {
    if (distToSegment(x, y, pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y) <= hitR) {
      return true;
    }
  }
  return false;
}

export function unrotatePoint(px, py, cx, cy, rotation = 0) {
  if (!rotation) return { x: px, y: py };
  const cos = Math.cos(-rotation);
  const sin = Math.sin(-rotation);
  const dx = px - cx;
  const dy = py - cy;
  return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
}

export function rotatePoint(px, py, cx, cy, rotation = 0) {
  if (!rotation) return { x: px, y: py };
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const dx = px - cx;
  const dy = py - cy;
  return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
}

/**
 * Axis-aligned bounding box of a shape AFTER applying its rotation.
 * Keeps alignment guides accurate to what is visually rendered on screen.
 */
export function getRotatedShapeAABB(sh) {
  const l = Math.min(sh.x1, sh.x2);
  const t = Math.min(sh.y1, sh.y2);
  const r = Math.max(sh.x1, sh.x2);
  const b = Math.max(sh.y1, sh.y2);
  const rot = sh.rotation || 0;
  if (!rot) return { left: l, top: t, right: r, bottom: b };
  const cx = (l + r) / 2;
  const cy = (t + b) / 2;
  const corners = [
    rotatePoint(l, t, cx, cy, rot),
    rotatePoint(r, t, cx, cy, rot),
    rotatePoint(r, b, cx, cy, rot),
    rotatePoint(l, b, cx, cy, rot)
  ];
  return {
    left: Math.min(...corners.map((c) => c.x)),
    right: Math.max(...corners.map((c) => c.x)),
    top: Math.min(...corners.map((c) => c.y)),
    bottom: Math.max(...corners.map((c) => c.y))
  };
}

export function hitTestShape(sh, x, y, radius = 12, allowInterior = false) {
  const { shape, x1, y1, x2, y2, rotation = 0 } = sh;
  const hitR = radius + (sh.size || 3) * 0.6;
  const left = Math.min(x1, x2);
  const top = Math.min(y1, y2);
  const w = Math.abs(x2 - x1);
  const h = Math.abs(y2 - y1);
  const cx = left + w / 2;
  const cy = top + h / 2;

  const pt = unrotatePoint(x, y, cx, cy, rotation);
  const px = pt.x, py = pt.y;

  if (shape === 'line' || shape === 'arrow' || shape === 'darrow' || shape === 'curvedArrow' || shape === 'elbow') {
    if (shape === 'elbow') {
      const midX = x1 + (x2 - x1) * 0.5;
      return (
        distToSegment(px, py, x1, y1, midX, y1) <= hitR ||
        distToSegment(px, py, midX, y1, midX, y2) <= hitR ||
        distToSegment(px, py, midX, y2, x2, y2) <= hitR
      );
    }
    if (shape === 'curvedArrow') {
      const cpx = x1 + (x2 - x1) * 0.15;
      const cpy = y2 + (y1 - y2) * 0.85;
      const steps = 14;
      let prevX = x1, prevY = y1;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const mt = 1 - t;
        const qx = mt * mt * x1 + 2 * mt * t * cpx + t * t * x2;
        const qy = mt * mt * y1 + 2 * mt * t * cpy + t * t * y2;
        if (distToSegment(px, py, prevX, prevY, qx, qy) <= hitR) return true;
        prevX = qx; prevY = qy;
      }
      return false;
    }
    return distToSegment(px, py, x1, y1, x2, y2) <= hitR;
  }
  if (allowInterior) {
    if (px >= left - hitR && px <= left + w + hitR && py >= top - hitR && py <= top + h + hitR) return true;
  }
  if (shape === 'circle') {
    const rx = Math.max(1, w / 2);
    const ry = Math.max(1, h / 2);
    const d = Math.hypot((px - cx) / rx, (py - cy) / ry);
    return Math.abs(d - 1) <= hitR / Math.max(16, Math.min(rx, ry));
  }
  const edges = [
    [left, top, left + w, top],
    [left + w, top, left + w, top + h],
    [left + w, top + h, left, top + h],
    [left, top + h, left, top]
  ];
  return edges.some(([ax, ay, bx, by]) => distToSegment(px, py, ax, ay, bx, by) <= hitR);
}

/**
 * Area eraser splits a stroke around (ex, ey, radius), returning 0, 1, or more surviving sub-strokes.
 * For closed shape loops, seamlessly stitches the tail back onto the head when the seam (index 0)
 * was NOT touched — so erasing anywhere on a shape never breaks or deletes its first pixel!
 */
export function splitStrokeByEraser(stroke, ex, ey, radius) {
  const pts = stroke.points;
  if (!pts || pts.length === 0) return [];
  const er = radius + (stroke.size || 4) * 0.35;
  let hitAny = false;
  let hitStart = false;
  let hitEnd = false;
  const groups = [];
  let current = [];

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const inside = Math.hypot(p.x - ex, p.y - ey) <= er;
    if (inside) {
      hitAny = true;
      if (i === 0) hitStart = true;
      if (i === pts.length - 1) hitEnd = true;
      if (current.length >= 2) groups.push(current);
      current = [];
    } else {
      current.push(p);
    }
  }
  if (current.length >= 2) groups.push(current);

  if (!hitAny) return [stroke];
  if (groups.length === 0) return [];

  // Seamlessly join tail + head across P0 for closed shapes when P0 itself wasn't erased
  if (stroke.closed && !hitStart && !hitEnd && groups.length >= 2) {
    const tail = groups.pop();
    const head = groups[0];
    const joinDist = Math.hypot(tail[tail.length - 1].x - head[0].x, tail[tail.length - 1].y - head[0].y);
    groups[0] = joinDist < 1.5 ? [...tail, ...head.slice(1)] : [...tail, ...head];
  }

  return groups.map((g, idx) => ({
    ...stroke,
    closed: false,
    id: idx === 0 ? stroke.id : `${stroke.id}_s${idx}_${Math.random().toString(36).slice(2, 5)}`,
    points: g
  }));
}

export function strokeInPolygon(stroke, poly) {
  const pts = stroke.points;
  if (!pts || !pts.length) return false;
  let insideCount = 0;
  for (const p of pts) {
    if (pointInPolygon(p.x, p.y, poly)) insideCount++;
  }
  return insideCount >= Math.max(1, pts.length * 0.35);
}

export function shapeInPolygon(sh, poly) {
  const b = getShapeBounds(sh);
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  if (pointInPolygon(cx, cy, poly)) return true;
  if (pointInPolygon(sh.x1, sh.y1, poly) || pointInPolygon(sh.x2, sh.y2, poly)) return true;
  return false;
}

export function itemInPolygon(item, poly) {
  if (!poly || poly.length < 3) return false;
  const x1 = item.x;
  const y1 = item.y;
  const x2 = item.x + (item.w || 0);
  const y2 = item.y + (item.h || 0);
  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;

  // Check center, all 4 corners, and all 4 edge midpoints (generous Samsung Notes selection!)
  const samples = [
    [cx, cy],
    [x1, y1], [x2, y1], [x2, y2], [x1, y2],
    [cx, y1], [cx, y2], [x1, cy], [x2, cy]
  ];
  if (samples.some(([px, py]) => pointInPolygon(px, py, poly))) return true;

  // Also select if any lasso stroke vertex crossed inside the item's rectangle (e.g. circling a corner/cell)
  return poly.some((p) => p.x >= x1 && p.x <= x2 && p.y >= y1 && p.y <= y2);
}

