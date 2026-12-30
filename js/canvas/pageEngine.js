// Rock-solid per-page Canvas Controller for continuous vertical scrolling (Samsung Notes style)
// Zero unwanted page drift, native vertical scroll, stylus pressure ink, lasso, shapes, and fading Laser Pen.
import { store } from '../state.js';
import { uid, clamp, deepClone, el, showToast } from '../utils.js';
import { drawStroke, simplifyAndSmooth, StrokeStabilizer } from './ink.js';
import { drawShape, recognizeFreehandShape, shapeToOutlineStrokes, resolveShapeFill, LINE_ONLY_SHAPES } from './shapes.js';
import {
  getStrokeBounds,
  getShapeBounds,
  getRotatedShapeAABB,
  unionBounds,
  hitTestStroke,
  hitTestShape,
  unrotatePoint,
  rotatePoint,
  splitStrokeByEraser,
  strokeInPolygon,
  shapeInPolygon,
  itemInPolygon
} from './geometry.js';
import { renderBackgroundLayer, renderInkLayer, sizeCanvasDpr, drawTapeStrip } from './renderer.js';
import { distToSegment } from './geometry.js';
import { MediaLayer } from '../ui/mediaLayer.js';
import { icon } from '../icons.js';

export class PageCanvasController {
  constructor(page, pageIndex, opts) {
    this.page = page;
    this.pageIndex = pageIndex;
    this.totalPages = opts.totalPages || 1;
    this.zoom = opts.zoom || 1;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.onBeforeMutate = opts.onBeforeMutate || (() => {});
    this.onStrokeAdded = opts.onStrokeAdded || null;
    this.onChange = opts.onChange || (() => {});
    this.onSelectionChange = opts.onSelectionChange || (() => {});
    this.onShapeSelectionChange = opts.onShapeSelectionChange || (() => {});
    this.onFocus = opts.onFocus || (() => {});
    this.onDuplicatePage = opts.onDuplicatePage || (() => {});
    this.onDeletePage = opts.onDeletePage || (() => {});
    this.onEditShapeLabel = opts.onEditShapeLabel || (() => {});
    this.onColorPicked = opts.onColorPicked || (() => {});
    this.onOpenLink = opts.onOpenLink || (() => {});
    this.getRecordingInfo = opts.getRecordingInfo || (() => null);
    this.getRuler = opts.getRuler || (() => null);
    this.readMode = Boolean(opts.readMode);
    this._readTapeTap = null;
    this._lastShapeTap = { id: null, time: 0 };

    this.drawSession = null;
    this.snapTimer = null;
    this.selection = null;
    this.lassoAction = null;

    // Interactive selected shape (8 resize handles + rotate handle + drag move)
    this.selectedShapeId = null;
    this.shapeAction = null;
    // Active smart alignment guide lines [{ axis: 'v' | 'h', pos, from, to, isCenter }]
    this.snapGuides = [];

    // Cached contexts & RAF batching for zero-lag 120Hz stylus writing
    this.liveCtx = null;
    this.liveDpr = 0;
    this.liveRaf = null;
    this.liveDirty = false;
    this.inkCtx = null;
    this.inkDpr = 0;

    // Laser pointer trail state (never saved, never touches undo!)
    this.laserTrails = []; // [{ pts: [{x,y,t}], color, size, mode }]
    this.laserActive = null;
    this.laserRaf = null;
    this.laserDot = null; // { x, y, color, size }

    this.buildDom();
    this.initMediaLayer();
    this.bindEvents();
  }

  get renderDpr() {
    const maxDim = Math.max(this.page.width, this.page.height);
    const base = Math.max(this.dpr, maxDim > 2200 ? 1 : 1.5);
    const cap = maxDim > 2200 ? 1.25 : 2.5;
    return clamp(base * Math.min(this.zoom, 1.8), 1, cap);
  }

  buildDom() {
    this.bgCanvas = el('canvas', { class: 'canvas-bg' });
    this.mediaLayerEl = el('div', { class: 'media-layer' });
    this.inkCanvas = el('canvas', { class: 'canvas-ink' });
    this.liveCanvas = el('canvas', { class: 'canvas-live' });
    this.overlayCanvas = el('canvas', { class: 'canvas-overlay' });
    this.laserCanvas = el('canvas', { class: 'canvas-laser' });

    // Crucial order: Background -> Media/Tables -> Ink (shapes/highlighter/pen) -> Live -> Overlay -> Laser
    // so you can write & highlight directly ON TOP of tables, images, stickers & text boxes!
    this.sheetEl = el('div', {
      class: `page-sheet ${this.page.infinite ? 'infinite' : ''}`,
      style: {
        width: `${this.page.width}px`,
        height: `${this.page.height}px`
      }
    }, [
      this.bgCanvas,
      this.mediaLayerEl,
      this.inkCanvas,
      this.liveCanvas,
      this.overlayCanvas,
      this.laserCanvas
    ]);

    this.boxEl = el('div', { class: 'page-slot-box' }, this.sheetEl);
    this.slotEl = el('div', { class: 'page-slot', 'data-page-id': this.page.id }, [
      this.boxEl
    ]);

    this.applyZoom(this.zoom);
  }

  initMediaLayer() {
    this.mediaLayer = new MediaLayer(this.mediaLayerEl, {
      getPage: () => this.page,
      getZoom: () => this.zoom,
      onBeforeMutate: () => {
        this.onFocus(this);
        this.onBeforeMutate(this);
      },
      onChange: () => this.onChange(this),
      onOpenLink: (item) => this.onOpenLink(item)
    });
    this.mediaLayer.render();
    this.syncTouchAction();
  }

  updateMeta(pageIndex, totalPages) {
    this.pageIndex = pageIndex;
    this.totalPages = totalPages;
  }

  applyZoom(zoom) {
    this.zoom = clamp(zoom, 0.3, 3.0);
    // Physical box scales with zoom so native vertical/horizontal scrollbar clamps strictly around page!
    this.boxEl.style.width = `${Math.round(this.page.width * this.zoom)}px`;
    this.boxEl.style.height = `${Math.round(this.page.height * this.zoom)}px`;
    this.sheetEl.style.transform = `scale(${this.zoom})`;
    if (this.selection) this.emitSelection();
  }

  syncTouchAction() {
    // CRITICAL FOR TABLETS (Android Chrome / WebView / Samsung Internet / iPad Safari):
    // Keep touch-action: none ALWAYS on the drawing sheet!
    // If touch-action is pan-y/pan-x, browsers hijack S Pen / stylus drags after a few pixels,
    // fire pointercancel, and scroll the page instead of drawing.
    // Finger scrolling & 2-finger pinch-zoom are handled cleanly in JS by EditorView.
    this.sheetEl.style.touchAction = 'none';
    this.mediaLayerEl.classList.toggle('interactive', !this.readMode && store.tool.activeTool === 'text');
    this.mediaLayerEl.classList.toggle('read-only', this.readMode);
  }

  async renderAll() {
    this.sheetEl.classList.toggle('infinite', !!this.page.infinite);
    this.sheetEl.style.width = `${this.page.width}px`;
    this.sheetEl.style.height = `${this.page.height}px`;
    this.applyZoom(this.zoom);
    await renderBackgroundLayer(this.bgCanvas, this.page, this.renderDpr);
    this.redrawInk();
    this.redrawLive();
    this.redrawOverlay();
    this.mediaLayer.render();
  }

  async refreshBackground() {
    await renderBackgroundLayer(this.bgCanvas, this.page, this.renderDpr);
  }

  refreshSharp() {
    renderBackgroundLayer(this.bgCanvas, this.page, this.renderDpr);
    this.redrawInk();
  }

  redrawInk() {
    const dpr = this.renderDpr;
    this.inkCtx = sizeCanvasDpr(this.inkCanvas, this.page.width, this.page.height, dpr);
    this.inkDpr = dpr;
    renderInkLayer(this.inkCanvas, this.page, dpr);
  }

  /**
   * O(1) incremental append: draws ONLY the newly completed stroke right onto inkCanvas
   * instead of clearing & redrawing all hundreds of existing strokes (huge speedup!).
   */
  appendStrokeToInk(stroke) {
    const dpr = this.renderDpr;
    // If highlighters (multiply under pen), front-layer shapes, or study tapes exist, do full ordered render
    const hasFrontShapes = (this.page.shapes || []).some((sh) => sh.zOrder === 'front');
    const hasTapes = (this.page.tapes || []).length > 0;
    if (stroke.tool === 'highlighter' || hasFrontShapes || hasTapes || !this.inkCtx || this.inkDpr !== dpr) {
      this.redrawInk();
      return;
    }
    this.inkCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawStroke(this.inkCtx, stroke);
  }

  ensureLiveCtx() {
    const dpr = this.renderDpr;
    const targetW = Math.max(1, Math.round(this.page.width * dpr));
    const targetH = Math.max(1, Math.round(this.page.height * dpr));
    if (!this.liveCtx) {
      // Request desynchronized ultra-low-latency canvas queue on supported browsers (Android/Windows!)
      try {
        this.liveCtx = this.liveCanvas.getContext('2d', { desynchronized: true });
      } catch {
        this.liveCtx = null;
      }
      if (!this.liveCtx) this.liveCtx = this.liveCanvas.getContext('2d');
    }
    if (this.liveCanvas.width !== targetW || this.liveCanvas.height !== targetH || this.liveDpr !== dpr) {
      this.liveCanvas.width = targetW;
      this.liveCanvas.height = targetH;
      this.liveDpr = dpr;
    }
    this.liveCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return this.liveCtx;
  }

  scheduleLiveRedraw() {
    this.liveDirty = true;
    if (this.liveRaf) return;
    this.liveRaf = requestAnimationFrame(() => {
      this.liveRaf = null;
      if (!this.liveDirty) return;
      this.liveDirty = false;
      this.redrawLive();
    });
  }

