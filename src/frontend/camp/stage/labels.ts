import { Container, Graphics, Text } from 'pixi.js';
import gsap from 'gsap';
import { CAMP, iso } from '../projection.js';
import { COLOR as C, FONT } from '../palette.js';
import { headTop } from '../figure.js';
import type { Person } from './people';
import { t } from '../../lang';

// One line per person, the name and what they say together, centred over the head
const LINE = 16;
// The smallest a name may look on screen, in CSS pixels: a small window shrinks the camp, but tags must still be read
const MIN_NAME = 13;
const SAID_MAX = 26;
const hex = (c: string) => parseInt(c.slice(1), 16);
const BAR: Record<string, number> = { work: hex(C.goldDim), rework: hex(C.blood), chat: hex(C.iron) };
type Rect = { l: number; r: number; t: number; b: number };
const meets = (a: Rect, b: Rect) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
// A face and shoulders, around the middle of the head; a tag over them hides who it is
const FACE = { half: 8, down: 14 };

// A passing remark wins for its three seconds; otherwise a worker shows the step they are on
function speechOf(p: Person, now: number) {
  if (p.bubble && p.bubble.until > now) return p.bubble;
  if (p.state === 'working') return { text: p.doing || t('camp.working'), kind: 'work' };
  // 통역 waiting on the user's answer keeps a ? over the head until it comes
  return p.doing ? { text: p.doing, kind: 'chat' } : null;
}

// A soft dark edge keeps small text readable on both grass and firelight
const text = (size: number, weight: '700' | '800', resolution: number, edge: boolean, k: number) =>
  new Text({
    text: '',
    resolution,
    style: {
      fontFamily: FONT.base,
      fontSize: size * k,
      fontWeight: weight,
      fill: 0xffffff,
      ...(edge && { stroke: { color: 0x000000, alpha: 0.75, width: 2.5 * k, join: 'round' as const } }),
    },
  });

class Label {
  root = new Container();
  plate = new Graphics();
  name: Text;
  check: Text;
  said: Text;
  // Something newly said, or a ✓ that just came, pops out from the head instead of appearing all at once
  pop = 1;
  popping: gsap.core.Tween | null = null;
  constructor(layer: Container, resolution: number, k: number) {
    this.name = text(10, '800', resolution, true, k);
    this.check = text(10, '800', resolution, true, k);
    this.said = text(9, '700', resolution, false, k);
    this.check.text = ' ✓';
    this.check.tint = hex(C.moss);
    this.root.addChild(this.plate, this.name, this.check, this.said);
    layer.addChild(this.root);
  }
}

