// How many frames a second the camp needs: for a brisk walk or anything that springs, for a stroll, and for flames,
// casting, and blinks alone
export const PACE = { brisk: 60, stroll: 30, calm: 15 };

// A display's beat never falls exactly on the frame's time, so a frame this many ms early is on time
const SLACK = 4;
// A beat asked for after a rest comes at once and carries the time of the display's last beat, so the timer rings this
// many ms after the beat a frame is due on, never before it
const PAST = 1;

// The camp's one loop: frames come on the display's own beat, which stops while the window cannot be seen, and each
// drawn frame says how many a second are needed until the next. Asking for a beat keeps the whole window drawing, so
// between two frames it waits on a timer and asks only for the one that is due
export function createLoop(draw: (now: number) => number) {
  let gap = 0,
    last = -Infinity,
    frame = 0,
    timer: ReturnType<typeof setTimeout> | undefined;
  const ask = () => {
    timer = undefined;
    frame = requestAnimationFrame(beat);
  };
  function beat(now: number) {
    if (now - last < gap - SLACK) return ask();
    last = now;
    gap = 1000 / draw(now);
    const wait = now + gap + PAST - performance.now();
    // A frame of any walk is due at the next beat or the one after, too soon for a timer: one that rings late misses its
    // beat, and on a Mac strolls ran at 20 frames a second for it
    if (gap <= 1000 / PACE.stroll || wait <= 0) ask();
    else timer = setTimeout(ask, Math.ceil(wait));
  }
  ask();
  return {
    // Something changed that should not wait for a slow beat
    wake() {
      last = -Infinity;
      if (timer === undefined) return;
      clearTimeout(timer);
      ask();
    },
    stop() {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    },
  };
}
