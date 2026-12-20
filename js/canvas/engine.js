// Interactive Canvas Engine — Stylus pressure, palm rejection, pinch-zoom, lasso & undo/redo
import { store } from '../state.js';
import { uid, clamp, deepClone, showToast } from '../utils.js';
import { drawStroke, simplifyAndSmooth } from './ink.js';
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

const MAX_HISTORY = 60;

export class CanvasEngine {
  constructor(opts) {
    this.stageEl = opts.stageEl;
    this.viewportEl = opts.viewportEl;
    this.sheetEl = opts.sheetEl;
    this.bgCanvas = opts.bgCanvas;
    this.inkCanvas = opts.inkCanvas;
    this.liveCanvas = opts.liveCanvas;
    this.overlayCanvas = opts.overlayCanvas;
    this.onChange = opts.onChange || (() => {});
    this.onZoomChange = opts.onZoomChange || (() => {});
    this.onSelectionChange = opts.onSelectionChange || (() => {});
    this.onHistoryChange = opts.onHistoryChange || (() => {});
    this.onRequestTextBox = opts.onRequestTextBox || (() => {});
    this.onMediaRedraw = opts.onMediaRedraw || (() => {});

    this.page = null;
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.history = [];
    this.redoStack = [];

    // Active pointer tracking
    this.activeTouches = new Map();
    this.gesture = null; // pinch/pan state
    this.twoFingerTapCandidate = null;
    this.drawSession = null;
    this.snapTimer = null;

    // Lasso selection
    this.selection = null; // { strokeIds, shapeIds, itemIds, bounds }
    this.lassoAction = null; // drag | resize

    this.bindEvents();
  }

  get renderDpr() {
    // Boost sharpness slightly when zoomed in, capped for tablet/mobile RAM (especially on infinite canvases!)
    const maxDim = this.page ? Math.max(this.page.width, this.page.height) : 1200;
    const cap = maxDim > 2200 ? 1.15 : 2.5;
    return clamp(this.dpr * Math.min(this.zoom, 1.8), 1, cap);
  }

  async setPage(page, resetHistory = true) {
    this.page = page;
    this.selection = null;
    this.drawSession = null;
    this.onSelectionChange(null);

    if (resetHistory) {
      this.history = [];
      this.redoStack = [];
      this.emitHistory();
    }

    this.sheetEl.classList.toggle('infinite', !!page.infinite);
    this.stageEl.classList.toggle('infinite-stage', !!page.infinite);
    this.sheetEl.style.width = `${page.width}px`;
    this.sheetEl.style.height = `${page.height}px`;

    await renderBackgroundLayer(this.bgCanvas, page, this.renderDpr);
    this.redrawInk();
    this.redrawLive();
    this.redrawOverlay();
    this.onMediaRedraw();
  }

  async refreshBackground() {
    if (!this.page) return;
    await renderBackgroundLayer(this.bgCanvas, this.page, this.renderDpr);
  }

  fitToStage(padding = 32) {
    if (!this.page) return;
    const sw = this.stageEl.clientWidth || 800;
    const sh = this.stageEl.clientHeight || 600;
    if (this.page.infinite) {
      // Fit to drawn content if present, otherwise center neatly at 100% zoom
      const rects = [];
      for (const s of this.page.strokes || []) rects.push(getStrokeBounds(s));
      for (const shItem of this.page.shapes || []) rects.push(getShapeBounds(shItem));
      for (const it of this.page.items || []) rects.push({ x: it.x, y: it.y, w: it.w, h: it.h });
      const content = unionBounds(rects);
      if (content && content.w > 20 && content.h > 20) {
        const zx = (sw - padding * 2) / content.w;
        const zy = (sh - padding * 2) / content.h;
        this.zoom = clamp(Math.min(zx, zy, 1.35), 0.35, 3);
        this.panX = sw / 2 - (content.x + content.w / 2) * this.zoom;
        this.panY = sh / 2 - (content.y + content.h / 2) * this.zoom;
      } else {
        this.zoom = 1;
        this.panX = sw / 2 - (this.page.width / 2);
        this.panY = sh / 2 - (this.page.height / 2);
      }
      this.applyTransform();
      return;
    }
    const zx = (sw - padding * 2) / this.page.width;
    const zy = (sh - padding * 2) / this.page.height;
    this.zoom = clamp(Math.min(zx, zy, 1.25), 0.25, 4);
    this.panX = (sw - this.page.width * this.zoom) / 2;
    this.panY = Math.max(16, (sh - this.page.height * this.zoom) / 2);
    this.applyTransform();
  }

