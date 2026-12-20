// Rock-solid per-page Canvas Controller for continuous vertical scrolling (Samsung Notes style)
// Zero unwanted page drift, native vertical scroll, stylus pressure ink, lasso, shapes, and fading Laser Pen.
import { store } from '../state.js';
import { uid, clamp, deepClone, el, showToast } from '../utils.js';
import { drawStroke, simplifyAndSmooth, StrokeStabilizer } from './ink.js';
import { drawShape, recognizeFreehandShape } from './shapes.js';
import {
  getStrokeBounds,
  getShapeBounds,
  unionBounds,
  hitTestStroke,
  hitTestShape,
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
    this.onChange = opts.onChange || (() => {});
    this.onSelectionChange = opts.onSelectionChange || (() => {});
    this.onFocus = opts.onFocus || (() => {});
    this.onDuplicatePage = opts.onDuplicatePage || (() => {});
    this.onDeletePage = opts.onDeletePage || (() => {});

    this.drawSession = null;
    this.snapTimer = null;
    this.selection = null;
    this.lassoAction = null;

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
    this.bgCanvas = el('canvas');
    this.inkCanvas = el('canvas');
    this.mediaLayerEl = el('div', { class: 'media-layer' });
    this.liveCanvas = el('canvas');
    this.overlayCanvas = el('canvas');
    this.laserCanvas = el('canvas', { class: 'canvas-laser' });

    this.sheetEl = el('div', {
      class: `page-sheet ${this.page.infinite ? 'infinite' : ''}`,
      style: {
        width: `${this.page.width}px`,
        height: `${this.page.height}px`
      }
    }, [
      this.bgCanvas,
      this.inkCanvas,
      this.mediaLayerEl,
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
    renderInkLayer(this.inkCanvas, this.page, this.renderDpr);
  }

  redrawLive() {
    const ctx = sizeCanvasDpr(this.liveCanvas, this.page.width, this.page.height, this.renderDpr);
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
      this.drawSession = {
        mode: 'shape',
        pointerId: e.pointerId,
        shape: {
          id: uid('sh'),
          shape: store.tool.shape.kind,
          lineType: store.tool.shape.lineType || 'solid',
          x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y,
          color: store.tool.shape.color,
          size: store.tool.shape.size,
          fill: store.tool.shape.filled ? `${store.tool.shape.color}22` : 'none',
          opacity: 1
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

    if (this.lassoAction && e.pointerId === this.lassoAction.pointerId && this.selection) {
      const pt = this.clientToPage(e.clientX, e.clientY);
      if (this.lassoAction.mode === 'drag') {
        const dx = pt.x - this.lassoAction.lastPt.x;
        const dy = pt.y - this.lassoAction.lastPt.y;
        this.lassoAction.lastPt = pt;
        for (const s of this.page.strokes) if (this.selection.strokeIds.has(s.id)) s.points.forEach((p) => { p.x += dx; p.y += dy; });
        for (const sh of this.page.shapes) if (this.selection.shapeIds.has(sh.id)) { sh.x1 += dx; sh.y1 += dy; sh.x2 += dx; sh.y2 += dy; }
        for (const it of this.page.items) if (this.selection.itemIds.has(it.id)) { it.x += dx; it.y += dy; }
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
        if (!last || Math.hypot(sm.x - last.x, sm.y - last.y) >= 0.85) {
          pts.push({ x: sm.x, y: sm.y, p: sm.p, t: ts });
        }
      }
      this.scheduleShapeSnap();
      this.redrawLive();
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

    if (this.lassoAction && e.pointerId === this.lassoAction.pointerId) {
      this.lassoAction = null;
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
      this.onBeforeMutate(this);
      session.stroke.points = simplifyAndSmooth(pts, store.inkStabilization ?? 35);
      this.page.strokes.push(session.stroke);
      this.redrawInk();
      this.redrawLive();
      this.onChange(this);
    } else if (session.mode === 'shape') {
      const sh = session.shape;
      if (Math.hypot(sh.x2 - sh.x1, sh.y2 - sh.y1) > 6) {
        this.onBeforeMutate(this);
        this.page.shapes.push(sh);
        this.redrawInk();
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
      const before = this.page.strokes.length;
      this.page.strokes = this.page.strokes.filter((s) => !hitTestStroke(s, pt.x, pt.y, r));
      if (this.page.strokes.length !== before) changed = true;
    } else {
      const next = [];
      for (const s of this.page.strokes) {
        const parts = splitStrokeByEraser(s, pt.x, pt.y, r);
        if (parts.length !== 1 || parts[0] !== s) changed = true;
        next.push(...parts);
      }
      this.page.strokes = next;
    }
    const beforeSh = this.page.shapes.length;
    this.page.shapes = this.page.shapes.filter((sh) => !hitTestShape(sh, pt.x, pt.y, r));
    if (this.page.shapes.length !== beforeSh) changed = true;

    if (changed) {
      if (this.drawSession) this.drawSession.changed = true;
      this.redrawInk();
    }
  }
}

