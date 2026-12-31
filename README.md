# SidNotes

SidNotes is an offline-first note-taking and PDF annotation app for tablets and PCs. It combines stylus-friendly writing tools, page templates, rich media, handwriting recognition, audio memos, and cross-device synchronization in a single installable experience.

**Web app:** https://vivekkr2210.github.io/SidNotes/

## Platforms

- **Web/PWA:** Works in a modern desktop or mobile browser and can be installed for a standalone experience.
- **Android:** Packaged as a native Android WebView app for tablets and phones.
- **Windows:** Distributed as an Electron NSIS installer or portable executable.

## Features

### Writing and editing

- Pressure-sensitive pen, pencil, fountain pen, brush, calligraphy pen, and highlighter
- Stroke and area erasers
- Stylus-only mode, palm rejection, pinch-to-zoom, and two-finger undo
- 2-finger tap undo and configurable stylus side-button behavior
- Freehand lasso for moving, resizing, recoloring, duplicating, and deleting selections
- Nine geometric shapes with hold-to-snap shape adjustment
- Editable text boxes

### Pages and organization

- Standard multi-page notebooks and a freeform infinite canvas
- Blank, ruled, grid, dot, Cornell, checklist, music, and custom page templates
- Configurable margins, line spacing, grid size, paper color, and template colors
- Custom notebook covers, titles, subtitles, folders, tags, and pinned notes
- Grid and list library views
- Live note and text search
- Trash with restore support
- Light and dark themes

### Media and annotations

- Image upload, paste, drag-and-drop, and sticker support
- Audio memo recording and playback
- PDF import and in-app annotation
- Handwriting-to-text conversion with Tesseract.js
- Page export as PNG
- Notebook export as a multi-page PDF
- Full SidNotes JSON backup and restore

### Synchronization and storage

- Offline storage through IndexedDB
- Optional live PC/tablet synchronization through the built-in Python server
- Optional Firebase Realtime Database synchronization
- Last-write-wins record merging and tombstone-based deletion sync
- Binary synchronization for images, PDFs, and audio files

## Quick Start

### Run the web app locally

Python 3 is sufficient for a local server:

```bash
python3 server.py
```

Open `http://localhost:8080`. To use another port:

```bash
python3 server.py 3000
```

### Run over Wi-Fi

Start the server on the PC that should host the data:

```bash
python3 server.py 8080
```

The server prints the available local network URLs. Open the printed address on your tablet or another PC, then configure the same sync server in **Sync & Apps** on each device.

To require a pairing PIN:

```bash
python3 server.py 8080 --pin 1234
```

Enter the same PIN in each device's sync configuration.

**Example:** `http://192.168.1.42:8080`

## Synchronization

### Built-in sync server

The built-in server supports live synchronization across devices on the same network, or across a private network such as Tailscale.

- Run `server.py` on the PC or host device.
- Paste the server URL into **Sync & Apps** on every device.
- Add the PIN if one is configured.
- The server stores synchronized metadata and assets in the ignored `sync_data/` directory.

This mode does not require a cloud account.

### Firebase sync

Cloud synchronization is also available through a Firebase Realtime Database:

1. Create a Firebase Realtime Database project.
2. Enter the database URL in **Sync & Apps**.
3. Choose a shared room name.
4. Use the same database and room name on every device.

Configure database security rules appropriate to how you intend to share the room.

## Downloads

Prebuilt releases can be downloaded from the repository's **Releases** page.

- Android: `SidNotes-android.apk`
- Windows: NSIS installer and portable executable

Pushes to `main` generate APK and Windows build artifacts. Pushing a tag such as `v1.2.0` publishes the matching binaries to GitHub Releases.

```bash
git tag v1.2.0
git push origin v1.2.0
```

## Development

The web app is a static JavaScript application with no package installation required.

```bash
git clone https://github.com/Vivekkr2210/SidNotes.git
cd SidNotes
python3 server.py 8080
```

### Project structure

```text
assets/       App icons and visual assets
css/          Application styles
js/           Web app modules
android/      Android WebView project
desktop/      Electron project
server.py     Static server and optional LAN sync server
.github/      APK, Windows, and GitHub Pages workflows
```

## Building from Source

### Windows desktop app

Requires Node.js 22 or later:

```bash
# Bundle the web app into desktop/www
mkdir -p desktop/www
cp index.html manifest.webmanifest sw.js desktop/www/
cp -r assets css js desktop/www/

cd desktop
npm install
npm run build:win
```

Installer and portable output are written to `desktop/dist/`.

### Android app

Requires JDK 17 and Android SDK 34:

```bash
rm -rf android/app/src/main/assets/www
mkdir -p android/app/src/main/assets/www
cp index.html manifest.webmanifest sw.js android/app/src/main/assets/www/
cp -r assets css js android/app/src/main/assets/www/

cd android
gradle assembleRelease
```

The APK is generated under `android/app/build/outputs/apk/release/`.

GitHub Actions also builds Android and Windows packages automatically; Android release signing can be configured with repository secrets.

## Data and Privacy

SidNotes stores notes and media locally in the browser or packaged app. No account is required for local use.

- Local web data is stored in IndexedDB.
- The LAN sync server is opt-in and stores synchronized data in `sync_data/`.
- Firebase synchronization only sends data if you configure and enable it.
- Tesseract.js downloads and caches its OCR engine after the first online use.

Use JSON export to create a backup before clearing browser data, reinstalling, or changing devices.

## Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `Ctrl/Cmd + Z` | Undo |
| `Ctrl/Cmd + Y` | Redo |
| `P` | Pen |
| `H` | Highlighter |
| `E` | Eraser |
| `L` | Lasso |
| `T` | Text |
| `+` | Zoom in |
| `-` | Zoom out |
| `0` | Fit page or canvas |
| `Delete` | Delete the active selection or media item |