  setZoom(nextZoom, centerX = null, centerY = null) {
    const sw = this.stageEl.clientWidth;
    const sh = this.stageEl.clientHeight;
    const cx = centerX ?? sw / 2;
    const cy = centerY ?? sh / 2;
    const clamped = clamp(nextZoom, 0.25, 4);
    const px = (cx - this.panX) / this.zoom;
    const py = (cy - this.panY) / this.zoom;
    this.zoom = clamped;
    this.panX = cx - px * this.zoom;
    this.panY = cy - py * this.zoom;
    this.applyTransform();
    this.scheduleSharpRerender();
  }

  applyTransform() {
    this.viewportEl.style.transform = `translate3d(${this.panX}px, ${this.panY}px, 0) scale(${this.zoom})`;
    this.onZoomChange(this.zoom);
    if (this.selection) this.onSelectionChange(this.getSelectionScreenRect());
  }

  scheduleSharpRerender() {
    clearTimeout(this._sharpTimer);
    this._sharpTimer = setTimeout(() => {
      if (!this.page) return;
      renderBackgroundLayer(this.bgCanvas, this.page, this.renderDpr);
      this.redrawInk();
    }, 220);
  }

  clientToPage(clientX, clientY) {
    const rect = this.stageEl.getBoundingClientRect();
    return {
      x: (clientX - rect.left - this.panX) / this.zoom,
      y: (clientY - rect.top - this.panY) / this.zoom
    };
  }

  pageToStage(px, py) {
    return {
      x: px * this.zoom + this.panX,
      y: py * this.zoom + this.panY
    };
  }

  // History
  pushSnapshot() {
    if (!this.page) return;
    this.history.push({
      strokes: deepClone(this.page.strokes || []),
      shapes: deepClone(this.page.shapes || []),
      items: deepClone(this.page.items || [])
    });
    if (this.history.length > MAX_HISTORY) this.history.shift();
    this.redoStack = [];
    this.emitHistory();
  }

  undo() {
    if (!this.page || !this.history.length) return false;
    this.redoStack.push({
      strokes: deepClone(this.page.strokes || []),
      shapes: deepClone(this.page.shapes || []),
      items: deepClone(this.page.items || [])
    });
    const prev = this.history.pop();
    this.page.strokes = prev.strokes;
    this.page.shapes = prev.shapes;
    this.page.items = prev.items;
    this.clearSelection();
    this.redrawInk();
    this.onMediaRedraw();
    this.emitHistory();
    this.onChange();
    return true;
  }

  redo() {
    if (!this.page || !this.redoStack.length) return false;
    this.history.push({
      strokes: deepClone(this.page.strokes || []),
      shapes: deepClone(this.page.shapes || []),
      items: deepClone(this.page.items || [])
    });
    const next = this.redoStack.pop();
    this.page.strokes = next.strokes;
    this.page.shapes = next.shapes;
    this.page.items = next.items;
    this.clearSelection();
    this.redrawInk();
    this.onMediaRedraw();
    this.emitHistory();
    this.onChange();
    return true;
  }

  emitHistory() {
    this.onHistoryChange({ canUndo: this.history.length > 0, canRedo: this.redoStack.length > 0 });
  }

  redrawInk() {
    if (!this.page) return;
    renderInkLayer(this.inkCanvas, this.page, this.renderDpr);
  }

