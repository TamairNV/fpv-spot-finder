// Motors: one buzzy voice each at the blade-pass frequency, so rolls and prop wash can be heard, plus rushing air.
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
    this.setVolume(volume);
  }

  setVolume(v) { this.volume = v; if (this.ac) this.out.gain.setTargetAtTime(v * 0.5, this.ac.currentTime, 0.05); }

  resume() { this.ac?.resume?.().catch(() => {}); this.setVolume(this.volume); }
  hush() { if (this.ac) this.out.gain.setTargetAtTime(0, this.ac.currentTime, 0.04); }

  // near: 0..1, how close the listener is (1 = on board)
  update(n, speed, near = 1) {
    if (!this.ac) return;
    const t = this.ac.currentTime, s = this.spec;
    let sum = 0;
    this.voices.forEach((v, i) => {
      const f = Math.max(20, (n[i] * s.maxRpm / 60) * s.blades);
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

  dispose() { this.ac?.close?.().catch(() => {}); this.ac = null; }
}
