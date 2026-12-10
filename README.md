# Superbug

**Half a million bacteria evolving antibiotic resistance, live, on your GPU.**

A from-scratch WebGPU recreation of Harvard's [MEGA-plate experiment](https://www.science.org/doi/10.1126/science.aag0822) (Baym et al., *Science* 2016): bacteria spread across a long plate striped with antibiotic at 0×, 1×, 10×, 100× and 1000× the lethal dose — and evolve their way through every stripe.

**▶ Live: https://ps12007.github.io/superbug/** (Chrome / Edge desktop, WebGPU)

![Time-lapse: 13 simulated days on the MEGA-plate. Each colour is a resistance level, invading stronger and stronger antibiotic](docs/timelapse.webp)

<sub>13 simulated days, start to finish. Colour = resistance level: ice (wild type) → teal (1×) → lime (10×) → amber (100×) → pink (1000×).</sub>

Nothing about resistance is scripted. Every cell is an individual rod-shaped agent that swims, eats, grows, divides, mutates and dies; resistance appears only because rare mutants survive where their parents can't.

## New here? It explains itself

You don't need to know any biology. The short version: antibiotics kill bacteria, but bacteria sometimes make copying mistakes in their DNA, and very rarely a mistake makes one tougher. Kill all the weak ones and only the tough ones are left. That's how superbugs are made.

