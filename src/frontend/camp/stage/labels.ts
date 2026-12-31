import { Container, Sprite, Text, Texture } from 'pixi.js';
import { iso } from '../projection.js';
import { COLOR as C, FONT } from '../palette.js';
import { headTop } from '../figure.js';
import type { Box } from './light';
import type { Person } from './people';
import { type Body, type Placed, type Rect, placeTags, type Tag } from './tags';
import { t } from '../../lang';

// The pixel font is drawn on a 12 by 12 grid, so it is crisp only at whole multiples of that on the screen
const GRID = 12;
// About how tall a name is in camp units, before the camp's scale
const NAME = 10;
// A long remark is cut; whoever is pointed at says it whole
const SAID_MAX = 26;
// Tags lifted farther than this over their head, in tag heights, are tied to it by a thin stem
const STEM = 0.4;
const hex = (c: string) => parseInt(c.slice(1), 16);
const BAR: Record<string, number> = {
  work: hex(C.goldDim),
  rework: hex(C.blood),
  chat: hex(C.iron),
  waiting: hex(C.flame),
  report: hex(C.moss),
  failed: hex(C.bloodBright),
};
// What a drawing is given: the time, the flames' own time, which may be held, what shows of the camp, whether the user
// asked for less motion, who is pointed at, and what floats over the camp, which tags stay out from under as they do
// from each other; places are in camp units
export type Moment = { now: number; fire: number; view: Rect; still: boolean; hovered: string | null; keepOut: Rect[] };
// A head and its ears, around their middle; a tag over them hides who it is
const FACE = { half: 12, down: 24 };
// Ears stand this far over a head's top
const EARS = 4;

// Past a minute, how long the work has taken so far
function lasting(since: number | null) {
  const m = since === null ? 0 : Math.floor((Date.now() - since) / 60000);
  if (m < 1) return '';
  return ` · ${m < 60 ? t('camp.minutes', { m }) : t('time.hm', { h: Math.floor(m / 60), m: m % 60 })}`;
}

// Waiting on the user comes before anything; a passing remark then has its three seconds, and after that the last
// task's end or the step someone is on shows for as long as it holds
function speechOf(p: Person, now: number): { text: string; kind: string; saying?: string } | null {
  const { room } = p;
  if (p.state === 'waiting') return { text: t('task.needsAnswer'), kind: 'waiting' };
  if (p.bubble && p.bubble.until > now) return p.bubble;
  if (room.ended) return { text: room.ended.text, kind: room.ended.scene };
  if (p.state === 'working') {
    const saying = room.doing || t('camp.working');
    return { text: saying + lasting(room.since), kind: 'work', saying };
  }
  return null;
}

const text = (size: number, resolution: number, edge: number) =>
  new Text({
    text: '',
    resolution,
    // A blurred pixel letter is no letter
    textureStyle: { scaleMode: 'nearest' },
    style: {
      fontFamily: FONT.base,
      fontSize: size,
      fill: 0xffffff,
      // A dark edge one letter pixel wide keeps a name readable on both grass and firelight
      ...(edge && { stroke: { color: 0x0c0a08, width: edge * 2, join: 'miter' as const } }),
    },
  });

// Something newly said pops out from the head, a little past its size and back
const POP = 350;
const popSize = (ms: number) => {
  const left = Math.min(1, ms / POP) - 1;
  return 0.6 + 0.4 * (1 + left * left * (3.5 * left + 2.5));
};
// A tag closes this much of its way each 60th of a second, and while it is farther off than this, in camp units, it
// needs every frame
const GLIDE = 0.25;
const GLIDING = 2;

