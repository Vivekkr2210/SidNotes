// Lightweight reactive state & event emitter for SidNotes
import { getAllPrefs, setPref } from './db.js';

export const DEFAULT_COLOR_PALETTE = [
  '#111827', '#3B6EF5', '#DC2626', '#16A34A', '#D97706', '#7C3AED', '#0D9488', '#EC4899', '#64748B', '#FFFFFF'
];

export const DEFAULT_HIGHLIGHT_PALETTE = [
  '#FDE047', '#86EFAC', '#93C5FD', '#F9A8D4', '#FDBA74', '#C4B5FD'
];

export const DEFAULT_LASER_PALETTE = [
  '#FF2D55', '#00E5FF', '#39FF14', '#BF5AF2', '#FF9F0A'
];

export const FOLDER_COLORS = [
  '#3B6EF5', '#8B5CF6', '#0D9488', '#16A34A', '#D97706', '#DC2626', '#EC4899', '#64748B'
];

export const defaultToolState = {
  activeTool: 'pen', // pen | pencil | highlighter | eraser | lasso | shape | text | hand
  pen: {
    style: 'fountain', // fountain | ballpoint | brush | calligraphy
    lineType: 'solid', // solid | dashed | dotted | dashdot
    color: '#111827',
    size: 4,
    opacity: 1
  },
  pencil: {
    lineType: 'solid',
    color: '#334155',
    size: 5,
    opacity: 0.85
  },
  highlighter: {
    lineType: 'solid',
    color: '#FDE047',
    size: 24,
    opacity: 0.42
  },
  eraser: {
    mode: 'area', // area (erase where touched) | stroke (delete whole stroke/shape)
    size: 24
  },
  shape: {
    kind: 'rect', // 18 shapes in shapes.js
    mode: 'draw', // draw (drag always creates new shape, even inside others) | select (drag moves any shape)
    lineType: 'solid',
    color: '#3B6EF5',
    fillMode: 'none', // none | tint | solid
    fillColor: '#3B6EF5',
    size: 3.5,
    opacity: 1,
    cornerRadius: 16,
    zOrder: 'back',   // back (under ink) | front
    filled: false
  },
  laser: {
    mode: 'trail', // trail | dot
    color: '#FF2D55',
    size: 6
  },
  tape: {
    color: '#6366F1',
    size: 28
  }
};

const listeners = new Map();

