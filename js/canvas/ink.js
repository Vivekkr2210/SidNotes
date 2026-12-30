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
 * Lightweight 2D One-Euro Filter (Casiez et al.) for velocity-adaptive stylus stabilization.
 * - Low speed  => strong jitter/tremor removal (smooth curves, steady horizontal/vertical strokes)
 * - High speed => high cutoff (zero rubber-band lag, sharp corners preserved!)
 */
export class StrokeStabilizer {
  constructor(stabilization = 15) {
    this.setLevel(stabilization);
    this.reset();
  }

  setLevel(stabilization = 15) {
    const amt = Math.max(0, Math.min(100, stabilization ?? 15)) / 100;
    this.amt = amt;
    // Tuned for REAL small handwriting (zero rubber-band lag, zero rounded letter corners!):
    // - 0%   => completely raw 1:1 sensor input
    // - 15%  => ultra-crisp, removes only micro-jitter (default)
    // - 50%  => balanced neat notes
    // - 100% => deliberate slow calligraphy curves
    this.minCutoff = 9.0 - amt * 7.6;    // 9.0 Hz (instant) -> 1.4 Hz (deliberate)
    this.beta = 0.22 - amt * 0.17;       // fast response on every sharp letter corner!
    this.dCutoff = 1.5;
  }

  reset() {
    this.xPrev = null;
    this.yPrev = null;
    this.dxPrev = 0;
    this.dyPrev = 0;
    this.pPrev = null;
    this.tPrev = null;
  }

  alpha(cutoff, dt) {
    const tau = 1.0 / (2 * Math.PI * Math.max(0.05, cutoff));
    return 1.0 / (1.0 + tau / Math.max(0.001, dt));
  }

  filter(x, y, p, tMs) {
    if (this.amt <= 0.02 || this.xPrev === null) {
      this.xPrev = x;
      this.yPrev = y;
      this.pPrev = p;
      this.tPrev = tMs;
      return { x, y, p };
    }
    // Handle duplicate coalesced timestamps (Android/Chrome often stamp bursts identically!)
    const rawDtMs = tMs - this.tPrev;
    const dt = rawDtMs > 0.5 ? Math.max(0.002, Math.min(0.08, rawDtMs / 1000)) : 0.008;
    const dx = (x - this.xPrev) / dt;
    const dy = (y - this.yPrev) / dt;
    const aD = this.alpha(this.dCutoff, dt);
    const edx = this.dxPrev + aD * (dx - this.dxPrev);
    const edy = this.dyPrev + aD * (dy - this.dyPrev);
    const speed = Math.hypot(edx, edy);

    // Boost cutoff aggressively during quick strokes & sharp corners (scaled for real tablet units)
    const cutoff = this.minCutoff + this.beta * (speed * 0.35);
    const a = this.alpha(cutoff, dt);

    const sx = this.xPrev + a * (x - this.xPrev);
    const sy = this.yPrev + a * (y - this.yPrev);
    // Gentle pressure stabilization to avoid width bumps while preserving nib feel
    const sp = this.pPrev === null ? p : this.pPrev * 0.28 + p * 0.72;

    this.xPrev = sx;
    this.yPrev = sy;
    this.dxPrev = edx;
    this.dyPrev = edy;
    this.pPrev = sp;
    this.tPrev = Math.max(this.tPrev + 1, tMs);
    return { x: sx, y: sy, p: sp };
  }
}

/**
 * Ultra-faithful micro-jitter cleanup that NEVER rounds corners or shrinks small letters!
 * Only smooths tiny tremor along straight/gentle segments (angle change < 26°).
 * All curves, loops, serifs, and sharp vertices (A, M, v, k, r, e, i, t) stay 100% crisp.
 */