class Label {
  root = new Container();
  stem = new Sprite(Texture.WHITE);
  plate = new Sprite(Texture.WHITE);
  bar = new Sprite(Texture.WHITE);
  name: Text;
  check: Text;
  said: Text;
  // When something newly said, or a ✓ that just came, last popped out
  popped = -Infinity;
  // Where round the head it stood last
  spot: number | undefined;
  // A tag made for someone already speaking, as on a resize, says nothing new
  fresh = true;
  // What was last said, without the minutes, which only count on
  saying = '';
  constructor(layer: Container, stems: Container, size: number, resolution: number, edge: number) {
    this.name = text(size, resolution, edge);
    this.check = text(size, resolution, edge);
    this.said = text(size, resolution, 0);
    this.check.text = '✓';
    this.check.tint = hex(C.moss);
    this.root.addChild(this.plate, this.bar, this.name, this.check, this.said);
    this.hide();
    layer.addChild(this.root);
    stems.addChild(this.stem);
  }
  hide() {
    this.root.visible = this.stem.visible = false;
  }
  destroy() {
    this.root.destroy({ children: true });
    this.stem.destroy();
  }
}

// How far a tag stands from its place over the head: to the side, and up
export type Offset = { x: number; y: number };

// Everyone's tag: one line over the head with the name and what they say
export function createLabels(layer: Container, box: Box) {
  const res = box.scale * box.dpr,
    // Letter pixels in screen pixels: near the size of a name in the camp, but never under 12 of the page's own pixels
    n = Math.max(Math.ceil(box.dpr - 0.01), Math.round((NAME * res) / GRID)),
    px = n / res,
    line = 18 * px,
    side = 3 * px,
    space = 5 * px;
  const labels = new Map<Person, Label>(),
    // Under every tag, so a stem never crosses someone else's words
    stems = new Container();
  layer.addChild(stems);
  const set = (t: Text, s: string) => t.text !== s && (t.text = s);
  // Letters sit on whole screen pixels, or their own would smear
  const snap = (v: number, from: number) => (Math.round(v * res + from * box.dpr) - from * box.dpr) / res;

  // Counted from the last drawing, so a tag glides at one speed whatever the camp's rate
  let last = -Infinity;

  // Words the tag and says how large it is
  function word(p: Person, l: Label, hovered: boolean, now: number, still: boolean) {
    const b = speechOf(p, now),
      checked = (p.checkUntil ?? 0) > now,
      cut = b && b.text.length > SAID_MAX && !hovered ? b.text.slice(0, SAID_MAX) + '…' : (b?.text ?? ''),
      said = hovered ? [p.room.title, cut].filter(Boolean).join(' · ') : cut,
      saying = b?.saying ?? b?.text ?? '';
    if ((saying && saying !== l.saying) || (checked && !l.check.visible)) if (!l.fresh && !still) l.popped = now;
    l.fresh = false;
    l.saying = saying;
    set(l.name, p.room.name);
    set(l.said, said);
    l.check.visible = checked;
    l.said.visible = !!said;
    const w =
      l.name.width -
      2 * px +
      (checked ? space + l.check.width - 2 * px : 0) +
      (said ? space + l.said.width : 0) +
      2 * side;
    return { w, status: !!b && b.kind !== 'idle', said: !!said, kind: hovered && !b ? 'chat' : (b?.kind ?? 'idle') };
  }

  // Draws the tag at its place and says whether it still springs or glides
  function show(
    p: Person,
    l: Label,
    f: Offset,
    to: Placed,
    { said, kind }: ReturnType<typeof word>,
    now: number,
    part: number,
  ) {
    const head = headTop(p) - 4,
      want = { x: to.l - (f.x - (to.r - to.l) / 2), y: to.b - head },
      off = p.tag ?? want;
    // Pushed aside by its neighbours it glides there instead of jumping
    p.tag = { x: off.x + (want.x - off.x) * part, y: off.y + (want.y - off.y) * part };
    const w = to.r - to.l,
      x = snap(f.x - w / 2 + p.tag.x, box.ox),
      b = snap(head + p.tag.y, box.oy),
      quiet = kind === 'idle',
      put = (t: Text, at: number) => {
        t.position.set(snap(at, box.ox), snap(b - line / 2 - t.height / 2 - (quiet ? 0 : px), box.oy));
        return at + t.width;
      };
    l.root.visible = true;
    // Small talk gets a fainter plate and no bar: grey words straight on the dark ground could not be read
    l.plate.visible = said;
    l.plate.tint = 0x0c0a08;
    l.plate.alpha = quiet ? 0.5 : 0.78;
    l.plate.position.set(x, b - line);
    l.plate.setSize(w, line);
    l.bar.visible = said && !quiet;
    if (l.bar.visible) l.bar.tint = BAR[kind];
    l.bar.position.set(x, b - 2 * px);
    l.bar.setSize(w, 2 * px);
    // The name carries the person's color, which the legend in the corner ties to their role
    const color = hex(p.room.color),
      lift = head - b;
    l.stem.visible = lift > line * STEM;
    l.stem.tint = color;
    l.stem.position.set(snap(f.x, box.ox), b);
    l.stem.setSize(px, Math.max(0, lift));
    l.name.tint = color;
    let next = put(l.name, x + side - px) - px + space;
    if (l.check.visible) next = put(l.check, next - px) - px + space;
    l.said.tint =
      kind === 'rework'
        ? hex(C.bloodBright)
        : kind === 'waiting'
          ? hex(C.flameCore)
          : quiet
            ? hex(C.canvas)
            : hex(C.parchment);
    if (said) put(l.said, next);
    l.root.pivot.set(f.x, b);
    l.root.position.set(f.x, b);
    l.root.scale.set(popSize(now - l.popped));
    return now - l.popped < POP || Math.abs(want.x - p.tag.x) > GLIDING || Math.abs(want.y - p.tag.y) > GLIDING;
  }

  return {
    // Draws every tag and says whether one still springs or glides
    draw(people: Set<Person>, { now, view, still, hovered, keepOut }: Moment) {
      const part = still ? 1 : 1 - Math.pow(1 - GLIDE, (Math.max(0, now - last) * 60) / 1000);
      last = now;
      const tags: Tag<Person>[] = [],
        bodies: Body<Person>[] = [],
        worded = new Map<Person, ReturnType<typeof word>>();
      for (const p of people) {
        if (!labels.has(p)) labels.set(p, new Label(layer, stems, GRID * px, res, px));
        const { x, y } = iso(p.x, p.y),
          top = headTop(p),
          l = labels.get(p)!;
        l.hide();
        // Someone still walking in from beyond the edge would leave a tag pinned to the border with nobody under it
        if (x < view.l || x > view.r || y < view.t || y > view.b) continue;
        const side = { l: x - FACE.half, r: x + FACE.half };
        if (!p.path.length)
          bodies.push({ key: p, ...side, t: top, b: y, head: { ...side, t: top - EARS, b: top + FACE.down } });
        const first = p.room.team === hovered,
          words = word(p, l, first, now, still);
        // Names that walk about with everyone draw the eye for nothing: one shows while it says something or is pointed at
        if (!words.said && !first && !l.check.visible) continue;
        worded.set(p, words);
        tags.push({
          key: p,
          x,
          head: top - 4,
          w: words.w,
          h: line,
          face: { l: x - FACE.half, r: x + FACE.half, t: top, b: top + FACE.down },
          first,
          status: words.status,
          gives: !words.status && !first && !l.check.visible,
          spot: l.spot,
          depth: p.x + p.y,
        });
      }
      const m = 2 * px,
        room = { l: view.l + m, r: view.r - m, t: view.t + m, b: view.b };
      let lively = false;
      for (const [p, to] of placeTags(tags, room, keepOut, bodies)) {
        const l = labels.get(p)!;
        l.spot = to.spot;
        if (show(p, l, iso(p.x, p.y), to, worded.get(p)!, now, part)) lively = true;
      }
      for (const [p, l] of labels) {
        // Out of sight a tag keeps no place to glide from
        if (!l.root.visible) p.tag = undefined;
        if (people.has(p)) continue;
        l.destroy();
        labels.delete(p);
      }
      return lively;
    },
    destroy() {
      for (const l of labels.values()) l.destroy();
      labels.clear();
      stems.destroy();
    },
  };
}