  redrawLive() {
    const ctx = this.ensureLiveCtx();
    ctx.clearRect(0, 0, this.page.width, this.page.height);
    if (!this.drawSession) return;
    if (this.drawSession.mode === 'stroke' && this.drawSession.stroke) {
      // Zero-lag live nib catch-up + hardware predicted nib positions (liveCanvas only, never saved!)
      const st = this.drawSession.stroke;
      const raw = this.drawSession.rawLastPt;
      const pred = this.drawSession.predictedPts;
      const pts = st.points;
      const extras = [];
      if (raw && pts.length > 0 && Math.hypot(raw.x - pts[pts.length - 1].x, raw.y - pts[pts.length - 1].y) > 0.8) {
        extras.push(raw);
      }
      if (pred?.length) extras.push(...pred);
      drawStroke(ctx, extras.length ? { ...st, points: [...pts, ...extras] } : st);
    } else if (this.drawSession.mode === 'shape' && this.drawSession.shape) {
      drawShape(ctx, this.drawSession.shape);
    } else if (this.drawSession.mode === 'tape' && this.drawSession.tape) {
      drawTapeStrip(ctx, this.drawSession.tape, false);
    } else if (this.drawSession.mode === 'lasso' && this.drawSession.poly?.length > 1) {
      ctx.save();
      ctx.strokeStyle = '#3B6EF5';
      ctx.fillStyle = 'rgba(59, 110, 245, 0.10)';
      ctx.lineWidth = 2 / this.zoom;
      ctx.setLineDash([6 / this.zoom, 5 / this.zoom]);
      ctx.beginPath();
      this.drawSession.poly.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  redrawOverlay(eraserPt = null) {
    const ctx = sizeCanvasDpr(this.overlayCanvas, this.page.width, this.page.height, this.renderDpr);
    ctx.clearRect(0, 0, this.page.width, this.page.height);

    if (this.selection && this.selection.bounds) {
      const b = this.selection.bounds;
      const pad = 6;
      ctx.save();
      ctx.strokeStyle = '#3B6EF5';
      ctx.fillStyle = 'rgba(59, 110, 245, 0.05)';
      ctx.lineWidth = 1.75 / this.zoom;
      ctx.setLineDash([6 / this.zoom, 4 / this.zoom]);
      ctx.fillRect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2);
      ctx.strokeRect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2);
      ctx.setLineDash([]);

      const hx = b.x + b.w + pad;
      const hy = b.y + b.h + pad;
      const hr = 8 / this.zoom;
      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = '#3B6EF5';
      ctx.lineWidth = 2.4 / this.zoom;
      ctx.beginPath();
      ctx.arc(hx, hy, hr, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    if (eraserPt) {
      const r = Math.max(8, store.tool.eraser.size * 0.6);
      ctx.save();
      ctx.strokeStyle = 'rgba(59, 110, 245, 0.85)';
      ctx.fillStyle = 'rgba(59, 110, 245, 0.12)';
      ctx.lineWidth = 1.5 / this.zoom;
      ctx.beginPath();
      ctx.arc(eraserPt.x, eraserPt.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Selected Shape:
    // - Lines/arrows/connectors: 2 crisp endpoint handles along the line (NO rectangle box!)
    // - Closed shapes: rotated bounding box + 8 resize handles + top rotate handle
    const selSh = this.getSelectedShape();
    if (selSh) {
      const geo = this.getShapeHandleGeometry(selSh);
      if (geo.isLine) {
        const { p1, p2, handles } = geo;
        ctx.save();
        // Subtle dashed highlight strictly along the line path (never a rectangle box!)
        ctx.strokeStyle = 'rgba(59, 110, 245, 0.55)';
        ctx.lineWidth = 1.6 / this.zoom;
        ctx.setLineDash([5 / this.zoom, 4 / this.zoom]);
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
        ctx.setLineDash([]);

        // 2 crisp circular endpoint handles (start & end)
        const hs = 7.5 / this.zoom;
        for (const hd of handles) {
          ctx.fillStyle = '#FFFFFF';
          ctx.strokeStyle = '#3B6EF5';
          ctx.lineWidth = 2.4 / this.zoom;
          ctx.beginPath();
          ctx.arc(hd.x, hd.y, hs, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      } else {
        const { cx, cy, left, top, w, h, handles, rotHandle, rotation } = geo;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(rotation);
        ctx.translate(-cx, -cy);

        ctx.strokeStyle = '#3B6EF5';
        ctx.lineWidth = 1.75 / this.zoom;
        ctx.setLineDash([5 / this.zoom, 4 / this.zoom]);
        ctx.strokeRect(left - 4, top - 4, w + 8, h + 8);
        ctx.setLineDash([]);

        // Stem line to rotation handle
        ctx.beginPath();
        ctx.moveTo(cx, top - 4);
        ctx.lineTo(rotHandle.localX, rotHandle.localY);
        ctx.stroke();

        // Rotation handle circle
        const rhr = 7.5 / this.zoom;
        ctx.fillStyle = '#3B6EF5';
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 2 / this.zoom;
        ctx.beginPath();
        ctx.arc(rotHandle.localX, rotHandle.localY, rhr, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // 8 resize handles (corners + edge midpoints)
        const hs = 6.5 / this.zoom;
        for (const hd of handles) {
          ctx.fillStyle = '#FFFFFF';
          ctx.strokeStyle = '#3B6EF5';
          ctx.lineWidth = 2 / this.zoom;
          ctx.beginPath();
          ctx.arc(hd.localX, hd.localY, hs, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // Smart alignment guide lines (dotted/dashed Figma/Canva/Samsung Notes style!)
    if (this.snapGuides && this.snapGuides.length) {
      ctx.save();
      for (const g of this.snapGuides) {
        ctx.strokeStyle = g.isPageCenter ? '#E11D48' : '#3B6EF5';
        ctx.lineWidth = 1.4 / this.zoom;
        ctx.setLineDash([5 / this.zoom, 4 / this.zoom]);
        ctx.beginPath();
        if (g.axis === 'v') {
          ctx.moveTo(g.pos, g.from);
          ctx.lineTo(g.pos, g.to);
        } else {
          ctx.moveTo(g.from, g.pos);
          ctx.lineTo(g.to, g.pos);
        }
        ctx.stroke();
        // Tiny alignment anchor dots at ends
        ctx.setLineDash([]);
        ctx.fillStyle = g.isPageCenter ? '#E11D48' : '#3B6EF5';
        const dr = 3 / this.zoom;
        if (g.axis === 'v') {
          ctx.beginPath(); ctx.arc(g.pos, g.from, dr, 0, Math.PI * 2); ctx.fill();
          ctx.beginPath(); ctx.arc(g.pos, g.to, dr, 0, Math.PI * 2); ctx.fill();
        } else {
          ctx.beginPath(); ctx.arc(g.from, g.pos, dr, 0, Math.PI * 2); ctx.fill();
          ctx.beginPath(); ctx.arc(g.to, g.pos, dr, 0, Math.PI * 2); ctx.fill();
        }
      }
      ctx.restore();
    }
  }

  /**
   * Computes non-sticky smart alignment snap delta & visible dashed guide lines
   * against page center and other shapes/items.
   * Supports explicit edge filtering (for resize) and Set-based self-exclusion (for lasso).
   */
  computeSnapGuides(movingBox, opts = {}) {
    if (!store.snapAlignment) return { dx: 0, dy: 0, guides: [] };
    const {
      excludeShapeIds = null,
      excludeItemIds = null,
      edgesX = ['left', 'center', 'right'],
      edgesY = ['top', 'center', 'bottom']
    } = opts;

    // Crisp screen-space tolerance capped cleanly so zoomed-out shapes never feel locked
    const tol = clamp(5 / Math.max(0.35, this.zoom), 3, 7);

    const targetsX = [];
    const targetsY = [];
    if (edgesX.length) {
      targetsX.push({ pos: this.page.width / 2, from: 0, to: this.page.height, isPageCenter: true });
    }
    if (edgesY.length) {
      targetsY.push({ pos: this.page.height / 2, from: 0, to: this.page.width, isPageCenter: true });
    }

    for (const other of this.page.shapes || []) {
      if (excludeShapeIds && excludeShapeIds.has(other.id)) continue;
      const box = getRotatedShapeAABB(other);
      const cx = (box.left + box.right) / 2;
      const cy = (box.top + box.bottom) / 2;
      if (edgesX.length) {
        targetsX.push(
          { pos: box.left, from: box.top, to: box.bottom },
          { pos: cx, from: box.top, to: box.bottom },
          { pos: box.right, from: box.top, to: box.bottom }
        );
      }
      if (edgesY.length) {
        targetsY.push(
          { pos: box.top, from: box.left, to: box.right },
          { pos: cy, from: box.left, to: box.right },
          { pos: box.bottom, from: box.left, to: box.right }
        );
      }
    }
    for (const it of this.page.items || []) {
      if (excludeItemIds && excludeItemIds.has(it.id)) continue;
      const l = it.x, t = it.y, r = it.x + (it.w || 0), b = it.y + (it.h || 0);
      const cx = (l + r) / 2, cy = (t + b) / 2;
      if (edgesX.length) {
        targetsX.push({ pos: l, from: t, to: b }, { pos: cx, from: t, to: b }, { pos: r, from: t, to: b });
      }
      if (edgesY.length) {
        targetsY.push({ pos: t, from: l, to: r }, { pos: cy, from: l, to: r }, { pos: b, from: l, to: r });
      }
    }

    const mL = movingBox.left, mR = movingBox.right, mCx = (mL + mR) / 2;
    const mT = movingBox.top, mB = movingBox.bottom, mCy = (mT + mB) / 2;
    const edgeValsX = { left: mL, center: mCx, right: mR };
    const edgeValsY = { top: mT, center: mCy, bottom: mB };

    let bestDx = null, bestAbsX = tol, bestGuideX = null;
    for (const edge of edgesX) {
      const mv = edgeValsX[edge];
      for (const tg of targetsX) {
        const d = tg.pos - mv;
        const ad = Math.abs(d);
        if (ad < bestAbsX) {
          bestAbsX = ad;
          bestDx = d;
          bestGuideX = {
            axis: 'v',
            pos: tg.pos,
            from: Math.min(mT, tg.from) - 12,
            to: Math.max(mB, tg.to) + 12,
            isPageCenter: !!tg.isPageCenter
          };
        }
      }
    }

    let bestDy = null, bestAbsY = tol, bestGuideY = null;
    for (const edge of edgesY) {
      const mv = edgeValsY[edge];
      for (const tg of targetsY) {
        const d = tg.pos - mv;
        const ad = Math.abs(d);
        if (ad < bestAbsY) {
          bestAbsY = ad;
          bestDy = d;
          bestGuideY = {
            axis: 'h',
            pos: tg.pos,
            from: Math.min(mL, tg.from) - 12,
            to: Math.max(mR, tg.to) + 12,
            isPageCenter: !!tg.isPageCenter
          };
        }
      }
    }

    const guides = [];
    if (bestGuideX) guides.push(bestGuideX);
    if (bestGuideY) guides.push(bestGuideY);
    return { dx: bestDx ?? 0, dy: bestDy ?? 0, guides };
  }

  /**
   * Smart nested-shape hit test:
   * 1) Always checks border/stroke hits first (topmost wins) so inner borders beat outer boxes.
   * 2) Falls back to interior hits (filled-only or all shapes depending on mode),
   *    picking the SMALLEST-AREA shape containing the point so nested shapes are always reachable.
   */
  findShapeAtPoint(pt, includeHollowInterior = false) {
    const shapes = this.page.shapes || [];
    const borderR = 10 / Math.max(0.4, this.zoom);

    // Pass 1: exact border / line stroke hit (topmost first)
    for (let i = shapes.length - 1; i >= 0; i--) {
      const s = shapes[i];
      if (hitTestShape(s, pt.x, pt.y, borderR, false)) return s;
    }

    // Pass 2: interior hit (smallest area first so inner shape beats outer container!)
    const candidates = [];
    for (let i = shapes.length - 1; i >= 0; i--) {
      const s = shapes[i];
      const fill = resolveShapeFill(s);
      const isFilled = fill && fill !== 'none' && fill !== 'transparent';
      if (!includeHollowInterior && !isFilled) continue;
      if (hitTestShape(s, pt.x, pt.y, 4 / Math.max(0.4, this.zoom), true)) {
        const area = Math.max(1, Math.abs(s.x2 - s.x1) * Math.abs(s.y2 - s.y1));
        candidates.push({ shape: s, area, idx: i });
      }
    }
    if (!candidates.length) return null;
    candidates.sort((a, b) => a.area - b.area || b.idx - a.idx);
    return candidates[0].shape;
  }

  /** Starts dragging a selected shape from the floating Shape Inspector Move grip. */
  startExternalShapeMove(e, shape) {
    if (!shape || !this.page.shapes.includes(shape)) return;
    e.preventDefault();
    e.stopPropagation();
    const pt = this.clientToPage(e.clientX, e.clientY);
    this.onFocus(this);
    this.onBeforeMutate(this);
    this.shapeAction = {
      mode: 'drag',
      pointerId: e.pointerId,
      shape,
      startPt: pt,
      orig: { x1: shape.x1, y1: shape.y1, x2: shape.x2, y2: shape.y2 }
    };
  }

  getSelectedShape() {
    if (!this.selectedShapeId) return null;
    const sh = (this.page.shapes || []).find((s) => s.id === this.selectedShapeId);
    if (!sh) {
      this.selectedShapeId = null;
      return null;
    }
    return sh;
  }

  /**
   * Snaps a line/arrow endpoint cleanly relative to its anchor endpoint:
   * - Shift held: exact 15° increments (0°, 15°, 30°, 45°, ..., 90°, ...)
   * - Soft snap (when Snap Guides ON and Alt NOT held): dead-straight horizontal/vertical within 4°
   */
  snapLineEndpoint(anchorX, anchorY, targetX, targetY, shiftKey = false, allowSoftSnap = true) {
    const dx = targetX - anchorX;
    const dy = targetY - anchorY;
    const dist = Math.hypot(dx, dy);
    if (dist < 1) return { x: targetX, y: targetY, guide: null };

    if (shiftKey) {
      const step = Math.PI / 12; // 15° exact angle lock
      const ang = Math.round(Math.atan2(dy, dx) / step) * step;
      const sx = anchorX + Math.cos(ang) * dist;
      const sy = anchorY + Math.sin(ang) * dist;
      const deg = Math.round(((ang * 180) / Math.PI + 360) % 360);
      let guide = null;
      if (deg === 0 || deg === 180 || deg === 360) {
        guide = { axis: 'h', pos: anchorY, from: Math.min(anchorX, sx) - 18, to: Math.max(anchorX, sx) + 18, isPageCenter: false };
      } else if (deg === 90 || deg === 270) {
        guide = { axis: 'v', pos: anchorX, from: Math.min(anchorY, sy) - 18, to: Math.max(anchorY, sy) + 18, isPageCenter: false };
      }
      return { x: sx, y: sy, guide };
    }

    if (allowSoftSnap) {
      const deg = Math.abs((Math.atan2(dy, dx) * 180) / Math.PI);
      // Horizontal (near 0° or 180°)
      if (deg <= 4 || deg >= 176) {
        return {
          x: targetX,
          y: anchorY,
          guide: { axis: 'h', pos: anchorY, from: Math.min(anchorX, targetX) - 18, to: Math.max(anchorX, targetX) + 18, isPageCenter: false }
        };
      }
      // Vertical (near 90°)
      if (Math.abs(deg - 90) <= 4) {
        return {
          x: anchorX,
          y: targetY,
          guide: { axis: 'v', pos: anchorX, from: Math.min(anchorY, targetY) - 18, to: Math.max(anchorY, targetY) + 18, isPageCenter: false }
        };
      }
    }

    return { x: targetX, y: targetY, guide: null };
  }

  getShapeHandleGeometry(sh) {
    const left = Math.min(sh.x1, sh.x2);
    const top = Math.min(sh.y1, sh.y2);
    const w = Math.abs(sh.x2 - sh.x1);
    const h = Math.abs(sh.y2 - sh.y1);
    const cx = left + w / 2;
    const cy = top + h / 2;
    const rotation = sh.rotation || 0;

    // Lines, arrows & connectors use TRUE 2-endpoint handles (never a rectangle box!)
    if (LINE_ONLY_SHAPES.has(sh.shape)) {
      const p1 = rotatePoint(sh.x1, sh.y1, cx, cy, rotation);
      const p2 = rotatePoint(sh.x2, sh.y2, cx, cy, rotation);
      return {
        isLine: true,
        cx: (p1.x + p2.x) / 2,
        cy: (p1.y + p2.y) / 2,
        left: Math.min(p1.x, p2.x),
        top: Math.min(p1.y, p2.y),
        w: Math.abs(p2.x - p1.x),
        h: Math.abs(p2.y - p1.y),
        rotation: 0,
        p1,
        p2,
        handles: [
          { id: 'start', x: p1.x, y: p1.y, localX: p1.x, localY: p1.y },
          { id: 'end', x: p2.x, y: p2.y, localX: p2.x, localY: p2.y }
        ],
        rotHandle: null
      };
    }

    const pad = 4;
    const rawHandles = [
      { id: 'nw', localX: left - pad, localY: top - pad },
      { id: 'n', localX: cx, localY: top - pad },
      { id: 'ne', localX: left + w + pad, localY: top - pad },
      { id: 'e', localX: left + w + pad, localY: cy },
      { id: 'se', localX: left + w + pad, localY: top + h + pad },
      { id: 's', localX: cx, localY: top + h + pad },
      { id: 'sw', localX: left - pad, localY: top + h + pad },
      { id: 'w', localX: left - pad, localY: cy }
    ];
    const handles = rawHandles.map((hd) => {
      const wp = rotatePoint(hd.localX, hd.localY, cx, cy, rotation);
      return { ...hd, x: wp.x, y: wp.y };
    });
    const rotLocal = { localX: cx, localY: top - pad - 28 / Math.max(0.5, this.zoom) };
    const rotWorld = rotatePoint(rotLocal.localX, rotLocal.localY, cx, cy, rotation);
    return { isLine: false, cx, cy, left, top, w, h, rotation, handles, rotHandle: { ...rotLocal, x: rotWorld.x, y: rotWorld.y } };
  }

  selectShape(shapeId) {
    this.selectedShapeId = shapeId;
    this.redrawOverlay();
    this.emitShapeSelection();
  }

  clearShapeSelection() {
    if (!this.selectedShapeId && !this.snapGuides.length) return;
    this.selectedShapeId = null;
    this.snapGuides = [];
    this.redrawOverlay();
    this.onShapeSelectionChange(null, null, this);
  }

  emitShapeSelection() {
    const sh = this.getSelectedShape();
    if (!sh) {
      this.onShapeSelectionChange(null, null, this);
      return;
    }
    const geo = this.getShapeHandleGeometry(sh);
    const rect = this.sheetEl.getBoundingClientRect();
    this.onShapeSelectionChange({
      clientCenterX: rect.left + geo.cx * this.zoom,
      clientTop: rect.top + geo.top * this.zoom,
      clientBottom: rect.top + (geo.top + geo.h) * this.zoom
    }, sh, this);
  }

  duplicateSelectedShape() {
    const sh = this.getSelectedShape();
    if (!sh) return;
    this.onBeforeMutate(this);
    const clone = deepClone(sh);
    clone.id = uid('sh');
    clone.x1 += 24; clone.y1 += 24; clone.x2 += 24; clone.y2 += 24;
    this.page.shapes.push(clone);
    this.selectedShapeId = clone.id;
    this.redrawInk();
    this.redrawOverlay();
    this.emitShapeSelection();
    this.onChange(this);
  }

  deleteSelectedShape() {
    if (!this.selectedShapeId) return;
    this.onBeforeMutate(this);
    this.page.shapes = this.page.shapes.filter((s) => s.id !== this.selectedShapeId);
    this.clearShapeSelection();
    this.redrawInk();
    this.onChange(this);
  }

  // ---- Laser Pointer Animation (Silky-smooth continuous neon beam that ALWAYS fades away) ----
  drawSmoothLaserPath(ctx, pts) {
    if (pts.length < 2) return;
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
  }

  ensureLaserLoop() {
    if (this.laserRaf) return;
    const lifetime = 950; // ms — tail smoothly chases pen & vanishes cleanly!
    const tick = () => {
      const now = Date.now();

      // Always expire aged points in-place (even while actively drawing!) so laser NEVER persists forever
      for (const tr of this.laserTrails) {
        tr.pts = tr.pts.filter((p) => now - p.t < lifetime);
      }
      this.laserTrails = this.laserTrails.filter((tr) => tr.pts.length > 0);

      const ctx = sizeCanvasDpr(this.laserCanvas, this.page.width, this.page.height, this.renderDpr);
      ctx.clearRect(0, 0, this.page.width, this.page.height);

      for (const tr of this.laserTrails) {
        if (tr.pts.length === 1) {
          const p = tr.pts[0];
          const a = clamp(1 - (now - p.t) / lifetime, 0, 1);
          if (a <= 0.01) continue;
          ctx.save();
          ctx.globalAlpha = a * 0.7;
          ctx.shadowColor = tr.color;
          ctx.shadowBlur = tr.size * 2.5;
          ctx.fillStyle = tr.color;
          ctx.beginPath();
          ctx.arc(p.x, p.y, tr.size, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
          continue;
        }

        // Split trail into 3 smooth opacity buckets so the tail tapers out smoothly
        // WITHOUT drawing separate beaded round caps per point!
        const newestAge = now - tr.pts[tr.pts.length - 1].t;
        const baseAlpha = clamp(1 - newestAge / lifetime, 0, 1);
        if (baseAlpha <= 0.01) continue;

        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        // Pass 1: Continuous smooth outer neon glow
        ctx.globalAlpha = baseAlpha * 0.62;
        ctx.strokeStyle = tr.color;
        ctx.lineWidth = tr.size * 2.1;
        ctx.shadowColor = tr.color;
        ctx.shadowBlur = tr.size * 2.8;
        this.drawSmoothLaserPath(ctx, tr.pts);

        // Pass 2: Continuous smooth bright white-hot core
        ctx.globalAlpha = baseAlpha * 0.96;
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = Math.max(1.8, tr.size * 0.58);
        ctx.shadowBlur = 0;
        this.drawSmoothLaserPath(ctx, tr.pts);

        // Glowing leading tip dot right at the head while moving
        const head = tr.pts[tr.pts.length - 1];
        if (now - head.t < 240) {
          ctx.shadowColor = tr.color;
          ctx.shadowBlur = tr.size * 3.2;
          ctx.fillStyle = tr.color;
          ctx.globalAlpha = baseAlpha;
          ctx.beginPath();
          ctx.arc(head.x, head.y, tr.size * 0.95, 0, Math.PI * 2);
          ctx.fill();
          ctx.shadowBlur = 0;
          ctx.fillStyle = '#FFFFFF';
          ctx.beginPath();
          ctx.arc(head.x, head.y, Math.max(2, tr.size * 0.45), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      if (this.laserDot) {
        const { x, y, color, size } = this.laserDot;
        ctx.save();
        ctx.shadowColor = color;
        ctx.shadowBlur = size * 3;
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.88;
        ctx.beginPath();
        ctx.arc(x, y, size * 1.35, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.fillStyle = '#FFFFFF';
        ctx.globalAlpha = 1;
        ctx.beginPath();
        ctx.arc(x, y, Math.max(2, size * 0.6), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      if (this.laserTrails.length > 0 || this.laserDot) {
        this.laserRaf = requestAnimationFrame(tick);
      } else {
        // Guarantee completely blank canvas before stopping RAF
        ctx.clearRect(0, 0, this.page.width, this.page.height);
        this.laserRaf = null;
      }
    };
    this.laserRaf = requestAnimationFrame(tick);
  }

  clientToPage(clientX, clientY) {
    const rect = this.sheetEl.getBoundingClientRect();
    return {
      x: (clientX - rect.left) / this.zoom,
      y: (clientY - rect.top) / this.zoom
    };
  }

  // Selection helpers
  clearSelection() {
    if (!this.selection && !this.snapGuides.length) return;
    this.selection = null;
    this.snapGuides = [];
    this.redrawOverlay();
    this.onSelectionChange(null, this);
  }

  computeSelectionBounds() {
    if (!this.selection) return null;
    const rects = [];
    const { strokeIds, shapeIds, itemIds } = this.selection;
    for (const s of this.page.strokes) if (strokeIds.has(s.id)) rects.push(getStrokeBounds(s));
    for (const sh of this.page.shapes) if (shapeIds.has(sh.id)) rects.push(getShapeBounds(sh));
    for (const it of this.page.items) if (itemIds.has(it.id)) rects.push({ x: it.x, y: it.y, w: it.w, h: it.h });
    return unionBounds(rects);
  }

  emitSelection() {
    if (!this.selection?.bounds) {
      this.onSelectionChange(null, this);
      return;
    }
    const b = this.selection.bounds;
    const rect = this.sheetEl.getBoundingClientRect();
    this.onSelectionChange({
      clientLeft: rect.left + b.x * this.zoom,
      clientTop: rect.top + b.y * this.zoom,
      clientCenterX: rect.left + (b.x + b.w / 2) * this.zoom
    }, this);
  }

  deleteSelection() {
    if (!this.selection) return;
    this.onBeforeMutate(this);
    const { strokeIds, shapeIds, itemIds } = this.selection;
    this.page.strokes = this.page.strokes.filter((s) => !strokeIds.has(s.id));
    this.page.shapes = this.page.shapes.filter((sh) => !shapeIds.has(sh.id));
    this.page.items = this.page.items.filter((it) => !itemIds.has(it.id));
    this.clearSelection();
    this.redrawInk();
    this.mediaLayer.render();
    this.onChange(this);
  }

  duplicateSelection() {
    if (!this.selection) return;
    this.onBeforeMutate(this);
    const off = 24;
    const ns = new Set(), nsh = new Set(), ni = new Set();
    for (const s of [...this.page.strokes]) {
      if (this.selection.strokeIds.has(s.id)) {
        const c = deepClone(s);
        c.id = uid('st');
        c.points.forEach((p) => { p.x += off; p.y += off; });
        this.page.strokes.push(c);
        ns.add(c.id);
      }
    }
    for (const sh of [...this.page.shapes]) {
      if (this.selection.shapeIds.has(sh.id)) {
        const c = deepClone(sh);
        c.id = uid('sh');
        c.x1 += off; c.y1 += off; c.x2 += off; c.y2 += off;
        this.page.shapes.push(c);
        nsh.add(c.id);
      }
    }
    for (const it of [...this.page.items]) {
      if (this.selection.itemIds.has(it.id)) {
        const c = deepClone(it);
        c.id = uid('it');
        c.x += off; c.y += off;
        this.page.items.push(c);
        ni.add(c.id);
      }
    }
    this.selection = { strokeIds: ns, shapeIds: nsh, itemIds: ni, bounds: null };
    this.selection.bounds = this.computeSelectionBounds();
    this.redrawInk();
    this.mediaLayer.render();
    this.redrawOverlay();
    this.emitSelection();
    this.onChange(this);
  }

  recolorSelection(color) {
    if (!this.selection) return;
    this.onBeforeMutate(this);
    for (const s of this.page.strokes) if (this.selection.strokeIds.has(s.id)) s.color = color;
    for (const sh of this.page.shapes) if (this.selection.shapeIds.has(sh.id)) sh.color = color;
    for (const it of this.page.items) if (this.selection.itemIds.has(it.id) && it.type === 'text') it.color = color;
    this.redrawInk();
    this.mediaLayer.render();
    this.onChange(this);
  }

  getSelectedObjects() {
    if (!this.selection) return [];
    const list = [];
    for (const sh of this.page.shapes || []) {
      if (this.selection.shapeIds.has(sh.id)) {
        const b = getRotatedShapeAABB(sh);
        list.push({ kind: 'shape', obj: sh, left: b.left, top: b.top, right: b.right, bottom: b.bottom, w: b.right - b.left, h: b.bottom - b.top, cx: (b.left + b.right) / 2, cy: (b.top + b.bottom) / 2 });
      }
    }
    for (const it of this.page.items || []) {
      if (this.selection.itemIds.has(it.id)) {
        const w = it.w || 0, h = it.h || 0;
        list.push({ kind: 'item', obj: it, left: it.x, top: it.y, right: it.x + w, bottom: it.y + h, w, h, cx: it.x + w / 2, cy: it.y + h / 2 });
      }
    }
    return list;
  }

  alignSelection(mode) {
    const objs = this.getSelectedObjects();
    if (objs.length < 2) { showToast('Select 2 or more shapes/items to align', 'info', 1600); return; }
    this.onBeforeMutate(this);
    const minL = Math.min(...objs.map((o) => o.left));
    const maxR = Math.max(...objs.map((o) => o.right));
    const minT = Math.min(...objs.map((o) => o.top));
    const maxB = Math.max(...objs.map((o) => o.bottom));
    const midX = (minL + maxR) / 2;
    const midY = (minT + maxB) / 2;

    for (const o of objs) {
      let dx = 0, dy = 0;
      if (mode === 'left') dx = minL - o.left;
      else if (mode === 'center') dx = midX - o.cx;
      else if (mode === 'right') dx = maxR - o.right;
      else if (mode === 'top') dy = minT - o.top;
      else if (mode === 'middle') dy = midY - o.cy;
      else if (mode === 'bottom') dy = maxB - o.bottom;
      if (o.kind === 'shape') { o.obj.x1 += dx; o.obj.x2 += dx; o.obj.y1 += dy; o.obj.y2 += dy; }
      else { o.obj.x += dx; o.obj.y += dy; }
    }
    this.selection.bounds = this.computeSelectionBounds();
    this.redrawInk();
    this.mediaLayer.render();
    this.redrawOverlay();
    this.emitSelection();
    this.onChange(this);
  }

  distributeSelection(axis = 'h') {
    const objs = this.getSelectedObjects();
    if (objs.length < 3) { showToast('Select 3 or more shapes/items to distribute', 'info', 1600); return; }
    this.onBeforeMutate(this);
    if (axis === 'h') {
      objs.sort((a, b) => a.cx - b.cx);
      const first = objs[0].cx;
      const last = objs[objs.length - 1].cx;
      const step = (last - first) / (objs.length - 1);
      objs.forEach((o, i) => {
        const dx = (first + step * i) - o.cx;
        if (o.kind === 'shape') { o.obj.x1 += dx; o.obj.x2 += dx; }
        else o.obj.x += dx;
      });
    } else {
      objs.sort((a, b) => a.cy - b.cy);
      const first = objs[0].cy;
      const last = objs[objs.length - 1].cy;
      const step = (last - first) / (objs.length - 1);
      objs.forEach((o, i) => {
        const dy = (first + step * i) - o.cy;
        if (o.kind === 'shape') { o.obj.y1 += dy; o.obj.y2 += dy; }
        else o.obj.y += dy;
      });
    }
    this.selection.bounds = this.computeSelectionBounds();
    this.redrawInk();
    this.mediaLayer.render();
    this.redrawOverlay();
    this.emitSelection();
    this.onChange(this);
  }

  groupSelection() {
    if (!this.selection) return;
    const total = this.selection.strokeIds.size + this.selection.shapeIds.size + this.selection.itemIds.size;
    if (total < 2) { showToast('Select 2+ objects to group', 'info', 1400); return; }
    this.onBeforeMutate(this);
    const gid = uid('grp');
    for (const s of this.page.strokes) if (this.selection.strokeIds.has(s.id)) s.groupId = gid;
    for (const sh of this.page.shapes) if (this.selection.shapeIds.has(sh.id)) sh.groupId = gid;
    for (const it of this.page.items) if (this.selection.itemIds.has(it.id)) it.groupId = gid;
    this.onChange(this);
    showToast(`Grouped ${total} items`, 'success', 1300);
  }

  ungroupSelection() {
    if (!this.selection) return;
    this.onBeforeMutate(this);
    for (const s of this.page.strokes) if (this.selection.strokeIds.has(s.id)) delete s.groupId;
    for (const sh of this.page.shapes) if (this.selection.shapeIds.has(sh.id)) delete sh.groupId;
    for (const it of this.page.items) if (this.selection.itemIds.has(it.id)) delete it.groupId;
    this.onChange(this);
    showToast('Ungrouped selection', 'info', 1200);
  }

  selectionHasGroup() {
    if (!this.selection) return false;
    for (const s of this.page.strokes) if (this.selection.strokeIds.has(s.id) && s.groupId) return true;
    for (const sh of this.page.shapes) if (this.selection.shapeIds.has(sh.id) && sh.groupId) return true;
    for (const it of this.page.items) if (this.selection.itemIds.has(it.id) && it.groupId) return true;
    return false;
  }

  getSelectionAudioLink() {
    if (!this.selection) return null;
    let best = null;
    for (const s of this.page.strokes) {
      if (this.selection.strokeIds.has(s.id) && s.audioId) {
        if (!best || (s.audioOffsetMs || 0) < best.offsetMs) {
          best = { audioId: s.audioId, offsetMs: s.audioOffsetMs || 0 };
        }
      }
    }
    return best;
  }

  findTapeAtPoint(pt, pad = 6) {
    const tapes = this.page.tapes || [];
    for (let i = tapes.length - 1; i >= 0; i--) {
      const tp = tapes[i];
      if (distToSegment(pt.x, pt.y, tp.x1, tp.y1, tp.x2, tp.y2) <= (tp.width || 28) / 2 + pad) {
        return tp;
      }
    }
    return null;
  }

  sampleColorAt(pt) {
    try {
      const dpr = this.renderDpr;
      const sx = clamp(Math.round(pt.x * dpr), 0, Math.max(0, this.bgCanvas.width - 1));
      const sy = clamp(Math.round(pt.y * dpr), 0, Math.max(0, this.bgCanvas.height - 1));
      const tmp = document.createElement('canvas');
      tmp.width = 1; tmp.height = 1;
      const tctx = tmp.getContext('2d');
      tctx.drawImage(this.bgCanvas, sx, sy, 1, 1, 0, 0, 1, 1);
      tctx.drawImage(this.inkCanvas, sx, sy, 1, 1, 0, 0, 1, 1);
      const d = tctx.getImageData(0, 0, 1, 1).data;
      return '#' + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
    } catch {
      return null;
    }
  }

  bindEvents() {
    this._onDown = (e) => this.handlePointerDown(e);
    this._onMove = (e) => this.handlePointerMove(e);
    this._onUp = (e) => this.handlePointerUp(e);
    this._onCancel = (e) => this.handlePointerCancel(e);
    this._onCtx = (e) => e.preventDefault();
    // Prevent iPad Safari / Android WebView from hijacking stylus drags into scrolling
    this._onTouchMoveGuard = (e) => {
      if (e.target.closest('.media-item-text .text-editable')) return;
      e.preventDefault();
    };
    this._onTouchStartGuard = (e) => {
      if (e.target.closest('.media-item-text .text-editable')) return;
      // Block native scroll immediately when stylus touches screen
      const hasStylus = [...(e.touches || [])].some((t) => t.touchType === 'stylus');
      if (hasStylus || store.tool.activeTool !== 'hand') {
        if (hasStylus || !store.palmRejection) e.preventDefault();
      }
    };

    this.sheetEl.addEventListener('pointerdown', this._onDown);
    window.addEventListener('pointermove', this._onMove);
    window.addEventListener('pointerup', this._onUp);
    window.addEventListener('pointercancel', this._onCancel);
    this.sheetEl.addEventListener('contextmenu', this._onCtx);
    this.sheetEl.addEventListener('touchstart', this._onTouchStartGuard, { passive: false });
    this.sheetEl.addEventListener('touchmove', this._onTouchMoveGuard, { passive: false });
  }

  destroy() {
    clearTimeout(this.snapTimer);
    if (this.laserRaf) cancelAnimationFrame(this.laserRaf);
    if (this.liveRaf) cancelAnimationFrame(this.liveRaf);
    this.sheetEl.removeEventListener('pointerdown', this._onDown);
    window.removeEventListener('pointermove', this._onMove);
    window.removeEventListener('pointerup', this._onUp);
    window.removeEventListener('pointercancel', this._onCancel);
    this.sheetEl.removeEventListener('contextmenu', this._onCtx);
    this.sheetEl.removeEventListener('touchstart', this._onTouchStartGuard);
    this.sheetEl.removeEventListener('touchmove', this._onTouchMoveGuard);
    this.mediaLayer?.destroy();
    this.slotEl.remove();
  }

  handlePointerCancel(e) {
    // Cleanly commit any real pen stroke that was interrupted by OS gesture instead of silently losing it
    if (this.drawSession && e.pointerId === this.drawSession.pointerId) {
      if (this.drawSession.mode === 'stroke' && this.drawSession.stroke?.points?.length >= 2) {
        this.handlePointerUp(e);
        return;
      }
      clearTimeout(this.snapTimer);
      this.drawSession = null;
      this.snapGuides = [];
      this.redrawLive();
      this.redrawOverlay();
    }
    if (this.laserActive && e.pointerId === this.laserActive.pointerId) {
      this.laserDot = null;
      this.laserActive = null;
      this.ensureLaserLoop();
    }
    if (this.shapeAction && e.pointerId === this.shapeAction.pointerId) {
      this.shapeAction = null;
      this.snapGuides = [];
      this.redrawOverlay();
      this.onChange(this);
      return;
    }

    if (this.lassoAction && e.pointerId === this.lassoAction.pointerId) {
      this.lassoAction = null;
      this.snapGuides = [];
      this.redrawOverlay();
      this.onChange(this);
    }
  }

  isStylusEraserButton(e) {
    if (!store.stylusEraserShortcut || e.pointerType !== 'pen') return false;
    return e.button === 5 || (e.buttons & 32) === 32 || (e.buttons & 2) === 2;
  }

  handlePointerDown(e) {
    if (e.target.closest('.media-item')) return;
    if (this.readMode) {
      // In Read Mode, allow tapping reveal-tape strips to quiz yourself; block all editing!
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const pt = this.clientToPage(e.clientX, e.clientY);
      const hitTp = this.findTapeAtPoint(pt, 8 / Math.max(0.4, this.zoom));
      if (hitTp) {
        this._readTapeTap = { pointerId: e.pointerId, tapeId: hitTp.id, x: e.clientX, y: e.clientY };
      }
      return;
    }
    // If a pen/stylus is actively drawing, ignore accidental palm/touch contacts completely!
    if (e.pointerType === 'touch' && this.drawSession?.pointerType === 'pen') return;
    // When palm rejection is ON or Hand tool is active, finger touch is handled by EditorView (scroll / pinch-zoom)!
    if (e.pointerType === 'touch' && (store.palmRejection || store.tool.activeTool === 'hand')) return;
    if (store.tool.activeTool === 'hand') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    this.onFocus(this);
    const pt = this.clientToPage(e.clientX, e.clientY);
    const activeTool = this.isStylusEraserButton(e) ? 'eraser' : store.tool.activeTool;

    // Eyedropper tool: sample pixel directly from page (bg + PDF + ink + shapes)
    if (activeTool === 'eyedropper') {
      e.preventDefault();
      const hex = this.sampleColorAt(pt);
      if (hex) this.onColorPicked(hex);
      return;
    }

    // Study Mode: tap ANY reveal-tape strip to toggle reveal/hide immediately without switching tools!
    if (store.studyMode && activeTool !== 'eraser' && activeTool !== 'tape') {
      const hitTp = this.findTapeAtPoint(pt, 6 / Math.max(0.4, this.zoom));
      if (hitTp) {
        e.preventDefault();
        hitTp.revealed = !hitTp.revealed;
        this.redrawInk();
        this.onChange(this);
        return;
      }
    }

    // Study Reveal-Tape tool: tap existing tape to toggle reveal/hide; drag to draw new strip
    if (activeTool === 'tape') {
      e.preventDefault();
      this.sheetEl.setPointerCapture?.(e.pointerId);
      const tc = store.tool.tape || { color: '#6366F1', size: 28 };
      this.drawSession = {
        mode: 'tape',
        pointerId: e.pointerId,
        startPt: pt,
        dragged: false,
        tape: {
          id: uid('tp'),
          x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y,
          width: tc.size || 28,
          color: tc.color || '#6366F1',
          revealed: false
        }
      };
      return;
    }

    if (activeTool === 'laser') {
      e.preventDefault();
      this.sheetEl.setPointerCapture?.(e.pointerId);
      const cfg = store.tool.laser;
      if (cfg.mode === 'dot') {
        this.laserDot = { x: pt.x, y: pt.y, color: cfg.color, size: cfg.size };
        this.laserActive = { mode: 'dot', pointerId: e.pointerId };
      } else {
        const trail = { pts: [{ x: pt.x, y: pt.y, t: Date.now() }], color: cfg.color, size: cfg.size };
        this.laserTrails.push(trail);
        this.laserActive = { mode: 'trail', pointerId: e.pointerId, trail };
      }
      this.ensureLaserLoop();
      return;
    }

    if (activeTool === 'text') {
      this.mediaLayer.addTextBox(clamp(pt.x, 12, this.page.width - 140), clamp(pt.y, 12, this.page.height - 60), '');
      return;
    }

    // Lasso move / resize existing selection
    if (activeTool === 'lasso' && this.selection?.bounds) {
      const b = this.selection.bounds;
      const pad = 6;
      const hx = b.x + b.w + pad;
      const hy = b.y + b.h + pad;
      if (Math.hypot(pt.x - hx, pt.y - hy) <= 18 / this.zoom) {
        e.preventDefault();
        this.onBeforeMutate(this);
        this.lassoAction = {
          mode: 'resize', pointerId: e.pointerId, origBounds: deepClone(b),
          origStrokes: deepClone(this.page.strokes.filter((s) => this.selection.strokeIds.has(s.id))),
          origShapes: deepClone(this.page.shapes.filter((sh) => this.selection.shapeIds.has(sh.id))),
          origItems: deepClone(this.page.items.filter((it) => this.selection.itemIds.has(it.id)))
        };
        return;
      }
      if (pt.x >= b.x - pad && pt.x <= b.x + b.w + pad && pt.y >= b.y - pad && pt.y <= b.y + b.h + pad) {
        e.preventDefault();
        this.onBeforeMutate(this);
        this.lassoAction = {
          mode: 'drag',
          pointerId: e.pointerId,
          startPt: pt,
          origBounds: deepClone(b),
          origStrokes: deepClone(this.page.strokes.filter((s) => this.selection.strokeIds.has(s.id))),
          origShapes: deepClone(this.page.shapes.filter((sh) => this.selection.shapeIds.has(sh.id))),
          origItems: deepClone(this.page.items.filter((it) => this.selection.itemIds.has(it.id)))
        };
        return;
      }
      this.clearSelection();
    }

    e.preventDefault();
    this.sheetEl.setPointerCapture?.(e.pointerId);

    if (activeTool === 'lasso') {
      this.drawSession = { mode: 'lasso', pointerId: e.pointerId, poly: [pt] };
      this.redrawLive();
      return;
    }

    if (activeTool === 'eraser') {
      this.onBeforeMutate(this);
      this.drawSession = { mode: 'eraser', pointerId: e.pointerId, changed: false };
      this.performErase(pt);
      this.redrawOverlay(pt);
      return;
    }

    if (activeTool === 'shape') {
      const hitR = 16 / this.zoom;
      const shapeMode = store.tool.shape.mode || 'draw'; // 'draw' | 'select'

      // 1. Always allow adjusting the currently selected shape via its handles
      const selSh = this.getSelectedShape();
      if (selSh) {
        const geo = this.getShapeHandleGeometry(selSh);
        if (geo.rotHandle && Math.hypot(pt.x - geo.rotHandle.x, pt.y - geo.rotHandle.y) <= hitR) {
          this.onBeforeMutate(this);
          this.shapeAction = { mode: 'rotate', pointerId: e.pointerId, shape: selSh, cx: geo.cx, cy: geo.cy };
          return;
        }
        for (const hd of geo.handles) {
          if (Math.hypot(pt.x - hd.x, pt.y - hd.y) <= hitR) {
            this.onBeforeMutate(this);
            if (geo.isLine) {
              this.shapeAction = {
                mode: 'lineEndpoint',
                handle: hd.id, // 'start' | 'end'
                pointerId: e.pointerId,
                shape: selSh,
                anchor: hd.id === 'start' ? { x: geo.p2.x, y: geo.p2.y } : { x: geo.p1.x, y: geo.p1.y }
              };
            } else {
              this.shapeAction = {
                mode: 'resize',
                handle: hd.id,
                pointerId: e.pointerId,
                shape: selSh,
                orig: { x1: selSh.x1, y1: selSh.y1, x2: selSh.x2, y2: selSh.y2, cx: geo.cx, cy: geo.cy, rotation: geo.rotation }
              };
            }
            return;
          }
        }
        // In Draw mode, while a shape IS selected, grabbing its body moves it immediately
        // (closed shapes: border OR interior; lines/arrows: along the stroke so empty diagonal corners stay free).
        // After deselecting, dragging ANYWHERE draws a new shape without moving old ones!
        if (shapeMode === 'draw') {
          const isLine = LINE_ONLY_SHAPES.has(selSh.shape);
          const hitSel = hitTestShape(selSh, pt.x, pt.y, 10 / Math.max(0.4, this.zoom), !isLine);
          if (hitSel) {
            this.onBeforeMutate(this);
            this.shapeAction = { mode: 'drag', pointerId: e.pointerId, shape: selSh, startPt: pt, orig: { x1: selSh.x1, y1: selSh.y1, x2: selSh.x2, y2: selSh.y2 } };
            return;
          }
        }
      }

      // 2. Explicit Select/Arrange mode: border-first, then smallest-area interior hit
      if (shapeMode === 'select') {
        const hit = this.findShapeAtPoint(pt, true);
        if (hit) {
          this.selectShape(hit.id);
          this.onBeforeMutate(this);
          this.shapeAction = { mode: 'drag', pointerId: e.pointerId, shape: hit, startPt: pt, orig: { x1: hit.x1, y1: hit.y1, x2: hit.x2, y2: hit.y2 } };
        } else {
          this.clearShapeSelection();
        }
        return;
      }

      // 3. Draw mode (default):
      //    - If another shape was selected and user pressed outside it, short tap strictly DESELECTS it.
      //    - Dragging (>= 6px) anywhere — even inside or across existing shapes — ALWAYS draws a new shape!
      const sc = store.tool.shape;
      this.drawSession = {
        mode: 'shape',
        pointerId: e.pointerId,
        startPt: pt,
        dragged: false,
        deselectOnTap: !!selSh,
        shape: {
          id: uid('sh'),
          shape: sc.kind,
          lineType: sc.lineType || 'solid',
          x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y,
          color: sc.color,
          fillMode: sc.fillMode || (sc.filled ? 'tint' : 'none'),
          fillColor: sc.fillColor || sc.color,
          size: sc.size,
          opacity: sc.opacity ?? 1,
          cornerRadius: sc.cornerRadius ?? 16,
          rotation: 0,
          zOrder: sc.zOrder || 'back'
        }
      };
      return;
    }

    const pressure = e.pointerType === 'pen' ? (e.pressure > 0 ? e.pressure : 0.45) : 0.52;
    const cfg = activeTool === 'pencil' ? store.tool.pencil : activeTool === 'highlighter' ? store.tool.highlighter : store.tool.pen;
    const now = e.timeStamp ? Math.round(e.timeStamp) : Date.now();
    // Optional on-canvas ruler straight-edge lock!
    const ruler = this.getRuler();
    const rulerLock = ruler ? ruler.getEdgeLock(e.clientX, e.clientY) : null;
    const startPt = rulerLock ? this.clientToPage(...Object.values(ruler.projectOntoEdge(e.clientX, e.clientY, rulerLock))) : pt;
    const recInfo = this.getRecordingInfo();
    const stabilizer = new StrokeStabilizer(rulerLock ? 0 : (store.inkStabilization ?? 15));
    stabilizer.filter(startPt.x, startPt.y, pressure, now);
    this.drawSession = {
      mode: 'stroke',
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      rulerLock,
      stabilizer,
      rawLastPt: { x: startPt.x, y: startPt.y, p: pressure, t: now },
      stroke: {
        id: uid('st'),
        tool: activeTool,
        style: activeTool === 'pen' ? cfg.style : activeTool === 'highlighter' ? 'chisel' : 'pencil',
        lineType: cfg.lineType || 'solid',
        color: cfg.color,
        size: cfg.size,
        opacity: cfg.opacity,
        ...(recInfo ? { audioId: recInfo.audioId, audioOffsetMs: recInfo.offsetMs } : {}),
        points: [{ x: startPt.x, y: startPt.y, p: pressure, t: now }]
      }
    };
    this.scheduleShapeSnap();
    this.redrawLive();
  }

  scheduleShapeSnap() {
    clearTimeout(this.snapTimer);
    if (!store.snapShapes || this.drawSession?.mode !== 'stroke' || this.drawSession.stroke.tool !== 'pen') return;
    this.snapTimer = setTimeout(() => {
      if (this.drawSession?.mode !== 'stroke') return;
      const s = this.drawSession.stroke;
      const rec = recognizeFreehandShape(s.points, s.color, s.size);
      if (rec) {
        this.drawSession = { mode: 'shape', pointerId: this.drawSession.pointerId, shape: { id: uid('sh'), ...rec } };
        this.redrawLive();
        showToast('Snapped to shape', 'info', 850);
      }
    }, 520);
  }

  handlePointerMove(e) {
    if (this.readMode) return;
    // Active laser pointer tracking (coalesced for ultra-smooth continuous curves!)
    if (this.laserActive && e.pointerId === this.laserActive.pointerId) {
      if (this.laserActive.mode === 'dot') {
        const pt = this.clientToPage(e.clientX, e.clientY);
        this.laserDot = { x: pt.x, y: pt.y, color: store.tool.laser.color, size: store.tool.laser.size };
      } else if (this.laserActive.trail) {
        const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
        const pts = this.laserActive.trail.pts;
        const now = Date.now();
        for (const ce of coalesced) {
          const pt = this.clientToPage(ce.clientX, ce.clientY);
          const last = pts[pts.length - 1];
          if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 1.5) {
            pts.push({ x: pt.x, y: pt.y, t: now });
          }
        }
        // Re-ensure trail stays in array even if it had completely expired during a long pause
        if (!this.laserTrails.includes(this.laserActive.trail)) {
          this.laserTrails.push(this.laserActive.trail);
        }
      }
      this.ensureLaserLoop();
      return;
    }

    if (this.shapeAction && e.pointerId === this.shapeAction.pointerId) {
      const pt = this.clientToPage(e.clientX, e.clientY);
      const act = this.shapeAction;
      const sh = act.shape;
      this.snapGuides = [];
      if (act.mode === 'lineEndpoint') {
        const sn = this.snapLineEndpoint(
          act.anchor.x,
          act.anchor.y,
          pt.x,
          pt.y,
          e.shiftKey,
          store.snapAlignment && !e.altKey
        );
        if (Math.hypot(sn.x - act.anchor.x, sn.y - act.anchor.y) >= 8) {
          // Always normalize legacy rotated lines to pure world endpoints (zero inclination jump!)
          sh.rotation = 0;
          if (act.handle === 'start') {
            sh.x1 = sn.x; sh.y1 = sn.y;
            sh.x2 = act.anchor.x; sh.y2 = act.anchor.y;
          } else {
            sh.x1 = act.anchor.x; sh.y1 = act.anchor.y;
            sh.x2 = sn.x; sh.y2 = sn.y;
          }
          if (sn.guide) this.snapGuides = [sn.guide];
        }
      } else if (act.mode === 'drag') {
        const dx = pt.x - act.startPt.x;
        const dy = pt.y - act.startPt.y;
        sh.x1 = act.orig.x1 + dx;
        sh.y1 = act.orig.y1 + dy;
        sh.x2 = act.orig.x2 + dx;
        sh.y2 = act.orig.y2 + dy;
        // Origin-relative snap against visual (rotated) AABB; hold Alt to bypass freely
        if (store.snapAlignment && !e.altKey) {
          const box = getRotatedShapeAABB(sh);
          const snap = this.computeSnapGuides(box, {
            excludeShapeIds: new Set([sh.id])
          });
          if (snap.dx) { sh.x1 += snap.dx; sh.x2 += snap.dx; }
          if (snap.dy) { sh.y1 += snap.dy; sh.y2 += snap.dy; }
          this.snapGuides = snap.guides;
        }
      } else if (act.mode === 'rotate') {
        let ang = Math.atan2(pt.y - act.cy, pt.x - act.cx) + Math.PI / 2;
        if (e.shiftKey) {
          const step = Math.PI / 12; // 15° snap
          ang = Math.round(ang / step) * step;
        } else if (store.snapAlignment && !e.altKey) {
          // Subtle soft snap to 0°, 90°, 180°, 270° within 3°
          const deg = ((ang * 180) / Math.PI + 360) % 360;
          for (const target of [0, 90, 180, 270, 360]) {
            if (Math.abs(deg - target) < 3) {
              ang = (target * Math.PI) / 180;
              this.snapGuides = target % 180 === 0
                ? [{ axis: 'h', pos: act.cy, from: Math.min(sh.x1, sh.x2) - 24, to: Math.max(sh.x1, sh.x2) + 24, isPageCenter: false }]
                : [{ axis: 'v', pos: act.cx, from: Math.min(sh.y1, sh.y2) - 24, to: Math.max(sh.y1, sh.y2) + 24, isPageCenter: false }];
              break;
            }
          }
        }
        sh.rotation = ang;
      } else if (act.mode === 'resize') {
        const o = act.orig;
        const rot = o.rotation || 0;
        const lp = unrotatePoint(pt.x, pt.y, o.cx, o.cy, rot);
        const origLeft = Math.min(o.x1, o.x2);
        const origTop = Math.min(o.y1, o.y2);
        const origRight = Math.max(o.x1, o.x2);
        const origBottom = Math.max(o.y1, o.y2);

        let left = origLeft;
        let top = origTop;
        let right = origRight;
        let bottom = origBottom;
        const h = act.handle;

        if (h.includes('w')) left = Math.min(origRight - 16, lp.x);
        if (h.includes('e')) right = Math.max(origLeft + 16, lp.x);
        if (h.includes('n')) top = Math.min(origBottom - 16, lp.y);
        if (h.includes('s')) bottom = Math.max(origTop + 16, lp.y);

        if (e.shiftKey && (h === 'nw' || h === 'ne' || h === 'sw' || h === 'se')) {
          const size = Math.max(right - left, bottom - top);
          if (h.includes('w')) left = origRight - size; else right = origLeft + size;
          if (h.includes('n')) top = origBottom - size; else bottom = origTop + size;
        }

        // Smart alignment guides while resizing unrotated shapes:
        // ONLY snap the specific active dragged edge(s) — never opposite edges or center!
        if (!rot && store.snapAlignment && !e.altKey) {
          const edgesX = h.includes('w') ? ['left'] : h.includes('e') ? ['right'] : [];
          const edgesY = h.includes('n') ? ['top'] : h.includes('s') ? ['bottom'] : [];
          const snap = this.computeSnapGuides({ left, right, top, bottom }, {
            excludeShapeIds: new Set([sh.id]),
            edgesX,
            edgesY
          });
          if (edgesX.length === 1 && snap.dx) {
            if (edgesX[0] === 'left') left = Math.min(origRight - 16, left + snap.dx);
            else right = Math.max(origLeft + 16, right + snap.dx);
          }
          if (edgesY.length === 1 && snap.dy) {
            if (edgesY[0] === 'top') top = Math.min(origBottom - 16, top + snap.dy);
            else bottom = Math.max(origTop + 16, bottom + snap.dy);
          }
          this.snapGuides = snap.guides;
        }

        // World-anchored rotated resize: pin the OPPOSITE edge/corner in world space
        // so resizing NEVER reverses, flips, or drifts at ANY angle (0°–360°)!
        if (rot) {
          const nw = right - left;
          const nh = bottom - top;
          const anchorOldX = h.includes('w') ? origRight : h.includes('e') ? origLeft : o.cx;
          const anchorOldY = h.includes('n') ? origBottom : h.includes('s') ? origTop : o.cy;
          const anchorWorld = rotatePoint(anchorOldX, anchorOldY, o.cx, o.cy, rot);

          // New local anchor relative to the new unrotated center (0, 0)
          const offX = h.includes('w') ? nw / 2 : h.includes('e') ? -nw / 2 : 0;
          const offY = h.includes('n') ? nh / 2 : h.includes('s') ? -nh / 2 : 0;
          const cos = Math.cos(rot);
          const sin = Math.sin(rot);
          // Solve: newCenter + rotate(off, rot) = anchorWorld
          const newCx = anchorWorld.x - (offX * cos - offY * sin);
          const newCy = anchorWorld.y - (offX * sin + offY * cos);

          left = newCx - nw / 2;
          right = newCx + nw / 2;
          top = newCy - nh / 2;
          bottom = newCy + nh / 2;
        }

        const flipX = o.x1 > o.x2;
        const flipY = o.y1 > o.y2;
        sh.x1 = flipX ? right : left;
        sh.x2 = flipX ? left : right;
        sh.y1 = flipY ? bottom : top;
        sh.y2 = flipY ? top : bottom;
      }
      this.redrawInk();
      this.redrawOverlay();
      this.emitShapeSelection();
      return;
    }

    if (this.lassoAction && e.pointerId === this.lassoAction.pointerId && this.selection) {
      const pt = this.clientToPage(e.clientX, e.clientY);
      this.snapGuides = [];
      if (this.lassoAction.mode === 'drag') {
        // Pure origin-relative drag (fixes cumulative snap locking bug completely!)
        const act = this.lassoAction;
        let dx = pt.x - act.startPt.x;
        let dy = pt.y - act.startPt.y;
        const ob = act.origBounds;
        if (ob && store.snapAlignment && !e.altKey) {
          const snap = this.computeSnapGuides(
            { left: ob.x + dx, right: ob.x + ob.w + dx, top: ob.y + dy, bottom: ob.y + ob.h + dy },
            { excludeShapeIds: this.selection.shapeIds, excludeItemIds: this.selection.itemIds }
          );
          dx += snap.dx;
          dy += snap.dy;
          this.snapGuides = snap.guides;
        }
        for (const orig of act.origStrokes) {
          const t = this.page.strokes.find((s) => s.id === orig.id);
          if (!t) continue;
          t.points = orig.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy }));
        }
        for (const orig of act.origShapes) {
          const t = this.page.shapes.find((sh) => sh.id === orig.id);
          if (!t) continue;
          t.x1 = orig.x1 + dx; t.y1 = orig.y1 + dy;
          t.x2 = orig.x2 + dx; t.y2 = orig.y2 + dy;
        }
        for (const orig of act.origItems) {
          const t = this.page.items.find((it) => it.id === orig.id);
          if (!t) continue;
          t.x = orig.x + dx; t.y = orig.y + dy;
        }
      } else if (this.lassoAction.mode === 'resize') {
        const ob = this.lassoAction.origBounds;
        const scale = Math.max(0.15, (((pt.x - ob.x) / Math.max(10, ob.w)) + ((pt.y - ob.y) / Math.max(10, ob.h))) * 0.5);
        for (const orig of this.lassoAction.origStrokes) {
          const t = this.page.strokes.find((s) => s.id === orig.id);
          if (!t) continue;
          t.size = Math.max(1, orig.size * scale);
          t.points = orig.points.map((p) => ({ ...p, x: ob.x + (p.x - ob.x) * scale, y: ob.y + (p.y - ob.y) * scale }));
        }
        for (const orig of this.lassoAction.origShapes) {
          const t = this.page.shapes.find((sh) => sh.id === orig.id);
          if (!t) continue;
          t.x1 = ob.x + (orig.x1 - ob.x) * scale; t.y1 = ob.y + (orig.y1 - ob.y) * scale;
          t.x2 = ob.x + (orig.x2 - ob.x) * scale; t.y2 = ob.y + (orig.y2 - ob.y) * scale;
          t.size = Math.max(1, orig.size * scale);
        }
        for (const orig of this.lassoAction.origItems) {
          const t = this.page.items.find((it) => it.id === orig.id);
          if (!t) continue;
          t.x = ob.x + (orig.x - ob.x) * scale; t.y = ob.y + (orig.y - ob.y) * scale;
          t.w = Math.max(36, orig.w * scale); t.h = Math.max(24, orig.h * scale);
          if (t.type === 'text') t.fontSize = Math.max(10, Math.round((orig.fontSize || 18) * scale));
        }
      }
      this.selection.bounds = this.computeSelectionBounds();
      this.redrawInk();
      this.mediaLayer.render();
      this.redrawOverlay();
      this.emitSelection();
      return;
    }

    if (!this.drawSession || e.pointerId !== this.drawSession.pointerId) return;

    if (this.drawSession.mode === 'stroke') {
      const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
      const pts = this.drawSession.stroke.points;
      const stab = this.drawSession.stabilizer;
      const nowBase = Date.now();
      const ruler = this.drawSession.rulerLock ? this.getRuler() : null;
      const prevTs = pts.length ? (pts[pts.length - 1].t || nowBase) : nowBase;
      const lastRawTs = e.timeStamp ? Math.round(e.timeStamp) : nowBase;
      const span = Math.max(coalesced.length * 2, lastRawTs - prevTs);
      for (let idx = 0; idx < coalesced.length; idx++) {
        const ce = coalesced[idx];
        let rawPt;
        if (ruler && this.drawSession.rulerLock) {
          const pr = ruler.projectOntoEdge(ce.clientX, ce.clientY, this.drawSession.rulerLock);
          rawPt = this.clientToPage(pr.clientX, pr.clientY);
        } else {
          rawPt = this.clientToPage(ce.clientX, ce.clientY);
        }
        const p = ce.pointerType === 'pen' ? (ce.pressure > 0 ? ce.pressure : 0.45) : 0.52;
        const tx = (ce.pointerType === 'pen' && ce.tiltX) ? Math.round(ce.tiltX) : 0;
        const ty = (ce.pointerType === 'pen' && ce.tiltY) ? Math.round(ce.tiltY) : 0;
        // Spread monotonic timestamps across coalesced bursts so velocity & One-Euro filter stay silky smooth!
        const ts = coalesced.length > 1
          ? Math.round(prevTs + (span * (idx + 1)) / coalesced.length)
          : Math.max(prevTs + 1, lastRawTs);
        this.drawSession.rawLastPt = { x: rawPt.x, y: rawPt.y, p, t: ts, ...(tx || ty ? { tx, ty } : {}) };
        const sm = stab.filter(rawPt.x, rawPt.y, p, ts);
        const last = pts[pts.length - 1];
        // Zoom-aware sub-pixel sampling so writing small letters while zoomed IN stays silky smooth!
        const minGap = 0.65 / Math.max(0.6, this.zoom);
        if (!last || Math.hypot(sm.x - last.x, sm.y - last.y) >= minGap) {
          pts.push({ x: sm.x, y: sm.y, p: sm.p, t: ts, ...(tx || ty ? { tx, ty } : {}) });
        }
      }
      // Capture browser-predicted next nib point(s) for ultra-low-latency live preview only
      if (typeof e.getPredictedEvents === 'function' && !ruler) {
        const predicted = e.getPredictedEvents().slice(0, 2);
        this.drawSession.predictedPts = predicted.map((pe) => {
          const ppt = this.clientToPage(pe.clientX, pe.clientY);
          const pp = pe.pointerType === 'pen' ? (pe.pressure > 0 ? pe.pressure : 0.45) : 0.52;
          return { x: ppt.x, y: ppt.y, p: pp, t: pe.timeStamp ? Math.round(pe.timeStamp) : lastRawTs + 8 };
        });
      } else {
        this.drawSession.predictedPts = null;
      }
      this.scheduleShapeSnap();
      this.scheduleLiveRedraw();
    } else if (this.drawSession.mode === 'shape') {
      const pt = this.clientToPage(e.clientX, e.clientY);
      const sh = this.drawSession.shape;
      const dist = Math.hypot(pt.x - sh.x1, pt.y - sh.y1);
      if (!this.drawSession.dragged && dist >= 6 / Math.max(0.5, this.zoom)) {
        this.drawSession.dragged = true;
        // As soon as user drags a new shape (even inside a selected outer shape!), clear old selection
        if (this.selectedShapeId) this.clearShapeSelection();
      }
      if (!this.drawSession.dragged) return;

      if (LINE_ONLY_SHAPES.has(sh.shape)) {
        // Lines snap dead-straight to 0°/90° within 4° (Alt bypasses), or exact 15° steps with Shift
        const sn = this.snapLineEndpoint(sh.x1, sh.y1, pt.x, pt.y, e.shiftKey, store.snapAlignment && !e.altKey);
        sh.x2 = sn.x;
        sh.y2 = sn.y;
        const prevHadGuides = this.snapGuides.length > 0;
        this.snapGuides = sn.guide ? [sn.guide] : [];
        if (prevHadGuides || this.snapGuides.length > 0) this.redrawOverlay();
      } else {
        sh.x2 = pt.x;
        sh.y2 = pt.y;
        if (e.shiftKey) {
          const dx = pt.x - sh.x1;
          const dy = pt.y - sh.y1;
          const s = Math.max(Math.abs(dx), Math.abs(dy));
          sh.x2 = sh.x1 + Math.sign(dx || 1) * s;
          sh.y2 = sh.y1 + Math.sign(dy || 1) * s;
        }
      }
      this.redrawLive();
    } else if (this.drawSession.mode === 'tape') {
      const pt = this.clientToPage(e.clientX, e.clientY);
      const tp = this.drawSession.tape;
      if (!this.drawSession.dragged && Math.hypot(pt.x - tp.x1, pt.y - tp.y1) >= 8) {
        this.drawSession.dragged = true;
      }
      if (!this.drawSession.dragged) return;
      const sn = this.snapLineEndpoint(tp.x1, tp.y1, pt.x, pt.y, e.shiftKey, true);
      tp.x2 = sn.x;
      tp.y2 = sn.y;
      this.redrawLive();
    } else if (this.drawSession.mode === 'lasso') {
      this.drawSession.poly.push(this.clientToPage(e.clientX, e.clientY));
      this.redrawLive();
    } else if (this.drawSession.mode === 'eraser') {
      const pt = this.clientToPage(e.clientX, e.clientY);
      this.performErase(pt);
      this.redrawOverlay(pt);
    }
  }

  handlePointerUp(e) {
    if (this._readTapeTap && e.pointerId === this._readTapeTap.pointerId) {
      const tap = this._readTapeTap;
      this._readTapeTap = null;
      if (this.readMode && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) <= 8) {
        const hitTp = (this.page.tapes || []).find((tp) => tp.id === tap.tapeId);
        if (hitTp) {
          hitTp.revealed = !hitTp.revealed;
          this.redrawInk();
          this.onChange(this);
        }
      }
      return;
    }
    if (this.laserActive && e.pointerId === this.laserActive.pointerId) {
      this.laserDot = null;
      this.laserActive = null;
      this.ensureLaserLoop();
      return;
    }

    if (this.shapeAction && e.pointerId === this.shapeAction.pointerId) {
      this.shapeAction = null;
      this.snapGuides = [];
      this.redrawOverlay();
      this.onChange(this);
      return;
    }

    if (this.lassoAction && e.pointerId === this.lassoAction.pointerId) {
      this.lassoAction = null;
      this.snapGuides = [];
      this.redrawOverlay();
      this.onChange(this);
      return;
    }

    if (!this.drawSession || e.pointerId !== this.drawSession.pointerId) return;
    clearTimeout(this.snapTimer);
    const session = this.drawSession;
    this.drawSession = null;

    if (session.mode === 'stroke') {
      // Tail catch-up: smoothly connect to exact stylus lift point so letters never end short!
      const pts = session.stroke.points;
      if (session.rawLastPt && pts.length > 0) {
        const last = pts[pts.length - 1];
        const gap = Math.hypot(session.rawLastPt.x - last.x, session.rawLastPt.y - last.y);
        if (gap > 1.2 && gap < 60) {
          pts.push({
            x: last.x + (session.rawLastPt.x - last.x) * 0.55,
            y: last.y + (session.rawLastPt.y - last.y) * 0.55,
            p: (last.p + session.rawLastPt.p) * 0.5,
            t: session.rawLastPt.t
          });
          pts.push(session.rawLastPt);
        }
      }
      session.stroke.points = simplifyAndSmooth(pts, store.inkStabilization ?? 15);
      // Fast O(1) undo delta (zero deepClone stall between letters!)
      if (this.onStrokeAdded) {
        this.onStrokeAdded(this, session.stroke);
      } else {
        this.onBeforeMutate(this);
      }
      this.page.strokes.push(session.stroke);
      // Fast O(1) incremental draw (0.2ms instead of redrawing 500+ strokes!)
      this.appendStrokeToInk(session.stroke);
      this.liveDirty = false;
      if (this.liveRaf) { cancelAnimationFrame(this.liveRaf); this.liveRaf = null; }
      this.redrawLive();
      this.onChange(this);
    } else if (session.mode === 'shape') {
      const sh = session.shape;
      this.snapGuides = [];
      if (session.dragged && Math.hypot(sh.x2 - sh.x1, sh.y2 - sh.y1) > 8) {
        this.onBeforeMutate(this);
        this.page.shapes.push(sh);
        this.selectedShapeId = sh.id;
        this.redrawInk();
        this.redrawOverlay();
        this.emitShapeSelection();
        this.onChange(this);
      } else if (session.deselectOnTap) {
        // User tapped outside the currently selected shape: strictly deselect without grabbing another shape!
        this.clearShapeSelection();
      } else {
        // Short tap (< 6px drag) while deselected: select topmost border hit (without moving);
        // double-tapping a closed shape opens its centered text label editor!
        const hit = this.findShapeAtPoint(session.startPt || { x: sh.x1, y: sh.y1 }, false);
        if (hit) {
          const now = Date.now();
          if (this._lastShapeTap.id === hit.id && now - this._lastShapeTap.time < 420 && !LINE_ONLY_SHAPES.has(hit.shape)) {
            this._lastShapeTap = { id: null, time: 0 };
            this.selectShape(hit.id);
            this.onEditShapeLabel(hit, this);
          } else {
            this._lastShapeTap = { id: hit.id, time: now };
            this.selectShape(hit.id);
          }
        } else {
          this._lastShapeTap = { id: null, time: 0 };
          this.clearShapeSelection();
        }
      }
      this.redrawLive();
    } else if (session.mode === 'tape') {
      if (session.dragged && Math.hypot(session.tape.x2 - session.tape.x1, session.tape.y2 - session.tape.y1) >= 16) {
        this.onBeforeMutate(this);
        this.page.tapes = this.page.tapes || [];
        this.page.tapes.push(session.tape);
        this.redrawInk();
        this.onChange(this);
      } else {
        const hitTp = this.findTapeAtPoint(session.startPt, 6 / Math.max(0.4, this.zoom));
        if (hitTp) {
          hitTp.revealed = !hitTp.revealed;
          this.redrawInk();
          this.onChange(this);
        }
      }
      this.redrawLive();
    } else if (session.mode === 'lasso') {
      const poly = session.poly;
      if (poly.length >= 3) {
        const strokeIds = new Set(this.page.strokes.filter((s) => strokeInPolygon(s, poly)).map((s) => s.id));
        const shapeIds = new Set(this.page.shapes.filter((sh) => shapeInPolygon(sh, poly)).map((sh) => sh.id));
        const itemIds = new Set(this.page.items.filter((it) => itemInPolygon(it, poly)).map((it) => it.id));
        // Auto-expand selection to include all members sharing a groupId!
        const gids = new Set();
        for (const s of this.page.strokes) if (strokeIds.has(s.id) && s.groupId) gids.add(s.groupId);
        for (const sh of this.page.shapes) if (shapeIds.has(sh.id) && sh.groupId) gids.add(sh.groupId);
        for (const it of this.page.items) if (itemIds.has(it.id) && it.groupId) gids.add(it.groupId);
        if (gids.size) {
          for (const s of this.page.strokes) if (s.groupId && gids.has(s.groupId)) strokeIds.add(s.id);
          for (const sh of this.page.shapes) if (sh.groupId && gids.has(sh.groupId)) shapeIds.add(sh.id);
          for (const it of this.page.items) if (it.groupId && gids.has(it.groupId)) itemIds.add(it.id);
        }
        if (strokeIds.size || shapeIds.size || itemIds.size) {
          this.selection = { strokeIds, shapeIds, itemIds, bounds: null };
          this.selection.bounds = this.computeSelectionBounds();
          this.emitSelection();
        } else {
          this.clearSelection();
        }
      }
      this.redrawLive();
      this.redrawOverlay();
    } else if (session.mode === 'eraser') {
      if (session.changed) this.onChange(this);
      this.redrawOverlay();
    }
  }

  performErase(pt) {
    const r = Math.max(8, store.tool.eraser.size * 0.6);
    let changed = false;

    if (store.tool.eraser.mode === 'stroke') {
      // Stroke Eraser: removes entire touched stroke or shape cleanly
      const before = this.page.strokes.length;
      this.page.strokes = this.page.strokes.filter((s) => !hitTestStroke(s, pt.x, pt.y, r));
      if (this.page.strokes.length !== before) changed = true;

      const beforeSh = this.page.shapes.length;
      this.page.shapes = this.page.shapes.filter((sh) => !hitTestShape(sh, pt.x, pt.y, r));
      if (this.page.shapes.length !== beforeSh) {
        changed = true;
        if (this.selectedShapeId && !this.page.shapes.some((s) => s.id === this.selectedShapeId)) {
          this.clearShapeSelection();
        }
      }
    } else {
      // Area Eraser: erase ONLY where the eraser touches — for BOTH strokes AND shapes!
      const next = [];
      for (const s of this.page.strokes) {
        const parts = splitStrokeByEraser(s, pt.x, pt.y, r);
        if (parts.length !== 1 || parts[0] !== s) changed = true;
        next.push(...parts);
      }

      const remainingShapes = [];
      for (const sh of this.page.shapes || []) {
        // Fast bbox pre-check first
        const sb = getShapeBounds(sh);
        const padR = sh.rotation ? Math.hypot(sb.w, sb.h) * 0.5 : 0;
        if (sb && pt.x >= sb.x - r - padR && pt.x <= sb.x + sb.w + r + padR && pt.y >= sb.y - r - padR && pt.y <= sb.y + sb.h + r + padR) {
          const outlines = shapeToOutlineStrokes(sh);
          let splitAny = false;
          const surviving = [];
          for (const outSt of outlines) {
            const parts = splitStrokeByEraser(outSt, pt.x, pt.y, r);
            if (parts.length !== 1 || parts[0] !== outSt) splitAny = true;
            surviving.push(...parts);
          }
          if (splitAny) {
            changed = true;
            next.push(...surviving);
            if (this.selectedShapeId === sh.id) this.clearShapeSelection();
            continue;
          }
        }
        remainingShapes.push(sh);
      }
      this.page.strokes = next;
      this.page.shapes = remainingShapes;
    }

    // Allow erasing study reveal-tape strips in either eraser mode
    if (this.page.tapes?.length) {
      const beforeTp = this.page.tapes.length;
      this.page.tapes = this.page.tapes.filter((tp) => distToSegment(pt.x, pt.y, tp.x1, tp.y1, tp.x2, tp.y2) > (tp.width || 28) * 0.5 + r);
      if (this.page.tapes.length !== beforeTp) changed = true;
    }

    if (changed) {
      if (this.drawSession) this.drawSession.changed = true;
      this.redrawInk();
    }
  }
}