export function simplifyAndSmooth(points, stabilization = 15) {
  if (!points || points.length <= 2) return points || [];
  const amt = Math.max(0, Math.min(100, stabilization ?? 15)) / 100;

  // Step 1: Remove ONLY exact duplicate / sub-0.4px sensor noise (never delete real letter shape!)
  const deduped = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const prev = deduped[deduped.length - 1];
    const curr = points[i];
    if (Math.hypot(curr.x - prev.x, curr.y - prev.y) >= 0.4) {
      deduped.push(curr);
    }
  }
  deduped.push(points[points.length - 1]);

  // Step 1b: Anti-hook lift-off cleanup — trim tiny accidental <= 5px backward flicks on stylus lift
  if (deduped.length >= 4) {
    const a = deduped[deduped.length - 3];
    const b = deduped[deduped.length - 2];
    const c = deduped[deduped.length - 1];
    const v1x = b.x - a.x, v1y = b.y - a.y;
    const v2x = c.x - b.x, v2y = c.y - b.y;
    const l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
    if (l1 > 3 && l2 > 0 && l2 <= 5.5) {
      const cosAng = (v1x * v2x + v1y * v2y) / (l1 * l2);
      if (cosAng < -0.35) deduped.pop();
    }
  }

  // At 0..25% keep 100% exact raw faithful shape (zero post-smoothing rounding!)
  if (amt <= 0.25 || deduped.length < 4) return deduped;

  // Step 2: ONE gentle micro-jitter pass ONLY on nearly straight segments (cosAng >= 0.90)
  // Sharp bends, small loops & letter corners stay 100% untouched (w = 0)!
  const passes = amt >= 0.78 ? 2 : 1;
  const baseW = 0.06 + (amt - 0.25) * 0.16; // max ~0.18 at 100%
  let result = deduped;
  for (let pass = 0; pass < passes; pass++) {
    const next = [result[0]];
    for (let i = 1; i < result.length - 1; i++) {
      const a = result[i - 1];
      const b = result[i];
      const c = result[i + 1];
      const v1x = b.x - a.x, v1y = b.y - a.y;
      const v2x = c.x - b.x, v2y = c.y - b.y;
      const l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
      const cosAng = l1 > 0.01 && l2 > 0.01 ? (v1x * v2x + v1y * v2y) / (l1 * l2) : 1;

      // Strict corner lock: anything curving tighter than ~26° stays completely untouched!
      if (cosAng < 0.88) {
        next.push(b);
      } else {
        const w = baseW * Math.min(1, (cosAng - 0.88) / 0.12);
        next.push({
          ...b,
          x: b.x * (1 - 2 * w) + (a.x + c.x) * w,
          y: b.y * (1 - 2 * w) + (a.y + c.y) * w,
          p: (a.p ?? 0.5) * 0.12 + (b.p ?? 0.5) * 0.76 + (c.p ?? 0.5) * 0.12
        });
      }
    }
    next.push(result[result.length - 1]);
    result = next;
  }
  return result;
}

/**
 * Organic Hermite S-curve pressure response (eliminates abrupt jumps on light touch
 * and ballooning on heavy press, matching real fountain/brush nib physics).
 */
