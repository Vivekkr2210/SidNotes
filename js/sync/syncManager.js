// Simultaneous PC & Tablet Sync Engine for SidNotes
// Supports: (1) Built-in SidNotes Sync Server (Wi-Fi / Tailscale / self-hosted server.py)
//           (2) Firebase Realtime Database URL (free cloud sync anywhere in the world)
import {
  getAllRaw,
  getAsset,
  getPref,
  getTombstones,
  putAsset,
  putFolder,
  putNote,
  putPage,
  setPref
} from '../db.js';
import { blobToDataUrl, dataUrlToBlob, el, formatRelativeDate, showToast } from '../utils.js';
import { icon } from '../icons.js';
import { openModal } from '../ui/modals.js';

const RELEASES_URL = 'https://github.com/Vivekkr2210/SidNotes/releases/latest';

class SyncManager {
  constructor() {
    this.config = {
      enabled: false,
      mode: 'server', // 'server' | 'firebase'
      serverUrl: '',
      pin: '',
      firebaseUrl: '',
      syncSpace: 'default'
    };
    this.status = 'disabled'; // disabled | idle | syncing | synced | offline | error
    this.lastSyncedAt = 0;
    this.lastError = '';
    this.timer = null;
    this.debounceTimer = null;
    this.busy = false;
    this.listeners = new Set();
    this.onDataUpdated = null;
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    for (const fn of this.listeners) fn({
      status: this.status,
      lastSyncedAt: this.lastSyncedAt,
      lastError: this.lastError,
      enabled: this.config.enabled
    });
  }

