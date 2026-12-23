import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, "..", "client", "public", "sounds");
const SAMPLE_RATE = 22050;
const TARGET_RMS_DB = -14;
const TARGET_RMS = Math.pow(10, TARGET_RMS_DB / 20);
const MAX_PEAK = 0.78;

fs.mkdirSync(OUT_DIR, { recursive: true });

function seededRandom(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeBuffer(durationSec) {
  return new Float32Array(Math.floor(durationSec * SAMPLE_RATE));
}

function saw(phase) {
  return 2 * (phase - Math.floor(phase + 0.5));
}

function square(phase) {
  return Math.sin(phase * 2 * Math.PI) >= 0 ? 1 : -1;
}

function tri(phase) {
  return 2 * Math.abs(2 * (phase - Math.floor(phase + 0.5))) - 1;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function applyFade(buf, fadeInSec = 0.008, fadeOutSec = 0.025) {
  const nIn = Math.min(Math.floor(fadeInSec * SAMPLE_RATE), buf.length);
  const nOut = Math.min(Math.floor(fadeOutSec * SAMPLE_RATE), buf.length);
  for (let i = 0; i < nIn; i++) buf[i] *= i / Math.max(1, nIn);
  for (let i = 0; i < nOut; i++) buf[buf.length - 1 - i] *= i / Math.max(1, nOut);
}

function lowpass(buf, cutoffHz) {
  const rc = 1 / (2 * Math.PI * cutoffHz);
  const dt = 1 / SAMPLE_RATE;
  const alpha = dt / (rc + dt);
  let y = 0;
  for (let i = 0; i < buf.length; i++) {
    y = y + alpha * (buf[i] - y);
    buf[i] = y;
  }
}

function normalize(buf, rmsTarget = TARGET_RMS, peakLimit = MAX_PEAK) {
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i];
    sumSq += v * v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, buf.length));
  if (rms < 1e-6) return;
  let gain = rmsTarget / rms;
  if (peak * gain > peakLimit) gain = peakLimit / peak;
  for (let i = 0; i < buf.length; i++) {
    buf[i] = clamp(buf[i] * gain, -1, 1);
  }
}

function writeWav(filePath, samples) {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(SAMPLE_RATE * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write("data", 36);
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < numSamples; i++) {
    const s = Math.round(clamp(samples[i], -1, 1) * 32767);
    buf.writeInt16LE(s, 44 + i * 2);
  }
  fs.writeFileSync(filePath, buf);
}

// --- 9 Original Soundboard Clips (all <= 2.0s, well under 3s limit) ---

function makeAirhorn() {
  const buf = makeBuffer(1.35);
  const bursts = [
    [0.0, 0.22],
    [0.28, 0.50],
    [0.58, 1.28],
  ];
  const freqs = [349.23, 355.5, 523.25, 698.46];
  const phases = freqs.map(() => 0);
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    let env = 0;
    for (const [a, b] of bursts) {
      if (t >= a && t <= b) {
        const len = b - a;
        const pos = t - a;
        const att = Math.min(1, pos / 0.012);
        const rel = Math.min(1, (b - t) / (len > 0.4 ? 0.22 : 0.04));
        env = Math.max(env, att * rel);
      }
    }
    let val = 0;
    for (let k = 0; k < freqs.length; k++) {
      phases[k] += freqs[k] / SAMPLE_RATE;
      val += saw(phases[k]) * (k < 2 ? 0.36 : 0.14);
    }
    buf[i] = val * env;
  }
  lowpass(buf, 2600);
  applyFade(buf);
  normalize(buf);
  return buf;
}

function makeSadHorn() {
  const buf = makeBuffer(1.75);
  const notes = [
    { start: 0.0, end: 0.34, freq: 293.66 },
    { start: 0.38, end: 0.72, freq: 277.18 },
    { start: 0.76, end: 1.10, freq: 261.63 },
    { start: 1.14, end: 1.72, freq: 246.94, slide: -14 },
  ];
  let phase = 0;
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    let val = 0;
    for (const n of notes) {
      if (t >= n.start && t <= n.end) {
        const p = (t - n.start) / (n.end - n.start);
        const env = Math.min(1, p / 0.08) * Math.min(1, (1 - p) / 0.18);
        const vib = n.slide ? Math.sin(t * 2 * Math.PI * 5.8) * 3.5 : Math.sin(t * 2 * Math.PI * 4) * 1.2;
        const f = n.freq + (n.slide ? n.slide * p : 0) + vib;
        phase += f / SAMPLE_RATE;
        val = (saw(phase) * 0.65 + tri(phase * 0.5) * 0.35) * env;
      }
    }
    buf[i] = val;
  }
  lowpass(buf, 1100);
  applyFade(buf);
  normalize(buf);
  return buf;
}

