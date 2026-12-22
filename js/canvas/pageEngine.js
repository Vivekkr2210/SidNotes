// Rock-solid per-page Canvas Controller for continuous vertical scrolling (Samsung Notes style)
// Zero unwanted page drift, native vertical scroll, stylus pressure ink, lasso, shapes, and fading Laser Pen.
import { store } from '../state.js';
import { uid, clamp, deepClone, el, showToast } from '../utils.js';
import { drawStroke, simplifyAndSmooth, StrokeStabilizer } from './ink.js';
import { drawShape, recognizeFreehandShape, shapeToOutlineStrokes } from './shapes.js';
import {
  getStrokeBounds,
  getShapeBounds,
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
import { renderBackgroundLayer, renderInkLayer, sizeCanvasDpr } from './renderer.js';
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
    const cap = maxDim > 2200 ? 1.15 : 2.2;
    return clamp(this.dpr * Math.min(this.zoom, 1.6), 1, cap);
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
      onChange: () => this.onChange(this)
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
    this.mediaLayerEl.classList.toggle('interactive', store.tool.activeTool === 'text');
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
    // If highlighters (multiply under pen) or front-layer shapes exist, do full ordered render
    const hasFrontShapes = (this.page.shapes || []).some((sh) => sh.zOrder === 'front');
    if (stroke.tool === 'highlighter' || hasFrontShapes || !this.inkCtx || this.inkDpr !== dpr) {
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
      drawStroke(ctx, this.drawSession.stroke);
    } else if (this.drawSession.mode === 'shape' && this.drawSession.shape) {
      drawShape(ctx, this.drawSession.shape);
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

    // Selected Shape: crisp rotated bounding box + 8 resize handles + top rotate handle
    const selSh = this.getSelectedShape();
    if (selSh) {
      const geo = this.getShapeHandleGeometry(selSh);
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
   * Computes smart alignment snap delta & visible dashed guide lines against page center
   * and all other shapes/tables/text boxes/images on the page.
   */
  computeSnapGuides(movingBox, excludeShapeId = null, excludeItemIds = null) {
    const tol = 7 / Math.max(0.5, this.zoom);
    const targetsX = [{ pos: this.page.width / 2, from: 0, to: this.page.height, isPageCenter: true }];
    const targetsY = [{ pos: this.page.height / 2, from: 0, to: this.page.width, isPageCenter: true }];

    for (const other of this.page.shapes || []) {
      if (other.id === excludeShapeId) continue;
      if (this.selection?.shapeIds?.has(other.id) && excludeItemIds) continue;
      const l = Math.min(other.x1, other.x2);
      const t = Math.min(other.y1, other.y2);
      const r = Math.max(other.x1, other.x2);
      const b = Math.max(other.y1, other.y2);
      const cx = (l + r) / 2;
      const cy = (t + b) / 2;
      targetsX.push({ pos: l, from: t, to: b }, { pos: cx, from: t, to: b }, { pos: r, from: t, to: b });
      targetsY.push({ pos: t, from: l, to: r }, { pos: cy, from: l, to: r }, { pos: b, from: l, to: r });
    }
    for (const it of this.page.items || []) {
      if (excludeItemIds && excludeItemIds.has(it.id)) continue;
      const l = it.x, t = it.y, r = it.x + (it.w || 0), b = it.y + (it.h || 0);
      const cx = (l + r) / 2, cy = (t + b) / 2;
      targetsX.push({ pos: l, from: t, to: b }, { pos: cx, from: t, to: b }, { pos: r, from: t, to: b });
      targetsY.push({ pos: t, from: l, to: r }, { pos: cy, from: l, to: r }, { pos: b, from: l, to: r });
    }

    const mL = movingBox.left, mR = movingBox.right, mCx = (mL + mR) / 2;
    const mT = movingBox.top, mB = movingBox.bottom, mCy = (mT + mB) / 2;

    let bestDx = null, bestAbsX = tol, bestGuideX = null;
    for (const mv of [mL, mCx, mR]) {
      for (const tg of targetsX) {
        const d = tg.pos - mv;
        const ad = Math.abs(d);
        if (ad < bestAbsX) {
          bestAbsX = ad;
          bestDx = d;
          bestGuideX = {
            axis: 'v',
            pos: tg.pos,
            from: Math.min(mT, tg.from) - 18,
            to: Math.max(mB, tg.to) + 18,
            isPageCenter: !!tg.isPageCenter
          };
        }
      }
    }

    let bestDy = null, bestAbsY = tol, bestGuideY = null;
    for (const mv of [mT, mCy, mB]) {
      for (const tg of targetsY) {
        const d = tg.pos - mv;
        const ad = Math.abs(d);
        if (ad < bestAbsY) {
          bestAbsY = ad;
          bestDy = d;
          bestGuideY = {
            axis: 'h',
            pos: tg.pos,
            from: Math.min(mL, tg.from) - 18,
            to: Math.max(mR, tg.to) + 18,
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

  getSelectedShape() {
    if (!this.selectedShapeId) return null;
    const sh = (this.page.shapes || []).find((s) => s.id === this.selectedShapeId);
    if (!sh) {
      this.selectedShapeId = null;
      return null;
    }
    return sh;
  }

  getShapeHandleGeometry(sh) {
    const left = Math.min(sh.x1, sh.x2);
    const top = Math.min(sh.y1, sh.y2);
    const w = Math.abs(sh.x2 - sh.x1);
    const h = Math.abs(sh.y2 - sh.y1);
    const cx = left + w / 2;
    const cy = top + h / 2;
    const rotation = sh.rotation || 0;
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
    return { cx, cy, left, top, w, h, rotation, handles, rotHandle: { ...rotLocal, x: rotWorld.x, y: rotWorld.y } };
  }

  selectShape(shapeId) {
    this.selectedShapeId = shapeId;
    this.redrawOverlay();
    this.emitShapeSelection();
  }

  clearShapeSelection() {
    if (!this.selectedShapeId) return;
    this.selectedShapeId = null;
    this.redrawOverlay();
    this.onShapeSelectionChange(null, null, this);
  }

  emitShapeSelection() {
    const sh = this.getSelectedShape();
    if (!sh) {
      this.onShapeSelectionChange(null, null, this);
      return;
    }
    const left = Math.min(sh.x1, sh.x2);
    const top = Math.min(sh.y1, sh.y2);
    const w = Math.abs(sh.x2 - sh.x1);
    const h = Math.abs(sh.y2 - sh.y1);
    const rect = this.sheetEl.getBoundingClientRect();
    this.onShapeSelectionChange({
      clientCenterX: rect.left + (left + w / 2) * this.zoom,
      clientTop: rect.top + top * this.zoom,
      clientBottom: rect.top + (top + h) * this.zoom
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
    if (!this.selection) return;
    this.selection = null;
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
    }
  }

  isStylusEraserButton(e) {
    if (!store.stylusEraserShortcut || e.pointerType !== 'pen') return false;
    return e.button === 5 || (e.buttons & 32) === 32 || (e.buttons & 2) === 2;
  }

  handlePointerDown(e) {
    if (e.target.closest('.media-item')) return;
    // If a pen/stylus is actively drawing, ignore accidental palm/touch contacts completely!
    if (e.pointerType === 'touch' && this.drawSession?.pointerType === 'pen') return;
    // When palm rejection is ON or Hand tool is active, finger touch is handled by EditorView (scroll / pinch-zoom)!
    if (e.pointerType === 'touch' && (store.palmRejection || store.tool.activeTool === 'hand')) return;
    if (store.tool.activeTool === 'hand') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    this.onFocus(this);
    const pt = this.clientToPage(e.clientX, e.clientY);
    const activeTool = this.isStylusEraserButton(e) ? 'eraser' : store.tool.activeTool;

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
        this.lassoAction = { mode: 'drag', pointerId: e.pointerId, lastPt: pt };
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
      // 1. Check handles of currently selected shape first (rotate, 8 resize, or drag inside)
      const selSh = this.getSelectedShape();
      if (selSh) {
        const geo = this.getShapeHandleGeometry(selSh);
        if (Math.hypot(pt.x - geo.rotHandle.x, pt.y - geo.rotHandle.y) <= hitR) {
          this.onBeforeMutate(this);
          this.shapeAction = { mode: 'rotate', pointerId: e.pointerId, shape: selSh, cx: geo.cx, cy: geo.cy };
          return;
        }
        for (const hd of geo.handles) {
          if (Math.hypot(pt.x - hd.x, pt.y - hd.y) <= hitR) {
            this.onBeforeMutate(this);
            this.shapeAction = {
              mode: 'resize',
              handle: hd.id,
              pointerId: e.pointerId,
              shape: selSh,
              orig: { x1: selSh.x1, y1: selSh.y1, x2: selSh.x2, y2: selSh.y2, cx: geo.cx, cy: geo.cy, rotation: geo.rotation }
            };
            return;
          }
        }
        if (hitTestShape(selSh, pt.x, pt.y, 10 / this.zoom, true)) {
          this.onBeforeMutate(this);
          this.shapeAction = { mode: 'drag', pointerId: e.pointerId, shape: selSh, startPt: pt, orig: { x1: selSh.x1, y1: selSh.y1, x2: selSh.x2, y2: selSh.y2 } };
          return;
        }
        this.clearShapeSelection();
      }

      // 2. Check if user tapped an existing shape to select & edit it
      const existing = [...(this.page.shapes || [])].reverse().find((s) => hitTestShape(s, pt.x, pt.y, 10 / this.zoom, true));
      if (existing) {
        this.selectShape(existing.id);
        this.onBeforeMutate(this);
        this.shapeAction = { mode: 'drag', pointerId: e.pointerId, shape: existing, startPt: pt, orig: { x1: existing.x1, y1: existing.y1, x2: existing.x2, y2: existing.y2 } };
        return;
      }

      // 3. Otherwise start drawing a brand-new shape (always defaults zOrder: 'back' under ink!)
      const sc = store.tool.shape;
      this.drawSession = {
        mode: 'shape',
        pointerId: e.pointerId,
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
      this.redrawLive();
      return;
    }

    const pressure = e.pointerType === 'pen' ? (e.pressure > 0 ? e.pressure : 0.45) : 0.52;
    const cfg = activeTool === 'pencil' ? store.tool.pencil : activeTool === 'highlighter' ? store.tool.highlighter : store.tool.pen;
    const now = e.timeStamp ? Math.round(e.timeStamp) : Date.now();
    const stabilizer = new StrokeStabilizer(store.inkStabilization ?? 35);
    stabilizer.filter(pt.x, pt.y, pressure, now);
    this.drawSession = {
      mode: 'stroke',
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      stabilizer,
      rawLastPt: { x: pt.x, y: pt.y, p: pressure, t: now },
      stroke: {
        id: uid('st'),
        tool: activeTool,
        style: activeTool === 'pen' ? cfg.style : activeTool === 'highlighter' ? 'chisel' : 'pencil',
        lineType: cfg.lineType || 'solid',
        color: cfg.color,
        size: cfg.size,
        opacity: cfg.opacity,
        points: [{ x: pt.x, y: pt.y, p: pressure, t: now }]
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
      if (act.mode === 'drag') {
        const dx = pt.x - act.startPt.x;
        const dy = pt.y - act.startPt.y;
        sh.x1 = act.orig.x1 + dx;
        sh.y1 = act.orig.y1 + dy;
        sh.x2 = act.orig.x2 + dx;
        sh.y2 = act.orig.y2 + dy;
        // Snap shape edges & centers smoothly without cumulative stickiness
        const box = {
          left: Math.min(sh.x1, sh.x2),
          right: Math.max(sh.x1, sh.x2),
          top: Math.min(sh.y1, sh.y2),
          bottom: Math.max(sh.y1, sh.y2)
        };
        const snap = this.computeSnapGuides(box, sh.id);
        if (snap.dx) { sh.x1 += snap.dx; sh.x2 += snap.dx; }
        if (snap.dy) { sh.y1 += snap.dy; sh.y2 += snap.dy; }
        this.snapGuides = snap.guides;
      } else if (act.mode === 'rotate') {
        let ang = Math.atan2(pt.y - act.cy, pt.x - act.cx) + Math.PI / 2;
        if (e.shiftKey) {
          const step = Math.PI / 12; // 15° snap
          ang = Math.round(ang / step) * step;
        } else {
          // Subtle soft snap to 0°, 90°, 180°, 270° within 3°
          const deg = ((ang * 180) / Math.PI + 360) % 360;
          for (const target of [0, 90, 180, 270, 360]) {
            if (Math.abs(deg - target) < 3) {
              ang = (target * Math.PI) / 180;
              this.snapGuides = target % 180 === 0
                ? [{ axis: 'h', pos: act.cy, from: Math.min(sh.x1, sh.x2) - 40, to: Math.max(sh.x1, sh.x2) + 40, isPageCenter: false }]
                : [{ axis: 'v', pos: act.cx, from: Math.min(sh.y1, sh.y2) - 40, to: Math.max(sh.y1, sh.y2) + 40, isPageCenter: false }];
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

        // Smart alignment guides while resizing unrotated shapes
        if (!rot) {
          const snap = this.computeSnapGuides({ left, right, top, bottom }, sh.id);
          if (h.includes('w') && Math.abs(snap.dx) > 0) {
            const gX = snap.guides.find((g) => g.axis === 'v');
            if (gX && Math.abs(left - gX.pos) < 8) left = gX.pos;
          } else if (h.includes('e') && Math.abs(snap.dx) > 0) {
            const gX = snap.guides.find((g) => g.axis === 'v');
            if (gX && Math.abs(right - gX.pos) < 8) right = gX.pos;
          }
          if (h.includes('n') && Math.abs(snap.dy) > 0) {
            const gY = snap.guides.find((g) => g.axis === 'h');
            if (gY && Math.abs(top - gY.pos) < 8) top = gY.pos;
          } else if (h.includes('s') && Math.abs(snap.dy) > 0) {
            const gY = snap.guides.find((g) => g.axis === 'h');
            if (gY && Math.abs(bottom - gY.pos) < 8) bottom = gY.pos;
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
        const dx = pt.x - this.lassoAction.lastPt.x;
        const dy = pt.y - this.lassoAction.lastPt.y;
        this.lassoAction.lastPt = pt;
        for (const s of this.page.strokes) if (this.selection.strokeIds.has(s.id)) s.points.forEach((p) => { p.x += dx; p.y += dy; });
        for (const sh of this.page.shapes) if (this.selection.shapeIds.has(sh.id)) { sh.x1 += dx; sh.y1 += dy; sh.x2 += dx; sh.y2 += dy; }
        for (const it of this.page.items) if (this.selection.itemIds.has(it.id)) { it.x += dx; it.y += dy; }
        const nb = this.computeSelectionBounds();
        if (nb) {
          const snap = this.computeSnapGuides({ left: nb.x, right: nb.x + nb.w, top: nb.y, bottom: nb.y + nb.h }, null, this.selection.itemIds);
          if (snap.dx || snap.dy) {
            for (const s of this.page.strokes) if (this.selection.strokeIds.has(s.id)) s.points.forEach((p) => { p.x += snap.dx; p.y += snap.dy; });
            for (const sh of this.page.shapes) if (this.selection.shapeIds.has(sh.id)) { sh.x1 += snap.dx; sh.y1 += snap.dy; sh.x2 += snap.dx; sh.y2 += snap.dy; }
            for (const it of this.page.items) if (this.selection.itemIds.has(it.id)) { it.x += snap.dx; it.y += snap.dy; }
          }
          this.snapGuides = snap.guides;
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
      for (let idx = 0; idx < coalesced.length; idx++) {
        const ce = coalesced[idx];
        const rawPt = this.clientToPage(ce.clientX, ce.clientY);
        const p = ce.pointerType === 'pen' ? (ce.pressure > 0 ? ce.pressure : 0.45) : 0.52;
        const ts = ce.timeStamp ? Math.round(ce.timeStamp) : (nowBase + idx);
        this.drawSession.rawLastPt = { x: rawPt.x, y: rawPt.y, p, t: ts };
        const sm = stab.filter(rawPt.x, rawPt.y, p, ts);
        const last = pts[pts.length - 1];
        // Zoom-aware sub-pixel sampling so writing small letters while zoomed IN stays silky smooth!
        const minGap = 0.8 / Math.max(0.6, this.zoom);
        if (!last || Math.hypot(sm.x - last.x, sm.y - last.y) >= minGap) {
          pts.push({ x: sm.x, y: sm.y, p: sm.p, t: ts });
        }
      }
      this.scheduleShapeSnap();
      this.scheduleLiveRedraw();
    } else if (this.drawSession.mode === 'shape') {
      const pt = this.clientToPage(e.clientX, e.clientY);
      this.drawSession.shape.x2 = pt.x;
      this.drawSession.shape.y2 = pt.y;
      if (e.shiftKey) {
        const dx = pt.x - this.drawSession.shape.x1;
        const dy = pt.y - this.drawSession.shape.y1;
        const s = Math.max(Math.abs(dx), Math.abs(dy));
        this.drawSession.shape.x2 = this.drawSession.shape.x1 + Math.sign(dx || 1) * s;
        this.drawSession.shape.y2 = this.drawSession.shape.y1 + Math.sign(dy || 1) * s;
      }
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
      if (Math.hypot(sh.x2 - sh.x1, sh.y2 - sh.y1) > 8) {
        this.onBeforeMutate(this);
        this.page.shapes.push(sh);
        this.selectedShapeId = sh.id;
        this.redrawInk();
        this.redrawOverlay();
        this.emitShapeSelection();
        this.onChange(this);
      }
      this.redrawLive();
    } else if (session.mode === 'lasso') {
      const poly = session.poly;
      if (poly.length >= 3) {
        const strokeIds = new Set(this.page.strokes.filter((s) => strokeInPolygon(s, poly)).map((s) => s.id));
        const shapeIds = new Set(this.page.shapes.filter((sh) => shapeInPolygon(sh, poly)).map((sh) => sh.id));
        const itemIds = new Set(this.page.items.filter((it) => itemInPolygon(it, poly)).map((it) => it.id));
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

    if (changed) {
      if (this.drawSession) this.drawSession.changed = true;
      this.redrawInk();
    }
  }
}

