// Motors: one buzzy voice each at the blade-pass frequency, so rolls and prop wash can be heard, plus rushing air.
/** How much higher (or lower) a quad at p, moving at v, sounds to somebody standing at `ear`: it drops as it goes by */
export function doppler(p, v, ear) {
  const x = p[0] - ear.x, y = p[1] - ear.y, z = p[2] - ear.z, away = (v[0] * x + v[1] * y + v[2] * z) / Math.max(0.5, Math.hypot(x, y, z));
  return 343 / (343 + Math.max(-120, Math.min(120, away)));
}

export class MotorSound {
  constructor(spec, volume) {
    this.spec = spec;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ac = (this.ac = new AC());
    this.out = ac.createGain();
    this.out.gain.value = 0;
    const comp = ac.createDynamicsCompressor();
    this.out.connect(comp).connect(ac.destination);
    this.tone = ac.createBiquadFilter();
    this.tone.type = 'lowpass';
    this.tone.connect(this.out);
    this.voices = [0, 1, 2, 3].map((i) => {
      const o = ac.createOscillator(), o2 = ac.createOscillator(), g = ac.createGain();
      o.type = 'sawtooth'; o2.type = 'triangle';
      o.detune.value = [-7, 5, 9, -4][i];
      o.connect(g); o2.connect(g); g.connect(this.tone);
      g.gain.value = 0; o.start(); o2.start();
      return { o, o2, g };
    });
    const buf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    this.noiseBuf = buf;
    this.air = ac.createBufferSource();
    this.air.buffer = buf; this.air.loop = true;
    this.airF = ac.createBiquadFilter();
    this.airF.type = 'bandpass'; this.airF.Q.value = 0.6;
    this.airG = ac.createGain();
    this.airG.gain.value = 0;
    this.air.connect(this.airF).connect(this.airG).connect(this.out);
    this.air.start();
    // your own noise coming back off what you pass: a few milliseconds late, sharper the closer it is
    this.echo = ac.createDelay(0.05); this.echoF = ac.createBiquadFilter(); this.echoF.type = 'highpass'; this.echoF.frequency.value = 500;
    this.echoG = ac.createGain(); this.echoG.gain.value = 0;
    this.tone.connect(this.echo); this.airG.connect(this.echo); this.echo.connect(this.echoF).connect(this.echoG).connect(this.out);
    // and the rush of it going by; leaves hiss higher
    this.rush = ac.createBufferSource(); this.rush.buffer = buf; this.rush.loop = true; this.rush.playbackRate.value = 0.83;
    this.rushF = ac.createBiquadFilter(); this.rushF.type = 'bandpass'; this.rushF.Q.value = 0.8; this.rushG = ac.createGain(); this.rushG.gain.value = 0;
    this.rush.connect(this.rushF).connect(this.rushG).connect(this.out); this.rush.start();
    // a train: a deep rumble, and the wheels' hiss when it's close
    this.rail = ac.createBufferSource(); this.rail.buffer = buf; this.rail.loop = true; this.rail.playbackRate.value = 0.5;
    this.railF = ac.createBiquadFilter(); this.railF.type = 'lowpass'; this.railF.frequency.value = 200; this.railG = ac.createGain(); this.railG.gain.value = 0;
    this.rail.connect(this.railF).connect(this.railG).connect(this.out); this.rail.start();
    this.bell = ac.createOscillator(); this.bell.type = 'triangle'; this.bell.frequency.value = 660; this.bellG = ac.createGain(); this.bellG.gain.value = 0;
    this.bell.connect(this.bellG).connect(this.out); this.bell.start();
    this.setVolume(volume);
  }

  setVolume(v) { this.volume = v; if (this.ac) this.out.gain.setTargetAtTime(v * 0.5, this.ac.currentTime, 0.05); }

  resume() { this.ac?.resume?.().catch(() => {}); this.setVolume(this.volume); }
  hush() { if (!this.ac) return; const t = this.ac.currentTime; this.out.gain.setTargetAtTime(0, t, 0.04); for (const g of [this.railG, this.bellG]) g.gain.setTargetAtTime(0, t, 0.04); }          // nobody updates those two in a replay