function makeBoing() {
  const buf = makeBuffer(0.75);
  let phase = 0;
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    const f = 190 + 260 * (1 - Math.exp(-t * 9)) + Math.sin(t * 2 * Math.PI * 16) * 140 * Math.exp(-t * 2.8);
    phase += f / SAMPLE_RATE;
    const env = Math.min(1, t / 0.008) * Math.exp(-t * 3.6);
    buf[i] = (Math.sin(phase * 2 * Math.PI) * 0.75 + tri(phase) * 0.25) * env;
  }
  applyFade(buf);
  normalize(buf);
  return buf;
}

function makeRimshot() {
  const buf = makeBuffer(1.05);
  const rand = seededRandom(444);
  let ph1 = 0;
  let ph2 = 0;
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    let val = 0;
    // Ba
    if (t < 0.22) {
      const p = t;
      const f = 175 * Math.exp(-p * 11) + 72;
      ph1 += f / SAMPLE_RATE;
      val += Math.sin(ph1 * 2 * Math.PI) * Math.exp(-p * 16) * 0.9;
      val += (rand() * 2 - 1) * Math.exp(-p * 32) * 0.35;
    }
    // Dum
    if (t >= 0.22 && t < 0.5) {
      const p = t - 0.22;
      const f = 132 * Math.exp(-p * 9) + 58;
      ph2 += f / SAMPLE_RATE;
      val += Math.sin(ph2 * 2 * Math.PI) * Math.exp(-p * 14) * 1.0;
    }
    // Tss
    if (t >= 0.45) {
      const p = t - 0.45;
      const noise = rand() * 2 - 1;
      const env = Math.min(1, p / 0.006) * Math.exp(-p * 5.2);
      const prev = i > 0 ? buf[i - 1] : 0;
      val += (noise - prev * 0.5) * env * 0.75;
    }
    buf[i] = val;
  }
  applyFade(buf);
  normalize(buf);
  return buf;
}

function makeKlaxon() {
  const buf = makeBuffer(1.25);
  let phase = 0;
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    const cycle = (t % 0.62) / 0.62;
    const f = 420 + 360 * Math.sin(cycle * Math.PI);
    phase += f / SAMPLE_RATE;
    const gate = (t % 0.62) < 0.54 ? 1 : 0.05;
    const env = Math.min(1, t / 0.015) * Math.min(1, (1.25 - t) / 0.06) * gate;
    buf[i] = (square(phase) * 0.45 + saw(phase) * 0.55) * env;
  }
  lowpass(buf, 1900);
  applyFade(buf);
  normalize(buf);
  return buf;
}

function makeOof() {
  const buf = makeBuffer(0.55);
  let phase = 0;
  let phase2 = 0;
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    const f = 220 * Math.exp(-t * 4.5) + 88;
    phase += f / SAMPLE_RATE;
    phase2 += (f * 2.02) / SAMPLE_RATE;
    const env = Math.min(1, t / 0.012) * Math.exp(-t * 5.8);
    buf[i] = (Math.sin(phase * 2 * Math.PI) * 0.8 + Math.sin(phase2 * 2 * Math.PI) * 0.25) * env;
  }
  lowpass(buf, 900);
  applyFade(buf);
  normalize(buf);
  return buf;
}

function makeTaunt() {
  const buf = makeBuffer(1.45);
  const notes = [
    [0.0, 0.16, 523.25],
    [0.18, 0.34, 659.25],
    [0.36, 0.52, 523.25],
    [0.54, 0.72, 659.25],
    [0.76, 1.38, 783.99],
  ];
  let phase = 0;
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    let val = 0;
    for (const [a, b, freq] of notes) {
      if (t >= a && t <= b) {
        const p = (t - a) / (b - a);
        const env = Math.min(1, p / 0.06) * Math.min(1, (1 - p) / 0.16);
        const vibrato = b - a > 0.4 ? Math.sin(t * 2 * Math.PI * 7) * 6 : 0;
        phase += (freq + vibrato) / SAMPLE_RATE;
        val = (tri(phase) * 0.55 + square(phase) * 0.25 + Math.sin(phase * 4 * Math.PI) * 0.2) * env;
      }
    }
    buf[i] = val;
  }
  lowpass(buf, 2200);
  applyFade(buf);
  normalize(buf);
  return buf;
}

