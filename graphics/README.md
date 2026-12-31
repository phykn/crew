# graphics

Working files for drawing the camp. The app never reads this folder, so it runs with the folder deleted; the final code is in `src/frontend/camp/`.

## Folders

One folder per thing, holding one `brief.md` and its pictures only.

- `props/<thing>/`: props placed in the camp. One picture is `image.png`; several are named by how they differ (lantern: `image.png`, `light.png`).
- `ground/<kind>/`: ground textures (grass, dirt, worn, edge)
- `effects/<effect>/`: flames, smoke, sparks (the wards are drawn by `src/frontend/camp/stage/wards.ts` alone)
- `characters/`: the crew, ten animals drawn by code. `model.mjs` lays flat shapes over one another as pixel art, `crew.mjs` says what each animal looks like and how it moves, and `make.mjs` writes the letter pictures in `src/frontend/camp/art/people/<role>.js` and a sheet of every frame at `characters/<role>.png`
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

| Role        | Animal   | Wears                             |
| ----------- | -------- | --------------------------------- |
| interpreter | fox      | navy coat, red scarf              |
| conductor   | cat      | indigo coat and cape              |
| researcher  | raccoon  | satchel strap, red neckerchief    |
| coder       | bear     | teal coat with its hood down      |
| writer      | sheep    | green vest over fleece            |
| reviewer    | owl      | plum cape                         |
| proofreader | rabbit   | blue coat, white collar           |
| tester      | dog      | mustard vest, a tag on the collar |
| images      | panda    | pink smock with daubs of paint    |
| librarian   | squirrel | green vest, red neckerchief       |

Nobody holds a tool: at work both paws are open over the ward, and the ward's own signs tell whose work it is.

### Order

1. Change `crew.mjs`: `KIND` (ears, markings, and tail of each animal), `WHO` (clothes), and `POSES`.
2. Look: `node graphics/characters/make.mjs --look /tmp/look.png coder,tester idle.0,castLoop.0` draws those roles in those poses, everyone in the main ones without them.
3. Write it: `node graphics/characters/make.mjs` (every role, in about two seconds; or name some).
4. Play it at `?figure=<role>` in `preview.html`, and look at it in the camp at the size it is shown.

### What makes them cute

Cute without acting cute: the animal's outline and markings do the charming, and nothing is added to ask for it.

- The head is a little under half of the height; the body is slim, and paws and boots are small.
- Eyes are two pixels by three, plain and dark, set toward the side they look to. On a dark patch (panda, raccoon) one light pixel keeps an eye from being lost.
- No blush, smiling eyes, hats, or bows.
- Movements are small: opened paws, and a walk that barely bobs.

### Rules

- Everyone faces screen-left; the camp flips them for the other side.
- One picture pixel is one unit of the scene, as with the flames, and `figure.js` fits it to whole screen pixels, so no row is wider than the next. People stand 52 rows tall.
- Shapes are placed the same on either side of the head, and every move is in whole pixels.
- One outline round the person, a thinner tone where one shape lies on another, and at most one darker tone in a material. No more than 62 colors a role, one a letter.
- Standing, walking, and casting are cut to one box, so the feet stay in place. Laying work down plays its start backward (`figures.js`).
- On the fire's side, the three pixels inside the outline warm less the further in; the outline never does.