- **Guided tour** (`G`, or *New here?* on the start screen): eight steps with a spotlight on each part of the screen, from "this is a petri dish" to "colour = how tough they are".
- **Live labels** (`E`, the *What's this?* button): callouts pinned to the plate that point at what is happening right now, worked out from the simulation's own numbers: the growth front, a colony stuck at an antibiotic wall, the starving middle, the toughest mutants. They are on by default the first time you visit.
- **Plain-English panel**: every number has a `?` that says what it means.
- **Things to try**: a checklist (spot the first mutant, trace a family, paint antibiotic, watch them conquer 1000×...) that teaches one idea each time you tick something off.
- **Cinematic mode** (`C`): the interface disappears, letterbox bars slide in, and the camera tours the action on its own with captions.

![Live labels on the MEGA-plate](docs/labels.png)

| Cinematic mode |
|---|
| ![A growth front pushing into the 100× band, in cinematic mode](docs/cinematic.png) |

- **Questions** (the *What's this?* menu): plain answers to "why do they stop at a stripe?", "where do mutants come from?", "why does a weak dose make it worse?" and more, each with a **Show me** button that flies the camera to the answer.
- **Mutation stars**: every resistance mutation flashes as a small star at the exact spot it happened. The GPU logs each mutant's birthplace, so the inspector can also fly you to where a family began.

![Mutation stars flashing at a growth front](docs/sparks.png)

New visuals: antibiotic now has a slow, flowing shimmer (brighter where it is stronger), big moments (a new resistance level, a band breakthrough, a challenge won or lost) send a **shockwave** across the screen that bends the image like a lens, and the image has a faint chromatic fringe toward the corners.

## Six looks

Same simulation, six different ways for the GPU to paint it (`L` to cycle, or the half-moon button). Each one is a different set of shaders, not just a colour swap:

![Neon, Fluorescence, Lab, 3D relief, Thermal and Motion looks of the same growth front](docs/looks.png)

- **Neon**: the default, with HDR glow and bloom.
- **Fluorescence**: saturated self-lit cells on black, seen through a round microscope eyepiece, with a live µm scale bar.
- **Lab**: a bright-field microscope. Gram-stained violet rods on cream agar, the drug a faint rose tint, no glow.
- **3D relief**: the image's brightness becomes a height map, lit from the top-left with specular highlights, so each rod and colony stands up off the agar.
- **Thermal**: brightness and glow mapped onto an inferno heat-camera palette. Dying cells burn white-hot.
- **Motion**: a ping-pong buffer compares each frame with the last, so only what moves glows (swimmers, dividing and dying cells) and leaves a fading trail, while the still colony goes black.

## How it works

Everything runs in WebGPU compute shaders — no libraries, no build step. On the development machine it sustains **~36 million cell updates per second** (≈200 sim steps/s over ~180k cells) at 60 fps, and still ~48 fps with half a million cells on screen; the in-app *How it works* panel (`I`) shows the live numbers for your machine.

| Pass | What it does |
|---|---|
| `binCells` | spatial hash: cells bucketed into a 5×5 µm grid with atomics |
| `forces` | rod–rod contact mechanics (closest points between capsules → overlap force + torque) |
| `life` | run-and-tumble swimming with chemotaxis up the food gradient, Monod growth, drug killing |
| `divide` | cells split at full length; daughters inherit the genome, with rare mutations; free-list slot allocation |
| `field` | nutrient diffusion + consumption (atomic accumulation per texel) |

**Genetics model.** Each resistance mutation multiplies a cell's tolerance by √10 (two steps per 10× band) but costs growth rate; rarer compensatory mutations claw some of that cost back. A cell dies with a rate proportional to how far the local dose exceeds its tolerance, and grows slower under sub-lethal doses. Each resistance mutation founds a new lineage, logged on the GPU so you can click any cell and trace its ancestry.

| Growth front up close | Tracing one lineage |
|---|---|
| ![front](docs/front.png) | ![lineage](docs/lineage.png) |

**Muller plot.** The side panel draws a live Muller plot: every mutant lineage is nested inside the lineage it arose from, its thickness being its share of the population. Population counts per lineage are accumulated with GPU atomics every step and streamed back asynchronously. Hover a band to identify it; click it to open that lineage.

**Families.** Clicking a cell (or a band in the Muller plot) lights up its whole family: the lineage plus every lineage descended from it. The descendant set is computed from the GPU's mutation log and uploaded as a bitset the cell shader tests per instance. Click any ancestor in the list to light up *its* family instead. Below, one 16× lineage from day 4 turns out to be the ancestor of 89 lineages and 37.5k cells, including the mutants now living in the 100× and 1000× bands:

![A 16× lineage's family lit up across the plate](docs/family.png)

**Microscope lens** (`Z`). A live 6× magnifier under the cursor, made by drawing the plate a second time at higher zoom, clipped to a circle. Here it shows single rods dying (red) at the edge of the 10× band:

<img src="docs/lens.png" width="560" alt="Microscope lens over the 10× band edge">

## Does it behave like the real thing?

The MEGA-plate paper reports *E. coli* reaching the 1000× band in about **11 days**. With default settings, Superbug gets there in **~12.5 simulated days**, with nothing tuned to hit that number directly beyond growth rate and plate size.

Varying only the mutation rate (2 runs each, headless Edge, MEGA-plate preset), measured as the day each band first holds a real population (>1,500 cells):

| Mutation rate (per division) | 1× band | 10× band | 100× band | 1000× band | Mutant lineages |
|---|---|---|---|---|---|
| 3 × 10⁻⁴ | 3.0–3.2 | 6.5 / 24.1 | 25.4 / not reached by day 30 | 29.3 / not reached by day 30 | ~230 |
| **1.5 × 10⁻³ (default)** | 2.4–2.8 | 5.4–5.8 | 9.2–10.3 | **12.5–12.7** | ~990 |
| 6 × 10⁻³ | 2.2–2.4 | 4.0–4.1 | 6.2–6.4 | 8.2–8.4 | ~3,400 |

Two things fall out that match the evolutionary intuition:

- **Supply of mutants is the bottleneck.** Quadrupling the mutation rate cuts the time to 1000× by about a third; cutting it 5× more than doubles it.
- **Rare mutations make evolution unpredictable.** At the lowest rate, two identical runs reached the 10× band on day 6.5 and day 24.1: whether the right mutant shows up at the front at the right moment is a matter of luck. At high rates the runs become almost deterministic.

## Finish the course

Two identical infections on one plate, separated by a sterile glass divider. Both get the same antibiotic from day 2. The left side stops on day 3.5 (it looked cleared up); the right side finishes a 7-day course. Here the drug kills over days rather than hours, and kills faster the further the dose is above what a cell can handle, so partly resistant cells linger longest.

In headless runs (6 of 6), the left side came back every time, made up of 1.6× and 5× strains, with the normal bacteria gone. The right side was cleared every time. Stopping early kills the weakest bacteria and hands all the food to the toughest survivors.

![Finish the course: the early-stop side relapsed with a 5× strain, the full course cleared](docs/course.png)

## Challenge: contain it

Four levels: **Outbreak**, **Two fronts** (less antibiotic, closer to the edges), **Pre-resistant** (the strain already tolerates 50×) and **Super-spreader** (fast swimmers, high mutation rate, 60% supply). Personal bests are saved per level.

An outbreak starts mid-plate, carrying a few partly resistant cells (as real infections do). You get a limited antibiotic supply (cost = painted area × dose) and must keep the bacteria off both ends of the plate for 20 days.

Tested headless: two thin **1000×** walls hold for all 20 days (42% of supply), while two cheaper, wider **10×** walls are breached on **day 6.9** by a lineage that evolved up to **158×** resistance in the walls' soft edges. Weak doses don't just fail; they *train* the bug.

## Controls

| | |
|---|---|
| Scroll / drag | zoom / pan |
| `1`–`6` | look, paint antibiotic, wash, add food, drop bacteria, scalpel |
| `Space` | pause |
| `P` / `V` | save PNG / record a 30 s MP4 clip |
| `T` | follow the most resistant mutants |
| `E` | labels: what's happening right now |
| `C` | cinematic mode |
| `G` | guided tour |
| `L` | change the look |
| `Z` | microscope lens |
| `M` | sound on / off |
| `I` / `?` | how it works / shortcuts |
| `R` | restart · `H` hide UI · `F` fit |

## Run locally

```
python -m http.server 5180
# open http://localhost:5180
```


### Shareable setups

The address bar always describes the current experiment, and **Settings → Copy link to this setup** copies it. Examples:

- [`?exp=gradient&mu=0.006`](https://ps12007.github.io/superbug/?exp=gradient&mu=0.006): smooth gradient with 4× the mutation rate
- [`?cost=0.3`](https://ps12007.github.io/superbug/?cost=0.3): MEGA-plate where resistance is expensive
- [`?exp=challenge&level=4`](https://ps12007.github.io/superbug/?exp=challenge&level=4): jump straight to the Super-spreader level

Keys: `exp` (mega, gradient, islands, open, course, challenge, blank), `look` (fluorescence, lab, relief, thermal, motion), `level`, `mu`, `cost`, `swim`, `food`.

## Tests

A headless smoke test drives a real browser with WebGPU and checks both the science and the UI: the colony grows, resistance evolves, lineages are logged, frame rate holds, the inspector traces a clicked cell, two thin 1000× walls win challenge level 1, and no shader or page errors occur.

```
npm install   # only puppeteer-core (uses your installed Chrome/Edge)
npm test
```

```
PASS  colony grows  (199614 cells)
PASS  resistance evolves  (level-1 mutants: 60707)
PASS  lineages are logged  (398 lineages)
PASS  frame rate  (61 fps)
PASS  inspector traces a cell  (Lineage #23)
PASS  labels find points of interest  (front, starve, front, starve, mutant)
PASS  guided tour runs to the end  (8 steps)
PASS  cinematic mode toggles with a caption
PASS  all six looks render
PASS  mutation birthplaces are logged  (356 mutants)
PASS  course: stopped early comes back, full course clears  (left 186698 · right 0)
PASS  challenge: 1000x walls contain the outbreak  (Contained.)
PASS  no page / shader errors
```