function makeLaser() {
  const buf = makeBuffer(0.85);
  const shots = [0.0, 0.27, 0.54];
  let phase = 0;
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    let val = 0;
    for (const s of shots) {
      if (t >= s && t < s + 0.24) {
        const p = t - s;
        const f = 1800 * Math.exp(-p * 11.5) + 180;
        phase += f / SAMPLE_RATE;
        const env = Math.min(1, p / 0.005) * Math.exp(-p * 10);
        val += (saw(phase) * 0.5 + Math.sin(phase * 2 * Math.PI) * 0.5) * env;
      }
    }
    buf[i] = val;
  }
  lowpass(buf, 3200);
  applyFade(buf);
  normalize(buf);
  return buf;
}

function makeQuack() {
  const buf = makeBuffer(0.65);
  const quacks = [0.0, 0.30];
  let phase = 0;
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    let val = 0;
    for (const q of quacks) {
      if (t >= q && t < q + 0.24) {
        const p = (t - q) / 0.24;
        const f = 310 + 180 * Math.sin(p * Math.PI) - 60 * p;
        phase += f / SAMPLE_RATE;
        const nasal = Math.sin(phase * 2 * Math.PI) * 0.4 +
          Math.sin(phase * 4 * Math.PI) * 0.35 +
          Math.sin(phase * 6 * Math.PI) * 0.25;
        const env = Math.min(1, p / 0.1) * Math.pow(1 - p, 1.4);
        val += nasal * env;
      }
    }
    buf[i] = val;
  }
  lowpass(buf, 1750);
  applyFade(buf);
  normalize(buf);
  return buf;
}

// --- Game SFX (minimalist, subtle, crisp) ---

function makeMoveSfx() {
  const buf = makeBuffer(0.045);
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    buf[i] = Math.sin(2 * Math.PI * 320 * t) * Math.exp(-t * 95);
  }
  normalize(buf, 0.1, 0.3);
  return buf;
}

function makeRotateSfx() {
  const buf = makeBuffer(0.06);
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    const f = 460 + 220 * (t / 0.06);
    buf[i] = Math.sin(2 * Math.PI * f * t) * Math.exp(-t * 60);
  }
  normalize(buf, 0.12, 0.35);
  return buf;
}

function makeDropSfx() {
  const buf = makeBuffer(0.11);
  let phase = 0;
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    const f = 140 * Math.exp(-t * 22) + 52;
    phase += f / SAMPLE_RATE;
    buf[i] = Math.sin(phase * 2 * Math.PI) * Math.exp(-t * 28);
  }
  normalize(buf, 0.2, 0.55);
  return buf;
}

function makeClearSfx() {
  const buf = makeBuffer(0.28);
  const notes = [523.25, 659.25];
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    const freq = t < 0.1 ? notes[0] : notes[1];
    buf[i] = tri(freq * t) * Math.exp(-t * 9.5);
  }
  applyFade(buf, 0.005, 0.04);
  normalize(buf, 0.18, 0.5);
  return buf;
}

function makeQuadSfx() {
  const buf = makeBuffer(0.45);
  const freqs = [523.25, 659.25, 783.99, 1046.5];
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    let val = 0;
    for (let k = 0; k < freqs.length; k++) {
      const delay = k * 0.035;
      if (t >= delay) {
        val += tri(freqs[k] * (t - delay)) * Math.exp(-(t - delay) * 5.2) * 0.3;
      }
    }
    buf[i] = val;
  }
  applyFade(buf, 0.005, 0.05);
  normalize(buf, 0.22, 0.55);
  return buf;
}

function makeWarningSfx() {
  const buf = makeBuffer(0.18);
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    const f = t < 0.09 ? 580 : 440;
    buf[i] = Math.sin(2 * Math.PI * f * t) * Math.exp(-(t % 0.09) * 28);
  }
  normalize(buf, 0.12, 0.35);
  return buf;
}

function makeGarbageSfx() {
  const buf = makeBuffer(0.22);
  let phase = 0;
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    const f = 92 + 58 * (t / 0.22);
    phase += f / SAMPLE_RATE;
    buf[i] = (saw(phase) * 0.4 + Math.sin(phase * 2 * Math.PI) * 0.6) * Math.exp(-t * 11);
  }
  lowpass(buf, 420);
  normalize(buf, 0.18, 0.5);
  return buf;
}

function makeCountdownSfx() {
  const buf = makeBuffer(0.16);
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    buf[i] = Math.sin(2 * Math.PI * 523.25 * t) * Math.exp(-t * 16);
  }
  normalize(buf, 0.18, 0.45);
  return buf;
}

function makeGoSfx() {
  const buf = makeBuffer(0.32);
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    buf[i] = (Math.sin(2 * Math.PI * 783.99 * t) * 0.7 + tri(1046.5 * t) * 0.3) * Math.exp(-t * 6.5);
  }
  normalize(buf, 0.22, 0.55);
  return buf;
}

