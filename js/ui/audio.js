// Voice memo recorder & player drawer per note (offline Blob storage in IndexedDB)
import { el, uid, formatDuration, downloadBlob, showToast } from '../utils.js';
import { icon } from '../icons.js';
import { getAssetsForNote, putAsset, deleteAsset } from '../db.js';

export class AudioDrawer {
  constructor(mountEl, { getNoteId, onCountChange }) {
    this.mountEl = mountEl;
    this.getNoteId = getNoteId;
    this.onCountChange = onCountChange || (() => {});

    this.visible = false;
    this.items = [];
    this.urls = new Map();
    this.recorder = null;
    this.stream = null;
    this.chunks = [];
    this.recording = false;
    this.recStart = 0;
    this.currentRecId = null;
    this.timerId = null;

    this.el = el('div', { class: 'audio-drawer hidden' });
    this.mountEl.appendChild(this.el);
  }

  async toggle(force) {
    this.visible = force !== undefined ? force : !this.visible;
    this.el.classList.toggle('hidden', !this.visible);
    if (this.visible) {
      await this.load();
      this.render();
    }
  }

  async load() {
    const noteId = this.getNoteId();
    if (!noteId) return;
    const assets = await getAssetsForNote(noteId);
    this.items = assets
      .filter((a) => a.kind === 'audio')
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    this.onCountChange(this.items.length);
  }

  getUrl(asset) {
    if (this.urls.has(asset.id)) return this.urls.get(asset.id);
    if (!asset.blob) return '';
    const url = URL.createObjectURL(asset.blob);
    this.urls.set(asset.id, url);
    return url;
  }

  destroy() {
    this.stopRecording(true);
    clearInterval(this.timerId);
    for (const url of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
    this.el.remove();
  }

  async startRecording() {
    if (!navigator.mediaDevices || !window.MediaRecorder) {
      showToast('Audio recording is not supported on this browser', 'error');
      return;
    }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : '';
      this.recorder = mime ? new MediaRecorder(this.stream, { mimeType: mime }) : new MediaRecorder(this.stream);
      this.chunks = [];
      this.recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) this.chunks.push(e.data); };
      this.recorder.onstop = async () => {
        const type = this.recorder?.mimeType || 'audio/webm';
        const blob = new Blob(this.chunks, { type });
        const durSec = (Date.now() - this.recStart) / 1000;
        if (this.stream) {
          this.stream.getTracks().forEach((t) => t.stop());
          this.stream = null;
        }
        if (blob.size > 0 && !this._discardNext) {
          const noteId = this.getNoteId();
          const asset = {
            id: this.currentRecId || uid('aud'),
            noteId,
            kind: 'audio',
            mime: type,
            name: `Voice Memo ${this.items.length + 1}`,
            duration: durSec,
            blob,
            createdAt: Date.now()
          };
          await putAsset(asset);
          await this.load();
          this.render();
          showToast('Voice memo saved (strokes synced!)', 'success');
        }
        this.currentRecId = null;
        this._discardNext = false;
      };
      this.currentRecId = uid('aud');
      this.recStart = Date.now();
      this.recording = true;
      this.recorder.start();
      this.render();

      this.timerId = setInterval(() => {
        const t = this.el.querySelector('.audio-timer');
        if (t) t.textContent = formatDuration((Date.now() - this.recStart) / 1000);
      }, 250);
    } catch {
      showToast('Microphone permission denied or unavailable', 'error');
    }
  }

  getRecordingInfo() {
    if (!this.recording || !this.currentRecId) return null;
    return { audioId: this.currentRecId, offsetMs: Math.max(0, Date.now() - this.recStart) };
  }

  async seekAndPlay(audioId, offsetMs = 0) {
    await this.toggle(true);
    const sec = Math.max(0, offsetMs / 1000);
    requestAnimationFrame(() => {
      const audioTag = this.el.querySelector(`audio[data-audio-id="${audioId}"]`);
      if (audioTag) {
        audioTag.currentTime = sec;
        audioTag.play().catch(() => {});
        audioTag.closest('.audio-item')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        showToast(`Playing memo at ${formatDuration(sec)}`, 'info', 1400);
      } else {
        showToast('Linked voice memo not found', 'error');
      }
    });
  }

  stopRecording(discard = false) {
    if (!this.recording) return;
    this._discardNext = discard;
    this.recording = false;
    clearInterval(this.timerId);
    try {
      if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    } catch {
      // ignore
    }
    this.render();
  }

  render() {
    this.el.innerHTML = '';

    const header = el('div', { class: 'audio-drawer-header' }, [
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, [
        icon('mic', 17),
        `Audio Memos (${this.items.length})`
      ]),
      el('button', { class: 'icon-btn sm', title: 'Close', onclick: () => this.toggle(false) }, icon('x', 16))
    ]);

    const recorderBox = el('div', { class: 'audio-recorder-box' }, [
      el('div', { class: 'audio-timer', text: this.recording ? formatDuration((Date.now() - this.recStart) / 1000) : '00:00' }),
      el('button', {
        class: `audio-rec-btn ${this.recording ? 'recording' : ''}`,
        title: this.recording ? 'Stop recording' : 'Start recording',
        onclick: () => (this.recording ? this.stopRecording(false) : this.startRecording())
      }, icon(this.recording ? 'stop' : 'mic', 22)),
      el('div', { style: { fontSize: '12px', color: 'var(--text-3)' }, text: this.recording ? 'Recording offline — tap to stop & save' : 'Tap to record a voice memo' })
    ]);

    const listEl = el('div', { class: 'audio-list' });
    if (!this.items.length) {
      listEl.appendChild(el('div', {
        style: { textAlign: 'center', padding: '24px 12px', color: 'var(--text-3)', fontSize: '12.5px' },
        text: 'No voice memos yet for this note.'
      }));
    } else {
      for (const a of this.items) {
        const audioTag = el('audio', { controls: true, preload: 'metadata', src: this.getUrl(a), 'data-audio-id': a.id });
        listEl.appendChild(el('div', { class: 'audio-item' }, [
          el('div', { class: 'audio-item-top' }, [
            el('div', { class: 'audio-item-title', text: a.name || 'Voice Memo' }),
            el('span', { style: { fontSize: '11px', color: 'var(--text-3)' }, text: formatDuration(a.duration) }),
            el('button', {
              class: 'icon-btn sm',
              title: 'Download audio',
              onclick: () => {
                const ext = (a.mime || '').includes('mp4') ? 'm4a' : 'webm';
                downloadBlob(a.blob, `${(a.name || 'voice-memo').replace(/\s+/g, '_')}.${ext}`);
              }
            }, icon('download', 14)),
            el('button', {
              class: 'icon-btn sm danger',
              title: 'Delete memo',
              onclick: async () => {
                await deleteAsset(a.id);
                if (this.urls.has(a.id)) {
                  URL.revokeObjectURL(this.urls.get(a.id));
                  this.urls.delete(a.id);
                }
                await this.load();
                this.render();
              }
            }, icon('trash', 14))
          ]),
          audioTag
        ]));
      }
    }

    this.el.append(header, recorderBox, listEl);
  }
}

