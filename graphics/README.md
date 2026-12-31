# graphics

Working files for drawing the camp. The app never reads this folder, so it runs with the folder deleted; the final code is in `src/frontend/camp/`.

## Folders

One folder per thing, holding one `brief.md` and its pictures only.

- `props/<thing>/`: props placed in the camp. One picture is `image.png`; several are named by how they differ (lantern: `image.png`, `light.png`).
- `ground/<kind>/`: ground textures (grass, dirt, worn, edge)
- `effects/<effect>/`: flames, smoke, sparks (the wards are drawn by `src/frontend/camp/stage/wards.ts` alone)
- `characters/`: the crew, ten animals drawn by code. `model.mjs` draws solids as pixel art, `crew.mjs` says what each animal looks like and how it moves, and `make.mjs` writes the letter pictures in `src/frontend/camp/art/people/<role>.js` and a sheet of every frame at `characters/<role>.png`
- `preview.html`: a page that draws props with the app's own code

Names carry no version (`v1`) and no tails such as `-prompt` or `-pack`. Candidate pictures and old prompts live only in git history.

## Preview

Start a server at the repository root.

```powershell
python -m http.server 8766 --bind 127.0.0.1
```

- Everything: http://127.0.0.1:8766/graphics/preview.html
- One kind: `?kind=wagon` (kinds: hearth, rug, crates, drum, hay, log, well, wagon, tent, lantern, torch, pine, fern, tuft, rock, woodpile, glowcaps)
- Zoom: `&zoom=6`
- The whole camp, ground and props: `?ground` (ground alone: `?ground&bare`)
- People: `?figure=interpreter` (a row per motion: the first frame moving, then every frame)

Each prop is drawn where it stands in the camp, so it takes the fire's light just as in the app.

## Code

`src/frontend/camp/art/`:

- `solids.js`: the 3D prop renderer. Shapes are signed distance functions (SDF), and a ray is cast per pixel through the camp's own projection. It handles:
  - toon shading
  - each material's shades (WOOD, BARK, IRON, ROCK, HAY, CANVAS, WATER, BLAZE, RUG and the other seats' weaves, SAND, SAGE, the tents' RED and TEAL, CAP, STALK)
  - the light of the fire and the torches (ground shadows belong to the light map)
- `props.js`: one function per prop. Parts (`box`, `round`, `rod`, `facets`) are combined and colored by `paint`.
- `ground.js`: the grass and its flowers, and the earth worn by the fire and along the ways from it
- `figures.js`: the camp's people. Paints the letter pictures in `people/<role>.js` (a letter a pixel) and warms the edge toward the fire
- `finish.js`: touches up baked props (rim light, grain)
- `casters.js`: what blocks the fire's and the torches' light (for long shadows)

Colors are in `src/frontend/camp/palette.js`, places in `layout.js`, and the projection in `projection.js`.

## Order of work

1. Pick one thing.
2. Write the brief first: shape, parts, shades, what to avoid.
3. Reference pictures set only the mood. Fitting the whole camp comes first.
4. Check that thing alone in `preview.html`.

Avoid:

- messy grain, random lines
- lumpy or lacy edges
- bright stripes on iron bands
- cracks and moss on rocks

## Making characters

Each role is an animal whose shape is told at a glance, even small and in the dark:

| Role        | Animal   | Wears                       | Casts with  |
| ----------- | -------- | --------------------------- | ----------- |
| interpreter | fox      | navy coat, red scarf        | bell        |
| conductor   | cat      | indigo cape                 | rolled plan |
| researcher  | raccoon  | red neckerchief, satchel    | lens        |
| coder       | bear     | teal hood                   | hammer      |
| writer      | sheep    | green vest over fleece      | quill       |
| reviewer    | owl      | plum cape                   | lantern     |
| proofreader | rabbit   | blue coat                   | red pencil  |
| tester      | dog      | mustard vest, red collar    | flask       |
| images      | panda    | pink smock                  | brush       |
| librarian   | squirrel | green vest, red neckerchief | key         |

### Order

1. Change `crew.mjs`: `EARS`, `FUR` (markings by where on the head they are), `tailOf`, `WHO` (clothes), `HELD` (what they cast with), and `POSES`.
2. Look: `node graphics/characters/make.mjs --look /tmp/look.png coder,tester idle.0,castLoop.0` draws those roles in those poses, everyone in the main ones without them.
3. Write it: `node graphics/characters/make.mjs coder` (every role without a name; several run side by side, since each takes about 10 seconds).
4. Play it at `?figure=<role>` in `preview.html`.

### What makes them cute

Cute without acting cute: the animal's outline and markings do the charming, and nothing is added to ask for it.

- The head is about two fifths of the height; the body is slim, and hands and boots are small.
- Eyes are small, plain, and dark, stamped in whole pixels; the far one is a pixel narrower. On a dark patch (panda, raccoon) one light pixel keeps an eye from being lost, and a shut one is drawn light.
- No blush, smiling eyes, glints, hats, or bows. A nose, and a mouth of two pixels.
- One color of cloth each, near the color of their name tag but quieter.
- Movements are small: casting lifts one arm to the chest, and a walk barely bobs.

### Rules

- Everyone faces screen-left; the camp flips them for the other side.
- Two flat tones a material, its color and one quiet shade, and one outline, taken from the material's own color. No highlights: they turn a drawing into a ball. No more than 62 colors a role, one a letter; `make.mjs` joins the closest past that.
- Standing, walking, and casting are cut to one box, so the feet stay in place. Laying work down plays its start backward (`figures.js`).
- On the fire's side, the three pixels inside the outline warm less the further in; the outline never does.