  /** close: 0 (nothing within reach) .. 1 (touching); gap: metres to it; leaves: 0..1 */
  passing(close, gap, leaves, speed) {
    if (!this.ac) return;
    const t = this.ac.currentTime, v = Math.min(1, speed / 28);
    this.echo.delayTime.setTargetAtTime(Math.min(0.045, 0.0008 + (2 * gap) / 343), t, 0.02);
    this.echoG.gain.setTargetAtTime(0.75 * close ** 1.5, t, 0.03);
    this.rushF.frequency.setTargetAtTime(420 + 900 * v + 2600 * leaves, t, 0.03);
    this.rushG.gain.setTargetAtTime(0.7 * v * v * close ** 1.3 + 0.4 * leaves * (0.15 + v), t, 0.02);
  }

  /** d: metres to a level crossing that is about to shut or is shut: the two notes of its alarm */
  alarm(d) {
    if (!this.ac) return;
    const t = this.ac.currentTime;
    this.bell.frequency.setTargetAtTime(Math.floor(t * 4.4) % 2 ? 660 : 880, t, 0.004);
    this.bellG.gain.setTargetAtTime(d > 160 ? 0 : 0.1 / (1 + (d / 14) ** 1.7), t, 0.05);
  }

  /** d: metres to the closest coach; v: how fast it runs, m/s */
  train(d, v) {
    if (!this.ac) return;
    const t = this.ac.currentTime, near = 1 / (1 + (d / 16) ** 1.6), go = Math.min(1, v / 18);
    this.railF.frequency.setTargetAtTime(130 + 1500 * near * go, t, 0.08);
    this.railG.gain.setTargetAtTime(d > 400 ? 0 : 0.9 * near * go, t, 0.08);
  }

  // near: 0..1, how close the listener is (1 = on board)
  // pitch: 1, or doppler()
  update(n, speed, near = 1, pitch = 1) {
    if (!this.ac) return;
    const t = this.ac.currentTime, s = this.spec;
    let sum = 0;
    this.voices.forEach((v, i) => {
      const f = Math.max(20, (n[i] * s.maxRpm / 60) * s.blades * pitch);
      v.o.frequency.setTargetAtTime(f, t, 0.012);
      v.o2.frequency.setTargetAtTime(f * 2, t, 0.012);
      v.g.gain.setTargetAtTime(0.16 * n[i] ** 1.4 * near, t, 0.015);
      sum += n[i] / 4;
    });
    this.tone.frequency.setTargetAtTime(700 + sum * 5200, t, 0.03);
    this.airF.frequency.setTargetAtTime(500 + sum * 2400 + speed * 22, t, 0.05);
    this.airG.gain.setTargetAtTime((0.24 * sum ** 1.6 + Math.min(0.2, speed * 0.004)) * near, t, 0.03);
  }

  knock(speed) {
    if (!this.ac) return;
    const t = this.ac.currentTime, b = this.ac.createBufferSource(), f = this.ac.createBiquadFilter(), g = this.ac.createGain();
    b.buffer = this.noiseBuf; f.type = 'lowpass'; f.frequency.value = 500 + speed * 160;
    g.gain.setValueAtTime(Math.min(1.2, 0.15 + speed * 0.08), t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    b.connect(f).connect(g).connect(this.out);
    b.start(t, Math.random()); b.stop(t + 0.2);
  }

  // a ring passed: one, two or three rising notes
  ping(n) {
    if (!this.ac) return;
    for (let i = 0; i < n; i++) {
      const t = this.ac.currentTime + i * 0.09, o = this.ac.createOscillator(), g = this.ac.createGain();
      o.frequency.value = [880, 1174, 1568][i];
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.35, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      o.connect(g).connect(this.out); o.start(t); o.stop(t + 0.18);
    }
  }

  // you have the sticks again: two rising notes
  ready() { this.ping(2); }

  dispose() { this.ac?.close?.().catch(() => {}); this.ac = null; }
}
