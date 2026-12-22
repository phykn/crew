// Films the app, cuts the footage on the film's beats, writes its music, renders it with HyperFrames, and makes the
// README's silent loop from it
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BEATS, HITS, LENGTH, LOOP, shots, TYPED } from './film.mjs';
import { writeMusic } from './music.mjs';

const here = import.meta.dirname;
const root = path.join(here, '..');
const project = path.join(here, 'video');
const assets = path.join(project, 'assets');
const film = path.join(root, 'assets', 'crew.mp4');
const loop = path.join(root, 'assets', 'demo.webp');
const has = (name) => process.argv.includes(`--${name}`);
// Windows finds npx only through its shell; nothing here passes text that a shell would read
const run = (cmd, args, cwd = root) =>
  execFileSync(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
const ffmpeg = (...args) => run('ffmpeg', ['-y', '-loglevel', 'error', ...args]);

// Editors may start Electron as plain Node
delete process.env.ELECTRON_RUN_AS_NODE;
if (!has('no-record')) run('npx', ['playwright', 'test', '-c', 'demo/playwright.config.ts', 'record.spec.ts']);

const marks = JSON.parse(fs.readFileSync(path.join(assets, 'marks.json'), 'utf-8'));
const cuts = shots(marks);
// The page's own times have to agree with the film's, or a caption sits on the wrong picture
const page = fs.readFileSync(path.join(project, 'index.html'), 'utf-8');
for (const s of cuts)
  if (!page.includes(`src="assets/${s.id}.mp4" muted data-start="${s.at}" data-duration="${s.length}"`))
    throw new Error(`index.html does not show ${s.id} at ${s.at}s for ${s.length}s`);
if (!page.includes(`data-duration="${LENGTH}"`)) throw new Error(`index.html is not ${LENGTH}s long`);

// The camp's part of the window, at the size it was filmed
const CAMP = { x: 0, y: 92, w: 2036, h: 1700 };
for (const s of cuts)
  ffmpeg(
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    path.join(assets, 'frames.txt'),
    '-ss',
    s.from.toFixed(3),
    '-t',
    String(s.length),
    '-an',
    '-vf',
    `fps=30,crop=${CAMP.w}:${CAMP.h}:${CAMP.x}:${CAMP.y},tpad=stop_mode=clone:stop_duration=${s.length}`,
    '-frames:v',
    String(Math.round(s.length * 30)),
    '-c:v',
    'libx264',
    '-crf',
    '12',
    '-pix_fmt',
    'yuv420p',
    path.join(assets, `${s.id}.mp4`),
  );

// Where the people a shot looks at stand halfway through it, in the footage's own pixels
const look = (s) => {
  const middle = s.from + s.length / 2;
  const { who } = marks.places.reduce((a, b) => (Math.abs(b.at - middle) < Math.abs(a.at - middle) ? b : a));
  const spots = s.who.map((key) => who[key]).filter(Boolean);
  if (!spots.length) return null;
  const mean = (i) => spots.reduce((sum, spot) => sum + spot[i], 0) / spots.length;
  return { x: mean(0) * 2 - CAMP.x, y: mean(1) * 2 - CAMP.y };
};
fs.writeFileSync(
  path.join(assets, 'film.js'),
  `window.FILM = ${JSON.stringify({ typed: TYPED, camp: CAMP, shots: cuts.map((s) => ({ ...s, look: look(s) })) })};\n`,
);
writeMusic(path.join(assets, 'music.wav'), LENGTH, BEATS, HITS);

run('npx', ['--yes', 'hyperframes', 'lint'], project);
if (has('no-render')) process.exit();
run('npx', ['--yes', 'hyperframes', 'render', '-o', 'renders/crew.mp4', '-q', 'high'], project);
// GitHub shows no video from a repository, so the README links to jsDelivr, which plays files of up to 20 MB
ffmpeg(
  '-i',
  path.join(project, 'renders', 'crew.mp4'),
  '-c:v',
  'libx264',
  '-crf',
  '26',
  '-preset',
  'veryslow',
  '-pix_fmt',
  'yuv420p',
  '-c:a',
  'aac',
  '-b:a',
  '128k',
  '-movflags',
  '+faststart',
  film,
);

// An animated WebP: the same picture as a GIF at a fraction of its size, and GitHub plays it in a README
const FPS = 15;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-loop-'));
const parts = LOOP.map(([from, to]) => `between(t,${from},${to - 0.001})`).join('+');
ffmpeg(
  '-i',
  path.join(project, 'renders', 'crew.mp4'),
  '-vf',
  `select='${parts}',setpts=N/30/TB,fps=${FPS},scale=960:-1:flags=lanczos`,
  path.join(scratch, '%04d.png'),
);
const pictures = fs.readdirSync(scratch).sort();
run('img2webp', [
  '-loop',
  '0',
  '-min_size',
  '-lossy',
  '-q',
  '62',
  '-m',
  '4',
  '-d',
  String(Math.round(1000 / FPS)),
  ...pictures.map((f) => path.join(scratch, f)),
  '-o',
  loop,
]);
fs.rmSync(scratch, { recursive: true });
for (const file of [film, loop]) console.log(`${file}: ${(fs.statSync(file).size / 1e6).toFixed(1)} MB`);
