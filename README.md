# SidNotes

Offline-first tablet note-taking & PDF annotation **PWA** inspired by Samsung Notes and Star Notes. Zero build step, pure ES modules, local IndexedDB storage.

## Quick Start

```bash
python3 server.py 8080
```

Then open **http://localhost:8080** (or on your tablet over the same Wi-Fi, open `http://<your-computer-ip>:8080`).

### Installing on your Tablet (Offline PWA)
- **Android (Chrome / Samsung Internet):** Open SidNotes → tap the menu (`⋮`) → **Install app** / **Add to Home screen**.
- **iPad (Safari):** Open SidNotes → tap **Share** → **Add to Home Screen**.
- *(Note: browsers require HTTPS or `localhost` to activate the offline Service Worker — host the folder on GitHub Pages, Netlify, or Cloudflare Pages for one-tap tablet installation.)*

## Features
- **Smooth Stylus Ink & Palm Rejection** — pressure-sensitive variable-width ink (Fountain, Ballpoint, Brush, Calligraphy), graphite Pencil, chisel Highlighter (`multiply` blend so PDF/text stays crisp underneath), S Pen side-button/eraser-tail shortcut, 2-finger tap undo, pinch-to-zoom, and toggleable **Stylus Only** palm rejection.
- **Multi-Page Notebooks & Templates** — Blank, College/Wide/Narrow Ruled, Square Grid, Dot Grid, Cornell Notes, To-Do Checklist, and Music Staff with 6 paper colors (White, Ivory, Sepia, Sage, Slate, Midnight).
- **Drawing Tools** — Stroke & Area erasers, freehand **Lasso Select** (move, resize, recolor, duplicate, delete), geometric **Shapes** (Line, Arrow, Double Arrow, Rect, Rounded Box, Ellipse, Triangle, Diamond, Star), plus **hold-to-snap** straight lines/circles/rectangles.
- **Rich Media** — Editable text boxes (fonts, size, B/I/U, card tint, color), images (upload, clipboard paste, or drag-and-drop), curated inline SVG sticker packs, and offline **Audio Memos** (`MediaRecorder` stored in IndexedDB).
- **PDF Import & Annotation** — Import PDFs as annotated multi-page notebooks, insert blank/template pages anywhere between PDF pages, and drop PDFs directly onto the canvas.
- **Offline Storage & Export** — Everything lives locally in IndexedDB. Export any page as **PNG**, any notebook as a **multi-page PDF** (zero-dependency pure-JS PDF 1.4 writer), or full **JSON backups** with restore.
- **Library Organization** — Color-coded folders, tags, pinned notes, live search (including text inside notes), Trash with restore, Grid/List views, and Light/Dark themes.

## Keyboard Shortcuts
- `Ctrl/Cmd + Z` / `Ctrl/Cmd + Y`: Undo / Redo
- `P` / `H` / `E` / `L` / `T`: Pen / Highlighter / Eraser / Lasso / Text
- `+` / `-` / `0`: Zoom in / out / Fit to page
- `Delete`: Remove selected lasso group or media item

## Optional: Fully Air-Gapped PDF Import
PDF import automatically checks `./vendor/pdfjs/pdf.min.js` first, and falls back to `cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/` (which the Service Worker caches permanently after first online use). To bundle PDF import for 100% air-gapped offline use, place `pdf.min.js` and `pdf.worker.min.js` inside `./vendor/pdfjs/`.