  redrawLive() {
    if (!this.page) return;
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
    if (!this.page) return;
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

      // Resize handle bottom-right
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

  // Selection operations
  clearSelection() {
    if (!this.selection) return;
    this.selection = null;
    this.redrawOverlay();
    this.onSelectionChange(null);
  }

  computeSelectionBounds() {
    if (!this.selection || !this.page) return null;
    const rects = [];
    const { strokeIds, shapeIds, itemIds } = this.selection;
    for (const s of this.page.strokes) if (strokeIds.has(s.id)) rects.push(getStrokeBounds(s));
    for (const sh of this.page.shapes) if (shapeIds.has(sh.id)) rects.push(getShapeBounds(sh));
    for (const it of this.page.items) if (itemIds.has(it.id)) rects.push({ x: it.x, y: it.y, w: it.w, h: it.h });
    return unionBounds(rects);
  }

  getSelectionScreenRect() {
    if (!this.selection?.bounds) return null;
    const b = this.selection.bounds;
    const p1 = this.pageToStage(b.x, b.y);
    const p2 = this.pageToStage(b.x + b.w, b.y + b.h);
    return { x: p1.x, y: p1.y, w: p2.x - p1.x, h: p2.y - p1.y, cx: (p1.x + p2.x) / 2 };
  }

  deleteSelection() {
    if (!this.selection || !this.page) return;
    this.pushSnapshot();
    const { strokeIds, shapeIds, itemIds } = this.selection;
    this.page.strokes = this.page.strokes.filter((s) => !strokeIds.has(s.id));
    this.page.shapes = this.page.shapes.filter((sh) => !shapeIds.has(sh.id));
    this.page.items = this.page.items.filter((it) => !itemIds.has(it.id));
    this.clearSelection();
    this.redrawInk();
    this.onMediaRedraw();
    this.onChange();
  }

  duplicateSelection() {
    if (!this.selection || !this.page) return;
    this.pushSnapshot();
    const off = 24;
    const nextStrokeIds = new Set();
    const nextShapeIds = new Set();
    const nextItemIds = new Set();

    const newStrokes = [];
    for (const s of this.page.strokes) {
      if (this.selection.strokeIds.has(s.id)) {
        const clone = deepClone(s);
        clone.id = uid('st');
        clone.points.forEach((p) => { p.x += off; p.y += off; });
        newStrokes.push(clone);
        nextStrokeIds.add(clone.id);
      }
    }
    this.page.strokes.push(...newStrokes);

    const newShapes = [];
    for (const sh of this.page.shapes) {
      if (this.selection.shapeIds.has(sh.id)) {
        const clone = deepClone(sh);
        clone.id = uid('sh');
        clone.x1 += off; clone.y1 += off; clone.x2 += off; clone.y2 += off;
        newShapes.push(clone);
        nextShapeIds.add(clone.id);
      }
    }
    this.page.shapes.push(...newShapes);

    const newItems = [];
    for (const it of this.page.items) {
      if (this.selection.itemIds.has(it.id)) {
        const clone = deepClone(it);
        clone.id = uid('it');
        clone.x += off; clone.y += off;
        newItems.push(clone);
        nextItemIds.add(clone.id);
      }
    }
    this.page.items.push(...newItems);

    this.selection = { strokeIds: nextStrokeIds, shapeIds: nextShapeIds, itemIds: nextItemIds, bounds: null };
    this.selection.bounds = this.computeSelectionBounds();
    this.redrawInk();
    this.onMediaRedraw();
    this.redrawOverlay();
    this.onSelectionChange(this.getSelectionScreenRect());
    this.onChange();
  }

  recolorSelection(color) {
    if (!this.selection || !this.page) return;
    this.pushSnapshot();
    for (const s of this.page.strokes) if (this.selection.strokeIds.has(s.id)) s.color = color;
    for (const sh of this.page.shapes) if (this.selection.shapeIds.has(sh.id)) sh.color = color;
    for (const it of this.page.items) if (this.selection.itemIds.has(it.id) && it.type === 'text') it.color = color;
    this.redrawInk();
    this.onMediaRedraw();
    this.onChange();
  }

  // Event Binding
  bindEvents() {
    this._onPointerDown = (e) => this.handlePointerDown(e);
    this._onPointerMove = (e) => this.handlePointerMove(e);
    this._onPointerUp = (e) => this.handlePointerUp(e);
    this._onWheel = (e) => this.handleWheel(e);
    this._onContextMenu = (e) => { if (e.target.closest('.canvas-stage')) e.preventDefault(); };

    this.stageEl.addEventListener('pointerdown', this._onPointerDown);
    window.addEventListener('pointermove', this._onPointerMove);
    window.addEventListener('pointerup', this._onPointerUp);
    window.addEventListener('pointercancel', this._onPointerUp);
    this.stageEl.addEventListener('wheel', this._onWheel, { passive: false });
    this.stageEl.addEventListener('contextmenu', this._onContextMenu);
  }

  destroy() {
    clearTimeout(this.snapTimer);
    clearTimeout(this._sharpTimer);
    this.stageEl.removeEventListener('pointerdown', this._onPointerDown);
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerup', this._onPointerUp);
    window.removeEventListener('pointercancel', this._onPointerUp);
    this.stageEl.removeEventListener('wheel', this._onWheel);
    this.stageEl.removeEventListener('contextmenu', this._onContextMenu);
  }

  shouldPanWithTouch(e) {
    if (e.pointerType !== 'touch') return false;
    if (store.tool.activeTool === 'hand') return true;
    return store.palmRejection; // When ON: finger strictly pans/zooms!
  }

  isStylusEraserButton(e) {
    if (!store.stylusEraserShortcut) return false;
    if (e.pointerType !== 'pen') return false;
    return e.button === 5 || (e.buttons & 32) === 32 || (e.buttons & 2) === 2;
  }

  handlePointerDown(e) {
    if (!this.page) return;
    // Ignore interactions that start inside interactive media controls / editable text
    if (e.target.closest('.media-item') && !this.shouldPanWithTouch(e)) return;
    if (e.target.closest('.floating-toolbar, .lasso-bar, .page-nav-pill, .audio-drawer')) return;

    // Middle mouse pan
    if (e.button === 1) {
      this.gesture = { mode: 'pan', startX: e.clientX, startY: e.clientY, startPanX: this.panX, startPanY: this.panY, pointerId: e.pointerId };
      return;
    }

    // Track touch pointers for pinch-zoom / 2-finger pan / 2-finger tap undo
    if (e.pointerType === 'touch') {
      this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY, t: Date.now() });

      if (this.activeTouches.size === 2) {
        // Cancel any single-touch drawing in progress and switch to pinch-zoom!
        if (this.drawSession && this.drawSession.pointerType === 'touch') {
          this.drawSession = null;
          this.redrawLive();
        }
        const [a, b] = [...this.activeTouches.values()];
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        this.gesture = {
          mode: 'pinch',
          startDist: Math.max(10, dist),
          startZoom: this.zoom,
          startMidX: mx,
          startMidY: my,
          startPanX: this.panX,
          startPanY: this.panY
        };
        this.twoFingerTapCandidate = { startTime: Date.now(), startDist: dist, maxMove: 0 };
        return;
      }

      if (this.shouldPanWithTouch(e)) {
        this.gesture = { mode: 'pan', startX: e.clientX, startY: e.clientY, startPanX: this.panX, startPanY: this.panY, pointerId: e.pointerId };
        return;
      }
    }

