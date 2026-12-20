# SidNotes

Offline-first tablet & PC note-taking and PDF annotation studio inspired by Samsung Notes and Star Notes. Works as an **installable Web PWA**, **Android Tablet APK**, and **Windows PC EXE**, with **live simultaneous PC ↔ Tablet sync**.

## Downloads (APK & EXE)
- **GitHub Actions Artifacts / Releases:** Pushing to `main` automatically builds:
  - **Android Tablet APK:** `SidNotes-android.apk` (`.github/workflows/build-apk.yml`)
  - **Windows PC EXE:** `SidNotes-1.0.0-nsis.exe` (installer) & `SidNotes-1.0.0-portable.exe` (`.github/workflows/build-exe.yml`)
- Pushing a version tag (e.g. `git tag v1.0.0 && git push origin v1.0.0`) automatically publishes both the `.apk` and `.exe` files to **GitHub Releases**.

## Quick Start (Web + Live Sync Server)

```bash
python3 server.py 8080
```
*(Optional Wi-Fi protection: `python3 server.py 8080 --pin 1234`)*

Open **http://localhost:8080** on your PC, and on your tablet open the printed Wi-Fi URL (e.g. `http://192.168.1.42:8080`).

## Simultaneous PC ↔ Tablet Sync
Open **Sync & Apps** in the top bar on both your PC and tablet:
1. **PC / Wi-Fi Sync Server (built into `server.py`)** — zero cloud accounts, instant two-way merge with delete tombstones and binary image/PDF/audio sync. Use your PC's Wi-Fi IP (or Tailscale IP for sync anywhere).
2. **Cloud Sync (Firebase Realtime Database)** — paste a free Firebase Realtime DB URL and pick a shared room name to sync over the internet even when your PC is turned off.

## Features
- **Smooth Stylus Ink & Palm Rejection** — pressure-sensitive ink (Fountain, Ballpoint, Brush, Calligraphy), graphite Pencil, chisel Highlighter (`multiply` blend), S Pen side-button/eraser-tail shortcut, 2-finger tap undo, pinch-to-zoom, and toggleable **Stylus Only** palm rejection.
- **Standard Pages & Infinite Canvas Mode** — multi-page notebooks AND seamless freeform **Infinite Canvas** notes with fit-to-content zooming.
- **Customizable Page Templates** — Blank, College/Wide/Narrow Ruled, Square Grid, Dot Grid, Cornell Notes, To-Do Checklist, and Music Staff — customize **line/grid spacing, line opacity, dot size, margin rule toggle, custom line color**, and 6 paper colors.
- **Custom Notebook Covers** — 12 curated gradient/linen cover styles, 4 patterns (Spine, Band Stripe, Dots, Corner Ribbon), emoji badges, custom title & subtitle shown on your library shelf.
- **Handwriting-to-Text (OCR)** — convert lasso-selected strokes or full-page handwriting into editable text boxes (via Tesseract.js, cached offline after first online use). Copy text, insert as a text box, or replace the ink directly.
- **Drawing Tools & Rich Media** — Stroke & Area erasers, freehand Lasso (move, resize, recolor, duplicate, delete, To Text), 9 geometric Shapes with hold-to-snap, editable text boxes, images (upload, paste, drag-and-drop), inline SVG stickers, and offline **Audio Memos**.
- **PDF Import & Export** — import PDFs to annotate offline, insert blank/template pages anywhere, and export any page as **PNG**, any notebook as a **multi-page PDF**, or full **JSON backups**.
- **Organization** — color-coded folders, tags, pinned notes, live search (including note text boxes), Trash with restore, Grid/List view, and Light/Dark themes.

## Keyboard Shortcuts
- `Ctrl/Cmd + Z` / `Ctrl/Cmd + Y`: Undo / Redo
- `P` / `H` / `E` / `L` / `T`: Pen / Highlighter / Eraser / Lasso / Text
- `+` / `-` / `0`: Zoom in / out / Fit to page or content
- `Delete`: Remove selected lasso group or media item
