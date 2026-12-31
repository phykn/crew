import { Container, Sprite, Texture } from 'pixi.js';
import { FIRE } from '../layout.js';
import { iso } from '../projection.js';
import { PIXEL, SEAT, fitPixel, isCasting } from '../figure.js';
import type { Offset } from './labels';
import { anchorOf, framesOf, personPicture } from '../art/figures.js';
import { blotTexture } from './light';
import { textureOf } from './bake';
import type { Ward } from './wards';

export type Person = {
  // Who they are, with the words for what they are at and since when, and how the last task ended for whoever tells it
  room: {
    team: string;
    name: string;
    title: string;
    color: string;
    role: string;
    doing: string | null;
    since: number | null;
    ended: { scene: 'report' | 'failed'; text: string } | null;
  };
  x: number;
  y: number;
  facing: number;
  moving?: boolean;
  fast?: boolean;
  sitting?: boolean;
  path: unknown[];
  state: string | null;
  bubble?: { text: string; kind: string; until: number } | null;
  checkUntil?: number;
  tag?: Offset;
};

// Casting plays its start once, then loops, and plays its end once when the work stops; ms a frame
const RAISE = 180,
  // The paws rise and sink a pixel, slow as a breath
  BREATH = 1400;
// Eyes close for a moment every few seconds, each person on their own beat
const BLINK = { every: 4200, for: 160 };

// Each painted frame becomes a texture once; its pixels stay square when scaled up, and blend when there are more of them
// than of the screen's, which would otherwise drop every few rows and take the eyes along
const made = new Map<OffscreenCanvas, Texture>();
let small = false;
function textureFor(canvas: OffscreenCanvas) {
  let t = made.get(canvas);
  if (!t) made.set(canvas, (t = textureOf(canvas, 1, true)));
  const mode = small ? 'linear' : 'nearest';
  if (t.source.scaleMode !== mode) {
    t.source.autoGenerateMipmaps = small;
    t.source.style.mipmapFilter = mode;
    t.source.scaleMode = mode;
    t.source.update();
  }
  return t;
}
// `res` is how many screen pixels a scene unit takes
export function sizePeople(res: number) {
  fitPixel(res);
  screen = res;
  small = res * PIXEL < 0.99;
}
let screen = 1;
// The nearest place whose pixels are the screen's own
const onScreen = (v: number) => Math.round(v * screen) / screen;
export const forgetFigures = () => made.clear();

// One person on the stage: the ward on the ground, the spot under the feet, and the figure with its firelit copy over it
export class PersonView {
  root = new Container();
  spot = new Sprite(blotTexture(0.7));
  // The plain figure and its firelit copy over it, turned and scaled together
  figure = new Container();
  body = new Sprite();
  lit = new Sprite();
  stride = 0;
  at: { x: number; y: number } | null = null;
  blinkAt = Math.random() * BLINK.every;
  // When the current casting began, and when the last one ended
  castFrom: number | null = null;
  castTo: number | null = null;
  constructor(
    layer: Container,
    readonly ward: Ward,
  ) {
    this.spot.anchor.set(0.5);
    this.spot.tint = 0x000000;
    this.spot.width = 25.5;
    this.spot.height = 9;
    this.figure.addChild(this.body, this.lit);
    this.root.addChild(ward.root, this.spot, this.figure);
    layer.addChild(this.root);
  }

  // Which pose and frame the person shows now
  frame(p: Person, now: number, casting: boolean): [string, number] {
    const role = p.room.role,
      blink = (now + this.blinkAt) % BLINK.every < BLINK.for ? 1 : 0;
    if (casting && this.castFrom === null) [this.castFrom, this.castTo] = [now, null];
    if (!casting && this.castFrom !== null) [this.castFrom, this.castTo] = [null, now];
    if (p.sitting) return ['sit', blink];
    // Legs move with the ground covered, not the clock, so a walker speeding up or slowing down never skates; tiles per frame
    if (p.moving) return ['walk', Math.floor(this.stride / 0.2) % framesOf(role, 'walk')];
    if (casting) {
      const at = now - this.castFrom!,
        start = framesOf(role, 'castStart');
      return at < start * RAISE
        ? ['castStart', Math.floor(at / RAISE)]
        : ['castLoop', Math.floor((at - start * RAISE) / BREATH) % framesOf(role, 'castLoop')];
    }
    const end = this.castTo === null ? Infinity : Math.floor((now - this.castTo) / RAISE);
    return end < framesOf(role, 'castEnd') ? ['castEnd', end] : ['idle', blink];
  }

  // `beat` is the flames' time, which a ring keeps too
  draw(p: Person, now: number, beat: number, still: boolean) {
    const f = iso(p.x, p.y),
      casting = isCasting(p);
    this.root.zIndex = p.x + p.y;
    this.spot.visible = !p.sitting;
    // A ward gives its own light, so little shade is left under its caster
    this.spot.alpha = casting ? 0.25 : 0.5;
    this.spot.position.set(f.x, f.y);
    if (this.at) this.stride += Math.hypot(p.x - this.at.x, p.y - this.at.y);
    this.at = { x: p.x, y: p.y };
    // The sheets are drawn facing screen-left, so facing right mirrors them
    const flip = p.facing > 0 ? -1 : 1,
      [pose, k] = this.frame(p, now, casting),
      // The fire's side on screen, turned into the picture's own side when it is drawn mirrored
      toward = (Math.sign(iso(FIRE.x, FIRE.y).x - f.x) || 1) * flip,
      body = personPicture(p.room.role, pose, k);
    this.body.texture = textureFor(body);
    this.lit.texture = textureFor(personPicture(p.room.role, pose, k, toward));
    // The picture stands on its bottom row, over the column under its standing head
    for (const s of [this.body, this.lit]) s.anchor.set(anchorOf(p.room.role) / body.width, 1);
    this.figure.position.set(onScreen(f.x), onScreen(f.y + (p.sitting ? SEAT : 0)));
    this.figure.scale.set(PIXEL * flip, PIXEL);
    this.lit.alpha = Math.max(0, 1 - Math.hypot(p.x - FIRE.x, p.y - FIRE.y) / 10);
    // Someone with nothing to do fades a little, so the eye finds who is at work
    this.figure.alpha = p.state === 'idle' ? 0.85 : 1;
    this.ward.show(casting ? 'work' : p.state === 'waiting' && !p.moving ? 'wait' : null, f, now, beat, still);
  }

  destroy() {
    this.root.destroy({ children: true });
  }
}