export const store = {
  theme: 'light',
  palmRejection: true,       // true = pen draws, finger pans/zooms
  stylusEraserShortcut: true, // S Pen button / tail tip switches to eraser
  twoFingerUndo: true,       // 2-finger tap to undo
  snapShapes: true,          // hold briefly / quick straight-line hint
  snapAlignment: true,       // smart dotted alignment guides when moving/resizing shapes
  inkStabilization: 15,      // 0..100 (default 15 = crisp true handwriting, zero rounding!)
  toolbarPosition: 'bottom', // bottom | top | left | right | floating
  studyMode: false,          // tap reveal-tape strips anywhere without switching tools
  rulerEnabled: false,       // on-canvas ruler/protractor overlay
  lastBackupAt: 0,           // timestamp of last exported full/note backup
  defaultNotePreset: { template: 'lined', paperColor: '#FFFFFF', orientation: 'portrait' },
  viewMode: 'grid',          // grid | list
  sortBy: 'updatedAt',       // updatedAt | createdAt | title
  sidebarCollapsed: window.innerWidth <= 820,
  activeFilter: { type: 'all', id: null }, // all | pinned | pdf | audio | trash | folder | tag
  searchQuery: '',
  folders: [],
  notes: [],
  currentNoteId: null,
  tool: structuredClone(defaultToolState),
  colorFavorites: ['#111827', '#3B6EF5', '#DC2626', ...DEFAULT_COLOR_PALETTE.slice(3)],
  highlighterFavorites: [...DEFAULT_HIGHLIGHT_PALETTE],
  laserFavorites: [...DEFAULT_LASER_PALETTE],

  on(event, fn) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(fn);
    return () => listeners.get(event)?.delete(fn);
  },
  emit(event, payload) {
    listeners.get(event)?.forEach((fn) => fn(payload));
  },

  async loadPrefs() {
    const prefs = await getAllPrefs();
    if (prefs.theme) this.theme = prefs.theme;
    else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) this.theme = 'dark';
    if (typeof prefs.palmRejection === 'boolean') this.palmRejection = prefs.palmRejection;
    if (typeof prefs.stylusEraserShortcut === 'boolean') this.stylusEraserShortcut = prefs.stylusEraserShortcut;
    if (typeof prefs.twoFingerUndo === 'boolean') this.twoFingerUndo = prefs.twoFingerUndo;
    if (typeof prefs.snapShapes === 'boolean') this.snapShapes = prefs.snapShapes;
    if (typeof prefs.snapAlignment === 'boolean') this.snapAlignment = prefs.snapAlignment;
    if (typeof prefs.inkStabilization === 'number') this.inkStabilization = Math.max(0, Math.min(100, prefs.inkStabilization));
    // One-time migration: lower overly mushy legacy 35%+ default to crisp 15% faithful handwriting
    if (!prefs.stab_crisp_v1) {
      if ((this.inkStabilization ?? 35) <= 45) this.inkStabilization = 15;
      await setPref('inkStabilization', this.inkStabilization);
      await setPref('stab_crisp_v1', true);
    }
    if (prefs.toolbarPosition) this.toolbarPosition = prefs.toolbarPosition;
    if (typeof prefs.studyMode === 'boolean') this.studyMode = prefs.studyMode;
    if (typeof prefs.rulerEnabled === 'boolean') this.rulerEnabled = prefs.rulerEnabled;
    if (typeof prefs.lastBackupAt === 'number') this.lastBackupAt = prefs.lastBackupAt;
    if (prefs.defaultNotePreset && typeof prefs.defaultNotePreset === 'object') {
      this.defaultNotePreset = { ...this.defaultNotePreset, ...prefs.defaultNotePreset };
    }
    if (prefs.viewMode) this.viewMode = prefs.viewMode;
    if (prefs.sortBy) this.sortBy = prefs.sortBy;
    if (Array.isArray(prefs.colorFavorites) && prefs.colorFavorites.length >= 3) this.colorFavorites = prefs.colorFavorites;
    if (Array.isArray(prefs.highlighterFavorites) && prefs.highlighterFavorites.length >= 3) this.highlighterFavorites = prefs.highlighterFavorites;
    if (Array.isArray(prefs.laserFavorites) && prefs.laserFavorites.length >= 3) this.laserFavorites = prefs.laserFavorites;
    if (prefs.tool) {
      this.tool = {
        ...structuredClone(defaultToolState),
        ...prefs.tool,
        pen: { ...defaultToolState.pen, ...(prefs.tool.pen || {}) },
        pencil: { ...defaultToolState.pencil, ...(prefs.tool.pencil || {}) },
        highlighter: { ...defaultToolState.highlighter, ...(prefs.tool.highlighter || {}) },
        eraser: { ...defaultToolState.eraser, ...(prefs.tool.eraser || {}) },
        shape: { ...defaultToolState.shape, ...(prefs.tool.shape || {}) },
        laser: { ...defaultToolState.laser, ...(prefs.tool.laser || {}) },
        tape: { ...defaultToolState.tape, ...(prefs.tool.tape || {}) }
      };
    }
    // One-time migration: switch legacy saved 'stroke' eraser default to 'area' (partial erase)
    if (!prefs.eraser_area_migrated_v1) {
      this.tool.eraser.mode = 'area';
      await setPref('tool', this.tool);
      await setPref('eraser_area_migrated_v1', true);
    }
    this.applyTheme();
  },

  applyTheme() {
    document.documentElement.setAttribute('data-theme', this.theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', this.theme === 'dark' ? '#141821' : '#3B6EF5');
  },

  async setTheme(theme) {
    this.theme = theme;
    this.applyTheme();
    await setPref('theme', theme);
    this.emit('theme', theme);
  },

  async updatePref(key, value) {
    this[key] = value;
    await setPref(key, value);
    this.emit('pref', { key, value });
  },

  async saveTool() {
    await setPref('tool', this.tool);
    this.emit('tool', this.tool);
  },

  async saveFavorites() {
    await Promise.all([
      setPref('colorFavorites', this.colorFavorites),
      setPref('highlighterFavorites', this.highlighterFavorites),
      setPref('laserFavorites', this.laserFavorites)
    ]);
  }
};