  async init({ onDataUpdated } = {}) {
    this.onDataUpdated = onDataUpdated || null;
    const saved = await getPref('sync_config', null);
    if (saved) this.config = { ...this.config, ...saved };
    this.lastSyncedAt = (await getPref('sync_last_at', 0)) || 0;

    // Auto-detect if served directly by server.py (same-origin /api/sync/status)
    if (!this.config.serverUrl && (location.protocol === 'http:' || location.protocol === 'https:')) {
      try {
        const res = await fetch('./api/sync/status', { signal: AbortSignal.timeout(1200) });
        if (res.ok) {
          const data = await res.json();
          if (data?.app === 'SidNotes') {
            this.config.serverUrl = location.origin;
          }
        }
      } catch {
        // Static hosting (GitHub Pages / file:// / APK) — user configures URL
      }
    }

    if (this.config.enabled) {
      this.startLoop();
      this.syncNow(true);
    } else {
      this.status = 'disabled';
      this.emit();
    }

    window.addEventListener('online', () => {
      if (this.config.enabled) this.syncNow(true);
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && this.config.enabled) this.syncNow(true);
    });
  }

  async saveConfig(next) {
    this.config = { ...this.config, ...next };
    await setPref('sync_config', this.config);
    this.stopLoop();
    if (this.config.enabled) {
      this.status = 'idle';
      this.emit();
      this.startLoop();
      await this.syncNow(false);
    } else {
      this.status = 'disabled';
      this.lastError = '';
      this.emit();
    }
  }

  startLoop() {
    this.stopLoop();
    this.timer = setInterval(() => {
      if (this.config.enabled && !document.hidden) this.syncNow(true);
    }, 6500);
  }

  stopLoop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  schedulePush() {
    if (!this.config.enabled) return;
    clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.syncNow(true);
    }, 1800);
  }

  cleanBaseUrl(url) {
    return (url || '').trim().replace(/\/+$/, '');
  }

  async syncNow(silent = false) {
    if (!this.config.enabled || this.busy) return;
    if (!navigator.onLine) {
      this.status = 'offline';
      this.emit();
      return;
    }
    this.busy = true;
    this.status = 'syncing';
    this.lastError = '';
    this.emit();

    try {
      let changed = false;
      if (this.config.mode === 'firebase') {
        changed = await this.syncFirebase();
      } else {
        changed = await this.syncServer();
      }
      this.lastSyncedAt = Date.now();
      await setPref('sync_last_at', this.lastSyncedAt);
      this.status = 'synced';
      this.emit();
      if (changed) this.onDataUpdated?.();
      if (!silent) showToast('Synced successfully', 'success', 1500);
    } catch (err) {
      this.status = 'error';
      this.lastError = err.message || 'Sync failed';
      this.emit();
      if (!silent) showToast('Sync failed: ' + this.lastError, 'error', 4000);
    } finally {
      this.busy = false;
    }
  }

  // ---- Mode 1: SidNotes Sync Server (server.py over Wi-Fi / Tailscale) ----
  async syncServer() {
    const base = this.cleanBaseUrl(this.config.serverUrl);
    if (!base) throw new Error('Enter your Sync Server URL');
    const headers = { 'Content-Type': 'application/json' };
    if (this.config.pin) headers['X-Sync-Pin'] = this.config.pin;

    // 1. Push local state & tombstones
    const raw = await getAllRaw();
    const tombstones = await getTombstones();
    const assetMetas = raw.assets.map((a) => ({
      id: a.id,
      noteId: a.noteId,
      kind: a.kind,
      mime: a.mime,
      name: a.name,
      duration: a.duration,
      createdAt: a.createdAt || 0
    }));

    const pushRes = await fetch(`${base}/api/sync/push`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        folders: raw.folders,
        notes: raw.notes,
        pages: raw.pages,
        assets: assetMetas,
        tombstones
      })
    });
    if (pushRes.status === 401) throw new Error('Invalid sync PIN');
    if (!pushRes.ok) throw new Error(`Server returned ${pushRes.status}`);
    const pushData = await pushRes.json();

    // 2. Upload any missing binary assets
    for (const aid of pushData.missingAssets || []) {
      const a = await getAsset(aid);
      if (a?.blob) {
        const upHeaders = { 'Content-Type': a.mime || 'application/octet-stream' };
        if (this.config.pin) upHeaders['X-Sync-Pin'] = this.config.pin;
        await fetch(`${base}/api/sync/asset/${encodeURIComponent(aid)}`, {
          method: 'PUT',
          headers: upHeaders,
          body: a.blob
        });
      }
    }

    // 3. Pull latest merged state
    const pullRes = await fetch(`${base}/api/sync/pull?since=0`, { headers });
    if (!pullRes.ok) throw new Error(`Pull failed (${pullRes.status})`);
    const remote = await pullRes.json();

    return await this.applyRemoteMerge(remote, async (assetMeta) => {
      const dlHeaders = {};
      if (this.config.pin) dlHeaders['X-Sync-Pin'] = this.config.pin;
      const r = await fetch(`${base}/api/sync/asset/${encodeURIComponent(assetMeta.id)}`, { headers: dlHeaders });
      if (!r.ok) return null;
      return await r.blob();
    });
  }

  // ---- Mode 2: Firebase Realtime Database (cloud anywhere sync) ----
  async syncFirebase() {
    const base = this.cleanBaseUrl(this.config.firebaseUrl);
    if (!base) throw new Error('Enter your Firebase Realtime DB URL');
    const space = (this.config.syncSpace || 'default').replace(/[^A-Za-z0-9_-]/g, '');
    const rootUrl = `${base}/sidnotes/${space}.json`;

    const res = await fetch(rootUrl);
    if (!res.ok) throw new Error(`Firebase error (${res.status}) — check DB rules`);
    const remote = (await res.json()) || {};

    const raw = await getAllRaw();
    const tombstones = await getTombstones();
    const localTombs = new Map((tombstones || []).map((t) => [`${t.kind}:${t.id}`, t]));
    const remoteTombs = new Map(Object.entries(remote.tombstones || {}));

    // Merge tombstones
    for (const [k, v] of localTombs.entries()) {
      const prev = remoteTombs.get(k);
      if (!prev || (v.deletedAt || 0) >= (prev.deletedAt || 0)) remoteTombs.set(k, v);
    }

    const mergeByLww = (localArr, remoteObj, tsKey) => {
      const map = new Map(Object.entries(remoteObj || {}));
      for (const item of localArr) {
        if (!item?.id) continue;
        const prev = map.get(item.id);
        const lts = item[tsKey] || item.createdAt || 0;
        const rts = prev ? (prev[tsKey] || prev.createdAt || 0) : -1;
        if (!prev || lts >= rts) map.set(item.id, item);
      }
      return map;
    };

    const foldersMap = mergeByLww(raw.folders, remote.folders, 'createdAt');
    const notesMap = mergeByLww(raw.notes, remote.notes, 'updatedAt');
    const pagesMap = mergeByLww(raw.pages, remote.pages, 'updatedAt');

    // Prune tombstoned records
    for (const [tk] of remoteTombs.entries()) {
      const [kind, id] = tk.split(':');
      if (kind === 'folder') foldersMap.delete(id);
      if (kind === 'note') {
        notesMap.delete(id);
        for (const [pid, p] of pagesMap.entries()) if (p.noteId === id) pagesMap.delete(pid);
      }
    }

    // Encode small assets inline for Firebase JSON (skip very large PDFs > 2MB per asset)
    const assetsObj = { ...(remote.assets || {}) };
    for (const a of raw.assets) {
      if (a.blob && a.blob.size < 2 * 1024 * 1024 && !assetsObj[a.id]) {
        assetsObj[a.id] = {
          id: a.id, noteId: a.noteId, kind: a.kind, mime: a.mime,
          name: a.name, duration: a.duration, createdAt: a.createdAt || 0,
          dataUrl: await blobToDataUrl(a.blob)
        };
      }
    }

    const payload = {
      folders: Object.fromEntries(foldersMap),
      notes: Object.fromEntries(notesMap),
      pages: Object.fromEntries(pagesMap),
      assets: assetsObj,
      tombstones: Object.fromEntries(remoteTombs),
      updatedAt: Date.now()
    };

    const putRes = await fetch(rootUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!putRes.ok) throw new Error(`Firebase write failed (${putRes.status})`);

    return await this.applyRemoteMerge({
      folders: Object.values(payload.folders),
      notes: Object.values(payload.notes),
      pages: Object.values(payload.pages),
      assets: Object.values(payload.assets),
      tombstones: Object.values(payload.tombstones)
    }, async (meta) => (meta.dataUrl ? dataUrlToBlob(meta.dataUrl) : null));
  }

  async applyRemoteMerge(remote, fetchBlobFn) {
    const raw = await getAllRaw();
    const localFolders = new Map(raw.folders.map((f) => [f.id, f]));
    const localNotes = new Map(raw.notes.map((n) => [n.id, n]));
    const localPages = new Map(raw.pages.map((p) => [p.id, p]));
    const localAssets = new Map(raw.assets.map((a) => [a.id, a]));
    const tombSet = new Set((remote.tombstones || []).map((t) => `${t.kind}:${t.id}`));

    let changed = false;
    // Apply remote deletions (direct IDB delete without re-recording new timestamp)
    const db = await (await import('../db.js')).openDB();
    const delTx = db.transaction(['folders', 'notes', 'pages', 'assets'], 'readwrite');
    for (const t of remote.tombstones || []) {
      if (t.kind === 'folder' && localFolders.has(t.id)) {
        delTx.objectStore('folders').delete(t.id);
        changed = true;
      }
      if (t.kind === 'note' && localNotes.has(t.id)) {
        delTx.objectStore('notes').delete(t.id);
        for (const p of raw.pages) if (p.noteId === t.id) delTx.objectStore('pages').delete(p.id);
        for (const a of raw.assets) if (a.noteId === t.id) delTx.objectStore('assets').delete(a.id);
        changed = true;
      }
    }
    await new Promise((res) => { delTx.oncomplete = res; delTx.onerror = res; });

    for (const f of remote.folders || []) {
      if (tombSet.has(`folder:${f.id}`)) continue;
      const loc = localFolders.get(f.id);
      if (!loc || (f.createdAt || 0) > (loc.createdAt || 0)) {
        await putFolder(f);
        changed = true;
      }
    }
    for (const n of remote.notes || []) {
      if (tombSet.has(`note:${n.id}`)) continue;
      const loc = localNotes.get(n.id);
      if (!loc) {
        await putNote(n);
        changed = true;
        continue;
      }
      const locNewerThanSync = this.lastSyncedAt && (loc.updatedAt || 0) > this.lastSyncedAt + 2000;
      const remNewerThanSync = this.lastSyncedAt && (n.updatedAt || 0) > this.lastSyncedAt + 2000;
      const timesDiffer = Math.abs((n.updatedAt || 0) - (loc.updatedAt || 0)) > 2000;
      if (locNewerThanSync && remNewerThanSync && timesDiffer) {
        const choice = await new Promise((resolve) => {
          const modal = openModal({
            title: 'Sync Conflict Detected',
            size: 'narrow',
            body: [
              el('p', { style: { margin: '0', fontSize: '13.5px', color: 'var(--text-2)' }, text: `"${loc.title || 'Untitled Note'}" was edited on both this device and another device since your last sync.` }),
              el('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px', color: 'var(--text-3)' } }, [
                el('span', { text: `This device: ${new Date(loc.updatedAt || 0).toLocaleString()}` }),
                el('span', { text: `Other device: ${new Date(n.updatedAt || 0).toLocaleString()}` })
              ])
            ],
            footer: [
              el('button', { class: 'btn btn-secondary', text: 'Keep Local', onclick: () => { modal.close(); resolve('local'); } }),
              el('button', { class: 'btn btn-secondary', text: 'Keep Both', onclick: () => { modal.close(); resolve('both'); } }),
              el('button', { class: 'btn btn-primary', text: 'Use Remote', onclick: () => { modal.close(); resolve('remote'); } })
            ]
          });
        });
        if (choice === 'remote') {
          await putNote(n);
          changed = true;
        } else if (choice === 'both') {
          const copyId = `${loc.id}_conflict_${Date.now().toString(36)}`;
          await putNote({ ...loc, id: copyId, title: `${loc.title || 'Note'} (Local Copy)`, updatedAt: Date.now() });
          await putNote(n);
          changed = true;
        }
      } else if ((n.updatedAt || 0) > (loc.updatedAt || 0)) {
        await putNote(n);
        changed = true;
      }
    }
    for (const p of remote.pages || []) {
      if (tombSet.has(`note:${p.noteId}`)) continue;
      const loc = localPages.get(p.id);
      if (!loc || (p.updatedAt || 0) > (loc.updatedAt || 0)) {
        await putPage(p);
        changed = true;
      }
    }
    for (const a of remote.assets || []) {
      if (tombSet.has(`note:${a.noteId}`)) continue;
      if (!localAssets.has(a.id) && (a.available !== false || a.dataUrl)) {
        const blob = await fetchBlobFn(a);
        if (blob) {
          await putAsset({
            id: a.id, noteId: a.noteId, kind: a.kind, mime: a.mime,
            name: a.name, duration: a.duration, blob, createdAt: a.createdAt || Date.now()
          });
          changed = true;
        }
      }
    }

    if (remote.tombstones?.length) {
      await setPref('sync_tombstones', remote.tombstones.slice(-500));
    }
    return changed;
  }
}

