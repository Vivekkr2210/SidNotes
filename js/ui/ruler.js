// On-Canvas Ruler & Protractor Overlay for SidNotes
// Drag body to move, drag rotation knob (or wheel) to set any exact angle (live degree readout).
// Strokes drawn near either straight edge snap dead-straight right along the ruler!
import { el } from '../utils.js';
import { icon } from '../icons.js';

export class RulerOverlay {
  constructor(stageEl, { onClose } = {}) {
    this.stageEl = stageEl;
    this.onClose = onClose || (() => {});
    this.visible = false;
    this.cx = 360;
    this.cy = 260;
    this.length = 520;
    this.thickness = 64;
    this.angle = 0; // degrees 0..359

    this.build();
  }

  build() {
    this.degBadge = el('span', { class: 'ruler-deg-badge', text: '0°' });

    const closeBtn = el('button', {
      class: 'ruler-close-btn',
      type: 'button',
      title: 'Hide ruler (G)',
      onclick: (e) => {
        e.stopPropagation();
        this.hide();
        this.onClose();
      }
    }, icon('x', 13));

    const rotKnob = el('button', {
      class: 'ruler-rot-knob',
      type: 'button',
      title: 'Drag to rotate ruler (hold Shift for 15° steps)',
      onpointerdown: (e) => this.startRotate(e)
    }, icon('rotate', 13));

    this.ticksEl = el('div', { class: 'ruler-ticks' });
    for (let x = 0; x <= this.length; x += 10) {
      const isMajor = x % 50 === 0;
      const isMid = !isMajor && x % 25 === 0;
      const h = isMajor ? 16 : isMid ? 11 : 6;
      this.ticksEl.appendChild(el('span', {
        class: `ruler-tick ${isMajor ? 'major' : ''}`,
        style: { left: `${x}px`, height: `${h}px` }
      }));
      if (isMajor && x > 0 && x < this.length) {
        this.ticksEl.appendChild(el('span', {
          class: 'ruler-tick-num',
          style: { left: `${x}px` },
          text: String(Math.round(x / 50))
        }));
      }
    }

    this.el = el('div', { class: 'canvas-ruler hidden', style: { width: `${this.length}px`, height: `${this.thickness}px` } }, [
      this.ticksEl,
      el('div', { class: 'ruler-center-mark' }),
      el('div', { class: 'ruler-controls' }, [
        this.degBadge,
        rotKnob,
        closeBtn
      ])
    ]);

    this.el.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      this.startDrag(e);
    });
    this.el.addEventListener('wheel', (e) => {
      if (!this.visible) return;
      e.preventDefault();
      e.stopPropagation();
      const step = e.shiftKey ? 15 : 1;
      this.setAngle(this.angle + (e.deltaY > 0 ? step : -step));
    }, { passive: false });

    this.stageEl.appendChild(this.el);
    this.syncTransform();
  }

  show() {
    if (!this.visible) {
      const sr = this.stageEl.getBoundingClientRect();
      if (sr.width > 100 && sr.height > 100) {
        this.cx = sr.width / 2;
        this.cy = sr.height * 0.48;
      }
    }
    this.visible = true;
    this.el.classList.remove('hidden');
    this.syncTransform();
  }

  hide() {
    this.visible = false;
    this.el.classList.add('hidden');
  }

  toggle() {
    if (this.visible) this.hide();
    else this.show();
    return this.visible;
  }

  setAngle(deg) {
    let a = deg % 360;
    if (a < 0) a += 360;
    this.angle = Math.round(a * 10) / 10;
    this.syncTransform();
  }

  syncTransform() {
    this.el.style.left = `${this.cx - this.length / 2}px`;
    this.el.style.top = `${this.cy - this.thickness / 2}px`;
    this.el.style.transform = `rotate(${this.angle}deg)`;
    this.degBadge.textContent = `${Math.round(this.angle)}°`;
  }

  startDrag(e) {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const origCx = this.cx;
    const origCy = this.cy;
    const onMove = (ev) => {
      this.cx = origCx + (ev.clientX - startX);
      this.cy = origCy + (ev.clientY - startY);
      this.syncTransform();
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  startRotate(e) {
    e.preventDefault();
    e.stopPropagation();
    const sr = this.stageEl.getBoundingClientRect();
    const centerClientX = sr.left + this.cx;
    const centerClientY = sr.top + this.cy;
    const startAng = Math.atan2(e.clientY - centerClientY, e.clientX - centerClientX);
    const origDeg = this.angle;

    const onMove = (ev) => {
      const cur = Math.atan2(ev.clientY - centerClientY, ev.clientX - centerClientX);
      let deg = origDeg + ((cur - startAng) * 180) / Math.PI;
      if (ev.shiftKey) {
        deg = Math.round(deg / 15) * 15;
      } else {
        // Gentle magnetic snap to 0° / 45° / 90° / 135° / 180° / 225° / 270° / 315°
        for (const t of [0, 45, 90, 135, 180, 225, 270, 315, 360]) {
          if (Math.abs(((deg % 360) + 360) % 360 - t) < 2.2) {
            deg = t;
            break;
          }
        }
      }
      this.setAngle(deg);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  /**
   * Returns a straight-edge snap lock descriptor if (clientX, clientY) is within 24px of
   * either ruler edge; otherwise null.
   */
  getEdgeLock(clientX, clientY) {
    if (!this.visible) return null;
    const sr = this.stageEl.getBoundingClientRect();
    const lx = clientX - sr.left - this.cx;
    const ly = clientY - sr.top - this.cy;
    const rad = (-this.angle * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const rx = lx * cos - ly * sin;
    const ry = lx * sin + ly * cos;
    const halfL = this.length / 2 + 16;
    if (Math.abs(rx) > halfL) return null;
    const halfT = this.thickness / 2;
    const distTop = Math.abs(ry + halfT);
    const distBot = Math.abs(ry - halfT);
    const tol = 24;
    if (distTop <= tol && distTop <= distBot) return { edgeY: -halfT, rad: (this.angle * Math.PI) / 180 };
    if (distBot <= tol) return { edgeY: halfT, rad: (this.angle * Math.PI) / 180 };
    return null;
  }

  /**
   * Projects (clientX, clientY) onto the locked ruler edge in client coordinates.
   */
  projectOntoEdge(clientX, clientY, lock) {
    const sr = this.stageEl.getBoundingClientRect();
    const lx = clientX - sr.left - this.cx;
    const ly = clientY - sr.top - this.cy;
    const invCos = Math.cos(-lock.rad);
    const invSin = Math.sin(-lock.rad);
    const rx = lx * invCos - ly * invSin;
    const ry = lock.edgeY;
    const cos = Math.cos(lock.rad);
    const sin = Math.sin(lock.rad);
    return {
      clientX: sr.left + this.cx + (rx * cos - ry * sin),
      clientY: sr.top + this.cy + (rx * sin + ry * cos)
    };
  }

  destroy() {
    this.el.remove();
  }
}