    if (e.pointerType === 'mouse' && e.button !== 0) return;

    const pt = this.clientToPage(e.clientX, e.clientY);
    const activeTool = this.isStylusEraserButton(e) ? 'eraser' : store.tool.activeTool;

    if (activeTool === 'hand') {
      this.gesture = { mode: 'pan', startX: e.clientX, startY: e.clientY, startPanX: this.panX, startPanY: this.panY, pointerId: e.pointerId };
      return;
    }

    if (activeTool === 'text') {
      this.onRequestTextBox(clamp(pt.x, 12, this.page.width - 140), clamp(pt.y, 12, this.page.height - 60));
      return;
    }

    // Lasso interaction: resize handle or drag existing selection
    if (activeTool === 'lasso' && this.selection?.bounds) {
      const b = this.selection.bounds;
      const pad = 6;
      const hx = b.x + b.w + pad;
      const hy = b.y + b.h + pad;
      if (Math.hypot(pt.x - hx, pt.y - hy) <= 18 / this.zoom) {
        this.pushSnapshot();
        this.lassoAction = {
          mode: 'resize',
          pointerId: e.pointerId,
          startPt: pt,
          origBounds: deepClone(b),
          origStrokes: deepClone(this.page.strokes.filter((s) => this.selection.strokeIds.has(s.id))),
          origShapes: deepClone(this.page.shapes.filter((sh) => this.selection.shapeIds.has(sh.id))),
          origItems: deepClone(this.page.items.filter((it) => this.selection.itemIds.has(it.id)))
        };
        return;
      }
      if (pt.x >= b.x - pad && pt.x <= b.x + b.w + pad && pt.y >= b.y - pad && pt.y <= b.y + b.h + pad) {
        this.pushSnapshot();
        this.lassoAction = {
          mode: 'drag',
          pointerId: e.pointerId,
          startPt: pt,
          lastPt: pt
        };
        return;
      }
      this.clearSelection();
    }