function smoothEase(t) {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

function pressureRadius(baseSize, p, style) {
  const cp = Math.max(0.05, Math.min(1, p ?? 0.5));
  const eased = smoothEase(cp);
  if (style === 'ballpoint') {
    // True Pilot G2 / Jetstream feel: razor-consistent width with subtle warmth (0.91x..1.09x)
    return baseSize * (0.455 + 0.09 * eased);
  }
  if (style === 'brush') {
    return baseSize * (0.16 + 0.98 * (0.35 * cp + 0.65 * eased));
  }
  if (style === 'fountain') {
    // Crisp expressive fountain nib: refined contrast without blobby swells
    return baseSize * (0.28 + 0.56 * (0.42 * cp + 0.58 * eased));
  }
  return baseSize * (0.32 + 0.48 * eased);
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
      drawSmoothTaperedStroke(ctx, pts, size, 'ballpoint', strokeStyle, 0.92);
      // Soft secondary graphite edge pass
      ctx.globalAlpha = (opacity ?? 0.85) * 0.28;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.8, size * 0.72);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      drawSmoothCenterline(ctx, pts, false);
    }
    ctx.restore();
    return;
  }

  // Pen tools
  ctx.globalAlpha = opacity;
  if (style === 'shape') {
    // Crisp uniform geometric outline matching drawShape() pixel-for-pixel (exact corners, zero thinning!)
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1, size);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (dash.length) ctx.setLineDash(dash);
    ctx.beginPath();
    if (pts.length === 1) {
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[0].x + 0.01, pts[0].y);
    } else {
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    }
    ctx.stroke();
  } else if (dash.length) {
    ctx.strokeStyle = color;
    ctx.lineWidth = size;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash(dash);
    drawSmoothCenterline(ctx, pts, false);
  } else if (style === 'calligraphy') {
    drawCalligraphyStroke(ctx, pts, size, color);
  } else if (style === 'ballpoint') {
    drawSmoothTaperedStroke(ctx, pts, size, 'ballpoint', color, 1);
  } else if (style === 'fountain') {
    drawSmoothTaperedStroke(ctx, pts, size, 'fountain', color, 1);
  } else {
    // Brush: expressive ribbon with solid inner core so tight reversals never pinch or gap!
    drawSmoothTaperedStroke(ctx, pts, size, 'brush', color, 0.78);
    drawVariableWidthStroke(ctx, pts, size, style, color);
  }

  ctx.restore();
}

function drawSmoothCenterline(ctx, pts, addCaps) {
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x - 0.1, pts[0].y);
    ctx.lineTo(pts[0].x + 0.1, pts[0].y);
    ctx.stroke();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  if (pts.length === 2) {
    ctx.lineTo(pts[1].x, pts[1].y);
  } else {
    for (let i = 1; i < pts.length - 1; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const c = pts[i + 1];
      const v1x = b.x - a.x, v1y = b.y - a.y;
      const v2x = c.x - b.x, v2y = c.y - b.y;
      const l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
      const cosAng = l1 > 0.1 && l2 > 0.1 ? (v1x * v2x + v1y * v2y) / (l1 * l2) : 1;
      // Preserve crisp letter peaks/corners (A, M, V, k, r, e) instead of pulling curve inside!
      if (cosAng < 0.72) {
        ctx.lineTo(b.x, b.y);
      } else {
        const mx = (b.x + c.x) * 0.5;
        const my = (b.y + c.y) * 0.5;
        ctx.quadraticCurveTo(b.x, b.y, mx, my);
      }
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x, last.y);
  }
  ctx.stroke();
  if (addCaps) {
    // reserved for highlighter dot styling
  }
}

/**
 * High-craft corner-preserving variable-width stroke renderer (Samsung Notes / Goodnotes style):
 * Renders smooth round-capped quadratic segments with filtered velocity & true hardware pressure.
 * ZERO bowtie self-intersections, ZERO corner pinholes, ZERO jittery width pulsing on tight letters!
 */