// Labels of people standing close would print over each other, so whoever is further back lifts theirs until it clears
export function createLabels(layer: Container, resolution: number, edge: number, scale: number) {
  // Tags grow in camp units by as much as the camp shrank below where a name reads at MIN_NAME
  const k = Math.max(1, MIN_NAME / (10 * scale)),
    line = LINE * k,
    rim = 2.5 * k;
  const labels = new Map<Person, Label>();
  const set = (t: Text, s: string) => t.text !== s && (t.text = s);

  function place(p: Person, l: Label, now: number, taken: Rect[], faces: Map<Person, Rect>) {
    const f = iso(p.x, p.y);
    // Someone still walking in from beyond the edge would leave a tag pinned to the border with nobody under it
    if (f.x < CAMP.x || f.x > CAMP.x + CAMP.w || f.y < edge || f.y > CAMP.y + CAMP.h) return (l.root.visible = false);
    const checked = (p.checkUntil ?? 0) > now,
      b = speechOf(p, now),
      said = b ? ' ' + (b.text.length > SAID_MAX ? b.text.slice(0, SAID_MAX) + '…' : b.text) : '';
    set(l.name, p.room.name);
    if ((said && said !== l.said.text) || (checked && !l.check.visible)) {
      l.popping?.kill();
      l.popping = gsap.fromTo(l, { pop: 0.6 }, { pop: 1, duration: 0.35, ease: 'back.out(2.5)' });
    }
    set(l.said, said);
    const nameW = l.name.width - rim,
      checkW = checked ? l.check.width - rim : 0,
      w = nameW + checkW + (said ? l.said.width : 0),
      x = Math.min(Math.max(f.x - w / 2, CAMP.x + 6), CAMP.x + CAMP.w - 6 - w),
      head = headTop(p) - 4,
      box = { l: x - 4, r: x + w + 4, t: head - line, b: head },
      quiet = b?.kind === 'idle';
    // Someone saying nothing, or only chatting, gives way: their name is in the legend, and a crowd of names would stack into a tower
    if (
      (!said || quiet) &&
      !checked &&
      taken.some((o) => o.l < box.r && box.l < o.r && o.t < box.b + line * 2 && box.t < o.b)
    )
      return (l.root.visible = false);
    l.root.visible = true;
    // A tag clears other tags and also other people's faces, but never its own person's
    const hitOf = () => taken.find((o) => meets(o, box)) ?? [...faces].find(([q, o]) => q !== p && meets(o, box))?.[1];
    for (let hit; (hit = hitOf()); ) {
      const up = box.b - hit.t + 1;
      box.t -= up;
      box.b -= up;
    }
    // Someone at the back of the camp would lift their label off the canvas, so it comes down to the top edge like it does at the sides
    const down = Math.max(0, edge + 2 - box.t);
    box.t += down;
    box.b += down;
    // Coming down can land it on a label it had cleared, so from the edge it steps down past each one instead
    for (let hit; down && (hit = hitOf()); ) {
      const by = hit.b - box.t + 1;
      box.t += by;
      box.b += by;
    }
    taken.push(box);
    const lift = head - box.b;
    // A label pushed up by its neighbours glides there over a few frames instead of jumping
    p.lift = p.lift === undefined ? lift : p.lift + (lift - p.lift) * 0.25;
    const y = head - p.lift,
      top = (t: Text) => y - line / 2 - 1 - t.height / 2;
    l.plate.clear();
    // Small talk gets a fainter plate and no bar: grey words straight on the dark ground could not be read
    if (said) l.plate.rect(box.l, y - line, box.r - box.l, line).fill({ color: 0x0c0a08, alpha: quiet ? 0.45 : 0.72 });
    if (said && !quiet) l.plate.rect(box.l, y - 2 * k, box.r - box.l, 2 * k).fill(BAR[b!.kind]);
    // The name carries the person's color, which the legend in the corner ties to their role
    l.name.tint = hex(p.room.color);
    l.name.position.set(x - rim / 2, top(l.name));
    l.check.visible = checked;
    l.check.position.set(x + nameW - rim / 2, top(l.check));
    l.said.tint = b?.kind === 'rework' ? hex(C.bloodBright) : quiet ? hex(C.canvas) : hex(C.parchment);
    l.said.position.set(x + nameW + checkW, top(l.said));
    l.root.pivot.set(f.x, y);
    l.root.position.set(f.x, y);
    l.root.scale.set(l.pop);
  }

  return {
    // keepOut: what floats over the camp, in camp units, which tags stay out from under as they do from each other
    draw(people: Iterable<Person>, now: number, keepOut: Rect[] = []) {
      const taken: Rect[] = [...keepOut],
        here = new Set<Person>(),
        faces = new Map<Person, Rect>();
      for (const p of people) {
        const x = iso(p.x, p.y).x,
          t = headTop(p);
        faces.set(p, { l: x - FACE.half, r: x + FACE.half, t, b: t + FACE.down });
      }
      for (const p of [...people].sort((a, b) => b.x + b.y - (a.x + a.y))) {
        here.add(p);
        if (!labels.has(p)) labels.set(p, new Label(layer, resolution, k));
        place(p, labels.get(p)!, now, taken, faces);
      }
      for (const [p, l] of labels)
        if (!here.has(p)) {
          l.popping?.kill();
          l.root.destroy({ children: true });
          labels.delete(p);
        }
    },
  };
}
