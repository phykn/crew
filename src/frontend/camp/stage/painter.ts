import { placeOf } from '../art/props.js';
import { forgetPictures, keepPicture, pictureOf } from '../art/solids.js';
// Inlined, since the window is a file and a worker loaded from a file is refused
import SolidsWorker from './solids.worker.js?worker&inline';

export type Prop = { kind: string; x: number; y: number; w?: number; h?: number; size?: number };
type Job = { d: Prop; level: number };
type Picture = { k: number; dx: number; dy: number; canvas: ImageBitmap };

// Solids take a while to paint, so workers paint them. The pool is the window's, not one size of the camp's: a camp
// that changes size asks only for what nobody painted yet, and never starts a second crowd
const MOST = Math.max(1, Math.min(4, navigator.hardwareConcurrency - 1));
const queue: Job[] = [],
  asked = new Set<string>(),
  workers = new Set<Worker>();
let works = true;

// Whether a prop can be baked now: its pictures are here, or no worker will ever bring them
export const painted = (d: Prop, level: number) => !works || [1, level].every((k) => pictureOf(placeOf(d), k));

function stop() {
  workers.forEach((w) => w.terminate());
  workers.clear();
  queue.length = 0;
  asked.clear();
}

function next(w: Worker) {
  const job = queue.shift();
  if (job) return w.postMessage({ d: job.d, ks: [...new Set([1, job.level])] });
  w.terminate();
  workers.delete(w);
}

function start() {
  try {
    const w = new SolidsWorker();
    w.onmessage = ({ data }: MessageEvent<{ name: string; pictures: Picture[] }>) => {
      if (!workers.has(w)) return;
      for (const p of data.pictures) keepPicture(data.name, p.k, p);
      next(w);
    };
    // Without workers the window paints the solids itself as it bakes them
    w.onerror = () => {
      works = false;
      stop();
    };
    workers.add(w);
    next(w);
  } catch {
    works = false;
    stop();
  }
}

export function ask(d: Prop, level: number) {
  const name = `${placeOf(d)}@${level}`;
  if (asked.has(name)) return;
  asked.add(name);
  queue.push({ d, level });
  if (workers.size < MOST) start();
}

// After the graphics card lost everything, pictures already painted cannot be trusted
export function forgetPainted() {
  stop();
  forgetPictures();
}