function makeKoSfx() {
  const buf = makeBuffer(0.5);
  let phase = 0;
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    const f = 320 * Math.exp(-t * 3.4) + 65;
    phase += f / SAMPLE_RATE;
    buf[i] = (saw(phase) * 0.4 + tri(phase) * 0.6) * Math.exp(-t * 4.2);
  }
  lowpass(buf, 900);
  normalize(buf, 0.2, 0.5);
  return buf;
}

function makeWinSfx() {
  const buf = makeBuffer(0.65);
  const notes = [
    [0.0, 523.25],
    [0.12, 659.25],
    [0.24, 783.99],
    [0.36, 1046.5],
  ];
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    let val = 0;
    for (const [start, freq] of notes) {
      if (t >= start) {
        val += tri(freq * (t - start)) * Math.exp(-(t - start) * 4.8) * 0.35;
      }
    }
    buf[i] = val;
  }
  applyFade(buf, 0.005, 0.08);
  normalize(buf, 0.2, 0.55);
  return buf;
}

function makeBellDing() {
  const buf = makeBuffer(0.95);
  const partials = [
    [1.0, 0.55, 3.2],
    [2.0, 0.25, 4.4],
    [2.76, 0.16, 5.2],
    [4.07, 0.08, 7.0],
  ];
  const base = 1046.5;
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    let val = 0;
    for (const [ratio, amp, decay] of partials) {
      val += Math.sin(2 * Math.PI * base * ratio * t) * amp * Math.exp(-t * decay);
    }
    buf[i] = val;
  }
  applyFade(buf, 0.004, 0.06);
  normalize(buf);
  return buf;
}

function makeVineBoom() {
  const buf = makeBuffer(1.15);
  let phase = 0;
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    const f = 135 * Math.exp(-t * 7.5) + 46;
    phase += f / SAMPLE_RATE;
    const env = Math.min(1, t / 0.008) * Math.exp(-t * 2.6);
    const sub = Math.sin(phase * 2 * Math.PI);
    buf[i] = Math.tanh(sub * 1.9) * env;
  }
  lowpass(buf, 340);
  applyFade(buf, 0.005, 0.08);
  normalize(buf);
  return buf;
}

function makeWhistle() {
  const buf = makeBuffer(1.05);
  let phase = 0;
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    const f = t < 0.45
      ? 680 + 920 * (t / 0.45)
      : 1600 - 1150 * ((t - 0.45) / 0.6);
    phase += f / SAMPLE_RATE;
    const env = Math.min(1, t / 0.02) * Math.min(1, (1.05 - t) / 0.08);
    buf[i] = (Math.sin(phase * 2 * Math.PI) * 0.8 + tri(phase) * 0.2) * env;
  }
  applyFade(buf);
  normalize(buf);
  return buf;
}

function makePowerUp() {
  const buf = makeBuffer(0.95);
  const notes = [392.0, 493.88, 587.33, 783.99, 987.77, 1174.66];
  const step = 0.11;
  let phase = 0;
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    const idx = Math.min(notes.length - 1, Math.floor(t / step));
    const localT = t - idx * step;
    phase += notes[idx] / SAMPLE_RATE;
    const env = t < notes.length * step
      ? Math.min(1, localT / 0.008) * Math.exp(-localT * 4.5)
      : Math.exp(-(t - notes.length * step) * 6.5);
    buf[i] = (tri(phase) * 0.6 + square(phase) * 0.25 + Math.sin(phase * 2 * Math.PI) * 0.15) * env;
  }
  lowpass(buf, 2800);
  applyFade(buf);
  normalize(buf);
  return buf;
}

function makeScratch() {
  const buf = makeBuffer(0.7);
  const rand = seededRandom(714);
  let phase = 0;
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    const f = 520 + 620 * Math.sin(t * 2 * Math.PI * 6.2) * Math.exp(-t * 1.4);
    phase += Math.abs(f) / SAMPLE_RATE;
    const grit = (rand() * 2 - 1) * 0.22;
    const env = Math.min(1, t / 0.01) * Math.min(1, (0.7 - t) / 0.08);
    buf[i] = (saw(phase) * 0.65 + grit) * env;
  }
  lowpass(buf, 2100);
  applyFade(buf);
  normalize(buf);
  return buf;
}