export const syncManager = new SyncManager();

export function openSyncAndAppsModal() {
  const cfg = { ...syncManager.config };

  const enabledSwitch = el('button', {
    class: `switch ${cfg.enabled ? 'on' : ''}`,
    onclick: () => {
      cfg.enabled = !cfg.enabled;
      enabledSwitch.classList.toggle('on', cfg.enabled);
    }
  });

  const serverFields = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } });
  const firebaseFields = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } });

  const serverInput = el('input', {
    class: 'input',
    type: 'url',
    placeholder: 'http://192.168.1.42:8080',
    value: cfg.serverUrl || '',
    oninput: (e) => { cfg.serverUrl = e.target.value; }
  });
  const pinInput = el('input', {
    class: 'input',
    type: 'password',
    placeholder: 'Optional pairing PIN',
    value: cfg.pin || '',
    oninput: (e) => { cfg.pin = e.target.value; }
  });
  serverFields.append(
    el('label', { class: 'field' }, [el('span', { class: 'field-label', text: 'PC Sync Server URL (Wi-Fi / Tailscale)' }), serverInput]),
    el('label', { class: 'field' }, [el('span', { class: 'field-label', text: 'Pairing PIN (optional)' }), pinInput]),
    el('div', { style: { fontSize: '12px', color: 'var(--text-3)' }, text: 'Run `python3 server.py 8080` on your PC — it prints the exact Wi-Fi URL to paste here on your tablet & PC.' })
  );

  const fbInput = el('input', {
    class: 'input',
    type: 'url',
    placeholder: 'https://your-project-default-rtdb.firebaseio.com',
    value: cfg.firebaseUrl || '',
    oninput: (e) => { cfg.firebaseUrl = e.target.value; }
  });
  const spaceInput = el('input', {
    class: 'input',
    type: 'text',
    placeholder: 'e.g. vivek-notes',
    value: cfg.syncSpace || 'default',
    oninput: (e) => { cfg.syncSpace = e.target.value; }
  });
  firebaseFields.append(
    el('label', { class: 'field' }, [el('span', { class: 'field-label', text: 'Firebase Realtime Database URL' }), fbInput]),
    el('label', { class: 'field' }, [el('span', { class: 'field-label', text: 'Sync Room Name' }), spaceInput]),
    el('div', { style: { fontSize: '12px', color: 'var(--text-3)' }, text: 'Free anywhere-over-internet sync. Use the exact same URL & room name on both your PC and tablet.' })
  );

  const modeTabs = el('div', { style: { display: 'flex', gap: '8px' } });
  const renderMode = () => {
    modeTabs.innerHTML = '';
    for (const m of [{ id: 'server', label: 'PC / Wi-Fi Sync Server' }, { id: 'firebase', label: 'Cloud (Firebase)' }]) {
      modeTabs.appendChild(el('button', {
        class: `chip ${cfg.mode === m.id ? 'active' : ''}`,
        style: { height: '32px', padding: '0 14px', fontSize: '12.5px' },
        text: m.label,
        onclick: () => { cfg.mode = m.id; renderMode(); }
      }));
    }
    serverFields.classList.toggle('hidden', cfg.mode !== 'server');
    firebaseFields.classList.toggle('hidden', cfg.mode !== 'firebase');
  };
  renderMode();

  const statusText = syncManager.lastSyncedAt
    ? `Status: ${syncManager.status} · Last synced ${formatRelativeDate(syncManager.lastSyncedAt)}`
    : `Status: ${syncManager.status}`;

  const statusEl = el('div', { style: { fontSize: '12px', color: syncManager.status === 'error' ? 'var(--danger)' : 'var(--text-3)' }, text: syncManager.lastError ? `${statusText} (${syncManager.lastError})` : statusText });

  const downloadsBox = el('div', { class: 'downloads-card' }, [
    el('div', { style: { fontWeight: '700', fontSize: '13.5px', marginBottom: '8px' }, text: 'Download Native Apps (PC & Tablet)' }),
    el('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap' } }, [
      el('a', {
        class: 'btn btn-secondary btn-sm',
        href: RELEASES_URL,
        target: '_blank',
        rel: 'noopener',
        style: { textDecoration: 'none' }
      }, [icon('smartphone', 15), 'Android Tablet (.apk)']),
      el('a', {
        class: 'btn btn-secondary btn-sm',
        href: RELEASES_URL,
        target: '_blank',
        rel: 'noopener',
        style: { textDecoration: 'none' }
      }, [icon('laptop', 15), 'Windows PC (.exe)'])
    ]),
    el('div', { style: { fontSize: '11.5px', color: 'var(--text-3)', marginTop: '6px' }, text: 'Built automatically via GitHub Actions on every release push. Both apps work offline and sync simultaneously once connected above.' })
  ]);

  const modal = openModal({
    title: 'Sync & Native Apps',
    size: 'wide',
    body: [
      el('div', { class: 'setting-row', style: { paddingTop: '0' } }, [
        el('div', { class: 'setting-meta' }, [
          el('span', { class: 'setting-label', text: 'Enable Live Auto-Sync' }),
          el('span', { class: 'setting-desc', text: 'Keep notes, pages, covers, images, PDFs & audio synced on PC and tablet' })
        ]),
        enabledSwitch
      ]),
      modeTabs,
      serverFields,
      firebaseFields,
      statusEl,
      downloadsBox
    ],
    footer: [
      el('button', {
        class: 'btn btn-secondary',
        onclick: async () => {
          await syncManager.saveConfig(cfg);
          statusEl.textContent = syncManager.lastError ? `Error: ${syncManager.lastError}` : `Status: ${syncManager.status}`;
        }
      }, [icon('sync', 15), 'Sync Now']),
      el('button', {
        class: 'btn btn-primary',
        text: 'Save Settings',
        onclick: async () => {
          modal.close();
          await syncManager.saveConfig(cfg);
        }
      })
    ]
  });
}