function drawSmoothTaperedStroke(ctx, pts, baseSize, style, strokeStyle, scale = 1) {
  const nRaw = pts.length;
  if (nRaw === 1) {
    // Crisp punctuation / i-dot floor so light taps always read clearly
    const r = Math.max(0.85, baseSize * 0.44 * scale, pressureRadius(baseSize, pts[0].p ?? 0.5, style) * scale);
    ctx.fillStyle = strokeStyle;
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, r, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  // Smooth Catmull-Rom subdivision for sparse curved spans (glossy even at 300% zoom!)
  // Sharp corners (cosAng < 0.72) pass through unrounded.
  const drawPts = [];
  for (let i = 0; i < nRaw; i++) {
    const p1 = pts[i];
    drawPts.push(p1);
    if (i >= nRaw - 1) break;
    const p2 = pts[i + 1];
    const segLen = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    if (segLen <= 4.0) continue;
    const p0 = pts[Math.max(0, i - 1)];
    const p3 = pts[Math.min(nRaw - 1, i + 2)];
    const v1x = p2.x - p1.x, v1y = p2.y - p1.y;
    const v0x = p1.x - p0.x, v0y = p1.y - p0.y;
    const l0 = Math.hypot(v0x, v0y);
    const cosStart = l0 > 0.2 ? (v0x * v1x + v0y * v1y) / (l0 * segLen) : 1;
    if (cosStart < 0.72) continue;

    const steps = Math.min(8, Math.ceil(segLen / 3.2));
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      const x = 0.5 * ((2 * p1.x) + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
      const y = 0.5 * ((2 * p1.y) + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3);
      const p = (p1.p ?? 0.5) + ((p2.p ?? 0.5) - (p1.p ?? 0.5)) * t;
      const ts = (p1.t && p2.t) ? p1.t + (p2.t - p1.t) * t : undefined;
      const tx = (p1.tx || 0) + ((p2.tx || 0) - (p1.tx || 0)) * t;
      const ty = (p1.ty || 0) + ((p2.ty || 0) - (p1.ty || 0)) * t;
      drawPts.push({ x, y, p, t: ts, tx, ty });
    }
  }
  const n = drawPts.length;
  const activePts = drawPts;

  // Compute total arc length for clean sampling-rate-independent entry/exit tapers
  const arc = new Float32Array(n);
  for (let i = 1; i < n; i++) {
    arc[i] = arc[i - 1] + Math.hypot(activePts[i].x - activePts[i - 1].x, activePts[i].y - activePts[i - 1].y);
  }
  const totalLen = arc[n - 1];

  let hasRealPressure = false;
  if (n > 2) {
    const p0 = activePts[0].p ?? 0.5;
    for (let i = 1; i < n; i++) {
      if (Math.abs((activePts[i].p ?? 0.5) - p0) > 0.035) {
        hasRealPressure = true;
        break;
      }
    }
  }

  const entryLen = style === 'ballpoint' ? 0 : Math.min(totalLen * 0.16, Math.max(4, baseSize * 0.95));
  const exitLen = style === 'ballpoint' ? 0 : Math.min(totalLen * 0.24, Math.max(7, baseSize * 1.8));
  const radii = new Float32Array(n);
  let simVel = 0.45;
  let simP = 0.52;
  let smoothR = null;

  for (let i = 0; i < n; i++) {
    const cur = activePts[i];
    if (i > 0) {
      const prev = activePts[i - 1];
      const segD = Math.hypot(cur.x - prev.x, cur.y - prev.y);
      const dt = Math.max(6, (cur.t && prev.t && cur.t > prev.t) ? cur.t - prev.t : 12);
      const instVel = Math.min(3.5, segD / dt);
      // Smooth velocity low-pass prevents coalesced-burst pulsing mid-letter!
      simVel = simVel * 0.68 + instVel * 0.32;
    }

    let effP = cur.p ?? 0.5;
    if (!hasRealPressure) {
      const range = style === 'ballpoint' ? 0.08 : style === 'fountain' ? 0.22 : 0.32;
      const targetP = Math.max(0.28, Math.min(0.84, (0.62 + range * 0.25) - simVel * range * 0.7));
      simP = simP * 0.78 + targetP * 0.22;
      effP = simP;
    } else if (style !== 'ballpoint') {
      const velMod = Math.max(-0.07, Math.min(0.07, 0.04 - simVel * 0.055));
      effP = Math.max(0.08, Math.min(1, effP + velMod));
    }

    // Stylus tilt shading (S Pen / Apple Pencil): widens side-of-nib feel naturally!
    let tiltBoost = 1;
    if (cur.tx || cur.ty) {
      const tiltDeg = Math.hypot(cur.tx || 0, cur.ty || 0);
      if (tiltDeg > 26) {
        const tiltAmt = Math.min(1, (tiltDeg - 26) / 42);
        tiltBoost = style === 'brush' ? 1 + tiltAmt * 0.32 : style === 'fountain' ? 1 + tiltAmt * 0.2 : 1 + tiltAmt * 0.85;
      }
    }

    let taper = 1;
    if (totalLen > 14 && entryLen > 0 && arc[i] < entryLen) {
      // Fountain wet-ink contact starts stronger (0.84x) for authoritative cursive!
      taper *= 0.84 + 0.16 * smoothEase(arc[i] / entryLen);
    }
    if (totalLen > 14 && exitLen > 0 && totalLen - arc[i] < exitLen) {
      taper *= 0.42 + 0.58 * smoothEase((totalLen - arc[i]) / exitLen);
    }

    const rawR = Math.max(0.45, pressureRadius(baseSize, effP, style) * taper * tiltBoost * scale);
    smoothR = smoothR === null ? rawR : smoothR * 0.32 + rawR * 0.68;
    radii[i] = smoothR;
  }

  ctx.strokeStyle = strokeStyle;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Fast path: uniform ballpoint stroke renders as a single crisp anti-aliased path
  if (style === 'ballpoint' && !hasRealPressure) {
    ctx.lineWidth = Math.max(1.0, baseSize * scale);
    drawSmoothCenterline(ctx, activePts, false);
    return;
  }

  // Subdivided smooth variable-width segments (glossy curves, crisp corners, zero bowties!)
  for (let i = 1; i < n; i++) {
    const a = activePts[i - 1];
    const b = activePts[i];
    const r = (radii[i - 1] + radii[i]) * 0.5;
    ctx.lineWidth = Math.max(0.9, r * 2);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
}

/**
 * Draws a filled variable-width ribbon outline polygon around the stroke centerline
 * with smoothed anti-twist normals, arc-length tapers, and natural velocity ink flow.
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

  const n = pts.length;
  const arc = new Float32Array(n);
  for (let i = 1; i < n; i++) {
    arc[i] = arc[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  const totalLen = arc[n - 1];

  // Detect if hardware pressure actually varies; otherwise blend smooth velocity nib feel
  let hasRealPressure = false;
  if (n > 3) {
    const p0 = pts[0].p ?? 0.5;
    for (let i = 1; i < n; i++) {
      if (Math.abs((pts[i].p ?? 0.5) - p0) > 0.04) {
        hasRealPressure = true;
        break;
      }
    }
  }

  const leftPts = [];
  const rightPts = [];
  let lastNx = 0;
  let lastNy = -1;
  let simP = 0.52;
  let smoothedR = null;

  const entryLen = style === 'ballpoint' ? 0 : Math.min(totalLen * 0.22, Math.max(6, baseSize * 1.4));
  const exitLen = style === 'ballpoint' ? 0 : Math.min(totalLen * 0.26, Math.max(8, baseSize * 2.1));

  for (let i = 0; i < n; i++) {
    // Crisp exact tangent using immediate neighbors (no neighbor lag rounding small letters!)
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[Math.min(n - 1, i + 1)];
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const len = Math.hypot(dx, dy);
    let nx = lastNx;
    let ny = lastNy;
    if (len > 0.001) {
      nx = -dy / len;
      ny = dx / len;
      lastNx = nx;
      lastNy = ny;
    }

    // Velocity calculation (px/ms)
    let vel = 0.4;
    if (i > 0) {
      const prev = pts[i - 1];
      const segD = Math.hypot(pts[i].x - prev.x, pts[i].y - prev.y);
      const dt = Math.max(4, (pts[i].t && prev.t) ? pts[i].t - prev.t : 14);
      vel = segD / dt;
    }

    let effP = pts[i].p ?? 0.5;
    if (!hasRealPressure) {
      const range = style === 'ballpoint' ? 0.14 : 0.28;
      const targetP = Math.max(0.25, Math.min(0.82, (0.64 + range * 0.3) - vel * range));
      simP = simP * 0.76 + targetP * 0.24;
      effP = simP;
    } else if (style !== 'ballpoint') {
      // Subtle ink-flow momentum even with active pressure pens
      const velMod = Math.max(-0.08, Math.min(0.08, 0.05 - vel * 0.07));
      effP = Math.max(0.06, Math.min(1, effP + velMod));
    }

    // Consistent arc-length entry & exit tapers (independent of sampling rate!)
    let taper = 1;
    if (totalLen > 12 && entryLen > 0 && arc[i] < entryLen) {
      taper *= 0.62 + 0.38 * smoothEase(arc[i] / entryLen);
    }
    if (totalLen > 12 && exitLen > 0 && totalLen - arc[i] < exitLen) {
      taper *= 0.36 + 0.64 * smoothEase((totalLen - arc[i]) / exitLen);
    }

    const rawR = Math.max(0.5, pressureRadius(baseSize, effP, style) * taper * taperScale);
    smoothedR = smoothedR === null ? rawR : smoothedR * 0.25 + rawR * 0.75;
    const r = smoothedR;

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
  ctx.arc(endMidX, endMidY, endR, endAngle, endAngle - Math.PI, true);

  for (let i = rightPts.length - 2; i >= 1; i--) {
    const mx = (rightPts[i].x + rightPts[i - 1].x) * 0.5;
    const my = (rightPts[i].y + rightPts[i - 1].y) * 0.5;
    ctx.quadraticCurveTo(rightPts[i].x, rightPts[i].y, mx, my);
  }
  const rFirst = rightPts[0];
  ctx.lineTo(rFirst.x, rFirst.y);

  // Rounded start cap (CCW sweeps outward behind the first point!)
  const lFirst = leftPts[0];
  const startMidX = (lFirst.x + rFirst.x) * 0.5;
  const startMidY = (lFirst.y + rFirst.y) * 0.5;
  const startR = Math.hypot(lFirst.x - rFirst.x, lFirst.y - rFirst.y) * 0.5;
  const startAngle = Math.atan2(rFirst.y - startMidY, rFirst.x - startMidX);
  ctx.arc(startMidX, startMidY, startR, startAngle, startAngle - Math.PI, true);

  ctx.closePath();
  ctx.fill();
}

/**
 * Seamless continuous fixed-angle oblique chisel calligraphy nib (38 deg) — zero sawtooth!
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
    ctx.lineWidth = Math.max(1.8, size * 0.25);
    ctx.lineCap = 'round';
    ctx.strokeStyle = color;
    ctx.stroke();
    return;
  }

  const left = [];
  const right = [];
  for (let i = 0; i < pts.length; i++) {
    const pScale = 0.74 + 0.52 * smoothEase(pts[i].p ?? 0.5);
    const dx = ox * pScale;
    const dy = oy * pScale;
    left.push({ x: pts[i].x - dx, y: pts[i].y - dy });
    right.push({ x: pts[i].x + dx, y: pts[i].y + dy });
  }

  ctx.beginPath();
  ctx.moveTo(left[0].x, left[0].y);
  for (let i = 1; i < left.length - 1; i++) {
    const mx = (left[i].x + left[i + 1].x) * 0.5;
    const my = (left[i].y + left[i + 1].y) * 0.5;
    ctx.quadraticCurveTo(left[i].x, left[i].y, mx, my);
  }
  ctx.lineTo(left[left.length - 1].x, left[left.length - 1].y);
  ctx.lineTo(right[right.length - 1].x, right[right.length - 1].y);
  for (let i = right.length - 2; i >= 1; i--) {
    const mx = (right[i].x + right[i - 1].x) * 0.5;
    const my = (right[i].y + right[i - 1].y) * 0.5;
    ctx.quadraticCurveTo(right[i].x, right[i].y, mx, my);
  }
  ctx.lineTo(right[0].x, right[0].y);
  ctx.closePath();
  ctx.fill();
  // Subtle crisp core prevents hairline gaps on fast strokes perpendicular to the nib angle
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1.0, size * 0.28);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  drawSmoothCenterline(ctx, pts, false);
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

