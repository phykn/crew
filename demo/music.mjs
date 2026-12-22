// The film's own sound, made from plain waves so it owes nobody a licence: a chiptune that lands on the film's cuts
import fs from 'node:fs';

const RATE = 44100;
const BEAT = 0.5;

// hits: { at, kind } for the sounds a picture makes, such as a key, a cut, or a stamp
export function writeMusic(file, length, { start, drop, lift, end }, hits) {
  const out = new Float32Array(Math.ceil(length * RATE));
  // The same noise every time, so the same film gives the same file
  let seed = 7;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const add = (at, span, wave) => {
    const from = Math.round(at * RATE);
    const n = Math.round(span * RATE);
    for (let i = 0; i < n && from + i < out.length; i++) if (from + i >= 0) out[from + i] += wave(i / RATE, i / n);
  };
  const hz = (note) => 440 * 2 ** ((note - 69) / 12);
  const square = (f, t, duty = 0.5) => ((f * t) % 1 < duty ? 1 : -1);
  const triangle = (f, t) => 4 * Math.abs(((f * t) % 1) - 0.5) - 1;
  const pluck = (at, note, span, gain, duty) =>
    add(at, span, (t, p) => square(hz(note), t, duty) * gain * (1 - p) ** 2 * Math.min(1, t * 400));
  const bass = (at, note, span, gain) =>
    add(at, span, (t, p) => triangle(hz(note), t) * gain * (1 - p ** 6) * Math.min(1, t * 300));
  const kick = (at, gain = 0.5) =>
    add(at, 0.22, (t, p) => Math.sin(2 * Math.PI * (48 * t + 9 * (1 - Math.exp(-t * 28)))) * gain * (1 - p) ** 1.5);
  const hat = (at, gain) => add(at, 0.05, (_t, p) => noise() * gain * (1 - p) ** 3);
  const snare = (at, gain = 0.17) =>
    add(at, 0.16, (t, p) => (noise() * 0.8 + Math.sin(2 * Math.PI * 190 * t) * 0.5) * gain * (1 - p) ** 2.4);

  // Am, F, C, G: two beats of root each, and an arpeggio over them
  const CHORDS = [
    [57, 60, 64, 69],
    [53, 57, 60, 65],
    [48, 55, 60, 64],
    [55, 59, 62, 67],
  ];
  const TUNE = [76, null, 79, 81, null, 79, 76, 72, 74, null, 76, 79, null, 74, 71, null];
  for (let beat = 0; start + beat * BEAT < end; beat++) {
    const at = start + beat * BEAT;
    const chord = CHORDS[Math.floor(beat / 4) % 4];
    const full = at >= drop - 0.01;
    for (let i = 0; i < 4; i++)
      pluck(at + (i * BEAT) / 4, chord[[0, 2, 3, 1][i]] + 12, 0.16, full ? 0.055 : 0.04, 0.25);
    if (!full) continue;
    bass(at, chord[0] - 12, 0.22, 0.2);
    bass(at + BEAT / 2, chord[0] - (beat % 2 ? 0 : 12), 0.2, 0.17);
    kick(at);
    if (beat % 2) snare(at);
    hat(at + BEAT / 2, 0.08);
    hat(at + BEAT / 4, 0.03);
    // The tune joins for the last part, so the film rises to its end
    if (at >= lift - 0.01)
      for (const half of [0, 1]) {
        const note = TUNE[(beat * 2 + half) % TUNE.length];
        if (note) pluck(at + (half * BEAT) / 2, note, 0.3, 0.075, 0.5);
      }
  }
  // The last chord rings out
  for (const note of [57, 64, 69, 72, 76])
    add(end, 1.8, (t, p) => triangle(hz(note), t) * 0.085 * (1 - p) ** 2 * Math.min(1, t * 200));
  kick(end, 0.55);

  const HIT = {
    key: (at) => add(at, 0.025, (_t, p) => noise() * 0.1 * (1 - p) ** 2),
    enter: (at) => [69, 76, 81].forEach((note, i) => pluck(at + i * 0.06, note, 0.16, 0.12, 0.5)),
    cut: (at) => add(at - 0.14, 0.2, (_t, p) => noise() * 0.07 * Math.sin(Math.PI * p) ** 2),
    bad: (at) => [52, 46].forEach((note, i) => pluck(at + i * 0.11, note, 0.24, 0.16, 0.5)),
    good: (at) => [72, 76, 79, 84].forEach((note, i) => pluck(at + i * 0.065, note, 0.22, 0.12, 0.5)),
  };
  for (const { at, kind } of hits) HIT[kind](at);

  // Loud enough to hear and never clipped
  const peak = out.reduce((most, v) => Math.max(most, Math.abs(v)), 0);
  const wav = Buffer.alloc(44 + out.length * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + out.length * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(RATE, 24);
  wav.writeUInt32LE(RATE * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(out.length * 2, 40);
  out.forEach((v, i) => wav.writeInt16LE(Math.round((v / peak) * 0.8 * 32767), 44 + i * 2));
  fs.writeFileSync(file, wav);
}
