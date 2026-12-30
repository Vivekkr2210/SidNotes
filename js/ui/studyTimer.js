// Floating Pomodoro / Focus Study Timer Widget for SidNotes Editor
// Pure offline Web Audio chime on session complete (zero external audio files).
import { el, showToast } from '../utils.js';
import { icon } from '../icons.js';

const MODES = [
  { id: 'focus', label: 'Focus', sec: 25 * 60 },
  { id: 'short', label: 'Short', sec: 5 * 60 },
  { id: 'long', label: 'Long', sec: 15 * 60 }
];

function playChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = [523.25, 659.25, 783.99]; // C5 -> E5 -> G5
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const t0 = ctx.currentTime + i * 0.16;
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.exponentialRampToValueAtTime(0.14, t0 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.55);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.58);
    });
  } catch {
    // Audio optional
  }
}

function fmt(sec) {
  const s = Math.max(0, Math.floor(sec));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export class StudyTimerWidget {
  constructor(stageEl, { onClose } = {}) {
    this.stageEl = stageEl;
    this.onClose = onClose || (() => {});
    this.visible = false;
    this.modeId = 'focus';
    this.remaining = 25 * 60;
    this.running = false;
    this.intervalId = null;

    this.el = el('div', { class: 'study-timer hidden' });
    this.stageEl.appendChild(this.el);
    this.render();
  }

  toggle() {
    this.visible = !this.visible;
    this.el.classList.toggle('hidden', !this.visible);
    if (this.visible) this.render();
    return this.visible;
  }

  setMode(modeId) {
    const m = MODES.find((x) => x.id === modeId) || MODES[0];
    this.stop();
    this.modeId = m.id;
    this.remaining = m.sec;
    this.render();
  }

  start() {
    if (this.running) return;
    if (this.remaining <= 0) {
      const m = MODES.find((x) => x.id === this.modeId) || MODES[0];
      this.remaining = m.sec;
    }
    this.running = true;
    this.intervalId = setInterval(() => {
      this.remaining = Math.max(0, this.remaining - 1);
      const timeEl = this.el.querySelector('.st-time');
      if (timeEl) timeEl.textContent = fmt(this.remaining);
      if (this.remaining === 0) {
        this.stop();
        playChime();
        const doneMsg = this.modeId === 'focus'
          ? 'Focus session complete! Take a short break.'
          : 'Break finished — ready to study again!';
        showToast(doneMsg, 'success', 4500);
        this.render();
      }
    }, 1000);
    this.render();
  }

  stop() {
    this.running = false;
    clearInterval(this.intervalId);
    this.intervalId = null;
  }

  reset() {
    this.setMode(this.modeId);
  }

  render() {
    this.el.innerHTML = '';
    const head = el('div', { class: 'st-head' }, [
      el('div', { class: 'st-modes' }, MODES.map((m) => el('button', {
        class: `st-mode-btn ${this.modeId === m.id ? 'active' : ''}`,
        type: 'button',
        text: m.label,
        onclick: () => this.setMode(m.id)
      }))),
      el('button', {
        class: 'icon-btn sm',
        style: { width: '24px', height: '24px' },
        title: 'Hide timer',
        onclick: () => { this.visible = false; this.el.classList.add('hidden'); this.onClose(); }
      }, icon('x', 13))
    ]);

    const body = el('div', { class: 'st-body' }, [
      el('span', { class: `st-time ${this.running ? 'running' : ''}`, text: fmt(this.remaining) }),
      el('div', { class: 'st-actions' }, [
        el('button', {
          class: `btn btn-sm ${this.running ? 'btn-secondary' : 'btn-primary'}`,
          style: { height: '28px', padding: '0 11px' },
          text: this.running ? 'Pause' : 'Start',
          onclick: () => { if (this.running) { this.stop(); this.render(); } else this.start(); }
        }),
        el('button', {
          class: 'icon-btn sm',
          style: { width: '28px', height: '28px' },
          title: 'Reset timer',
          onclick: () => this.reset()
        }, icon('restore', 14))
      ])
    ]);

    this.el.append(head, body);
  }

  destroy() {
    this.stop();
    this.el.remove();
  }
}