function makeBuzzer() {
  const buf = makeBuffer(0.9);
  let p1 = 0;
  let p2 = 0;
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    p1 += 146 / SAMPLE_RATE;
    p2 += 155 / SAMPLE_RATE;
    const env = Math.min(1, t / 0.01) * Math.min(1, (0.9 - t) / 0.06);
    buf[i] = (square(p1) * 0.48 + square(p2) * 0.48) * env;
  }
  lowpass(buf, 1250);
  applyFade(buf);
  normalize(buf);
  return buf;
}

function makeClap() {
  const buf = makeBuffer(1.15);
  const rand = seededRandom(1616);
  const hits = [0.0, 0.24, 0.48, 0.72];
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    let val = 0;
    for (const h of hits) {
      if (t >= h && t < h + 0.19) {
        const p = t - h;
        const burst = p < 0.025 ? Math.sin(p / 0.025 * Math.PI * 3) * 0.5 + 0.6 : 1;
        val += (rand() * 2 - 1) * burst * Math.exp(-p * 24);
      }
    }
    buf[i] = val;
  }
  lowpass(buf, 2900);
  applyFade(buf);
  normalize(buf);
  return buf;
}

function makeCricket() {
  const buf = makeBuffer(1.25);
  const chirps = [0.05, 0.48, 0.90];
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    let val = 0;
    for (const c of chirps) {
      if (t >= c && t < c + 0.22) {
        const p = t - c;
        const pulse = Math.sin(p * 2 * Math.PI * 36) > 0 ? 1 : 0.08;
        const env = Math.min(1, p / 0.02) * Math.min(1, (0.22 - p) / 0.03) * pulse;
        val += Math.sin(2 * Math.PI * 3400 * t) * env;
      }
    }
    buf[i] = val;
  }
  applyFade(buf);
  normalize(buf);
  return buf;
}

function makeGong() {
  const buf = makeBuffer(1.75);
  const rand = seededRandom(1818);
  const partials = [
    [110, 0.5, 1.3],
    [164, 0.34, 1.7],
    [237, 0.26, 2.2],
    [349, 0.18, 2.9],
    [471, 0.12, 3.8],
  ];
  for (let i = 0; i < buf.length; i++) {
    const t = i / SAMPLE_RATE;
    let val = 0;
    for (const [freq, amp, decay] of partials) {
      const wobble = Math.sin(t * 2 * Math.PI * 2.4) * 1.6;
      val += Math.sin(2 * Math.PI * (freq + wobble) * t) * amp * Math.exp(-t * decay);
    }
    val += (rand() * 2 - 1) * Math.exp(-t * 14) * 0.22;
    const att = Math.min(1, t / 0.015);
    buf[i] = val * att;
  }
  lowpass(buf, 1800);
  applyFade(buf, 0.006, 0.16);
  normalize(buf);
  return buf;
}

const files = {
  "sb-1.wav": makeAirhorn(),
  "sb-2.wav": makeSadHorn(),
  "sb-3.wav": makeBoing(),
  "sb-4.wav": makeRimshot(),
  "sb-5.wav": makeKlaxon(),
  "sb-6.wav": makeOof(),
  "sb-7.wav": makeTaunt(),
  "sb-8.wav": makeLaser(),
  "sb-9.wav": makeQuack(),
  "sb-10.wav": makeBellDing(),
  "sb-11.wav": makeVineBoom(),
  "sb-12.wav": makeWhistle(),
  "sb-13.wav": makePowerUp(),
  "sb-14.wav": makeScratch(),
  "sb-15.wav": makeBuzzer(),
  "sb-16.wav": makeClap(),
  "sb-17.wav": makeCricket(),
  "sb-18.wav": makeGong(),
  "sfx-move.wav": makeMoveSfx(),
  "sfx-rotate.wav": makeRotateSfx(),
  "sfx-drop.wav": makeDropSfx(),
  "sfx-clear.wav": makeClearSfx(),
  "sfx-quad.wav": makeQuadSfx(),
  "sfx-warning.wav": makeWarningSfx(),
  "sfx-garbage.wav": makeGarbageSfx(),
  "sfx-countdown.wav": makeCountdownSfx(),
  "sfx-go.wav": makeGoSfx(),
  "sfx-ko.wav": makeKoSfx(),
  "sfx-win.wav": makeWinSfx(),
};

for (const [name, samples] of Object.entries(files)) {
  const outPath = path.join(OUT_DIR, name);
  writeWav(outPath, samples);
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    sumSq += samples[i] * samples[i];
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  const rmsDb = (20 * Math.log10(Math.sqrt(sumSq / samples.length))).toFixed(1);
  const dur = (samples.length / SAMPLE_RATE).toFixed(2);
  console.log(`Generated ${name} (${dur}s, RMS ${rmsDb} dBFS, peak ${peak.toFixed(2)})`);
}
