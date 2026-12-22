// When everything in the film happens, in seconds. Each cut sits on a beat of the music (two a second); make.mjs cuts the
// footage and writes the music from this, and hands it to the page, so a time is written once
export const LENGTH = 29;
export const TYPED = { from: 0.35, to: 1.95, enter: 2.2 };

// Camp shots: which part of the footage each shows, from its marks, and whom the camera looks at (one
// person, since two may work at opposite ends of the camp)
export const shots = (m) => {
  const stage = (text, nth = 0) => m.stages.filter((s) => s.text === text)[nth].at;
  return [
    { id: 'reveal', at: 2.5, length: 3.5, from: m.open + 1.6, who: [] },
    { id: 'plan', at: 6, length: 2, from: stage('Plan') + 0.2, who: ['conductor'] },
    { id: 'build', at: 8, length: 2, from: stage('Develop') + 0.6, who: ['coder'] },
    { id: 'review', at: 10, length: 2, from: stage('Code review') + 0.7, who: ['reviewer'] },
    { id: 'fix', at: 12, length: 2, from: stage('Fixing') + 0.8, who: ['coder'] },
    { id: 'test', at: 14, length: 2, from: stage('Code review', 1) + 0.6, who: ['tester'] },
    { id: 'behind', at: 16, length: 3.5, from: m.done + 0.2, who: [] },
    { id: 'end', at: 25.5, length: 3.5, from: m.done + 0.4, who: [] },
  ];
};

export const BEATS = { start: 2.5, drop: 6, lift: 16, end: 27 };
export const HITS = [
  ...Array.from({ length: 22 }, (_, i) => ({ at: TYPED.from + ((TYPED.to - TYPED.from) * i) / 22, kind: 'key' })),
  { at: TYPED.enter, kind: 'enter' },
  ...[6, 8, 10, 12, 14, 17.5, 19.5, 21, 22.5, 24, 25.5].map((at) => ({ at, kind: 'cut' })),
  { at: 11, kind: 'bad' },
  { at: 15, kind: 'good' },
];

// The README's loop: the parts of the film that tell the story without sound
export const LOOP = [
  [0.3, 2.5],
  [3.4, 5.4],
  [6, 16],
  [17.4, 19.4],
];
