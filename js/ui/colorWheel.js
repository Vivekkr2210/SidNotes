// Reusable interactive Canvas HSL Color Wheel + Brightness Slider + Hex input for SidNotes
import { el } from '../utils.js';

function hsvToRgb(h, s, v) {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map((x) => Math.max(0, Math.min(255, x)).toString(16).padStart(2, '0')).join('').toUpperCase();
}

function hexToHsv(hex) {
  let c = (hex || '#3B6EF5').replace('#', '').trim();
  if (c.length === 3) c = c.split('').map((x) => x + x).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(c)) c = '3B6EF5';
  const r = parseInt(c.slice(0, 2), 16) / 255;
  const g = parseInt(c.slice(2, 4), 16) / 255;
  const b = parseInt(c.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  if (h < 0) h += 360;
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}

/**
 * Creates a touch/stylus-friendly interactive color wheel element.
 */
export function createColorWheel({ value = '#3B6EF5', size = 156, onChange }) {
  let hsv = hexToHsv(value);

  const canvas = el('canvas', {
    width: size,
    height: size,
    class: 'cw-canvas',
    style: { width: `${size}px`, height: `${size}px`, touchAction: 'none' }
  });
  const ctx = canvas.getContext('2d');

  const knob = el('div', { class: 'cw-knob' });
  const wheelBox = el('div', { class: 'cw-wheel-box', style: { width: `${size}px`, height: `${size}px` } }, [canvas, knob]);

  const swatchPreview = el('div', { class: 'cw-preview' });
  const hexInput = el('input', {
    type: 'text',
    class: 'cw-hex-input',
    maxlength: '7',
    value: value.toUpperCase(),
    spellcheck: 'false',
    ariaLabel: 'Hex color code'
  });

  const brightSlider = el('input', {
    type: 'range',
    class: 'range cw-bright-slider',
    min: '0.05',
    max: '1',
    step: '0.01',
    value: hsv.v
  });

  const drawWheel = () => {
    const r = size / 2;
    const img = ctx.createImageData(size, size);
    const data = img.data;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = x - r;
        const dy = y - r;
        const dist = Math.hypot(dx, dy);
        const idx = (y * size + x) * 4;
        if (dist <= r) {
          let hue = (Math.atan2(dy, dx) * 180) / Math.PI;
          if (hue < 0) hue += 360;
          const sat = Math.min(1, dist / r);
          const [rr, gg, bb] = hsvToRgb(hue, sat, hsv.v);
          // Smooth antialias at circle rim
          const alpha = dist > r - 1.2 ? Math.max(0, (r - dist) / 1.2) : 1;
          data[idx] = rr;
          data[idx + 1] = gg;
          data[idx + 2] = bb;
          data[idx + 3] = Math.round(alpha * 255);
        } else {
          data[idx + 3] = 0;
        }
      }
    }
    ctx.putImageData(img, 0, 0);
  };

  const syncUi = (emit = false) => {
    const r = size / 2;
    const rad = (hsv.h * Math.PI) / 180;
    const kx = r + Math.cos(rad) * hsv.s * (r - 2);
    const ky = r + Math.sin(rad) * hsv.s * (r - 2);
    const [rr, gg, bb] = hsvToRgb(hsv.h, hsv.s, hsv.v);
    const hex = rgbToHex(rr, gg, bb);

    knob.style.left = `${kx}px`;
    knob.style.top = `${ky}px`;
    knob.style.background = hex;
    swatchPreview.style.background = hex;
    if (document.activeElement !== hexInput) hexInput.value = hex;
    brightSlider.value = hsv.v;
    const [fullR, fullG, fullB] = hsvToRgb(hsv.h, hsv.s, 1);
    brightSlider.style.background = `linear-gradient(90deg, #000000, ${rgbToHex(fullR, fullG, fullB)})`;

    if (emit) onChange?.(hex);
  };

  const pickAt = (clientX, clientY) => {
    const rect = canvas.getBoundingClientRect();
    const r = rect.width / 2;
    const dx = clientX - rect.left - r;
    const dy = clientY - rect.top - r;
    let hue = (Math.atan2(dy, dx) * 180) / Math.PI;
    if (hue < 0) hue += 360;
    const sat = Math.min(1, Math.hypot(dx, dy) / r);
    hsv.h = hue;
    hsv.s = sat;
    syncUi(true);
  };

  let dragging = false;
  wheelBox.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    dragging = true;
    wheelBox.setPointerCapture?.(e.pointerId);
    pickAt(e.clientX, e.clientY);
  });
  wheelBox.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    pickAt(e.clientX, e.clientY);
  });
  const endDrag = () => { dragging = false; };
  wheelBox.addEventListener('pointerup', endDrag);
  wheelBox.addEventListener('pointercancel', endDrag);

  brightSlider.addEventListener('input', () => {
    hsv.v = parseFloat(brightSlider.value);
    drawWheel();
    syncUi(true);
  });

  hexInput.addEventListener('input', () => {
    const val = hexInput.value.trim();
    if (/^#?[0-9a-fA-F]{6}$/.test(val)) {
      const normalized = val.startsWith('#') ? val : `#${val}`;
      hsv = hexToHsv(normalized);
      drawWheel();
      syncUi(true);
    }
  });

  drawWheel();
  syncUi(false);

  return el('div', { class: 'cw-wrap' }, [
    wheelBox,
    el('div', { class: 'cw-controls' }, [
      el('div', { class: 'cw-bright-row' }, [
        el('span', { class: 'field-label', text: 'Shade' }),
        brightSlider
      ]),
      el('div', { class: 'cw-hex-row' }, [
        swatchPreview,
        hexInput
      ])
    ])
  ]);
}

