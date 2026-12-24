// Betaflight-style OSD on its own canvas. It's mixed into the camera picture before that's transmitted, the way a
// flight controller does it, so weak signal eats the numbers too.
import * as THREE from 'three';

const W = 720, H = 480, CW = 24, CH = 30;      // 30 x 16 characters
const clock = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export class Osd {
  constructor() {
    this.c = document.createElement('canvas');
    this.c.width = W; this.c.height = H;
    this.g = this.c.getContext('2d');
    this.tex = new THREE.CanvasTexture(this.c);
    this.tex.generateMipmaps = false;
    this.tex.minFilter = THREE.LinearFilter;
    this.last = -1;
  }

  text(s, col, row, align = 'left') {
    const { g } = this, x = col * CW, y = row * CH + 23;
    g.textAlign = align;
    g.strokeText(s, x, y);
    g.fillText(s, x, y);
  }

  arrow(x, y, a, r) {
    const { g } = this;
    g.save(); g.translate(x, y); g.rotate(a);
    g.beginPath(); g.moveTo(0, -r); g.lineTo(r * 0.72, r * 0.75); g.lineTo(0, r * 0.32); g.lineTo(-r * 0.72, r * 0.75); g.closePath();
    g.stroke(); g.fill(); g.restore();
  }

  // d: { t, cell, cells, mah, amps, throttle, speed m/s, alt, homeDist, homeDir (rad, 0 = ahead), mode, armed, warn, bars 0..1 }
  draw(d, now) {
    if (now >= this.last && now - this.last < 0.1) return this.tex;          // a film has a clock of its own, which may be behind
    this.last = now;
    const { g } = this;
    g.clearRect(0, 0, W, H);
    g.font = '700 25px ui-monospace, "DejaVu Sans Mono", Menlo, Consolas, monospace';
    g.lineJoin = 'round'; g.lineWidth = 6; g.strokeStyle = '#000'; g.fillStyle = '#fff';
    const flash = Math.floor(now * 2.5) % 2 === 0;
    // crosshair
    for (const [a, b] of [[-26, -10], [10, 26]]) { g.beginPath(); g.moveTo(W / 2 + a, H / 2); g.lineTo(W / 2 + b, H / 2); g.stroke(); }
    g.save(); g.lineWidth = 2.5; g.strokeStyle = '#fff';
    for (const [a, b] of [[-25, -11], [11, 25]]) { g.beginPath(); g.moveTo(W / 2 + a, H / 2); g.lineTo(W / 2 + b, H / 2); g.stroke(); }
    g.beginPath(); g.moveTo(W / 2, H / 2 - 5); g.lineTo(W / 2, H / 2 + 5); g.stroke(); g.restore();
    // top: link bars, home, flight time
    for (let i = 0; i < 5; i++) {
      const h = 7 + i * 4, x = 1.5 * CW + i * 9, on = d.bars * 5 > i + 0.2;
      g.lineWidth = 3; g.strokeRect(x, 1.8 * CH - h, 6, h);
      g.globalAlpha = on ? 1 : 0.25; g.fillRect(x, 1.8 * CH - h, 6, h); g.globalAlpha = 1;
    }
    g.lineWidth = 6;
    this.arrow(W / 2 - 34, 1.4 * CH, d.homeDir, 11);
    this.text(`${Math.round(d.homeDist)}m`, W / 2 / CW - 0.6, 1);
    this.text(clock(d.t), 28.5, 1, 'right');
    if (d.lap) this.text(d.lap, 15, 2.1, 'center');
    // the next ring, when it's out of sight: which way to turn
    if (d.next != null) this.arrow(W / 2 + Math.sin(d.next) * 88, H / 2 - Math.cos(d.next) * 88, d.next, 13);
    // sides: speed and height
    this.text(`${Math.round(d.speed * 3.6)}`, 5, 7.5, 'right'); this.text('KMH', 5.3, 7.5);
    this.text(`${d.alt.toFixed(d.alt < 10 ? 1 : 0)}M`, 28.5, 7.5, 'right');
    // bottom: battery, throttle, mode, charge used
    const low = d.cell < 3.5, dead = d.cell < 3.3;
    if (!low || flash) this.text(`${d.cell.toFixed(2)}V`, 1.5, 14);
    this.text(`${(d.cell * d.cells).toFixed(1)}V`, 1.5, 13);
    this.text(`${Math.round(d.amps)}A`, 9.5, 14, 'left');
    this.text(`${Math.round(d.throttle * 100)}%`, 16.5, 14, 'right');
    this.text(d.mode === 'angle' ? 'ANGL' : 'ACRO', 18, 14);
    this.text(`${Math.round(d.mah)}MAH`, 28.5, 14, 'right');
    const warn = d.warn || (dead ? 'LAND NOW' : low ? 'LOW BATTERY' : '');
    if (warn && flash) this.text(warn, 15, 10.5, 'center');
    this.tex.needsUpdate = true;
    return this.tex;
  }

  dispose() { this.tex.dispose(); }
}
