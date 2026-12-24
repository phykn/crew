export type Rect = { l: number; r: number; t: number; b: number };
// One person's tag to place: the middle of the head, the height a tag rests at over it, the tag's size, and the face it
// stands for. `first` is whoever is pointed at, `status` one that says something the user should know, and one that
// `gives` way is left out rather than stacked
export type Tag<K> = {
  key: K;
  x: number;
  head: number;
  w: number;
  h: number;
  face: Rect;
  first?: boolean;
  status: boolean;
  gives: boolean;
  depth: number;
};

const meets = (a: Rect, b: Rect) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
// How far past the middle of the head a tag set to one side of it still reaches, in tag heights
const HOLD = 0.6;

// Where every tag goes: over its own head where that is free, else to the side of it, and only then higher. A status is
// placed before a mere name, and the nearer person before the farther. Tags keep off each other, off other people's
// faces, and off `taken`; `view` is what shows of the camp
export function placeTags<K>(tags: Tag<K>[], view: Rect, taken: Rect[]): Map<K, Rect> {
  const placed = new Map<K, Rect>(),
    used = [...taken],
    rank = (t: Tag<K>) => (t.first ? 2 : t.status ? 1 : 0);
  for (const tag of [...tags].sort((a, b) => rank(b) - rank(a) || b.depth - a.depth)) {
    const { x, head, w, h, face } = tag,
      hold = Math.min(w / 2, h * HOLD),
      hitOf = (box: Rect) =>
        used.find((o) => meets(o, box)) ?? tags.find((o) => o.key !== tag.key && meets(o.face, box))?.face;
    let best: Rect | null = null,
      moved = Infinity;
    // Over the head, over it to one side, and beside the face at its height
    for (const [left, low] of [
      [x - w / 2, 0],
      [x + hold - w, 0],
      [x - hold, 0],
      [face.r + 2, h],
      [face.l - 2 - w, h],
    ]) {
      const l = Math.min(Math.max(left, view.l), view.r - w),
        rest = head + low,
        box = { l, r: l + w, t: rest - h, b: rest };
      // Pushed back in from the edge, it would lie over the face it stands beside
      if (low && l !== left) continue;
      for (let hit; (hit = hitOf(box)); ) {
        const up = box.b - hit.t + 1;
        box.t -= up;
        box.b -= up;
      }
      // Lifted off the top edge, it comes down to it, and from there steps down past each one it would land on
      const down = Math.max(0, view.t - box.t);
      box.t += down;
      box.b += down;
      for (let hit; down && (hit = hitOf(box)); ) {
        const by = hit.b - box.t + 1;
        box.t += by;
        box.b += by;
      }
      const off = Math.abs(rest - box.b);
      if (off < moved) [best, moved] = [box, off];
      if (!moved) break;
    }
    // A crowd of names would stack into a tower, so a name with nothing to say wants its own head's place, and no tag
    // right under it to be mistaken for its own
    if (tag.gives && (moved || used.some((o) => meets(o, { ...best!, b: head + 2 * h })))) continue;
    placed.set(tag.key, best!);
    used.push(best!);
  }
  return placed;
}