    if (activeTool === 'lasso') {
      this.drawSession = { mode: 'lasso', pointerId: e.pointerId, pointerType: e.pointerType, poly: [pt] };
      this.redrawLive();
      return;
    }

    if (activeTool === 'eraser') {
      this.pushSnapshot();
      this.drawSession = { mode: 'eraser', pointerId: e.pointerId, pointerType: e.pointerType, changed: false };
      this.performErase(pt);
      this.redrawOverlay(pt);
      return;
    }

    if (activeTool === 'shape') {
      this.drawSession = {
        mode: 'shape',
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        shape: {
          id: uid('sh'),
          shape: store.tool.shape.kind,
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

    // Pen / Pencil / Highlighter drawing
    const pressure = e.pointerType === 'pen' ? (e.pressure > 0 ? e.pressure : 0.45) : 0.52;
    const cfg = activeTool === 'pencil' ? store.tool.pencil : activeTool === 'highlighter' ? store.tool.highlighter : store.tool.pen;
    this.drawSession = {
      mode: 'stroke',
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      snappedShape: null,
      stroke: {
        id: uid('st'),
        tool: activeTool,
        style: activeTool === 'pen' ? cfg.style : activeTool === 'highlighter' ? 'chisel' : 'pencil',
        color: cfg.color,
        size: cfg.size,
        opacity: cfg.opacity,
        points: [{ x: pt.x, y: pt.y, p: pressure, t: Date.now() }]
      }
    };
    this.scheduleShapeSnap();
    this.redrawLive();
  }

  scheduleShapeSnap() {
    clearTimeout(this.snapTimer);
    if (!store.snapShapes || !this.drawSession || this.drawSession.mode !== 'stroke') return;
    if (this.drawSession.stroke.tool !== 'pen') return;
    this.snapTimer = setTimeout(() => {
      if (!this.drawSession || this.drawSession.mode !== 'stroke') return;
      const s = this.drawSession.stroke;
      const recognized = recognizeFreehandShape(s.points, s.color, s.size);
      if (recognized) {
        this.drawSession = {
          mode: 'shape',
          pointerId: this.drawSession.pointerId,
          pointerType: this.drawSession.pointerType,
          shape: { id: uid('sh'), ...recognized },
          snapped: true
        };
        this.redrawLive();
        showToast('Snapped to shape', 'info', 900);
      }
    }, 520);
  }

  handlePointerMove(e) {
    if (!this.page) return;
    if (e.pointerType === 'touch' && this.activeTouches.has(e.pointerId)) {
      const prev = this.activeTouches.get(e.pointerId);
      if (this.twoFingerTapCandidate) {
        this.twoFingerTapCandidate.maxMove = Math.max(
          this.twoFingerTapCandidate.maxMove,
          Math.hypot(e.clientX - prev.x, e.clientY - prev.y)
        );
      }
      this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY, t: prev.t });
    }

    // Pinch-to-zoom & 2-finger pan
    if (this.gesture?.mode === 'pinch' && this.activeTouches.size >= 2) {
      const [a, b] = [...this.activeTouches.values()];
      const dist = Math.max(10, Math.hypot(b.x - a.x, b.y - a.y));
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const rect = this.stageEl.getBoundingClientRect();
      const nextZoom = clamp(this.gesture.startZoom * (dist / this.gesture.startDist), 0.25, 4);
      const startPageX = (this.gesture.startMidX - rect.left - this.gesture.startPanX) / this.gesture.startZoom;
      const startPageY = (this.gesture.startMidY - rect.top - this.gesture.startPanY) / this.gesture.startZoom;
      this.zoom = nextZoom;
      this.panX = (mx - rect.left) - startPageX * this.zoom;
      this.panY = (my - rect.top) - startPageY * this.zoom;
      this.applyTransform();
      return;
    }

    // Single-pointer pan
    if (this.gesture?.mode === 'pan' && e.pointerId === this.gesture.pointerId) {
      this.panX = this.gesture.startPanX + (e.clientX - this.gesture.startX);
      this.panY = this.gesture.startPanY + (e.clientY - this.gesture.startY);
      this.applyTransform();
      return;
    }

    // Lasso move / resize
    if (this.lassoAction && e.pointerId === this.lassoAction.pointerId && this.selection) {
      const pt = this.clientToPage(e.clientX, e.clientY);
      if (this.lassoAction.mode === 'drag') {
        const dx = pt.x - this.lassoAction.lastPt.x;
        const dy = pt.y - this.lassoAction.lastPt.y;
        this.lassoAction.lastPt = pt;
        for (const s of this.page.strokes) {
          if (this.selection.strokeIds.has(s.id)) s.points.forEach((p) => { p.x += dx; p.y += dy; });
        }
        for (const sh of this.page.shapes) {
          if (this.selection.shapeIds.has(sh.id)) { sh.x1 += dx; sh.y1 += dy; sh.x2 += dx; sh.y2 += dy; }
        }
        for (const it of this.page.items) {
          if (this.selection.itemIds.has(it.id)) { it.x += dx; it.y += dy; }
        }
      } else if (this.lassoAction.mode === 'resize') {
        const ob = this.lassoAction.origBounds;
        const scaleX = Math.max(0.15, (pt.x - ob.x) / Math.max(10, ob.w));
        const scaleY = Math.max(0.15, (pt.y - ob.y) / Math.max(10, ob.h));
        const scale = (scaleX + scaleY) * 0.5;
        for (const orig of this.lassoAction.origStrokes) {
          const target = this.page.strokes.find((s) => s.id === orig.id);
          if (!target) continue;
          target.size = Math.max(1, orig.size * scale);
          target.points = orig.points.map((p) => ({
            ...p,
            x: ob.x + (p.x - ob.x) * scale,
            y: ob.y + (p.y - ob.y) * scale
          }));
        }
        for (const orig of this.lassoAction.origShapes) {
          const target = this.page.shapes.find((sh) => sh.id === orig.id);
          if (!target) continue;
          target.x1 = ob.x + (orig.x1 - ob.x) * scale;
          target.y1 = ob.y + (orig.y1 - ob.y) * scale;
          target.x2 = ob.x + (orig.x2 - ob.x) * scale;
          target.y2 = ob.y + (orig.y2 - ob.y) * scale;
          target.size = Math.max(1, orig.size * scale);
        }
        for (const orig of this.lassoAction.origItems) {
          const target = this.page.items.find((it) => it.id === orig.id);
          if (!target) continue;
          target.x = ob.x + (orig.x - ob.x) * scale;
          target.y = ob.y + (orig.y - ob.y) * scale;
          target.w = Math.max(36, orig.w * scale);
          target.h = Math.max(24, orig.h * scale);
          if (target.type === 'text') target.fontSize = Math.max(10, Math.round((orig.fontSize || 18) * scale));
        }
      }
      this.selection.bounds = this.computeSelectionBounds();
      this.redrawInk();
      this.onMediaRedraw();
      this.redrawOverlay();
      this.onSelectionChange(this.getSelectionScreenRect());
      return;
    }

    if (!this.drawSession || e.pointerId !== this.drawSession.pointerId) return;

    if (this.drawSession.mode === 'stroke') {
      const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
      const pts = this.drawSession.stroke.points;
      for (const ce of coalesced) {
        const pt = this.clientToPage(ce.clientX, ce.clientY);
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 1.2) {
          const p = ce.pointerType === 'pen' ? (ce.pressure > 0 ? ce.pressure : 0.45) : 0.52;
          pts.push({ x: pt.x, y: pt.y, p, t: Date.now() });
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
      const pt = this.clientToPage(e.clientX, e.clientY);
      this.drawSession.poly.push(pt);
      this.redrawLive();
    } else if (this.drawSession.mode === 'eraser') {
      const pt = this.clientToPage(e.clientX, e.clientY);
      this.performErase(pt);
      this.redrawOverlay(pt);
    }
  }

  handlePointerUp(e) {
    if (e.pointerType === 'touch') {
      const wasTwoFinger = this.activeTouches.size === 2 && this.twoFingerTapCandidate;
      this.activeTouches.delete(e.pointerId);
      if (wasTwoFinger && this.activeTouches.size < 2 && store.twoFingerUndo) {
        const elapsed = Date.now() - this.twoFingerTapCandidate.startTime;
        if (elapsed < 280 && this.twoFingerTapCandidate.maxMove < 14) {
          if (this.undo()) showToast('Undid last action', 'info', 900);
        }
        this.twoFingerTapCandidate = null;
      }
      if (this.gesture?.mode === 'pinch' && this.activeTouches.size < 2) {
        this.gesture = null;
        this.scheduleSharpRerender();
      }
    }

    if (this.gesture?.mode === 'pan' && e.pointerId === this.gesture.pointerId) {
      this.gesture = null;
      return;
    }

    if (this.lassoAction && e.pointerId === this.lassoAction.pointerId) {
      this.lassoAction = null;
      this.onChange();
      return;
    }

    if (!this.drawSession || e.pointerId !== this.drawSession.pointerId) return;
    clearTimeout(this.snapTimer);

    const session = this.drawSession;
    this.drawSession = null;

    if (session.mode === 'stroke') {
      this.pushSnapshot();
      const s = session.stroke;
      s.points = simplifyAndSmooth(s.points);
      this.page.strokes.push(s);
      this.redrawInk();
      this.redrawLive();
      this.onChange();
    } else if (session.mode === 'shape') {
      const sh = session.shape;
      if (Math.hypot(sh.x2 - sh.x1, sh.y2 - sh.y1) > 6) {
        this.pushSnapshot();
        this.page.shapes.push(sh);
        this.redrawInk();
        this.onChange();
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
          this.onSelectionChange(this.getSelectionScreenRect());
        } else {
          this.clearSelection();
        }
      }
      this.redrawLive();
      this.redrawOverlay();
    } else if (session.mode === 'eraser') {
      if (!session.changed) {
        this.history.pop();
        this.emitHistory();
      } else {
        this.onChange();
      }
      this.redrawOverlay();
    }
  }

  performErase(pt) {
    const r = Math.max(8, store.tool.eraser.size * 0.6);
    const mode = store.tool.eraser.mode;
    let changed = false;

    if (mode === 'stroke') {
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

  handleWheel(e) {
    e.preventDefault();
    const rect = this.stageEl.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) {
      const factor = Math.exp(-e.deltaY * 0.0022);
      this.setZoom(this.zoom * factor, e.clientX - rect.left, e.clientY - rect.top);
    } else {
      this.panX -= e.deltaX;
      this.panY -= e.deltaY;
      this.applyTransform();
    }
  }
}

